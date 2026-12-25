import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyReviewedMigrationRole as classify} from '../../scripts/reviewed-migration-role-preflight.mjs';
const runtime='postgresql://app:runtime-sentinel@db.example:5432/native?sslmode=verify-full';
const migration='postgres://owner:owner-sentinel@DB.EXAMPLE/native?sslmode=verify-full';
const base={profile:'reviewed-split-v1',target:'production',runtimeUrl:runtime,productionMigrationUrl:migration,overrideKeys:[],dotenvKeys:[]};
const result={status:'candidate',profile:'reviewed-split-v1',target:'production',requiresLiveRoleVerification:true};
const deny=(patch,code)=>assert.deepEqual(classify({...base,...patch}),{status:'denied',code});
test('explicit split candidate checks canonical endpoint and different decoded names without exposing credentials',()=>{
 const out=classify(base);assert.deepEqual(out,result);assert.ok(Object.isFrozen(out));
 assert.deepEqual(classify({...base,productionMigrationUrl:migration.replace('/native','/%6eative')}),result);
 for(const s of ['runtime-sentinel','owner-sentinel','db.example','native','owner','app'])assert.ok(!JSON.stringify(out).includes(s));
 deny({productionMigrationUrl:migration.replace('owner:','%61pp:')},'distinct_database_roles_required');
 deny({productionMigrationUrl:runtime},'distinct_database_roles_required');
});
test('profile and keys explicit; no legacy fallback',()=>{
 for(const profile of [undefined,'legacy','split',''])deny({profile},'reviewed_split_profile_required');
 deny({productionMigrationUrl:undefined},'migration_credential_required');deny({productionMigrationUrl:''},'migration_credential_required');
 deny({overrideKeys:undefined},'unverified_environment_keys');deny({dotenvKeys:[] ,overrideKeys:[null]},'unverified_environment_keys');
 deny({overrideKeys:['PGOPTIONS']},'postgres_override_present');deny({dotenvKeys:['\uFEFFPGHOSTADDR ']},'postgres_override_present');
 deny({dotenvKeys:[' MIGRATION_DATABASE_URL ']},'migration_secret_in_app_dotenv');
 deny({dotenvKeys:['STAGING_MIGRATION_DATABASE_URL']},'migration_secret_in_app_dotenv');
});
test('malformed or hidden URI options, identities and TLS mismatch fail closed',()=>{
 for(const value of [migration+'&sslmode=verify-full',migration+'&options=-crole%3Downer',migration.replace('sslmode','%73slmode'),migration.replace('sslmode=verify-full','host=evil'),migration+'#',migration.replace('/native','/native%2Fother'),migration.replace('owner:','%zz:'),migration.replace('DB.EXAMPLE','db.example..'),migration.replace('/native','/../native'),migration.replace('verify-full','verify-full&'),migration.replace('?sslmode=verify-full','?'),migration.replace('postgres:','http:'),migration.replace('owner-sentinel','owner@sentinel'),migration.replace('owner-sentinel','owner%zz'), ...['%00','%0A','%7F','%09'].map(value=>migration.replace('owner-sentinel',value))]){
   assert.equal(classify({...base,productionMigrationUrl:value}).status,'denied');
 }
 assert.deepEqual(classify({...base,productionMigrationUrl:migration.replace('owner-sentinel','owner%40sentinel')}),result);
 deny({productionMigrationUrl:migration.replace('DB.EXAMPLE','other.example')},'database_target_mismatch');
 deny({productionMigrationUrl:migration.replace('/native','/other')},'database_target_mismatch');
 deny({productionMigrationUrl:migration.replace('DB.EXAMPLE/','DB.EXAMPLE:5433/')},'database_target_mismatch');
 deny({productionMigrationUrl:migration.replace('verify-full','require')},'tls_policy_mismatch');
});
test('staging must use explicit isolated database and never inherit production owner',()=>{
 const st={...base,target:'staging',productionMigrationUrl:undefined,runtimeUrl:runtime.replace('/native','/stage'),stagingMigrationUrl:migration.replace('/native','/stage'),productionRuntimeUrl:runtime};
 assert.deepEqual(classify(st),{...result,target:'staging'});
 assert.equal(classify({...st,productionMigrationUrl:migration}).code,'cross_environment_migration_credential');
 assert.equal(classify({...st,stagingMigrationUrl:undefined}).code,'migration_credential_required');
 assert.equal(classify({...st,productionRuntimeUrl:undefined}).code,'production_reference_required');
 assert.equal(classify({...st,productionRuntimeUrl:st.runtimeUrl}).code,'staging_database_not_isolated');
 assert.equal(classify({...st,productionRuntimeUrl:st.runtimeUrl.replace('db.example','different.example')}).code,'staging_database_not_isolated');
});
