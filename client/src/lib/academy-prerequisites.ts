const ID=/^[A-Za-z0-9_-]{1,100}$/;
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
export type PrerequisiteStatus={courseId:string;publication:string;enrolment:"ACTIVE";prerequisiteUnlockedLessonIds:string[];lessonCount:number};
export function verifiedPrerequisiteStatus(body:unknown,courseId:string,publication:string,lessonIds:readonly string[]):PrerequisiteStatus|null{
  if(!record(body)||Object.keys(body).length!==1||!record(body.data))return null;
  const r=body.data;
  if(Object.keys(r).length!==5||r.courseId!==courseId||r.publication!==publication||!/^[a-f0-9]{64}$/.test(publication)||r.enrolment!=="ACTIVE"||
    !lessonIds.length||lessonIds.some(id=>typeof id!=="string"||!ID.test(id))||new Set(lessonIds).size!==lessonIds.length||
    r.lessonCount!==lessonIds.length||!Array.isArray(r.prerequisiteUnlockedLessonIds))return null;
  const known=new Set(lessonIds),unlocked=r.prerequisiteUnlockedLessonIds;
  if(unlocked.some((id:unknown)=>typeof id!=="string"||!known.has(id))||new Set(unlocked).size!==unlocked.length||unlocked.some((id:string,i:number)=>i>0&&unlocked[i-1]>id))return null;
  return {courseId,publication,enrolment:"ACTIVE",prerequisiteUnlockedLessonIds:[...unlocked],lessonCount:lessonIds.length};
}

// Presentation only: the canonical lesson route independently decides access.
export function firstPrerequisiteLesson(status: PrerequisiteStatus | null, lessonIds: readonly string[]): string | null {
  if (!status) return null;
  const allowed = new Set(status.prerequisiteUnlockedLessonIds);
  return lessonIds.find(id => allowed.has(id)) ?? null;
}
export function prerequisiteLessonLabel(status: PrerequisiteStatus | null, lessonId: string, lessonIds: readonly string[]): string | null {
  if (!status || !lessonIds.includes(lessonId)) return null;
  return status.prerequisiteUnlockedLessonIds.includes(lessonId) ? "Prerequisites unlocked" : "Prerequisites not yet unlocked";
}
