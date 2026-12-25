import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, apiRequest, ensureValidToken } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { withAuthDeadline } from "@/lib/auth-transport";
import { checkedWorkspaceAuthorization, workspaceIdentity } from "@/lib/workspace-company-request";
import { type LearnerScope, verifiedAcademyScope } from "@/lib/academy-scope";
import { academyEnrollmentGuard } from "@/lib/academy-enrolment";
import { filterAcademyLessonTitles } from "@/lib/academy-lesson-filter";
import AcademyEnrolmentPanel from "@/components/academy/AcademyEnrolmentPanel";
import { verifiedPrerequisiteStatus, firstPrerequisiteLesson, prerequisiteLessonLabel, type PrerequisiteStatus } from "@/lib/academy-prerequisites";
import { AlertTriangle, ArrowLeft, BookOpen, CheckCircle2, Clock3, GraduationCap, Loader2 } from "lucide-react";

type Course = { courseId: string; title: string; sourceGroup: string; lessonCount: number; verticalIds: string[] };
type LessonSummary = { id: string; title: string; moduleTitle: string | null; estimatedMinutes: number | null; prerequisites: string[]; learningOutcomes: string[]; sourceReviewRequired?: true };
type CourseResponse = { data: { courses: Course[]; publication:string } };
type LessonListResponse = { data: { lessons: LessonSummary[]; courseId:string; publication:string } };
type LessonRecord = Record<string, unknown>;
type LessonResponse = { data: { courseId:string; lessonId:string; publication:string; lesson: LessonRecord; revisionId: string; contentHash: string; companyRecordReferenceKeys?: string[]; sourceReviewRequired?: true } };

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const objects = (value: unknown): Record<string, unknown>[] => Array.isArray(value)
  ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item))
  : [];

function companyRecordReferenceLabels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 56 ||
      value.some(key => typeof key !== "string" || !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(key) || key.startsWith("assessment.")) ||
      new Set(value).size !== value.length) return [];
  return value.map(key => key.split(".").map((part: string) => part.replaceAll("_", " ")).join(" · "));
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-3 border-t border-white/10 pt-5"><h4 className="text-sm font-semibold uppercase tracking-wide text-slate-300">{title}</h4>{children}</section>;
}
function BulletList({ value }: { value: unknown }) {
  const rows = strings(value);
  if (!rows.length) return null;
  return <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-slate-200">{rows.map((row, index) => <li key={index}>{row}</li>)}</ul>;
}

function currentNativeHeader(): string | null {
  if (!AuthStorage.getToken() || AuthStorage.isTeamMember() || AuthStorage.isSessionTimedOut()) return null;
  return AuthStorage.getAuthHeader();
}

async function scopedRead<T>(path: string, scope: LearnerScope): Promise<T> {
  const response = await apiRequest("GET", path, undefined, {
    expectedCompanyId: scope.companyId, expectedActorId: scope.actorId,
  });
  const result: T = await response.json();
  // A response sent before a company/user switch must not become visible after it.
  checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), scope.companyId, scope.actorId);
  return result;
}

