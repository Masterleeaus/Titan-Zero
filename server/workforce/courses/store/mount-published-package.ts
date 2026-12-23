/** Shared native Academy mount, used by the trusted application startup path.
 * The deployment pin is an integrity check, not a second publication approval.
 * No caller may derive learner context from tool arguments or browser claims.
 */
import type { TenantPool } from "../../../infrastructure/database/tenant-context.ts";
import { createCourseKnowledgeSearchPort, type CourseKnowledgeSearchPortOptions } from "./search-port.ts";
import { createPublishedRevisionReader, persistPublishedPackage } from "./pg-publication-store.ts";

export interface PublishedAcademyMountOptions {
  pool: TenantPool;
  repositoryRoot: string;
  manifestSha256: string;
  getLearnerContext: CourseKnowledgeSearchPortOptions["getLearnerContext"];
}

export async function mountPublishedAcademy(options: PublishedAcademyMountOptions) {
  if (typeof options.getLearnerContext !== "function") throw new Error("Verified Academy learner context is required");
  const receipt = await persistPublishedPackage(options.pool, options.repositoryRoot, options.manifestSha256);
  const store = createPublishedRevisionReader(options.pool, receipt.manifestSha256);
  const knowledgeSearch = createCourseKnowledgeSearchPort({
    store,
    getLearnerContext: options.getLearnerContext,
    // Published native package must never inherit internal draft access.
    env: {},
  });
  return { receipt, store, knowledgeSearch };
}
