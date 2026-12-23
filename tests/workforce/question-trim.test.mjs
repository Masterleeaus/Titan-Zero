// #710 question trimming (owner decision, Jason, 18 December 2026): questions are made as small as they can be
// before they reach the AI model, and context the request can do without is sent only while it fits its cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactJson, compactText, compactValue, validOptionalContext, MAX_OPTIONAL_CONTEXT } from '../../server/workforce/runtime/question-trim.ts';
import { createOpenAIModelProvider } from '../../server/workforce/runtime/model-provider.ts';
import { generalReplyInput, GENERAL_REPLY_SYSTEM } from '../../server/routes/core/assistant-read-routes.ts';

const A = '00000000-0000-4000-8000-000000000001';
const CALL = 'aaaaaaaa-0000-4000-8000-000000000001';
const env = { WORKFORCE_MODEL_ENABLED: 'true', WORKFORCE_OPENAI_API_KEY: 'test-key', WORKFORCE_OPENAI_MODEL: 'test-model', WORKFORCE_MODEL_TIMEOUT_MS: '100' };
const base = { companyId: A, runId: 'run-1', callId: CALL, system: 'sys', prompt: 'question', maxOutputTokens: 20 };
const reply = () => Response.json({ usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }, choices: [{ finish_reason: 'stop', message: { content: 'answer' } }] });

function setup({ policy, redact } = {}) {
  const events = [];
  const deps = {
    redact: async (_co, text) => { events.push(['redact', text]); return redact ? redact(text) : text.replaceAll('secret', '[redacted]'); },
    budget: { async reserve(r) { events.push(['reserve', r]); return { async settle() {} }; } },
    fetch: async (_url, opts) => { events.push(['fetch', JSON.parse(opts.body)]); return reply(); },
    sleep: async () => {},
    circuit: null,
    ...(policy ? { resolveTokenPolicy: async () => policy } : {}),
  };
  return { events, provider: createOpenAIModelProvider(env, deps) };
}
const sent = events => events.find(e => e[0] === 'fetch')?.[1].messages[1].content;

test('compactText removes only extra whitespace', () => {
  assert.equal(compactText('  Hi   there\t\tBob  \r\n\r\n\r\n\r\nSee  you \n'), 'Hi there Bob\n\nSee you');
  assert.equal(compactText(' \n\t '), '');
  assert.equal(compactText('keep, every. word!'), 'keep, every. word!');
});

test('compactValue drops empty fields at any depth and keeps zero and false', () => {
  assert.deepEqual(compactValue({ a: null, b: '', c: '  x  y ', d: [], e: {}, f: 0, g: false, h: { i: undefined, j: [null, ' ', 'k'] } }),
    { c: 'x y', f: 0, g: false, h: { j: ['k'] } });
  assert.equal(compactValue({ a: null }), undefined);
  assert.equal(compactValue(new Date(0)), undefined);
  assert.equal(compactValue(Number.NaN), undefined);
  assert.equal(compactJson({ customers: 3, totalJobs: 0, overdueInvoices: null }), '{"customers":3,"totalJobs":0}');
  assert.equal(compactJson({}), '');
});

test('optional context must be a short list of non-blank text', () => {
  assert.equal(validOptionalContext(['a', 'b']), true);
  assert.equal(validOptionalContext([]), true);
  for (const bad of ['a', [''], ['  '], [1], Array(MAX_OPTIONAL_CONTEXT + 1).fill('x'), ['x'.repeat(4001)]]) assert.equal(validOptionalContext(bad), false);
});

test('optional context is redacted and sent whole, in order, while it fits; the rest is left out', async () => {
  // 257 tokens of room: 256 framing plus the bytes of system and prompt leave little space.
  const policy = { maxInputTokens: 300, maxOutputTokens: 20, maxTotalTokens: 800, revision: 'r1' };
  const s = setup({ policy });
  const first = 'newest secret turn';           // 18 bytes after redaction grows to 22
  const second = 'x'.repeat(100);               // too big once the first is in
  const third = 'small';                        // still fits after the second is skipped
  const result = await s.provider.complete({ ...base, optionalContext: [first, second, third] });
  assert.equal(result.ok, true);
  assert.equal(sent(s.events), 'question\n\nnewest [redacted] turn\n\nsmall');
  // Every fragment was redacted before any size decision, and the reservation matches what was sent.
  assert.deepEqual(s.events.filter(e => e[0] === 'redact').map(e => e[1]), ['sys', 'question', first, second, third]);
  const reserved = s.events.find(e => e[0] === 'reserve')[1];
  assert.equal(reserved.maxInputTokens, new TextEncoder().encode('sys' + sent(s.events)).length + 256);
  assert.ok(reserved.maxInputTokens <= policy.maxInputTokens);
});

