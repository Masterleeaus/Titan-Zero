/** Authenticated native learner content API for the published shared Academy catalogue. */
import type { Express, RequestHandler, Response } from "express";
import type { AuthRequest } from "../../middleware/auth.ts";
import { canRetrieve, stripAssessmentData, unlockedLessonIds } from "../../workforce/courses/knowledge/policy.ts";
import { companyRecordReferenceKeys } from "../../workforce/courses/knowledge/business-field-references.ts";
import { hasExplicitSourceReviewHold, heldLessonAwareness } from "../../workforce/courses/knowledge/source-review-hold.ts";
import { getCompanyScope, CompanyScopeError } from "../../middleware/company-scope.ts";
import { getMountedAcademyContent } from "../../workforce/courses/store/academy-content-service.ts";
import { summarizeLearnerPrerequisites } from "../../workforce/courses/store/learner-prerequisite-summary.ts";

const COURSE_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const LESSON_ID = /^[A-Za-z0-9_-]{1,100}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const safeError = (res: Response) => res.status(503).json({ error: "Academy content unavailable" });
const denied = (res: Response) => res.status(403).json({ error: "Active course enrolment and prerequisite completion required" });
function learnerScope(req: AuthRequest) {
  if (typeof req.userId !== "string" || !req.userId || req.user?.id !== req.userId) return null;
  try { return { companyId: getCompanyScope(req), userId: req.userId }; }
  catch (error) { if (error instanceof CompanyScopeError) return null; throw error; }
}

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
      const sourceReviewRequired = hasExplicitSourceReviewHold(body);
      return {
        id: revision.lessonId,
        title: typeof body.title === "string" ? body.title : revision.lessonId,
        moduleTitle: typeof body.moduleTitle === "string" ? body.moduleTitle : null,
        estimatedMinutes: Number.isSafeInteger(body.estimatedMinutes) ? body.estimatedMinutes : null,
        prerequisites: !sourceReviewRequired && Array.isArray(body.prerequisites) ? body.prerequisites.filter((x): x is string => typeof x === "string") : [],
        learningOutcomes: !sourceReviewRequired && Array.isArray(body.learningOutcomes) ? body.learningOutcomes.filter((x): x is string => typeof x === "string") : [],
        ...(sourceReviewRequired ? { sourceReviewRequired: true } : {}),
      };
    });
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ data: { courseId, publication: academy.manifestSha256, lessons } });
  });

  // An authenticated owner/admin may assign an active company member.
  // The database function independently checks both current memberships.
  app.post("/api/academy/courses/:courseId/enrolments", deps.authenticate, deps.activeUser, async (req: AuthRequest, res) => {
    const academy = getMountedAcademyContent();
    if (!academy) return safeError(res);
    const scope = learnerScope(req);
    if (!scope) return denied(res);
    const courseId = req.params.courseId;
    const learnerId = req.body?.learnerId;
    if (!COURSE_ID.test(courseId) || !academy.courses.some(course => course.courseId === courseId)
      || typeof learnerId !== "string" || !learnerId.trim() || learnerId.length > 255) {
      return res.status(400).json({ error: "Invalid course assignment" });
    }
    try {
      const assigned = await academy.assignCourse({ companyId: scope.companyId, actorId: scope.userId, learnerId, courseId });
      if (!assigned) return res.status(409).json({ error: "Course enrolment could not be activated" });
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({ data: { courseId, learnerId, status: "ACTIVE" } });
    } catch (error) {
      if ((error as { code?: string })?.code === "42501") return denied(res);
      return safeError(res);
    }
  });

  app.get("/api/academy/courses/:courseId/prerequisites",(_req,res,next)=>{res.setHeader("Cache-Control","private, no-store");next();},deps.authenticate,deps.activeUser,async(req:AuthRequest,res)=>{
    if(Object.keys(req.query).length||(req.body!==undefined&&(!isRecord(req.body)||Object.keys(req.body).length)))return res.status(400).json({error:"Invalid prerequisite status request"});
    const academy=getMountedAcademyContent();if(!academy)return safeError(res);
    const courseId=req.params.courseId,course=academy.courses.find(item=>item.courseId===courseId);
    if(!COURSE_ID.test(courseId)||!course)return res.status(404).json({error:"Course not found"});
    const scope=learnerScope(req);if(!scope)return denied(res);
    try{
      const context=await academy.learnerContext(scope,courseId);
      const status=summarizeLearnerPrerequisites(scope,course,context,academy.manifestSha256);
      if(!status)return denied(res);
      return res.json({data:status});
    }catch{return safeError(res);}
  });

  app.get("/api/academy/courses/:courseId/lessons/:lessonId", deps.authenticate, deps.activeUser, async (req: AuthRequest, res) => {
    const { courseId, lessonId } = req.params;
    const academy = getMountedAcademyContent();
    if (!academy) return safeError(res);
    if (!COURSE_ID.test(courseId) || !LESSON_ID.test(lessonId) || !academy.courses.some((item) => item.courseId === courseId)) {
      return res.status(404).json({ error: "Lesson not found" });
    }
    const scope = learnerScope(req);
    if (!scope) return denied(res);
    let revision;
    try {
      const context = await academy.learnerContext(scope, courseId);
      if (!context || !context.enrolments.some(e => e.courseId === courseId && e.status === "ACTIVE")) return denied(res);
      const revisions = await academy.reader.listPinnedToCourse(courseId, { verticalId: context.verticalId });
      revision = revisions.find(item => item.lessonId === lessonId);
      if (!revision) return res.status(404).json({ error: "Lesson not found" });
      if (!canRetrieve(context, revision).allowed || !unlockedLessonIds(context, context.roleScope).includes(revision.lessonId)) return denied(res);
    } catch { return safeError(res); }
    res.setHeader("Cache-Control", "private, no-store");
    if (hasExplicitSourceReviewHold(revision.body)) {
      return res.json({ data: { courseId, lessonId, publication: academy.manifestSha256, revisionId: revision.id, contentHash: revision.contentHash,
        lesson: heldLessonAwareness(revision.body, revision.lessonId), companyRecordReferenceKeys: [], sourceReviewRequired: true } });
    }
    const lesson = stripAssessmentData(revision.body);
    return res.json({ data: { courseId, lessonId, publication: academy.manifestSha256, revisionId: revision.id, contentHash: revision.contentHash, lesson, companyRecordReferenceKeys: companyRecordReferenceKeys(lesson) } });
  });
}
