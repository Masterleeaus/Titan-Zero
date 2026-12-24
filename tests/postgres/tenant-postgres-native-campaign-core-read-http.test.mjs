import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {enabled} from "./support/tenancy-migration-chain.mjs";

test("mounted native campaign metadata: scoped active, archived and detail, held writes and provider batch",{skip:!enabled,timeout:120000},async()=>{
  const scenario=fileURLToPath(new URL("./support/native-campaign-core-read-http-scenario.mjs",import.meta.url));
  try{
    const output=await promisify(execFile)(process.execPath,["--import","tsx",scenario],{timeout:110000,maxBuffer:2*1024*1024});
    assert.match(output.stdout,/NATIVE_CAMPAIGN_CORE_READ_HTTP_ACCEPTANCE_OK/);
  }catch(error){assert.fail("Disposable native campaign core read HTTP scenario failed: "+(error.stderr||error.stdout||error.message));}
});