test('without a token policy the byte limit still bounds optional context', async () => {
  const s = setup();
  const big = 'y'.repeat(3990);
  const result = await s.provider.complete({ ...base, optionalContext: [big, big, big, big] });
  assert.equal(result.ok, true);
  const bytes = new TextEncoder().encode('sys' + sent(s.events)).length;
  assert.ok(bytes <= 12000);
  assert.equal(sent(s.events).split('\n\n').length, 1 + 3);
});

test('the question itself is never cut: too big is refused with no reservation or call', async () => {
  const policy = { maxInputTokens: 300, maxOutputTokens: 20, maxTotalTokens: 800, revision: 'r1' };
  const s = setup({ policy });
  assert.deepEqual(await s.provider.complete({ ...base, prompt: 'z'.repeat(200), optionalContext: ['a'] }), { ok: false, reason: 'invalid_input' });
  assert.equal(s.events.some(e => e[0] === 'reserve' || e[0] === 'fetch'), false);
});

test('bad optional context is refused before redaction, and a redaction failure on it stops the call', async () => {
  let s = setup();
  assert.deepEqual(await s.provider.complete({ ...base, optionalContext: ['ok', ''] }), { ok: false, reason: 'invalid_input' });
  assert.deepEqual(s.events, []);
  s = setup({ redact: text => { if (text === 'boom') throw Error('private'); return text; } });
  assert.deepEqual(await s.provider.complete({ ...base, optionalContext: ['boom'] }), { ok: false, reason: 'redaction_failed' });
  assert.equal(s.events.some(e => e[0] === 'reserve'), false);
});

test('a request without optional context is sent exactly as before', async () => {
  const s = setup();
  assert.equal((await s.provider.complete(base)).ok, true);
  assert.equal(sent(s.events), 'question');
});

test('Assistant follow-ups send the question in full and earlier turns newest first, compacted', () => {
  const history = [{ question: 'oldest  q', answer: 'oldest a' }, { question: 'middle q', answer: ' middle   a ' }, { question: 'newest q', answer: 'newest a' }];
  const input = generalReplyInput('  what   about this? ', history);
  assert.equal(input.system, GENERAL_REPLY_SYSTEM);
  assert.equal(input.prompt, '{"question":"what about this?"}');
  assert.deepEqual(input.optionalContext, [
    '{"earlierTurn":1,"question":"newest q","answer":"newest a"}',
    '{"earlierTurn":2,"question":"middle q","answer":"middle a"}',
    '{"earlierTurn":3,"question":"oldest q","answer":"oldest a"}',
  ]);
  assert.deepEqual(generalReplyInput(' hello  there ', []), { system: GENERAL_REPLY_SYSTEM, prompt: 'hello there', maxOutputTokens: 300 });
});

test('Front Desk drafts send the question with extra whitespace removed', async () => {
  const { setActiveWorkforceRuntime } = await import('../../server/workforce/runtime/compose.ts');
  const { dispatchPaidFrontDesk } = await import('../../server/infrastructure/front-desk/paid-dispatch.ts');
  const prompts = [];
  setActiveWorkforceRuntime({
    async draftForSite(_co, _identity, _authorize, input) {
      prompts.push(input.prompt);
      return { ok: true, run: { id: 'r1', status: 'completed' }, detail: { draft: 'Reply', usage: { inputTokens: 5, outputTokens: 2 } } };
    },
  });
  try {
    const principal = { kind: 'front_desk_site', companyId: A, connectionId: 'c1', siteId: 's1',pairingRevision:'1767225600.000000' };
    const result = await dispatchPaidFrontDesk({ principal, command: { kind: 'assistant.draft', requestId: 'q1', text: 'Write   a reply\n\n\n\nabout  Tuesday' }, authorize: async () => true });
    assert.equal(result.kind, 'draft');
    assert.deepEqual(prompts, ['Write a reply\n\nabout Tuesday']);
  } finally { setActiveWorkforceRuntime(null); }
});
