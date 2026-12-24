import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createCompanyAiBudgetStore} from '../../server/workforce/runtime/company-ai-budget.ts';
import {createTeamMorningBriefStore,scheduleTeamMorningBrief} from '../../server/workforce/runtime/team-morning-brief.ts';
import {registerTeamMorningBriefRoutes,TEAM_MORNING_BRIEF_PATH} from '../../server/routes/core/team-morning-brief-routes.ts';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const now=new Date('2026-12-22T22:00:00Z');
test('owner-only morning brief: synthetic paid Team, live downgrade and durable once-per-day slot; zero provider dispatch',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase(),pool=new pg.Pool({connectionString:scratch.url,max:8});
 try{
  await ensureRestrictedRole(pool);
  await pool.query(`CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL);
    CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE user_company_memberships(user_id varchar NOT NULL,company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id));
    CREATE TABLE plans(id varchar PRIMARY KEY,name text NOT NULL,monthly_price numeric NOT NULL,yearly_price numeric,is_active boolean NOT NULL,features jsonb);
    CREATE TABLE user_subscriptions(id varchar PRIMARY KEY,user_id varchar,company_id uuid,plan_id varchar,status text,current_period_start timestamp,current_period_end timestamp);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar,company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());
    GRANT USAGE ON SCHEMA public TO desk_app;`);
  await pool.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await pool.query("INSERT INTO users(id) VALUES('owner-a'),('admin-a'),('owner-b')");
  await pool.query("INSERT INTO user_company_memberships VALUES('owner-a',$1,'owner'),('admin-a',$1,'admin'),('owner-b',$2,'owner')",[A,B]);
  await pool.query(readMigration('0044a_audit_company_scope'));
  await pool.query(readMigration('0050_business_api_authority'));
  await pool.query(readMigration('0077_company_ai_monthly_budget'));
  await pool.query(readMigration('0090_workforce_team_morning_brief'));
  await pool.query(readMigration('0090_workforce_team_morning_brief'));
  const store=createTeamMorningBriefStore(pool),on={enabled:true,timezone:'Australia/Melbourne',expectedRevision:null};
  const app=express();app.use(express.json());registerTeamMorningBriefRoutes(app,{pool,available:()=>true,authenticate:(req,res,next)=>{req.userId=req.get('x-actor');req.user={id:req.userId,companyId:req.get('x-company'),role:'admin'};next();}});
  const http=await new Promise(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
  async function call(method,actor,company,body){const res=await fetch(`http://127.0.0.1:${http.address().port}${TEAM_MORNING_BRIEF_PATH}`,{method,headers:{'x-actor':actor,'x-company':company,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,json:await res.json()};}
  try{
   assert.equal((await call('PUT','owner-a',A,on)).status,403);
   assert.equal((await call('PUT','admin-a',A,on)).status,403);
   assert.equal((await call('PUT','owner-b',A,on)).status,403);
   const meta={catalogue_version:'2026-12-19',tier:'assistant',funding:'byok',origin:'plugin',currency:'AUD'};
   const feature=()=>({titan_zero_commercial:meta});
   await pool.query("INSERT INTO plans VALUES('p','Paid',20,null,true,$1)",[feature()]);
   await pool.query("INSERT INTO user_subscriptions VALUES('s','owner-a',$1,'p','active',now()-interval '1 day',now()+interval '1 day')",[A]);
   await createCompanyAiBudgetStore(pool).set(A,'owner-a',{companyMonthlyTokens:10000,companyMonthlyAudMicros:null,expectedRevision:null});
   assert.equal((await call('PUT','owner-a',A,on)).status,403,'Assistant not Team');
   meta.tier='agent_team';meta.funding='managed';await pool.query("UPDATE plans SET features=$1",[feature()]);
   assert.equal((await call('PUT','owner-a',A,on)).status,403,'no managed plugin plans');
   // One plan covers the app and Front Desk (owner decision, 23 December 2026): an app-bought Agent Teams plan works.
   meta.origin='native';await pool.query("UPDATE plans SET features=$1",[feature()]);
   assert.equal((await call('PUT','owner-a',A,on)).status,403,'token-only settings cannot enable Team brief');
   await createCompanyAiBudgetStore(pool).set(A,'owner-a',{companyMonthlyTokens:10000,companyMonthlyAudMicros:1000000,expectedRevision:1});
   assert.equal((await call('PUT','owner-a',A,{...on,timezone:'bogus/zone'})).status,400);
   const saved=await call('PUT','owner-a',A,on);assert.equal(saved.status,200);assert.equal(saved.json.setting.enabled,true);assert.equal(saved.json.setting.revision,1);
   assert.equal((await call('PUT','owner-a',A,on)).status,409);
   assert.equal((await call('GET','owner-b',B)).json.setting,null);
   const opts={pool,companyDb:pool,listAgents:async()=>[],schedule:()=>{},now:()=>now,enabled:()=>true};
   let runs=0;const runtime={async runTeamDuty(c,d,input,authorize,resolve){assert.equal(c,A);assert.equal(d,'morning-schedule-brief');assert.equal(input.date,'2026-12-23');assert.equal(await authorize(),true);assert.equal(await resolve(),null);runs++;return {status:'completed',run:{id:'synthetic-run'}};}};
   const first=scheduleTeamMorningBrief({...opts,runtime}),second=scheduleTeamMorningBrief({...opts,runtime});
   await Promise.all([first.tickCompany(A),second.tickCompany(A),first.tickCompany(B)]);assert.equal(runs,1);
   const claims=(await pool.query('SELECT state,run_id FROM public.workforce_team_morning_brief_slots')).rows;assert.deepEqual(claims,[{state:'completed',run_id:'synthetic-run'}]);
   // #489: a claim taken at 10:59 local must not dispatch once the clock passes 11:00; the slot is closed as failed, never replayed.
   let clock=new Date('2026-12-26T23:59:00Z'),late=0;
   const lateRuntime={async runTeamDuty(c,d,input,authorize){assert.equal(input.date,'2026-12-27');clock=new Date('2026-12-27T00:00:00Z');assert.equal(await authorize(),false);late++;return {status:'failed',run:{id:'late-run'}};}};
   await scheduleTeamMorningBrief({...opts,now:()=>clock,runtime:lateRuntime}).tickCompany(A);assert.equal(late,1);
   assert.deepEqual((await pool.query("SELECT state,run_id FROM public.workforce_team_morning_brief_slots WHERE local_day='2026-12-27'")).rows,[{state:'failed',run_id:null}]);
   await scheduleTeamMorningBrief({...opts,now:()=>new Date('2026-12-26T23:30:00Z'),runtime:lateRuntime}).tickCompany(A);assert.equal(late,1,'no replay of a failed morning');
   // Real lock wait starts while still in the morning, then clock/pause changes before the lock is acquired.
   async function authorizationAfterWait(day,change){
    let clock=new Date(day+"T23:59:00Z"),permitted;
    const holder=await pool.connect();
    try{
     const runtime={async runTeamDuty(c,d,input,authorize){
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,710))",[A]);
      const checking=authorize();
      let waiting=false;
      for(let i=0;i<100;i++){
       waiting=(await pool.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory') AS waiting")).rows[0].waiting;
       if(waiting)break;await new Promise(r=>setTimeout(r,20));
      }
      assert.equal(waiting,true);
      if(change==="time")clock=new Date(clock.getTime()+60000);
      else await holder.query("UPDATE public.workforce_team_morning_brief_settings SET enabled=false,revision=revision+1 WHERE company_id=$1",[A]);
      await holder.query("COMMIT");
      permitted=await checking;
      return {status:"failed",run:{id:"blocked-run"}};
     }};
     await scheduleTeamMorningBrief({...opts,now:()=>clock,runtime}).tickCompany(A);
     assert.equal(permitted,false,change+" changed during real 710 wait");
    }finally{await holder.query("ROLLBACK");holder.release();}
   }
   await authorizationAfterWait("2026-12-28","time");
   await authorizationAfterWait("2026-12-29","pause");
   await pool.query("UPDATE public.workforce_team_morning_brief_settings SET enabled=true,revision=1 WHERE company_id=$1",[A]);
   // While a set waits on 710 it must not hold membership SHARE locks, and a
   // role change before admission must deny the setting mutation.
   const setterLock=await pool.connect();let saving;
   try{
    await setterLock.query("BEGIN");
    await setterLock.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,710))",[A]);
    saving=call("PUT","owner-a",A,{...on,expectedRevision:1});
    let waiting=false;
    for(let i=0;i<100;i++){
     waiting=(await pool.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory') AS waiting")).rows[0].waiting;
     if(waiting)break;await new Promise(r=>setTimeout(r,20));
    }
    assert.equal(waiting,true);
    await setterLock.query("SET LOCAL lock_timeout='500ms'");
    await setterLock.query("UPDATE user_company_memberships SET role='admin' WHERE user_id='owner-a' AND company_id=$1",[A]);
    await setterLock.query("COMMIT");
    assert.equal((await saving).status,403);
    assert.equal((await pool.query("SELECT revision FROM workforce_team_morning_brief_settings WHERE company_id=$1",[A])).rows[0].revision,1);
    await pool.query("UPDATE user_company_memberships SET role='owner' WHERE user_id='owner-a' AND company_id=$1",[A]);
   }finally{await setterLock.query("ROLLBACK");setterLock.release();await saving?.catch(()=>{});}
   const nextDay=new Date('2026-12-23T22:00:00Z');
   const claimed=await store.claim(A,nextDay);assert.ok(claimed);
   await pool.query("UPDATE user_subscriptions SET status='canceled' WHERE id='s'");assert.equal(await store.authorized(A,claimed.setting,claimed.grant),false);
   assert.equal(await store.claim(A,new Date('2026-12-24T22:00:00Z')),null);
   // Pause remains possible even if subscription has expired.
   assert.equal((await call('PUT','owner-a',A,{...on,enabled:false,expectedRevision:1})).status,200);
   await pool.query("UPDATE user_subscriptions SET status='active' WHERE id='s'");assert.equal(await store.claim(A,new Date('2026-12-24T22:00:00Z')),null);
   await assert.rejects(pool.query(readMigration('0090_workforce_team_morning_brief','down')),{code:'55000'});
  }finally{await new Promise(resolve=>{http.close(resolve);http.closeAllConnections();});}
 }finally{await pool.end();await scratch.drop();}
});
