import test from "node:test";
import pg from "pg";
import { createScratchDatabase, enabled, ensureRestrictedRole } from "./support/tenancy-migration-chain.mjs";
import { companyByokHttpScenario } from "./support/company-byok-http-scenario.mjs";

test("mounted owner BYOK lifecycle: encrypted tenant vault, explicit paid cap, audit rollback, rotation and revocation",{skip:enabled?false:"requires disposable PostgreSQL"},async()=>{
  const scratch=await createScratchDatabase(), db=new pg.Client({connectionString:scratch.url}), pool=new pg.Pool({connectionString:scratch.url,max:4});
  await db.connect();
  try{await ensureRestrictedRole(db);await companyByokHttpScenario(db,pool);}
  finally{await pool.end();await db.end();await scratch.drop();}
});
