/** Authenticated native learner content API for the published shared Academy catalogue. */
import type { Express, RequestHandler, Response } from "express";
import type { AuthRequest } from "../../middleware/auth.ts";
import { stripAssessmentData } from "../../workforce/courses/knowledge/policy.ts";
import { getMountedAcademyContent } from "../../workforce/courses/store/academy-content-service.ts";

const COURSE_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const LESSON_ID = /^[A-Za-z0-9_-]{1,100}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const safeError = (res: Response) => res.status(503).json({ error: "Academy content unavailable" });

export function registerAcademyContentRoutes(app: Express, deps: { authenticate: RequestHandler; activeUser: RequestHandler }): void {
  app.get("/api/academy/courses", deps.authenticate, deps.activeUser, (_req, res) => {
    const academy = getMountedAcademyContent();
    if (!academy) return safeError(res);
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ data: { publication: academy.manifestSha256, courses: academy.courses } });
  });

  app.get("/api/academy/courses/:courseId/lessons", deps.authenticate, deps.activeUser, async (req: AuthRequest, res) => {
    const courseId = req.params.courseId;
    const academy = getMountedAcademyContent();
    if (!academy) return safeError(res);
    const course = academy.courses.find((item) => item.courseId === courseId);
    if (!course || !COURSE_ID.test(courseId)) return res.status(404).json({ error: "Course not found" });
    let revisions;
    try { revisions = await academy.reader.listPinnedToCourse(courseId); } catch { return safeError(res); }
    const lessons = revisions.map((revision) => {
      const body = isRecord(revision.body) ? revision.body : {};
      return {
        id: revision.lessonId,
        title: typeof body.title === "string" ? body.title : revision.lessonId,
        moduleTitle: typeof body.moduleTitle === "string" ? body.moduleTitle : null,
        estimatedMinutes: Number.isSafeInteger(body.estimatedMinutes) ? body.estimatedMinutes : null,
        prerequisites: Array.isArray(body.prerequisites) ? body.prerequisites.filter((x): x is string => typeof x === "string") : [],
        learningOutcomes: Array.isArray(body.learningOutcomes) ? body.learningOutcomes.filter((x): x is string => typeof x === "string") : [],
      };
    });
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ data: { courseId, lessons } });
  });

  app.get("/api/academy/courses/:courseId/lessons/:lessonId", deps.authenticate, deps.activeUser, async (req: AuthRequest, res) => {
    const { courseId, lessonId } = req.params;
    const academy = getMountedAcademyContent();
    if (!academy) return safeError(res);
    if (!COURSE_ID.test(courseId) || !LESSON_ID.test(lessonId) || !academy.courses.some((item) => item.courseId === courseId)) {
      return res.status(404).json({ error: "Lesson not found" });
    }
    let revisions;
    try { revisions = await academy.reader.listPinnedToCourse(courseId); } catch { return safeError(res); }
    const revision = revisions.find((item) => item.lessonId === lessonId);
    if (!revision) return res.status(404).json({ error: "Lesson not found" });
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ data: { courseId, revisionId: revision.id, contentHash: revision.contentHash, lesson: stripAssessmentData(revision.body) } });
  });
}
