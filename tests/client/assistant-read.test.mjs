import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantQuestion,parseAssistantRead} from '../../client/src/lib/assistant-read.ts';

test('question contains only bounded nonempty text',()=>{
  assert.deepEqual(assistantQuestion('  count customers  '),{text:'count customers'});
  for(const text of ['', ' ', 'x'.repeat(257)]) assert.throws(()=>assistantQuestion(text),/question/);
});
test('verified count is rendered as a factual answer, including zero and singular',()=>{
  for(const [source,count,text] of [['clients',0,'Your company has 0 customers.'],['work_orders',1,'Your company has 1 job.'],['service_invoices',3,'Your company has 3 overdue invoices.']]) {
    assert.deepEqual(parseAssistantRead({data:{kind:'answer',source,count,text:'untrusted text'}}),{kind:'answer',source,text});
  }
});
test('unsupported is distinct from unavailable or malformed data',()=>{
  assert.deepEqual(parseAssistantRead({data:{kind:'unsupported'}}),{kind:'unsupported'});
  for(const data of [null,{kind:'unavailable'},{kind:'unsupported',count:0},...[-1,1.5,'2',Infinity,Number.MAX_SAFE_INTEGER+1].map(count=>({kind:'answer',source:'clients',count,text:'x'})),{kind:'answer',source:'__proto__',count:1,text:'x'}]) {
    assert.throws(()=>parseAssistantRead({data}),/unavailable/);
  }
});

test('model drafts remain clearly distinct from verified counts and reject malformed output',()=>{
  assert.deepEqual(parseAssistantRead({data:{kind:'draft',text:'Please confirm your booking.'}}),{kind:'draft',text:'Please confirm your booking.'});
  for(const data of [{kind:'draft',text:''},{kind:'draft',text:' '},{kind:'draft',text:42},{kind:'draft',text:'x'.repeat(16385)},{kind:'draft',text:'x',source:'clients'}]) assert.throws(()=>parseAssistantRead({data}),/unavailable/);
});

test('pasted multiline drafting text keeps its internal newlines',()=>{
  const text = 'Sales team: draft a short follow-up.\nMention Friday.';
  assert.deepEqual(assistantQuestion(' ' + text + ' '), { text });
});

test('business overview and AI suggestions remain distinct and reject invalid aggregates',()=>{
 const overview={kind:'overview',customers:3,jobs:2,overdueInvoices:1,recommendation:'review_overdue'};
 assert.deepEqual(parseAssistantRead({data:overview}),overview);
 assert.deepEqual(parseAssistantRead({data:{kind:'review',overview,text:'Review unpaid invoices.'}}),{kind:'review',overview,text:'Review unpaid invoices.'});
 for(const data of [{...overview,jobs:-1},{...overview,recommendation:'send'},{...overview,overdueInvoices:0},{...overview,customers:'3'},{...overview,actorId:'x'},{kind:'review',overview:{...overview,jobs:1.5},text:'x'},{kind:'review',overview,text:' '}])assert.throws(()=>parseAssistantRead({data}),/unavailable/);
});

test('one-turn refinement preserves team context and never attaches prior text to ordinary requests',async()=>{
 const {draftContext}=await import('../../client/src/lib/assistant-read.ts');
 const prior=draftContext('Sales team: draft a reply',{kind:'draft',text:'Thanks. Friday works.'});
 assert.deepEqual(prior,{text:'Thanks. Friday works.',teamPrefix:'sales team: '});
 assert.deepEqual(assistantQuestion('Sales team: revise previous draft: make it shorter',prior),{text:'Sales team: revise previous draft: make it shorter',previousDraft:prior.text});
 assert.deepEqual(assistantQuestion('customer count',prior),{text:'customer count'});
 assert.throws(()=>assistantQuestion('revise previous draft: shorter',prior),/matching/);
 assert.throws(()=>assistantQuestion('Sales team: revise previous draft: shorter'),/matching/);
 assert.equal(draftContext('draft x',{kind:'draft',text:'x'.repeat(1501)}),null);
 assert.equal(draftContext('business overview',{kind:'overview',customers:1,jobs:2,overdueInvoices:0,recommendation:'none'}),null);
});

