import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyPaidGrant,verifyPaidGrantSave} from '../../client/src/lib/front-desk-paid-grant.ts';
const companyId='11111111-1111-4111-8111-111111111111',connectionId='22222222-2222-4222-8222-222222222222',actorId='synthetic-owner',pairedAt='2026-12-23T00:00:00.000Z',revision='1797984000.000000:none';
const first={companyId,connectionId,actorId,grant:{assistant:false,team:false,pairedAt,revision}};
const verify=v=>verifyPaidGrant(v,companyId,actorId,connectionId,pairedAt);
const read=verify(first);
test('paid site receipt matches current company, actor, connection, pairing and exact booleans',()=>{
 assert.deepEqual(read,{...first.grant,companyId,actorId,connectionId});
 for(const patch of [{companyId:connectionId},{connectionId:companyId},{actorId:'other-owner'},{companyId:undefined},{grant:null}])assert.throws(()=>verify({...first,...patch}));
 for(const patch of [{assistant:1},{team:'false'},{pairedAt:'2026-12-24T00:00:00.000Z'},{revision:'bad'}])assert.throws(()=>verify({...first,grant:{...first.grant,...patch}}));
});
test('paid site save must acknowledge both requested booleans and strictly advance same-pairing revision',()=>{
 const change={assistant:true,team:false,revision};
 const saved={...first,grant:{...first.grant,assistant:true,revision:'1797984000.000000:1797984001.000001'}};
 assert.deepEqual(verifyPaidGrantSave(saved,read,change),verify(saved));
 for(const patch of [{assistant:false},{team:true},{revision},{revision:'1797984001.000000:1797984002.000000'}])assert.throws(()=>verifyPaidGrantSave({...saved,grant:{...saved.grant,...patch}},read,change));
 for(const patch of [{companyId:connectionId},{connectionId:companyId},{actorId:'other-owner'}])assert.throws(()=>verifyPaidGrantSave({...saved,...patch},read,change));
 assert.throws(()=>verifyPaidGrantSave(saved,read,{...change,revision:'123:none'}));
 assert.deepEqual(verifyPaidGrantSave(first,read,{assistant:false,team:false,revision}),read);
 const current=verify(saved); const undo={assistant:false,team:false,revision:current.revision};
 for(const stamp of ['none','1797984001.000000','1797984001.000001'])assert.throws(()=>verifyPaidGrantSave({...saved,grant:{...saved.grant,assistant:false,revision:`1797984000.000000:${stamp}`}},current,undo));
 assert.deepEqual(verifyPaidGrantSave({...saved,grant:{...saved.grant,assistant:false,revision:'1797984000.000000:1797984001.000002'}},current,undo).assistant,false);
});
test('Front Desk upgrade discovery always offers optional local Free pairing and never claims a trial is on sale',()=>{
 const upgrade=readFileSync(new URL('../../client/src/pages/Upgrade.tsx',import.meta.url),'utf8');
 const section=upgrade.slice(upgrade.indexOf('data-testid="front-desk-plans-note"'),upgrade.indexOf('data-testid="link-front-desk-connect"')+40);
 assert.match(upgrade,/frontDesk\.forFrontDesk \? frontDeskLaunchOffers\(plans \|\| \[\]\)/);
 assert.match(section,/Trials are not open/);assert.match(section,/Your Free plugin keeps working independently/);
 assert.match(section,/optional pairing does not require a paid subscription/);
 assert.match(section,/\{' '\}\s*<Link href=\{FRONT_DESK_CONNECT_PATH\}/);assert.doesNotMatch(section,/sortedPlans.length|After you subscribe/);
});
