import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {projectNativeControlsExplanation} from '../../server/workforce/settings/control-plane/native-controls-explanation.mjs';
import {resolveSetting} from '../../server/workforce/settings/control-plane/source/settings-resolution.mjs';
import {createSettingsChangeRecord} from '../../server/workforce/settings/control-plane/source/settings-change-ledger.mjs';
import {projectMissionTeamSettings} from '../../server/workforce/settings/control-plane/source/mission-team-settings.mjs';
import {projectWorkforceGlobalDefaults} from '../../server/workforce/settings/control-plane/source/workforce-global-defaults.mjs';
const directory=new URL('../../server/workforce/settings/control-plane/source/',import.meta.url);
const co='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const rules=['money','customer_send','delete'],defaults={policy:{requireApprovalFor:rules,deniedTools:[]}};
test('entire pinned control-plane source package is present with valid JSON and ESM syntax',()=>{
 const names=readdirSync(directory).filter(n=>/\.(mjs|json)$/.test(n));
 assert.equal(names.length,49);
 for(const name of names){
  const path=new URL(name,directory);
  if(name.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(readFileSync(path,'utf8')),name);
  else{
   const result=spawnSync(process.execPath,['--check',fileURLToPath(path)],{encoding:'utf8'});
   assert.equal(result.status,0,name+': '+result.stderr);
  }
 }
});
test('native provenance and protected approval remain advisory',()=>{
 const a=projectNativeControlsExplanation(co,defaults,defaults,false,rules);
 assert.deepEqual(a.origins,{requireApprovalFor:'default',deniedTools:'default'});
 assert.equal(a.executionPermitted,false);assert.equal(a.grantsAuthority,false);
 const b=projectNativeControlsExplanation(co,{policy:{requireApprovalFor:['custom'],deniedTools:['tool']}},defaults,true,rules);
 assert.deepEqual(b.origins,{requireApprovalFor:'company',deniedTools:'company'});
 assert.deepEqual(b.protectedActions.map(x=>x.action),rules);
 assert.ok(b.protectedActions.every(x=>x.requiresOwnerApproval&&!x.approvalSatisfied));
 assert.throws(()=>projectNativeControlsExplanation(co,{policy:{requireApprovalFor:[],deniedTools:null}},defaults,true,rules));
});
test('donor resolution rejects mismatched company and legacy alias',()=>{
 const registry={company_boundary:'company_id',settings:[{key:'example',scope:'company',type:'boolean',default:false}]};
 const base={registry,context:{company_id:co}};
 assert.equal(resolveSetting('example',{...base,layers:{company:{company_id:co,values:{example:true}}}}).value,true);
 assert.throws(()=>resolveSetting('example',{...base,layers:{company:{company_id:other,values:{example:true}}}}),/mismatch/);
 assert.throws(()=>resolveSetting('example',{...base,context:{company_id:co,tenant_id:other}}),/legacy/);
});
test('donor change records redact sensitive settings and reject other company',()=>{
 const registry={company_boundary:'company_id',settings:[{key:'sensitive',scope:'company',type:'string',default:'',sensitivity:'sensitive',authority_effect:false}]};
 const input={registry,event_id:'e1',occurred_at:'2026-12-19T00:00:00Z',setting_key:'sensitive',scope:'company',context:{company_id:co},expected_company_id:co,before:'private-old',after:'private-new',actor:{actor_id:'owner',actor_type:'human'},source:{surface:'test',action:'review'}};
 const row=createSettingsChangeRecord(input);
 assert.equal(row.redacted,true);assert.equal(row.grants_authority,false);assert.ok(!JSON.stringify(row).includes('private-'));
 assert.throws(()=>createSettingsChangeRecord({...input,expected_company_id:other}),/mismatch/);
});
test('donor workforce defaults and mission lifecycle never auto-activate or grant authority',()=>{
 const global=projectWorkforceGlobalDefaults({company_id:co,defaults:{staffing:{automatic_reassignment:true},mission_teams:{automatic_activation:true}}});
 assert.equal(global.staffing.automatic_reassignment,false);assert.equal(global.mission_teams.automatic_activation,false);assert.equal(global.grants_authority,false);
 const mission=projectMissionTeamSettings({company_id:co,settings:{automatic_activation:true,team_membership_confers_authority:true,require_handover_ref:false}});
 assert.equal(mission.automatic_activation,false);assert.equal(mission.team_membership_confers_authority,false);assert.equal(mission.require_handover_ref,true);assert.equal(mission.grants_authority,false);
});
