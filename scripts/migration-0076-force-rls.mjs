// 0076 is shipped and journalled. Preserve original SQL bytes. A non-superuser
// table owner cannot backfill under FORCE RLS with row_security=off, even though
// the owner can perform DDL. Scope the ownership exception to the existing
// migration transaction and lock; restore exactly the pre-existing FORCE state.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const ORIGINAL_SHA256 = "cc0f740e52ce33f500d448ff05a5631035886fe1877f8e2d5a8952ec8aaa2d35";

// Like the 0079 safe-runner compatibility template, these fixed SQL fragments
// belong to migration authority, not runtime or app-local schema mutation.
// Each fragment is byte-pinned as well as the original journal migration;
// a changed or missing fragment cannot be substituted into the transaction.
const BEFORE = { file: "0076_budget_force_before.sql", sha256: "eacffc9a3bff2455d35bf81cb5df91ed620c53ad4d9ab4427ed718a8dcb4a030" };
const AFTER = { file: "0076_budget_force_after.sql", sha256: "4682fbe5f610c7fc81168fc38ec8009e34e2d9c54d0b65abbec3f5f1a577aea4" };
function replacement(fragment) {
  const bytes = readFileSync(new URL(`../migrations/support/${fragment.file}`, import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== fragment.sha256) {
    throw new Error(`0076 migration support SQL does not match the owner-safe contract: ${fragment.file}`);
  }
  return bytes.toString("utf8");
}

export function ownerSafeBudgetPool0076(source) {
  if (createHash("sha256").update(source).digest("hex") !== ORIGINAL_SHA256) {
    throw new Error("0076 journal SQL does not match the owner-safe migration contract");
  }
  return source.replace("SET LOCAL row_security = off;", () => replacement(BEFORE))
    .replace(/COMMIT;\s*$/, () => replacement(AFTER));
}
