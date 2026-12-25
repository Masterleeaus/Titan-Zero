import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarizeLearnerPrerequisites } from '../../server/workforce/courses/store/learner-prerequisite-summary.ts';
import { verifiedPrerequisiteStatus, firstPrerequisiteLesson, prerequisiteLessonLabel } from '../../client/src/lib/academy-prerequisites.ts';

const companyId='11111111-1111-1111-1111-111111111111',other='22222222-2222-2222-2222-222222222222',userId='fixture-learner',publication='a'.repeat(64);
const scope={companyId,userId},course={courseId:'residential',title:'Synthetic',sourceGroup:'Cleaning & Hygiene',verticalIds:['cleaning'],lessonCount:3};
const tiers={base:['base'],groupLessons:{'Cleaning & Hygiene':['group']},courseLessons:{residential:['specialist']},courseGroup:{residential:'Cleaning & Hygiene'},courseFields:{}};
const context={companyId,learnerId:userId,verticalId:'cleaning',roleScope:{group:course.sourceGroup,tiers},enrolments:[{companyId,courseId:'residential',status:'ACTIVE'}],checkedLessonIds:['base','group'],bestScores:{},openAssessments:[],clientPage:{kind:'lesson'}};
test('canonical prerequisite tiers use current verified 80 thresholds, never grade or complete',()=>{
 for(const [scores,expected] of [[{},['base']],[{base:79},['base']],[{base:80},['base','group']],[{base:80,group:79},['base','group']],[{base:80,group:80},['base','group','specialist']]]){
   const data=summarizeLearnerPrerequisites(scope,course,{...context,bestScores:scores},publication);
   assert.deepEqual(data?.prerequisiteUnlockedLessonIds,expected);
   assert.deepEqual(Object.keys(data).sort(),['courseId','enrolment','lessonCount','prerequisiteUnlockedLessonIds','publication'].sort());
 }
 const noChecks=summarizeLearnerPrerequisites(scope,course,{...context,checkedLessonIds:[],bestScores:{base:100,group:100}},publication);
 assert.deepEqual(noChecks.prerequisiteUnlockedLessonIds,['base']);
});
test('missing, foreign, cancelled, wrong vertical/track/count and invalid publication are refused',()=>{
 for(const changed of [null,{...context,companyId:other},{...context,learnerId:'other-actor'},{...context,verticalId:'other'},{...context,enrolments:[]},{...context,enrolments:[{...context.enrolments[0],status:'CANCELLED'}]},{...context,roleScope:{...context.roleScope,group:'other'}}]){
   assert.equal(summarizeLearnerPrerequisites(scope,course,changed,publication),null);
 }
 for(const changed of [{...course,lessonCount:4},{...course,verticalIds:['cleaning','other']},{...course,courseId:'other'},{...course,sourceGroup:'other'}]) assert.equal(summarizeLearnerPrerequisites(scope,changed,context,publication),null);
 assert.equal(summarizeLearnerPrerequisites(scope,course,context,'bad'),null);
});
test('open assessment fields and score data never appear in prerequisite projection',()=>{
 const data=summarizeLearnerPrerequisites(scope,course,{...context,bestScores:{base:80,group:80},openAssessments:[{kind:'knowledge_check',status:'in_progress',learnerId:userId,companyId,revisionId:'synthetic-private-revision',lessonId:'group'}]},publication);
 assert.doesNotMatch(JSON.stringify(data),/synthetic-private-revision|bestScores|openAssessments|checkedLessonIds/);
 assert.equal(data.enrolment,'ACTIVE');
});
test('client validates exact publication, course, track count and sorted unique current lesson subset',()=>{
 const data={courseId:course.courseId,publication,enrolment:'ACTIVE',lessonCount:3,prerequisiteUnlockedLessonIds:['base','group']};
 const ids=['base','group','specialist'];
 assert.deepEqual(verifiedPrerequisiteStatus({data},course.courseId,publication,ids),data);
 for(const bad of [{data:{...data,publication:'b'.repeat(64)}},{data:{...data,courseId:'other'}},{data:{...data,enrolment:'COMPLETED'}},{data:{...data,lessonCount:2}},{data:{...data,prerequisiteUnlockedLessonIds:['group','base']}},{data:{...data,prerequisiteUnlockedLessonIds:['base','base']}},{data:{...data,prerequisiteUnlockedLessonIds:['foreign']}},{data:{...data,score:80}},{data,extra:true}]){
   assert.equal(verifiedPrerequisiteStatus(bad,course.courseId,publication,ids),null);
 }
 assert.equal(verifiedPrerequisiteStatus({data},course.courseId,publication,['base','base','group']),null);
});
test('route is authenticated native self and read-only; selected course status never grants access',()=>{
 const route=readFileSync(new URL('../../server/routes/core/academy-content-routes.ts',import.meta.url),'utf8');
 const start=route.indexOf('app.get("/api/academy/courses/:courseId/prerequisites"'),end=route.indexOf('app.get("/api/academy/courses/:courseId/lessons/:lessonId"',start);
 assert.ok(start>=0&&end>start);
 const section=route.slice(start,end);
 assert.match(section,/Cache-Control","private, no-store"/);
 assert.match(section,/deps.authenticate,deps.activeUser/);
 assert.match(section,/const scope=learnerScope\(req\)/);
 assert.match(section,/academy.learnerContext\(scope,courseId\)/);
 assert.match(section,/Object.keys\(req.query\).length/);
 assert.doesNotMatch(section,/assignCourse|score|UPDATE|INSERT/);
 const page=readFileSync(new URL('../../client/src/pages/AcademyPage.tsx',import.meta.url),'utf8');
 assert.match(page,/Prerequisite progression only; actual access is checked separately/);
 assert.match(page,/prerequisiteCurrent\?\.header===currentHeader\(\)/);
 assert.match(page,/currentHeader\(\)!==captured\|\|signal.aborted/);
 assert.match(page,/const body = stillScoped && course/);
});


test('lesson badges and default are presentation only and come from verified current prerequisites',()=>{
 const ids=['specialist','group','base'];
 const status={courseId:course.courseId,publication,enrolment:'ACTIVE',lessonCount:3,prerequisiteUnlockedLessonIds:['base']};
 assert.equal(firstPrerequisiteLesson(null,ids),null);
 assert.equal(firstPrerequisiteLesson({...status,prerequisiteUnlockedLessonIds:[]},ids),null);
 assert.equal(firstPrerequisiteLesson(status,ids),'base');
 assert.equal(firstPrerequisiteLesson({...status,prerequisiteUnlockedLessonIds:['base','group']},ids),'group');
 assert.equal(prerequisiteLessonLabel(status,'base',ids),'Prerequisites unlocked');
 assert.equal(prerequisiteLessonLabel(status,'group',ids),'Prerequisites not yet unlocked');
 assert.equal(prerequisiteLessonLabel(status,'specialist',ids),'Prerequisites not yet unlocked');
 assert.equal(prerequisiteLessonLabel(status,'foreign',ids),null);
 assert.equal(prerequisiteLessonLabel(null,'base',ids),null);
 assert.deepEqual(ids,['specialist','group','base']);
 assert.deepEqual(status.prerequisiteUnlockedLessonIds,['base']);
});
