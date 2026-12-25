import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {companyRecordReferenceKeys} from '../../server/workforce/courses/knowledge/business-field-references.ts';
import {APPROVED_FIELD_KEYS,stripAssessmentData} from '../../server/workforce/courses/knowledge/policy.ts';

test('authorized reference projection returns only canonical allowlisted nonassessment names',()=>{
 const lesson={businessFields:['{{business:equipment.assigned_items}}','{{business:safety.required_ppe}}','{{business:assessment.assessor_role}}','{{business:unknown.private_key}}','prefix {{business:equipment.assigned_items}}'],
  instruction:[{heading:'{{business:equipment.assigned_items}}',body:'{{business:safety.required_ppe}} and {{business:safety.required_ppe}}'}],
  procedure:['{{business:equipment.assigned_items}}'],equipmentAndPpe:['{{business:safety.required_ppe}}'],
  assessment:{answer:'{{business:pricing.hourly_rate}}'},hidden:{foo:'{{business:pricing.hourly_rate}}'}};
 const before=JSON.stringify(lesson),keys=companyRecordReferenceKeys(stripAssessmentData(lesson));
 assert.deepEqual(keys,['equipment.assigned_items','safety.required_ppe']);
 assert.ok(keys.every(key=>APPROVED_FIELD_KEYS.has(key)&&!key.startsWith('assessment.')));
 assert.equal(JSON.stringify(lesson),before);
});
test('malformed content and noncanonical placeholders do not create references',()=>{
 for(const value of [null,undefined,[],42,{}, {businessFields:{key:'{{business:equipment.assigned_items}}'}},{businessFields:['{{business:EQUIPMENT.assigned_items}}','{{business:assessment.assessor_role}}','{{business:unknown.key}}'],instruction:[null,{body:{nested:'{{business:equipment.assigned_items}}'}}],procedure:[{hidden:'{{business:safety.required_ppe}}'}]}])assert.deepEqual(companyRecordReferenceKeys(value),[]);
});
const page=readFileSync(new URL('../../client/src/pages/AcademyPage.tsx',import.meta.url),'utf8');
const route=readFileSync(new URL('../../server/routes/core/academy-content-routes.ts',import.meta.url),'utf8');
const a=page.indexOf('function companyRecordReferenceLabels'),b=page.indexOf('function Section',a);
assert.ok(a>=0&&b>a);
const labels=runInNewContext(stripTypeScriptTypes(page.slice(a,b))+'\ncompanyRecordReferenceLabels');
test('browser labels do not reveal values and malformed metadata is ignored',()=>{
 assert.deepEqual(Array.from(labels(['equipment.assigned_items','safety.required_ppe'])),['equipment · assigned items','safety · required ppe']);
 for(const bad of [null,{},['assessment.assessor_role'],['safety.required_ppe','safety.required_ppe'],['invalid'],[1],Array(57).fill('safety.required_ppe')])assert.equal(labels(bad).length,0);
 assert.match(page,/const companyReferences = body && !sourceReviewRequired \? companyRecordReferenceLabels/);
 assert.match(page,/Company-specific values are not provided or resolved here/);
 assert.match(route,/if \(hasExplicitSourceReviewHold\(revision\.body\)\) \{[\s\S]*?companyRecordReferenceKeys: \[\], sourceReviewRequired: true/);
 assert.match(route,/const lesson = stripAssessmentData\(revision.body\);\s*return res.json\(\{ data: \{ courseId, lessonId, publication: academy.manifestSha256, revisionId: revision.id, contentHash: revision.contentHash, lesson, companyRecordReferenceKeys: companyRecordReferenceKeys\(lesson\)/);
});
