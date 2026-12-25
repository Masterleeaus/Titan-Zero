import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const helper=fileURLToPath(new URL('../../scripts/staging-deployment-env.sh',import.meta.url));
const skip=process.platform==='win32';
const run=(a,b)=>spawnSync('bash',['-c','source "$1"; staging_paths_overlap "$2" "$3"','fixture',helper,a,b],{encoding:'utf8'});
test('staging and production physical paths cannot be equal, parent or child', {skip},()=>{
 for(const [a,b] of [['/fixture/prod','/fixture/prod'],['/fixture/prod/stage','/fixture/prod'],['/fixture','/fixture/prod'],['/','/fixture/prod'],['/fixture/prod','/'],['/fixture/prod/','/fixture/prod']]){
  const r=run(a,b);assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
 }
});
test('path components, not string prefix, define overlap', {skip},()=>{
 for(const [a,b] of [['/fixture/prod-staging','/fixture/prod'],['/fixture/stage','/fixture/prod'],['/fixture/prod','/fixture/prod-other']]){
  const r=run(a,b);assert.ifError(r.error);assert.equal(r.status,1,r.stderr);
 }
});
test('actual staging configuration guard checks both canonical and resolved production path',()=>{
 const s=readFileSync(helper,'utf8');assert.match(s,/staging_paths_overlap "\$physical" "\$prod_dir" \|\| staging_paths_overlap "\$physical" \/home\/admin\/apps\/desk/);
 assert.match(s,/\[ "\$physical" != "\$expected" \]/);
});
