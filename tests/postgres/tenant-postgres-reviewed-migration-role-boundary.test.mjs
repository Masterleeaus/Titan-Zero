import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {createScratchDatabase,connectionUrl,enabled} from './support/tenancy-migration-chain.mjs';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const containsControl = value => [...value].some(character => {
 const code=character.codePointAt(0);
 return code<32||code===127;
});
async function dropCreatedRoles(created){
 if(!created.length)return;
 const cleanup=new pg.Client({connectionString:connectionUrl()});
 const errors=[];
 await cleanup.connect();
 try{
  for(const role of [...created].reverse()){
   try{await cleanup.query('DROP ROLE '+role);}catch(error){errors.push(error);}
  }
 }finally{await cleanup.end().catch(error=>errors.push(error));}
 if(errors.length)throw new AggregateError(errors,'Disposable fixture role cleanup failed');
}
test('disposable actual role split protects private synthetic epoch table and trigger',{skip:!enabled},async()=>{
 // Role creation is cluster-wide: this extra guard requires the loopback disposable CI server.
 const uri=connectionUrl();
 assert.ok(process.env.GITHUB_ACTIONS==='true'&&process.env.CI==='true'&&process.env.TENANT_PG_DISPOSABLE==='true'&&typeof process.env.TENANT_PG_INTEGRATION_URL==='string'&&uri===process.env.TENANT_PG_INTEGRATION_URL,'Explicit hosted disposable PostgreSQL CI fixture required');
 assert.ok(!Object.keys(process.env).some(k=>/^PG[A-Z_]/i.test(k)),'PostgreSQL target/session overrides are not allowed for role fixture');
 assert.ok(typeof uri==='string'&&/^postgres(?:ql)?:\/\/[^/?#\s\\]+\/postgres$/.test(uri)&&!containsControl(uri),'Unambiguous disposable PostgreSQL base URI required');
 let target;try{target=new URL(uri);}catch{assert.fail('Invalid disposable PostgreSQL connection');}
 assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&['localhost','127.0.0.1','[::1]'].includes(target.hostname)&&target.pathname==='/postgres'&&(target.port===''||target.port==='5432')&&!target.search&&!target.hash,'Loopback disposable PostgreSQL CI server required');
 const id=randomBytes(8).toString('hex'),owner='epoch_o_'+id,runtime='epoch_r_'+id,desk='epoch_d_'+id,schema='epoch_s_'+id;
 const scratch=await createScratchDatabase(),c=new pg.Client({connectionString:scratch.url});const created=[];let connected=false;
 const source=schema+'.subscriptions',epoch=schema+'.epochs',bump=schema+'.bump',trunc=schema+'.deny_truncate';
 const one=async(sql,args=[])=>{const {rows}=await c.query(sql,args);assert.equal(rows.length,1);return rows[0];};
 const deny=async(sql,code)=>{await c.query('BEGIN');try{await assert.rejects(c.query(sql),{code});}finally{await c.query('ROLLBACK');}};
 // SET ROLE alone from the authenticated superuser is insufficient; change session authorization.
 const persona=async(role,fn)=>{
  await c.query('SET SESSION AUTHORIZATION '+role);
  try{assert.deepEqual(await one('SELECT current_user AS "current",session_user AS "session"'),{current:role,session:role});await fn();}
  finally{await c.query('ROLLBACK').catch(()=>{});await c.query('RESET SESSION AUTHORIZATION');}
 };
 try{
  await c.connect();connected=true;assert.equal((await one('SELECT rolsuper FROM pg_roles WHERE rolname=current_user')).rolsuper,true,'scratch admin only');
  for(const role of [owner,runtime,desk]){await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION NOINHERIT');created.push(role);}
  await c.query('GRANT '+desk+' TO '+runtime);await c.query('CREATE SCHEMA '+schema+' AUTHORIZATION '+owner);
  await persona(owner,async()=>{
   await c.query(`GRANT USAGE ON SCHEMA ${schema} TO ${runtime},${desk};
    CREATE TABLE ${source}(id text PRIMARY KEY,company_id uuid NOT NULL,status text NOT NULL);
    ALTER TABLE ${source} ENABLE ROW LEVEL SECURITY;
    CREATE POLICY legacy_runtime ON ${source} FOR ALL TO ${runtime} USING(true) WITH CHECK(true);
    CREATE POLICY desk_tenant ON ${source} FOR ALL TO ${desk} USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid) WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
    GRANT SELECT,INSERT,UPDATE,DELETE ON ${source} TO ${runtime},${desk};
    CREATE TABLE ${epoch}(company_id uuid PRIMARY KEY,epoch bigint NOT NULL CHECK(epoch>0));
    REVOKE ALL ON ${epoch} FROM PUBLIC,${runtime},${desk};
    ALTER TABLE ${epoch} ENABLE ROW LEVEL SECURITY;ALTER TABLE ${epoch} FORCE ROW LEVEL SECURITY;
    CREATE POLICY private_owner ON ${epoch} FOR ALL TO ${owner} USING(true) WITH CHECK(true);
    CREATE FUNCTION ${bump}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
    BEGIN
     IF TG_OP='UPDATE' THEN IF OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW; END IF; END IF;
     INSERT INTO ${epoch} AS e(company_id,epoch) VALUES(NEW.company_id,1) ON CONFLICT(company_id) DO UPDATE SET epoch=e.epoch+1;
     RETURN NEW;
    END $fn$;
    REVOKE ALL ON FUNCTION ${bump}() FROM PUBLIC,${runtime},${desk};
    CREATE FUNCTION ${trunc}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$BEGIN RAISE EXCEPTION 'fixture truncate denied' USING ERRCODE='55000';END $fn$;
    REVOKE ALL ON FUNCTION ${trunc}() FROM PUBLIC,${runtime},${desk};
    CREATE TRIGGER epoch_bump AFTER INSERT OR UPDATE ON ${source} FOR EACH ROW EXECUTE FUNCTION ${bump}();
    CREATE TRIGGER deny_source_truncate BEFORE TRUNCATE ON ${source} FOR EACH STATEMENT EXECUTE FUNCTION ${trunc}();
    CREATE TRIGGER deny_epoch_truncate BEFORE TRUNCATE ON ${epoch} FOR EACH STATEMENT EXECUTE FUNCTION ${trunc}();
    ALTER TABLE ${source} ENABLE ALWAYS TRIGGER epoch_bump;ALTER TABLE ${source} ENABLE ALWAYS TRIGGER deny_source_truncate;ALTER TABLE ${epoch} ENABLE ALWAYS TRIGGER deny_epoch_truncate;`);
  });
  for(const role of [owner,runtime,desk])assert.deepEqual(await one('SELECT rolcanlogin,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication FROM pg_roles WHERE rolname=$1',[role]),{rolcanlogin:false,rolsuper:false,rolbypassrls:false,rolcreaterole:false,rolcreatedb:false,rolreplication:false});
  for(const role of [runtime,desk]){
   assert.equal((await one("SELECT pg_has_role($1::name,$2::name,'MEMBER') AS allowed",[role,owner])).allowed,false);
   assert.equal((await one("SELECT has_schema_privilege($1::name,$2::text,'CREATE') AS allowed",[role,schema])).allowed,false);
   assert.equal((await one("SELECT has_table_privilege($1::name,$2::text,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS allowed",[role,epoch])).allowed,false);
   assert.equal((await one("SELECT has_any_column_privilege($1::name,$2::text,'SELECT,INSERT,UPDATE,REFERENCES') AS allowed",[role,epoch])).allowed,false);
   assert.equal((await one("SELECT has_function_privilege($1::name,$2::text,'EXECUTE') AS allowed",[role,bump+'()'])).allowed,false);
   assert.equal((await one("SELECT has_table_privilege($1::name,$2::text,'TRUNCATE,TRIGGER') AS allowed",[role,source])).allowed,false);
  }
  assert.deepEqual(await one('SELECT pg_get_userbyid(relowner) owner,relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',[source]),{owner,relrowsecurity:true,relforcerowsecurity:false});
  assert.deepEqual(await one('SELECT pg_get_userbyid(relowner) owner,relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',[epoch]),{owner,relrowsecurity:true,relforcerowsecurity:true});
  assert.deepEqual(await one('SELECT pg_get_userbyid(proowner) owner,prosecdef,proconfig FROM pg_proc WHERE oid=$1::regprocedure',[bump+'()']),{owner,prosecdef:true,proconfig:['search_path=pg_catalog']});
  assert.deepEqual((await c.query('SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid IN ($1::regclass,$2::regclass) AND NOT tgisinternal ORDER BY tgname',[source,epoch])).rows,[{tgname:'deny_epoch_truncate',tgenabled:'A'},{tgname:'deny_source_truncate',tgenabled:'A'},{tgname:'epoch_bump',tgenabled:'A'}]);
  assert.deepEqual(await one('SELECT polname,polcmd,polpermissive,polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname=$2::name)] AS "exactOwner",pg_get_expr(polqual,polrelid) AS "usingExpr",pg_get_expr(polwithcheck,polrelid) AS "checkExpr" FROM pg_policy WHERE polrelid=$1::regclass',[epoch,owner]),{polname:'private_owner',polcmd:'*',polpermissive:true,exactOwner:true,usingExpr:'true',checkExpr:'true'});
  assert.equal((await one("SELECT count(*)::int AS n FROM pg_class p CROSS JOIN LATERAL aclexplode(COALESCE(p.relacl,acldefault('r',p.relowner))) a WHERE p.oid=$1::regclass AND a.grantee<>p.relowner",[epoch])).n,0);
  assert.equal((await one("SELECT count(*)::int AS n FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1::regprocedure AND a.grantee<>p.proowner",[bump+'()'])).n,0);
  assert.equal((await one('SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid=$1::regclass AND attacl IS NOT NULL',[epoch])).n,0);
  await persona(runtime,async()=>{
   await deny('SET ROLE '+owner,'42501');
   await c.query('INSERT INTO '+source+" VALUES('a',$1,'active'),('b',$2,'active')",[A,B]);
   for(const sql of ['SELECT * FROM '+epoch,'INSERT INTO '+epoch+" VALUES('"+A+"',1)",'UPDATE '+epoch+' SET epoch=1','DELETE FROM '+epoch,'TRUNCATE '+epoch,'ALTER TABLE '+source+' DISABLE TRIGGER epoch_bump','TRUNCATE '+source])await deny(sql,'42501');
   await c.query('BEGIN');await c.query('SET LOCAL ROLE '+desk);await c.query("SELECT set_config('app.company_id',$1,true)",[A]);
   assert.deepEqual((await c.query('SELECT id FROM '+source+' ORDER BY id')).rows,[{id:'a'}]);
   await c.query('UPDATE '+source+" SET status='cancelled' WHERE id='a'");await c.query('COMMIT');
   assert.deepEqual(await one('SELECT current_user AS "current",session_user AS "session"'),{current:runtime,session:runtime});
  });
  await persona(desk,async()=>{
   await deny('SET ROLE '+owner,'42501');
   for(const sql of ['SELECT * FROM '+epoch,'INSERT INTO '+epoch+" VALUES('"+A+"',1)",'UPDATE '+epoch+' SET epoch=1','DELETE FROM '+epoch,'TRUNCATE '+epoch,'ALTER TABLE '+source+' DISABLE TRIGGER epoch_bump'])await deny(sql,'42501');
   await c.query('BEGIN');await c.query("SELECT set_config('app.company_id',$1,true)",[A]);try{await assert.rejects(c.query('INSERT INTO '+source+" VALUES('wrong',$1,'active')",[B]),{code:'42501'});}finally{await c.query('ROLLBACK');}
  });
  await persona(owner,async()=>{assert.deepEqual((await c.query('SELECT company_id,epoch::text FROM '+epoch+' ORDER BY company_id')).rows,[{company_id:A,epoch:'2'},{company_id:B,epoch:'1'}]);await deny('TRUNCATE '+source,'55000');await deny('TRUNCATE '+epoch,'55000');});
 }finally{
  try{if(connected){await c.query('ROLLBACK').catch(()=>{});await c.query('RESET SESSION AUTHORIZATION').catch(()=>{});await c.end();}}
  finally{try{await scratch.drop();}finally{await dropCreatedRoles(created);}}
 }
});