test('clarification is a narrow typed response, never arbitrary instructions',()=>{
 assert.deepEqual(parseAssistantRead({data:{kind:'clarify',reason:'choose_count'}}),{kind:'clarify',reason:'choose_count'});
 assert.deepEqual(parseAssistantRead({data:{kind:'clarify',reason:'unclear_request'}}),{kind:'clarify',reason:'unclear_request'});
 for(const data of [{kind:'clarify'},{kind:'clarify',reason:'delete'},{kind:'clarify',reason:'choose_count',text:'untrusted'},{kind:'clarify',reason:'unclear_request',text:'untrusted'}])assert.throws(()=>parseAssistantRead({data}),/unavailable/);
});

test('general AI replies and the daily allowance message are typed and strict',()=>{
 assert.deepEqual(parseAssistantRead({data:{kind:'reply',text:'Follow up within three days.'}}),{kind:'reply',text:'Follow up within three days.'});
 assert.deepEqual(parseAssistantRead({data:{kind:'limit'}}),{kind:'limit'});
 for(const data of [{kind:'reply',text:''},{kind:'reply',text:' '},{kind:'reply',text:7},{kind:'reply',text:'x'.repeat(16385)},{kind:'reply',text:'x',count:3},{kind:'limit',text:'x'}])assert.throws(()=>parseAssistantRead({data}),/unavailable/);
});

test('conversation keeps the last six turns on screen and sends back only earlier general AI answers',async()=>{
 const {addTurn,conversationHistory,MAX_SCREEN_TURNS}=await import('../../client/src/lib/assistant-read.ts');
 let turns=[];
 const overview={kind:'overview',customers:3,jobs:2,overdueInvoices:1,recommendation:'review_overdue'};
 turns=addTurn(turns,{question:'business overview',result:overview});
 turns=addTurn(turns,{question:'customer count',result:{kind:'answer',text:'Your company has 3 customers.',source:'clients'}});
 turns=addTurn(turns,{question:'draft a reply',result:{kind:'draft',text:'Thanks.'}});
 assert.deepEqual(conversationHistory(turns),[]);
 for(let i=1;i<=5;i++)turns=addTurn(turns,{question:'q'+i,result:{kind:'reply',text:'a'+i}});
 assert.equal(turns.length,MAX_SCREEN_TURNS);
 turns=addTurn(turns,{question:'long',result:{kind:'reply',text:'x'.repeat(1001)}});
 assert.deepEqual(conversationHistory(turns),[{question:'q3',answer:'a3'},{question:'q4',answer:'a4'},{question:'q5',answer:'a5'}]);
 const history=conversationHistory(turns);
 assert.deepEqual(assistantQuestion('make that shorter',null,history),{text:'make that shorter',history});
 assert.deepEqual(assistantQuestion('customer count',null,[]),{text:'customer count'});
 const prior={text:'Thanks.',teamPrefix:''};
 assert.deepEqual(assistantQuestion('revise previous draft: warmer',prior,history),{text:'revise previous draft: warmer',previousDraft:'Thanks.'});
});

