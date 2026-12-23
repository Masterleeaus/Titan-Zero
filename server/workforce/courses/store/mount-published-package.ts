/** Shared native Academy mount, used by the trusted application startup path.
 * The deployment pin is an integrity check, not a second publication approval.
 * No caller may derive learner context from tool arguments or browser claims.
 */
import type { TenantPool } from "../../../infrastructure/database/tenant-context.ts";
import { createCourseKnowledgeSearchPort, type CourseKnowledgeSearchPortOptions } from "./search-port.ts";
import { createPublishedRevisionReader, persistPublishedPackage } from "./pg-publication-store.ts";
import { createPgLearnerContextProvider, type NativeLearnerContextOptions } from "./pg-learner-context.ts";

interface PublishedAcademyMountBase {
  pool: TenantPool;
  repositoryRoot: string;
  manifestSha256: string;
}

export type PublishedAcademyMountOptions = PublishedAcademyMountBase & (
  | { getLearnerContext: CourseKnowledgeSearchPortOptions["getLearnerContext"]; nativeLearnerContext?: never }
  | { nativeLearnerContext: Pick<NativeLearnerContextOptions, "tiers" | "verticalId">; getLearnerContext?: never }
);

export async function mountPublishedAcademy(options: PublishedAcademyMountOptions) {
  const getLearnerContext = options.nativeLearnerContext
    ? createPgLearnerContextProvider({
      ...options.nativeLearnerContext,
      pool: options.pool,
      manifestSha256: options.manifestSha256,
    })
    : options.getLearnerContext;
  if (typeof getLearnerContext !== "function") throw new Error("Verified Academy learner context is required");
  const receipt = await persistPublishedPackage(options.pool, options.repositoryRoot, options.manifestSha256);
  const store = createPublishedRevisionReader(options.pool, receipt.manifestSha256);
  const knowledgeSearch = createCourseKnowledgeSearchPort({
    store,
    getLearnerContext,
    // Published native package must never inherit internal draft access.
    env: {},
  });
  return { receipt, store, knowledgeSearch };
}
