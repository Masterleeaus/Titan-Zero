import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, BookOpen, CheckCircle2, Clock3, GraduationCap, Loader2 } from "lucide-react";

type Course = { courseId: string; title: string; sourceGroup: string; lessonCount: number; verticalIds: string[] };
type LessonSummary = { id: string; title: string; moduleTitle: string | null; estimatedMinutes: number | null; prerequisites: string[]; learningOutcomes: string[] };
type CourseResponse = { data: { courses: Course[] } };
type LessonListResponse = { data: { lessons: LessonSummary[] } };
type LessonRecord = Record<string, unknown>;
type LessonResponse = { data: { lesson: LessonRecord; revisionId: string; contentHash: string } };

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const objects = (value: unknown): Record<string, unknown>[] => Array.isArray(value)
  ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item))
  : [];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-3 border-t border-white/10 pt-5"><h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">{title}</h2>{children}</section>;
}
function BulletList({ value }: { value: unknown }) {
  const rows = strings(value);
  if (!rows.length) return null;
  return <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-slate-200">{rows.map((row, index) => <li key={index}>{row}</li>)}</ul>;
}

export default function AcademyPage() {
  const [courseId, setCourseId] = useState<string | null>(null);
  const [lessonId, setLessonId] = useState<string | null>(null);
  const courses = useQuery<CourseResponse>({ queryKey: ["/api/academy/courses"] });
  const course = courses.data?.data.courses.find((item) => item.courseId === courseId) ?? null;
  const lessons = useQuery<LessonListResponse>({
    queryKey: ["/api/academy/courses", courseId, "lessons"],
    queryFn: async () => {
      const response = await fetch(`/api/academy/courses/${encodeURIComponent(courseId!)}/lessons`, { credentials: "include", headers: { Authorization: localStorage.getItem("authToken") ? `Bearer ${localStorage.getItem("authToken")}` : "" } });
      if (!response.ok) throw new Error("Lessons unavailable");
      return response.json();
    },
    enabled: !!courseId,
  });
  const detail = useQuery<LessonResponse>({
    queryKey: ["/api/academy/courses", courseId, "lessons", lessonId],
    queryFn: async () => {
      const response = await fetch(`/api/academy/courses/${encodeURIComponent(courseId!)}/lessons/${encodeURIComponent(lessonId!)}`, { credentials: "include", headers: { Authorization: localStorage.getItem("authToken") ? `Bearer ${localStorage.getItem("authToken")}` : "" } });
      if (!response.ok) throw new Error("Lesson unavailable");
      return response.json();
    },
    enabled: !!courseId && !!lessonId,
  });
  useEffect(() => {
    if (!courseId && courses.data?.data.courses.length) setCourseId(courses.data.data.courses[0].courseId);
  }, [courseId, courses.data]);
  useEffect(() => {
    if (!lessonId && lessons.data?.data.lessons.length) setLessonId(lessons.data.data.lessons[0].id);
  }, [lessonId, lessons.data]);

  const body = detail.data?.data.lesson;
  const instructions = objects(body?.instruction);
  const examples = objects(body?.workedExamples);
  const safety = objects(body?.safetyAndRegulatory);
  const errors = objects(body?.commonErrors);

  return (
    <main className="mx-auto max-w-7xl space-y-6 text-slate-100" data-testid="academy-page">
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-sm text-slate-400"><GraduationCap className="h-4 w-4" />Titan Zero Academy</div>
        <h1 className="text-3xl font-semibold tracking-tight">Learn, launch and expand</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-400">Explore the owner-approved cleaning and property-maintenance curriculum. Lesson completion is learning progress; practical competency and work eligibility require separate human verification.</p>
      </header>

      {courses.isLoading ? <div className="flex items-center gap-2 text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />Loading published courses…</div> : null}
      {courses.isError ? <div role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100"><AlertTriangle className="mr-2 inline h-4 w-4" />Academy content is not available right now. Try again shortly.</div> : null}
      {!courses.isLoading && courses.data?.data.courses.length === 0 ? <p className="rounded-lg border border-white/10 p-5 text-slate-300">No published courses are mounted yet.</p> : null}

      {course && (
        <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="space-y-2 rounded-xl border border-white/10 bg-slate-950/50 p-3">
            <h2 className="px-2 pb-2 text-sm font-semibold text-slate-300">Courses</h2>
            {courses.data?.data.courses.map((item) => (
              <button key={item.courseId} onClick={() => { setCourseId(item.courseId); setLessonId(null); }}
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
            </div>
            <div className="grid gap-5 md:grid-cols-[250px_minmax(0,1fr)]">
              <nav aria-label="Course lessons" className="space-y-1 md:max-h-[70vh] md:overflow-y-auto">
                {lessons.isLoading && <span className="text-sm text-slate-500">Loading lessons…</span>}
                {lessons.data?.data.lessons.map((item) => (
                  <button key={item.id} onClick={() => setLessonId(item.id)}
                    className={`w-full rounded-lg px-3 py-2 text-left text-sm ${lessonId === item.id ? "bg-sky-500/15 text-sky-100 ring-1 ring-sky-400/30" : "text-slate-300 hover:bg-slate-900"}`}>
                    <span className="block leading-5">{item.title}</span>
                    <span className="mt-1 flex items-center gap-1 text-xs text-slate-500"><BookOpen className="h-3 w-3" />{item.moduleTitle || item.id}</span>
                  </button>
                ))}
              </nav>

              <article className="min-w-0 space-y-5">
                {detail.isLoading && <div className="flex items-center gap-2 text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />Loading lesson…</div>}
                {detail.isError && <p role="alert" className="text-sm text-amber-200">This lesson could not be loaded.</p>}
                {body && <>
                  <div>
                    <div className="mb-2 flex items-center gap-2 text-xs text-slate-500"><CheckCircle2 className="h-4 w-4 text-emerald-400" />Published lesson</div>
                    <h3 className="text-xl font-semibold">{String(body.title || lessonId)}</h3>
                    {typeof body.estimatedMinutes === "number" && <p className="mt-2 flex items-center gap-1 text-sm text-slate-400"><Clock3 className="h-4 w-4" />About {body.estimatedMinutes} minutes</p>}
                  </div>
                  <Section title="Learning outcomes"><BulletList value={body.learningOutcomes} /></Section>
                  {instructions.length > 0 && <Section title="Lesson"><div className="space-y-4">{instructions.map((item, index) => <div key={index}><h4 className="font-medium text-slate-100">{String(item.heading || `Section ${index + 1}`)}</h4><p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-300">{String(item.body || "")}</p></div>)}</div></Section>}
                  {Array.isArray(body.procedure) && <Section title="Procedure"><ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-slate-200">{strings(body.procedure).map((row, index) => <li key={index}>{row}</li>)}</ol></Section>}
                  {safety.length > 0 && <Section title="Safety and regulatory notes"><div className="space-y-3">{safety.map((item, index) => <p key={index} className="text-sm leading-6 text-slate-300">{String(item.point || "")}</p>)}</div></Section>}
                  {examples.length > 0 && <Section title="Worked examples"><div className="space-y-4">{examples.map((item, index) => <div key={index} className="rounded-lg bg-slate-900 p-4 text-sm"><p className="font-medium">{String(item.situation || "")}</p><p className="mt-2 text-slate-300">{String(item.reasoning || "")}</p></div>)}</div></Section>}
                  {errors.length > 0 && <Section title="Common errors"><div className="space-y-3">{errors.map((item, index) => <div key={index} className="text-sm"><p className="font-medium">{String(item.error || "")}</p><p className="mt-1 text-slate-400">{String(item.prevention || "")}</p></div>)}</div></Section>}
                  <Section title="Summary"><BulletList value={body.summary} /></Section>
                  {Array.isArray(body.prerequisites) && <Section title="Prerequisites"><BulletList value={body.prerequisites} /></Section>}
                  <p className="border-t border-white/10 pt-4 text-xs text-slate-500">Training content does not certify practical competence or grant a licence. Verify site requirements and current rules before acting.</p>
                </>}
              </article>
            </div>
          </section>
        </div>
      )}
      {course && lessons.isError && <button className="text-sm text-sky-300 underline" onClick={() => void lessons.refetch()}><ArrowLeft className="mr-1 inline h-3 w-3" />Retry lesson list</button>}
    </main>
  );
}