test('every AI output on the Assistant panel shows the site viewing notice',async()=>{
 const {readFileSync}=await import('node:fs');const {AI_OUTPUT_NOTICE}=await import('../../client/src/lib/assistant-read.ts');
 assert.equal(AI_OUTPUT_NOTICE,'This AI-generated output is subject to site viewing or staff confirmation.');
 const source=readFileSync(new URL('../../client/src/components/business/AssistantReadPanel.tsx',import.meta.url),'utf8');
 for(const label of ['AI suggestions — review before use','AI draft — review before use',"AI answer: general guidance, it can't see your records"]){
  const at=source.indexOf(label);assert.ok(at>0,label);
  assert.match(source.slice(at,source.indexOf('</div>',at)),/\{result\.text\}<\/p><AiNotice \/>/,label);
 }
 assert.match(source,/function AiNotice\(\) \{\n\s*return <p[^>]*>\{AI_OUTPUT_NOTICE\}<\/p>;/);
 assert.doesNotMatch(source,/daily allowance|today's AI allowance/);
});

test('a copied draft carries the AI notice once, and the panel copies through it',async()=>{
 const {readFileSync}=await import('node:fs');const {copyableDraft,AI_OUTPUT_NOTICE}=await import('../../client/src/lib/assistant-read.ts');
 assert.equal(copyableDraft('Hi Sam,\nFriday works.\n'),'Hi Sam,\nFriday works.\n\n'+AI_OUTPUT_NOTICE);
 assert.equal(copyableDraft(copyableDraft('Thanks.')),'Thanks.\n\n'+AI_OUTPUT_NOTICE);
 const source=readFileSync(new URL('../../client/src/components/business/AssistantReadPanel.tsx',import.meta.url),'utf8');
 assert.match(source,/navigator\.clipboard\.writeText\(copyableDraft\(text\)\)/);
 assert.match(source,/\{result\.text\}<\/p><AiNotice \/><CopyDraft text=\{result\.text\} \/>/);
 assert.equal((source.match(/navigator\.clipboard/g)||[]).length,1,'the only clipboard write goes through copyableDraft');
});


test('quote follow-up counts are rendered from verified count, not server prose', () => {
  for (const [count, text] of [[0, 'Your company has 0 quotes due for follow-up.'], [1, 'Your company has 1 quote due for follow-up.'], [2, 'Your company has 2 quotes due for follow-up.']]) {
    assert.deepEqual(parseAssistantRead({data:{kind:'answer',source:'estimates',count,text:'untrusted'}}), {kind:'answer',source:'estimates',text});
  }
});

test('operational counts display only verified numbers and distinguish overdue scheduled visits from completed unbilled jobs', () => {
  const cases = [
    ['unassigned_visits', 1, 'Your company has 1 unassigned scheduled visit.'],
    ['unassigned_visits', 0, 'Your company has 0 unassigned scheduled visits.'],
    ['past_scheduled_visits', 2, 'Your company has 2 visits still scheduled past the recorded end time.'],
    ['completed_unbilled_jobs', 1, 'Your company has 1 completed job without a service invoice after the 60-minute review grace.'],
    ['open_jobs_no_visit', 0, 'Your company has 0 scheduled or in-progress jobs without an active or not-yet-ended scheduled visit.'],
    ['open_jobs_no_visit', 1, 'Your company has 1 scheduled or in-progress job without an active or not-yet-ended scheduled visit.'],
    ['open_jobs_no_visit', 2, 'Your company has 2 scheduled or in-progress jobs without an active or not-yet-ended scheduled visit.'],
    ['sent_quotes_past_expiry', 0, 'Your company has 0 sent quotes past the recorded expiry.'],
    ['sent_quotes_past_expiry', 1, 'Your company has 1 sent quote past the recorded expiry.'],
    ['sent_quotes_past_expiry', 2, 'Your company has 2 sent quotes past the recorded expiry.'],
    ['expiring_sent_quotes', 0, 'Your company has 0 sent quotes due to expire in the next seven days.'],
    ['expiring_sent_quotes', 1, 'Your company has 1 sent quote due to expire in the next seven days.'],
    ['expiring_sent_quotes', 2, 'Your company has 2 sent quotes due to expire in the next seven days.'],
    ['draft_service_invoices', 0, 'Your company has 0 draft service invoices.'],
    ['draft_service_invoices', 1, 'Your company has 1 draft service invoice.'],
    ['draft_service_invoices', 2, 'Your company has 2 draft service invoices.'],
  ];
  for(const [source,count,text] of cases) {
    assert.deepEqual(parseAssistantRead({data:{kind:'answer',source,count,text:'untrusted'}}),{kind:'answer',source,text});
    assert.throws(()=>parseAssistantRead({data:{kind:'answer',source,count:-1,text:'x'}}),/unavailable/);
  }
});