function ScopedAcademy({ scope, currentHeader }: { scope: LearnerScope; currentHeader:()=>string|null }) {
  const enrollmentPhase = useSyncExternalStore(academyEnrollmentGuard.subscribe,()=>academyEnrollmentGuard.status(scope));
  const [courseId, setCourseId] = useState<string | null>(null);
  const [lessonId, setLessonId] = useState<string | null>(null);
  const [lessonFilter, setLessonFilter] = useState<{courseId:string;publication:string;query:string}|null>(null);
  const selectedLessonArticle = useRef<HTMLElement | null>(null);
  const prefix = ["academy", scope.companyId, scope.actorId];
  const readOptions = { staleTime: 0, gcTime: 0, refetchOnMount: "always" as const, refetchOnWindowFocus: "always" as const, refetchOnReconnect: "always" as const, retry: false };
  const courses = useQuery<CourseResponse>({
    ...readOptions, queryKey: [...prefix, "courses"],
    queryFn: async () => {
      const result = await scopedRead<CourseResponse>("/api/academy/courses", scope);
      if (!result?.data || typeof result.data.publication !== "string" || !/^[a-f0-9]{64}$/.test(result.data.publication) ||
          !Array.isArray(result.data.courses) || result.data.courses.some(item => !item || typeof item.courseId !== "string" ||
            !/^[a-z][a-z0-9_-]{0,63}$/.test(item.courseId) || typeof item.title !== "string" || typeof item.sourceGroup !== "string" ||
            !Number.isSafeInteger(item.lessonCount) || item.lessonCount < 1 || !Array.isArray(item.verticalIds) || item.verticalIds.some(id => typeof id !== "string")) ||
          new Set(result.data.courses.map(item => item.courseId)).size !== result.data.courses.length) throw Error("Current Academy catalogue unavailable");
      return result;
    },
  });
  const course = !courses.isError ? courses.data?.data.courses.find(item => item.courseId === courseId) ?? null : null;
  const publication=courses.isSuccess&&courses.isFetchedAfterMount&&!courses.isFetching&&!courses.isError&&/^[a-f0-9]{64}$/.test(courses.data.data.publication)?courses.data.data.publication:null;
  const lessons = useQuery<LessonListResponse>({
    ...readOptions, queryKey: [...prefix, "courses", courseId, "lessons", publication],
    queryFn: async () => {
      if(!course||!publication)throw Error("Current lesson list unavailable");
      const result=await scopedRead<LessonListResponse>(`/api/academy/courses/${encodeURIComponent(course.courseId)}/lessons`, scope);
      if(!result?.data||result.data.courseId!==course.courseId||result.data.publication!==publication||!Array.isArray(result.data.lessons)||result.data.lessons.length!==course.lessonCount||result.data.lessons.some(item=>!item||typeof item.id!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(item.id)||typeof item.title!=="string"||(item.moduleTitle!==null&&typeof item.moduleTitle!=="string"))||new Set(result.data.lessons.map(item=>item.id)).size!==result.data.lessons.length)throw Error("Current lesson list unavailable");
      return result;
    },
    enabled: !!course&&!!publication,
  });
  const freshLessons=!!course&&!!publication&&lessons.isSuccess&&lessons.isFetchedAfterMount&&!lessons.isFetching&&!lessons.isError&&lessons.data.data.courseId===course.courseId&&lessons.data.data.publication===publication&&lessons.data.data.lessons.length===course.lessonCount?lessons.data.data.lessons:null;
  const lessonIds=freshLessons?.map(item=>item.id)??null;
  const detail = useQuery<LessonResponse>({
    ...readOptions, queryKey: [...prefix, "courses", courseId, "lessons", lessonId, publication],
    queryFn: async () => {
      if(!course||!publication||!lessonId||!lessonIds?.includes(lessonId))throw Error("Current lesson access unavailable");
      const result=await scopedRead<LessonResponse>(`/api/academy/courses/${encodeURIComponent(course.courseId)}/lessons/${encodeURIComponent(lessonId)}`, scope);
      const data=result?.data;
      if(!data||data.courseId!==course.courseId||data.lessonId!==lessonId||data.publication!==publication||typeof data.revisionId!=="string"||!data.revisionId.trim()||typeof data.contentHash!=="string"||!/^[a-f0-9]{64}$/.test(data.contentHash)||!data.lesson||typeof data.lesson!=="object"||Array.isArray(data.lesson))throw Error("Current lesson access unavailable");
      return result;
    },
    enabled: !!course&&!!publication&&!!lessonId&&!!lessonIds?.includes(lessonId),
    refetchInterval: 30000,
  });
  const canFilter=!!(course&&publication&&freshLessons&&currentHeader());
  const lessonQuery=canFilter&&course&&publication&&lessonFilter?.courseId===course.courseId&&lessonFilter.publication===publication?lessonFilter.query:"";
  const visibleLessons=canFilter&&freshLessons?filterAcademyLessonTitles(freshLessons,lessonQuery):[];
  const prerequisiteProof=useRef<{header:string;courseId:string;publication:string}|null>(null);
  const prerequisites=useQuery<PrerequisiteStatus>({
    ...readOptions, queryKey: [...prefix, "courses", courseId, "prerequisites", publication], enabled:!!course&&!!publication&&!!lessonIds,
    queryFn:async({signal})=>{
      prerequisiteProof.current=null;
      const captured=currentHeader(),identity=workspaceIdentity(captured);
      if(!captured||!identity||identity.companyId!==scope.companyId||identity.actorId!==scope.actorId||!course||!publication||!lessonIds||signal.aborted)throw Error("Current prerequisite status unavailable");
      const body:unknown=await withAuthDeadline(async s=>{
        if(currentHeader()!==captured)throw Error("Academy workspace changed");
        const response=await fetch(`/api/academy/courses/${encodeURIComponent(course.courseId)}/prerequisites`,{method:"GET",headers:{Authorization:captured},credentials:"omit",cache:"no-store",redirect:"error",signal:s});
        if(!response.ok)throw new ApiError("Current prerequisite status unavailable",response.status);
        return response.json();
      },undefined,signal);
      if(currentHeader()!==captured||signal.aborted)throw Error("Academy workspace changed");
      const status=verifiedPrerequisiteStatus(body,course.courseId,publication,lessonIds);
      if(!status)throw Error("Current prerequisite status unavailable");
      prerequisiteProof.current={header:captured,courseId:course.courseId,publication};
      return status;
    }
  });
  const prerequisiteCurrent=prerequisiteProof.current;
  const prerequisiteStatus=course&&publication&&lessonIds&&currentHeader()&&prerequisiteCurrent?.header===currentHeader()&&prerequisiteCurrent.courseId===course.courseId&&prerequisiteCurrent.publication===publication&&prerequisites.isSuccess&&prerequisites.isFetchedAfterMount&&!prerequisites.isFetching&&!prerequisites.isError
    ?verifiedPrerequisiteStatus({data:prerequisites.data},course.courseId,publication,lessonIds):null;
  useEffect(() => {
    if (!publication || !courses.data) return;
    const currentCourses = courses.data.data.courses;
    if (!currentCourses.some(item => item.courseId === courseId)) {
      const next = currentCourses[0]?.courseId ?? null;
      if (next !== courseId) {
        setCourseId(next);
        setLessonId(null);
        setLessonFilter(null);
      }
    }
  }, [courseId, courses.data, publication]);
  useEffect(() => {
    // Do not choose from stale or unverified prerequisite data, and never override an explicit selection.
    if (!lessonId && !lessonQuery.trim() && prerequisiteStatus && lessonIds && prerequisiteProof.current === prerequisiteCurrent && prerequisiteCurrent?.header === currentHeader()) {
      const next = firstPrerequisiteLesson(prerequisiteStatus, lessonIds);
      if (next) setLessonId(selected => selected ?? next);
    }
  }, [lessonId, lessonQuery, prerequisiteStatus, lessonIds, prerequisiteCurrent, currentHeader]);

  // React Query can retain the last successful data after a 403 or while
  // revalidating. Never render that stale body as current authorised content.
  const stillScoped = (() => {
    try { checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), scope.companyId, scope.actorId); return true; }
    catch { return false; }
  })();
  const body = stillScoped && course && publication && lessonId && lessonIds?.includes(lessonId) && detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching && !detail.isError && detail.data.data.courseId===course.courseId && detail.data.data.lessonId===lessonId && detail.data.data.publication===publication
    ? detail.data.data.lesson : undefined;
  const detailCurrent = stillScoped && !!lessonId && !!lessonIds?.includes(lessonId);
  const detailLoading = detailCurrent && detail.isFetching;
  const sourceReviewRequired = !!body && (detail.data?.data.sourceReviewRequired === true ||
    (typeof body.publicationHold === "object" && body.publicationHold !== null && !Array.isArray(body.publicationHold) &&
      (body.publicationHold as { held?: unknown }).held === true));
  const companyReferences = body && !sourceReviewRequired ? companyRecordReferenceLabels(detail.data?.data.companyRecordReferenceKeys) : [];
  const instructions = objects(body?.instruction);
  const examples = objects(body?.workedExamples);
  const safety = objects(body?.safetyAndRegulatory);
  const errors = objects(body?.commonErrors);

  return (
    <main className="mx-auto max-w-7xl space-y-6 text-slate-100" data-testid="academy-page">
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-sm text-slate-400"><GraduationCap className="h-4 w-4" />Titan Zero Academy</div>
        <h1 className="text-3xl font-semibold tracking-tight">Learn, launch and expand</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-400">Explore the owner-approved cleaning and specialist service curriculum. Lesson records are published learning content; practical competency and work eligibility require separate human verification.</p>
      </header>

      {courses.isLoading ? <div className="flex items-center gap-2 text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />Loading published courses…</div> : null}
      {courses.isError ? <div role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100"><AlertTriangle className="mr-2 inline h-4 w-4" />Academy content is not available right now. <button type="button" className="underline" onClick={()=>void courses.refetch()}>Check again</button></div> : null}
      {!courses.isLoading && courses.data?.data.courses.length === 0 ? <p className="rounded-lg border border-white/10 p-5 text-slate-300">No published courses are mounted yet.</p> : null}

      <AcademyEnrolmentPanel scope={scope} course={courses.isSuccess&&courses.isFetchedAfterMount&&!courses.isFetching&&!courses.isError?course:null} currentHeader={currentHeader} onEnrolled={learnerId=>{if(learnerId===scope.actorId){if(lessonId&&lessonIds?.includes(lessonId))void detail.refetch();if(course&&publication&&lessonIds)void prerequisites.refetch();}}}/>
      {course && (
        <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="space-y-2 rounded-xl border border-white/10 bg-slate-950/50 p-3">
            <h2 className="px-2 pb-2 text-sm font-semibold text-slate-300">Courses</h2>
            {courses.data?.data.courses.map((item) => (
              <button key={item.courseId} disabled={enrollmentPhase==="pending"} onClick={() => { setCourseId(item.courseId); setLessonId(null); setLessonFilter(null); }}
                className={`w-full rounded-lg px-3 py-3 text-left text-sm ${courseId === item.courseId ? "bg-slate-800 text-white" : "text-slate-300 hover:bg-slate-900"}`}
                aria-current={courseId === item.courseId ? "page" : undefined}>
                <span className="block font-medium">{item.title}</span>
                <span className="mt-1 block text-xs text-slate-500">{item.lessonCount} published lessons</span>
              </button>
            ))}
          </aside>

          <section className="min-w-0 rounded-xl border border-white/10 bg-slate-950/50 p-4 md:p-6">
            <div className="mb-5 border-b border-white/10 pb-4">
              <p className="text-xs uppercase tracking-wide text-slate-500">{course.sourceGroup}</p>
              <h2 className="mt-1 text-2xl font-semibold">{course.title}</h2>
              {prerequisiteStatus?<div className="mt-2 text-sm text-slate-300"><p role="status">Active enrolment · {prerequisiteStatus.prerequisiteUnlockedLessonIds.length} of {prerequisiteStatus.lessonCount} lesson prerequisites unlocked.</p><p className="text-xs text-slate-400">Prerequisite progression only; actual access is checked separately. This does not mark lessons complete or verify practical competence.</p></div>:prerequisites.isFetching?<p role="status" className="mt-2 text-sm">Checking prerequisite status…</p>:prerequisites.isError?<p role="status" className="mt-2 text-sm">Current prerequisite status unavailable. Ask your manager about access. <button type="button" className="underline" onClick={()=>void prerequisites.refetch()}>Check again</button></p>:null}
            </div>
            <div className="grid gap-5 md:grid-cols-[250px_minmax(0,1fr)]">
              <div className="space-y-2">
              <label className="grid gap-1 text-sm text-slate-300">
                Filter lesson titles or modules
                <input type="search" aria-label="Filter lesson titles or modules" maxLength={120} value={lessonQuery} disabled={!canFilter} onChange={e=>{if(course&&publication&&canFilter)setLessonFilter({courseId:course.courseId,publication,query:e.target.value.slice(0,120)});}} className="w-full rounded border border-white/10 bg-slate-900 p-2" />
              </label>
              {canFilter&&freshLessons&&<div role="status" className="text-xs text-slate-400">Showing {visibleLessons.length} of {freshLessons.length} lessons.{lessonQuery&&<button type="button" className="ml-2 underline" onClick={()=>setLessonFilter(null)}>Clear filter</button>}</div>}
              {canFilter&&lessonId&&!visibleLessons.some(item=>item.id===lessonId)&&<p className="text-xs text-slate-400">Selected lesson is outside current results.</p>}
              {!canFilter&&(lessons.isFetching||courses.isFetching)?<span role="status" className="text-sm text-slate-500">Checking current lessons…</span>:!canFilter?<p role="status" className="text-sm text-slate-400">Current lesson list unavailable. <button type="button" className="underline" onClick={()=>{void courses.refetch();void lessons.refetch();}}>Check again</button></p>:null}
              {detailCurrent && <button type="button" aria-controls="academy-selected-lesson" className="rounded px-2 py-1 text-sm text-sky-300 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400" onClick={()=>{const article=selectedLessonArticle.current;if(currentHeader()&&article?.isConnected){article.focus({preventScroll:true});article.scrollIntoView({block:"start"});}}}>Go to selected lesson</button>}
              <nav aria-label="Course lessons" className="space-y-1 md:max-h-[70vh] md:overflow-y-auto">
                {canFilter&&visibleLessons.length===0&&<p className="text-sm text-slate-400">No lessons match the filter.</p>}
                {visibleLessons.map((item) => {
                  const label = prerequisiteLessonLabel(prerequisiteStatus, item.id, lessonIds ?? []);
                  return <button key={item.id} onClick={() => setLessonId(item.id)} aria-pressed={lessonId === item.id} aria-controls="academy-selected-lesson"
                    className={`w-full rounded-lg px-3 py-2 text-left text-sm ${lessonId === item.id ? "bg-sky-500/15 text-sky-100 ring-1 ring-sky-400/30" : "text-slate-300 hover:bg-slate-900"}`}>
                    <span className="block leading-5">{item.title}</span>
                    <span className="mt-1 flex items-center gap-1 text-xs text-slate-500"><BookOpen className="h-3 w-3" />{item.moduleTitle || item.id}</span>
                    {item.sourceReviewRequired === true && <span className="mt-1 block text-xs text-amber-200">Source review required</span>}
                    {label && <span className="mt-1 block text-xs text-slate-400">{label}</span>}
                  </button>;
                })}
              </nav>
              </div>

              <div className="min-w-0">
                <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="academy-lesson-load-status">{detailLoading ? "Loading selected lesson." : body ? sourceReviewRequired ? "Awareness record loaded. Source review required." : "Selected lesson loaded." : ""}</p>
                <article id="academy-selected-lesson" ref={selectedLessonArticle} tabIndex={-1} aria-label="Selected lesson content" aria-busy={detailLoading} className="min-w-0 space-y-5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 focus-visible:outline-offset-2">
                {!lessonId && <p role="status" className="text-sm text-slate-400">Choose a lesson to check its access.</p>}
                {detailLoading && <div className="flex items-center gap-2 text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />Loading lesson…</div>}
                {detailCurrent && detail.isError && <div role="alert" className="space-y-2 text-sm text-amber-200">
                  <p>{detail.error instanceof ApiError && detail.error.status === 403 ? "This lesson requires an active course enrolment and completed prerequisites. Ask your manager about access." : "This lesson could not be loaded."}</p>
                  <button className="underline" onClick={() => void detail.refetch()}>Check access again</button>
                </div>}
                {body && <>
                  <div>
                    <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">{sourceReviewRequired ? <AlertTriangle className="h-4 w-4 text-amber-400" /> : <CheckCircle2 className="h-4 w-4 text-emerald-400" />}{sourceReviewRequired ? "Published awareness record" : "Published lesson"}</div>
                    <h3 className="text-xl font-semibold">{String(body.title || lessonId)}</h3>
                    {typeof body.estimatedMinutes === "number" && <p className="mt-2 flex items-center gap-1 text-sm text-slate-400"><Clock3 className="h-4 w-4" />About {body.estimatedMinutes} minutes</p>}
                  </div>
                  {sourceReviewRequired ? <p role="status" className="rounded border border-amber-500/30 p-3 text-sm text-amber-100">Source review is unresolved for this lesson. Operational instructions are withheld pending exact review. This is not evidence of practical competence.</p> : <>
                  <Section title="Learning outcomes"><BulletList value={body.learningOutcomes} /></Section>
                  {companyReferences.length > 0 && <Section title="Company-specific records referenced"><p className="text-sm text-slate-400">Reference names only. Company-specific values are not provided or resolved here.</p><BulletList value={companyReferences}/></Section>}
                  {instructions.length > 0 && <Section title="Lesson"><div className="space-y-4">{instructions.map((item, index) => <div key={index}><h5 className="font-medium text-slate-100">{String(item.heading || `Section ${index + 1}`)}</h5><p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-300">{String(item.body || "")}</p></div>)}</div></Section>}
                  {Array.isArray(body.procedure) && <Section title="Procedure"><ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-slate-200">{strings(body.procedure).map((row, index) => <li key={index}>{row}</li>)}</ol></Section>}
                  {strings(body.equipmentAndPpe).length > 0 && <Section title="Equipment and personal protective equipment"><BulletList value={body.equipmentAndPpe} /></Section>}
                  {safety.length > 0 && <Section title="Safety and regulatory notes"><div className="space-y-3">{safety.map((item, index) => <div key={index} className={item.licenceNotice === true ? "rounded-lg border border-amber-500/40 bg-amber-500/10 p-3" : ""}>{item.licenceNotice === true && <p className="mb-1 text-sm font-semibold text-amber-200"><AlertTriangle className="mr-1 inline h-4 w-4" />Licence or regulatory restriction</p>}<p className="text-sm leading-6 text-slate-300">{String(item.point || "")}</p></div>)}</div></Section>}
                  {strings(body.qualityStandard).length > 0 && <Section title="Quality standard"><BulletList value={body.qualityStandard} /></Section>}
                  {strings(body.documentationEvidence).length > 0 && <Section title="Documentation and evidence"><BulletList value={body.documentationEvidence} /></Section>}
                  {examples.length > 0 && <Section title="Worked examples"><div className="space-y-4">{examples.map((item, index) => <div key={index} className="rounded-lg bg-slate-900 p-4 text-sm"><p className="font-medium">{String(item.situation || "")}</p>{typeof item.decisionPrompt === "string" && <p className="mt-2 text-slate-200">{item.decisionPrompt}</p>}<p className="mt-2 text-slate-300">{String(item.reasoning || "")}</p></div>)}</div></Section>}
                  {errors.length > 0 && <Section title="Common errors"><div className="space-y-3">{errors.map((item, index) => <div key={index} className="text-sm"><p className="font-medium">{String(item.error || "")}</p><p className="mt-1 text-slate-400">{String(item.prevention || "")}</p></div>)}</div></Section>}
                  <Section title="Summary"><BulletList value={body.summary} /></Section>
                  {Array.isArray(body.prerequisites) && <Section title="Prerequisites"><BulletList value={body.prerequisites} /></Section>}
                  {objects(body.officialReferences).length > 0 && <Section title="Official references"><div className="space-y-3">{objects(body.officialReferences).map((reference, index) => <div key={index} className="text-sm leading-6"><p className="font-medium">{String(reference.title || "Reference")}</p>{typeof reference.url === "string" && /^https?:\/\//i.test(reference.url) && <a href={reference.url} target="_blank" rel="noopener noreferrer" className="break-all text-sky-300 underline">{reference.url}</a>}{typeof reference.covers === "string" && <p className="text-slate-400">{reference.covers}</p>}{typeof reference.checked === "string" && <p className="text-xs text-slate-500">Source checked: {reference.checked}</p>}</div>)}</div></Section>}
                  <p className="border-t border-white/10 pt-4 text-xs text-slate-500">Training content does not certify practical competence or grant a licence. Verify site requirements and current rules before acting.</p>
                  </>}
                </>}
                </article>
              </div>
            </div>
          </section>
        </div>
      )}
      {course && lessons.isError && <button className="text-sm text-sky-300 underline" onClick={() => void lessons.refetch()}><ArrowLeft className="mr-1 inline h-3 w-3" />Retry lesson list</button>}
    </main>
  );
}

export default function AcademyPage() {
  const [epoch, setEpoch] = useState(0);
  const observed = useRef(currentNativeHeader());
  const confirmed = useRef<{ header: string; epoch: number } | null>(null);
  const identity = workspaceIdentity(currentNativeHeader());
  const auth = useQuery<LearnerScope>({
    queryKey: ["/api/auth/companies", "academy-scope", identity?.companyId??null, identity?.actorId??null, epoch],
    enabled: !!identity, staleTime: 0, gcTime: 0,
    refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always", retry: false,
    queryFn: async ({ signal }) => {
      confirmed.current = null;
      // Preserve native session refresh before pinning the discovery request.
      if (!currentNativeHeader() || !await ensureValidToken()) throw new Error("Academy workspace unavailable");
      const captured = currentNativeHeader();
      const original = workspaceIdentity(captured);
      if (!identity || !captured || captured !== observed.current || !original || original.companyId!==identity.companyId || original.actorId!==identity.actorId) throw new Error("Academy workspace unavailable");
      const body: unknown = await withAuthDeadline(async requestSignal => {
        const response = await fetch("/api/auth/companies", { method: "GET", headers: { Authorization: captured }, credentials: "omit", cache: "no-store", signal: requestSignal });
        if (!response.ok) throw new Error("Academy workspace unavailable");
        return response.json();
      }, undefined, signal);
      const scope = verifiedAcademyScope(body, captured, currentNativeHeader());
      if (!scope || observed.current !== captured || signal.aborted || scope.companyId!==identity.companyId || scope.actorId!==identity.actorId) throw new Error("Academy workspace changed");
      confirmed.current = { header: captured, epoch };
      return scope;
    },
  });
  useEffect(() => {
    const refresh = () => {
      const next = currentNativeHeader();
      if (next !== observed.current) {
        observed.current = next;
        confirmed.current = null;
        setEpoch(value => value + 1);
      }
    };
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 1000);
    return () => { window.removeEventListener("storage", refresh); window.removeEventListener("focus", refresh); window.clearInterval(interval); };
  }, []);
  const scope = auth.isSuccess && auth.isFetchedAfterMount && !auth.isFetching && !auth.isError &&
    confirmed.current?.header === currentNativeHeader() && confirmed.current?.epoch === epoch ? auth.data : null;
  if (!scope) return <main className="mx-auto max-w-7xl p-5 text-sm text-slate-300" data-testid="academy-scope-required" role="status">
    {auth.isFetching ? "Verifying your Academy workspace…" : "Select a valid company workspace to access published learning content."}
    {auth.isError && currentNativeHeader() && <button type="button" className="ml-2 underline" onClick={() => void auth.refetch()}>Try again</button>}
  </main>;
  return <ScopedAcademy key={scope.companyId + ":" + scope.actorId} scope={scope} currentHeader={()=>{const h=currentNativeHeader();return h&&confirmed.current?.header===h&&confirmed.current.epoch===epoch?h:null;}} />;
}
