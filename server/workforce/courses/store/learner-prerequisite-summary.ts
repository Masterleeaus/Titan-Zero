import { unlockedLessonIds } from "../knowledge/policy.ts";
import type { LearnerContext } from "../knowledge/types.ts";
import type { AcademyCourseSummary } from "./academy-content-service.ts";

const ID=/^[A-Za-z0-9_-]{1,100}$/;
// Prerequisite progression is not lesson authorization, completion or a credential.
// Return no assessment state, scores, check IDs, answers or revision payloads.
export function summarizeLearnerPrerequisites(scope:{companyId:string;userId:string},course:AcademyCourseSummary,context:LearnerContext|null,publication:string){
  if(!context||context.companyId!==scope.companyId||context.learnerId!==scope.userId||course.verticalIds.length!==1||
    course.verticalIds[0]!==context.verticalId||context.roleScope.group!==course.sourceGroup||
    !context.enrolments.some(x=>x.companyId===scope.companyId&&x.courseId===course.courseId&&x.status==="ACTIVE")||
    !/^[a-f0-9]{64}$/.test(publication))return null;
  const tiers=context.roleScope.tiers;
  if(!Object.hasOwn(tiers.courseGroup,course.courseId)||tiers.courseGroup[course.courseId]!==course.sourceGroup||
    !Object.hasOwn(tiers.groupLessons,course.sourceGroup)||!Object.hasOwn(tiers.courseLessons,course.courseId))return null;
  const ids=[...tiers.base,...tiers.groupLessons[course.sourceGroup],...tiers.courseLessons[course.courseId]];
  const courseIds=new Set(ids);
  if(courseIds.size!==ids.length||courseIds.size!==course.lessonCount||!ids.length||ids.some(id=>!ID.test(id)))return null;
  const prerequisiteUnlockedLessonIds=unlockedLessonIds(context,context.roleScope).filter(id=>courseIds.has(id)).sort();
  return {courseId:course.courseId,publication,enrolment:"ACTIVE" as const,prerequisiteUnlockedLessonIds,lessonCount:course.lessonCount};
}
