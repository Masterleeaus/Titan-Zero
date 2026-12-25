import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { canRetrieve, stripAssessmentData, unlockedLessonIds } from "../../server/workforce/courses/knowledge/policy.ts";
import { companyRecordReferenceKeys } from "../../server/workforce/courses/knowledge/business-field-references.ts";
import { hasExplicitSourceReviewHold, heldLessonAwareness } from "../../server/workforce/courses/knowledge/source-review-hold.ts";
import { createCourseKnowledgeSearchPort } from "../../server/workforce/courses/store/search-port.ts";

const actualBytes=readFileSync(new URL("../../server/workforce/courses/curriculum-port/pass-07/courses/roof-soft-washing/roof-cleaning-soft-washing-L11.json",import.meta.url));
const actual=JSON.parse(actualBytes);
const manifest=JSON.parse(readFileSync(new URL("../../server/workforce/courses/curriculum-port/pass-01/CURRICULUM-PORT-MANIFEST.json",import.meta.url),"utf8"));
const held={id:"rev-held",lessonId:"held-lesson",status:"PUBLISHED",contentHash:"a".repeat(64),courses:[{courseId:"sample",verticalId:"cleaning"}],
  body:{title:"Awareness record",moduleTitle:"Synthetic",publicationHold:{held:true,reason:"synthetic privateholdreason"},instruction:[{heading:"Held",body:"synthetic operational heldsecretphrase"}],learningOutcomes:["held-only outcome"],prerequisites:["held-only prerequisite"],businessFields:["{{business:equipment.assigned_items}}"]}};
const normal={id:"rev-normal",lessonId:"normal-lesson",status:"PUBLISHED",contentHash:"b".repeat(64),courses:held.courses,
  body:{title:"Ordinary lesson",instruction:[{heading:"Normal",body:"synthetic normaluniquephrase"}],publicationHold:{held:false},businessFields:["{{business:equipment.assigned_items}}"]}};
const scope={companyId:"co-1",userId:"user-1"};
const context={companyId:scope.companyId,learnerId:scope.userId,verticalId:"cleaning",enrolments:[{companyId:scope.companyId,courseId:"sample",status:"ACTIVE"}],
  checkedLessonIds:[],bestScores:{},roleScope:{group:"clean",tiers:{base:[],groupLessons:{clean:[]},courseLessons:{sample:[held.lessonId,normal.lessonId]},courseGroup:{sample:"clean"},courseFields:{}}},openAssessments:[],clientPage:{kind:"lesson"}};
const revisions=[held,normal];
const reader={listPinnedToCourse:async()=>revisions};

