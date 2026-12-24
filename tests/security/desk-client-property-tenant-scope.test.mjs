import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../server/routes/core/client-routes.ts", import.meta.url), "utf8");
const receipt = fs.readFileSync(new URL("../../server/routes/core/customer-audit.ts", import.meta.url), "utf8");
const audit = fs.readFileSync(new URL("../../server/services/audit-log.ts", import.meta.url), "utf8");
const tenantContext = fs.readFileSync(new URL("../../server/infrastructure/database/tenant-context.ts", import.meta.url), "utf8");

test("customer and property endpoints require authentication and verified company scope", () => {
  assert.match(source, /authenticateToken/);
  assert.match(source, /getCompanyScope\(req\)/);
  assert.match(source, /CompanyScopeError/);
  assert.doesNotMatch(source, /req\.(body|query|params)\??\.companyId/);
});

test("every endpoint uses the pinned restricted tenant transaction, not the global Drizzle handle", () => {
  assert.match(source, /withTenant\(pool, companyId/);
  assert.match(tenantContext, /DEFAULT_APP_ROLE = "desk_app"/);
  assert.ok(tenantContext.includes('SET LOCAL ROLE "${role}"'));
  assert.match(tenantContext, /resolveAppRole\(options\)/);
  assert.match(tenantContext, /SELECT set_config\(\$1, \$2, true\)/);
  assert.doesNotMatch(source, /import \{ db \} from/);
  assert.equal((source.match(/withTenant\(pool, companyId/g) || []).length, 10);
});

test("customer and property writes emit auditable record events", () => {
  for (const action of ["client.create", "client.update", "client.delete", "property.create", "property.update", "property.delete"]) {
    assert.match(source, new RegExp(action.replace(".", "\\.")));
    assert.match(audit, new RegExp(`"${action}"`));
  }
  assert.match(receipt, /INSERT INTO public\.audit_logs/);
  assert.match(receipt, /company_id, user_id, action, resource_type, resource_id, metadata/);
  assert.equal((source.match(/return recordCustomerMutation\(client, req\.userId, companyId,/g) || []).length, 6);
  assert.doesNotMatch(source, /logAuditEvent|void recordCustomerMutation/);
});

test("all customer reads and writes bind the verified company in SQL", () => {
  assert.match(source, /WHERE company_id = \$1/);
  assert.match(source, /WHERE id = \$1 AND company_id = \$2/);
  assert.match(source, /WHERE id = \$1 AND client_id = \$2 AND company_id = \$3/);
  assert.match(source, /company_id = \$1/);
});

test("property creation verifies its parent customer inside the same tenant transaction", () => {
  const createProperty = source.slice(source.indexOf('app.post("/api/desk/clients/:clientId/properties"'));
  assert.ok(createProperty.indexOf("SELECT id FROM clients") < createProperty.indexOf("INSERT INTO properties"));
  assert.match(createProperty, /parent\.rows\[0\]\.id/);
});

test("expected foreign-key conflicts are distinct from operational failures", () => {
  assert.match(source, /isForeignKeyViolation/);
  assert.match(source, /code === "23503"/);
  assert.match(source, /Property is in use and cannot be deleted/);
  assert.match(source, /Client is in use and cannot be deleted/);
});

test("all ten routes check current membership and use a pinned tenant transaction", () => {
  const routes = [...source.matchAll(/app\.(get|post|patch|delete)\("([^"]+)", authenticateToken, (requireMember|requireManager), async/g)];
  assert.equal(routes.length, 10);
  for (const [index, route] of routes.entries()) {
    const [, method, path, guard] = route;
    const rebooking = method === "get" && path === "/api/desk/clients/:clientId/rebooking-opportunities";
    assert.equal(guard, method === "delete" || rebooking ? "requireManager" : "requireMember");
    const segment = source.slice(route.index, routes[index + 1]?.index ?? source.length);
    assert.equal((segment.match(/withTenant\(pool, companyId/g) || []).length, 1, path);
    if (!rebooking) {
      assert.match(segment, /await requireCustomerTransactionAccess\(client, companyId, req\.userId, (?:true|false)\);/);
      assert.match(segment, /if \(error instanceof CustomerTransactionAccessDenied\) return res\.status\(403\)/);
    } else {
      assert.match(segment, /business_actor_role\(\$1,\$2\)/);
      assert.ok(segment.indexOf('role !== "owner" && role !== "admin"') > segment.indexOf("business_actor_role"));
      assert.ok(segment.indexOf('role !== "owner" && role !== "admin"') < segment.indexOf("await readRebookingOpportunities"));
      assert.match(segment, /readRebookingOpportunities\(db, companyId, clientId,/);
    }
  }
});
