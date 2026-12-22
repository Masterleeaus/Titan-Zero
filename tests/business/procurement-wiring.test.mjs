import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
test('native procurement routes are mounted behind explicit disabled-by-default feature flag',()=>{
 const route=read('server/routes/core/procurement-routes.ts');
 assert.match(read('server/routes.ts'),/registerProcurementRoutes\(app\)/);
 assert.match(route,/process\.env\.PROCUREMENT_ENABLED!=="true"/);
 assert.match(route,/authenticateToken as RequestHandler,handler as RequestHandler/);
 assert.match(route,/businessHandler\(\{transact,parse,run/);
 assert.match(route,/withTenant\(pool,companyId,work\)/);
 assert.equal((route.match(/ mount\("(?:get|post|patch)"/g)||[]).length,12);
 assert.doesNotMatch(route,/payment|sendEmail|providerCall/);
});
test('client navigation and all four panels are mounted with native scope guards',()=>{
 const app=read('client/src/App.tsx'),page=read('client/src/pages/BusinessProcurementPage.tsx'),nav=read('client/src/lib/workspace-navigation.ts'),api=read('client/src/lib/procurement-api.ts');
 assert.match(app,/VITE_PROCUREMENT_ENABLED === "true" && <Route path="\/app\/procurement"/);
 assert.match(nav,/procurementEnabled = false/);
 assert.match(nav,/id: "procurement"[^}]+access: "manager"/);
 assert.match(page,/!workspace\.manager\|\|!workspace\.companyId\|\|!workspace\.actorId/);
 for(const name of ['StockPanel','JobMaterialsPanel','PurchaseOrdersPanel','SupplierBillsPanel'])assert.match(page,new RegExp(name));
 assert.match(api,/expectedCompanyId:scope\.companyId,expectedActorId:scope\.actorId/);
 assert.match(api,/verifiedReceipt/);
});
test('candidate migration preserves existing canonical tables and does not grant payment authority',()=>{
 const migration=read('migrations/candidates/DRAFT_procurement_authority.sql');
 assert.match(migration,/AS RESTRICTIVE TO desk_app/);
 assert.match(migration,/business_actor_role\(p_company,p_actor\)/);
 assert.match(migration,/REVOKE ALL ON FUNCTION public\.business_append_procurement_audit/);
 assert.deepEqual([...migration.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map(match=>match[1]),['job_material_create_receipts']);
 assert.match(migration,/GRANT SELECT ON public\.job_material_create_receipts TO desk_app/);
 assert.match(migration,/REVOKE ALL ON public[.]%I FROM PUBLIC,desk_app/);
 assert.match(migration,/has_any_column_privilege/);
 assert.doesNotMatch(migration,/GRANT .*INSERT.* TO desk_app|GRANT .*UPDATE.* TO desk_app|CREATE TRIGGER/);
 assert.equal((migration.match(/PERFORM public[.]business_procurement_require_actor/g)||[]).length,7);
 assert.doesNotMatch(migration,/GRANT DELETE|payment\.record|supplier_bill\.pay/);
});