test("explicit source hold preserves awareness identity without raw reason or actionable details",()=>{
  assert.equal(manifest.lessonInventory.length,759);
  const entry=manifest.lessonInventory.find(item=>item.lessonId===actual.id);
  assert.equal(entry.publicationApproved,true);
  assert.equal(actual.status,"PUBLISHED");
  assert.equal(actual.publicationApproval.approvalIssue,"#1321");
  assert.equal(createHash("sha256").update(actualBytes).digest("hex"),"24c8cd6a4c362bd930a42c2436815f93ebe19e44cb3ee2318ce4e9103ba53157");
  assert.equal(entry.targetSha256,"24c8cd6a4c362bd930a42c2436815f93ebe19e44cb3ee2318ce4e9103ba53157");
  assert.equal(actual.publicationHold.held,true);
  assert.equal(hasExplicitSourceReviewHold(actual),true);
  assert.deepEqual(heldLessonAwareness(held.body,held.lessonId),{id:held.lessonId,title:"Awareness record",moduleTitle:"Synthetic"});
  for(const value of [null,[],{}, {publicationHold:{held:false}},{publicationHold:{held:"true"}},{reviewStatus:"NOT REVIEWED"}])assert.equal(hasExplicitSourceReviewHold(value),false);
});
test("actual AI search excludes held content before matching, while ordinary scoped content works",async()=>{
  const port=createCourseKnowledgeSearchPort({store:reader,getLearnerContext:async()=>context,env:{}});
  const search=query=>port.searchChunks({companyId:scope.companyId,userId:scope.userId,query,limit:10});
  assert.deepEqual(await search("heldsecretphrase"),[]);
  assert.deepEqual(await search("privateholdreason"),[]);
  const hits=await search("normaluniquephrase");
  assert.ok(hits.length>0);assert.ok(hits.every(hit=>hit.knowledgeBaseId===normal.id));
});
test("actual registered native route retains catalogue count, gates held detail and withholds operational content",async()=>{
  const raw=readFileSync(new URL("../../server/routes/core/academy-content-routes.ts",import.meta.url),"utf8");
  const route=stripTypeScriptTypes(raw.replace(/^import .*;\r?$/gm,"").replace("export function registerAcademyContentRoutes","function registerAcademyContentRoutes"));
  let active=true;
  const academy={manifestSha256:"c".repeat(64),courses:[{courseId:"sample",lessonCount:2}],reader,learnerContext:async()=>active?context:null};
  const register=runInNewContext(route+"\nregisterAcademyContentRoutes",{
    canRetrieve,stripAssessmentData,unlockedLessonIds,companyRecordReferenceKeys,hasExplicitSourceReviewHold,heldLessonAwareness,
    getCompanyScope:()=>scope.companyId,CompanyScopeError:class extends Error{},getMountedAcademyContent:()=>academy,
  });
  const handlers=new Map();
  register({get:(path,...args)=>handlers.set(path,args.at(-1)),post:()=>{}},{authenticate:()=>{},activeUser:()=>{}});
  async function call(path,params){
    let status=200,body;
    const response={setHeader:()=>{},status(value){status=value;return this;},json(value){body=JSON.parse(JSON.stringify(value));return this;}};
    await handlers.get(path)({params,userId:scope.userId,user:{id:scope.userId}},response);
    return {status,body};
  }
  const catalogue=await call("/api/academy/courses",{});
  assert.equal(catalogue.body.data.publication,"c".repeat(64));
  // Simulate a deployment replacing the mounted publication between reads.
  academy.manifestSha256="d".repeat(64);
  const list=await call("/api/academy/courses/:courseId/lessons",{courseId:"sample"});
  assert.equal(list.status,200);assert.equal(list.body.data.lessons.length,2);assert.equal(list.body.data.publication,academy.manifestSha256);assert.notEqual(list.body.data.publication,catalogue.body.data.publication);
  const summary=list.body.data.lessons[0];
  assert.equal(summary.sourceReviewRequired,true);assert.deepEqual(summary.learningOutcomes,[]);assert.deepEqual(summary.prerequisites,[]);
  assert.equal(Object.hasOwn(list.body.data.lessons[1],"sourceReviewRequired"),false);
  const detailsPath="/api/academy/courses/:courseId/lessons/:lessonId";
  const result=await call(detailsPath,{courseId:"sample",lessonId:held.lessonId});
  assert.equal(result.status,200);assert.equal(result.body.data.sourceReviewRequired,true);assert.equal(result.body.data.publication,academy.manifestSha256);assert.equal(result.body.data.lessonId,held.lessonId);
  assert.deepEqual(result.body.data.lesson,{id:held.lessonId,title:"Awareness record",moduleTitle:"Synthetic"});
  assert.deepEqual(result.body.data.companyRecordReferenceKeys,[]);
  assert.doesNotMatch(JSON.stringify(result),/privateholdreason|heldsecretphrase|equipment\.assigned_items/);
  const allowed=await call(detailsPath,{courseId:"sample",lessonId:normal.lessonId});
  assert.equal(allowed.status,200);assert.equal(allowed.body.data.publication,academy.manifestSha256);assert.equal(allowed.body.data.lessonId,normal.lessonId);assert.match(JSON.stringify(allowed),/normaluniquephrase/);
  active=false;const denied=await call(detailsPath,{courseId:"sample",lessonId:held.lessonId});assert.equal(denied.status,403);
});
