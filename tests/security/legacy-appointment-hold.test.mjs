import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {legacyAppointmentWritesHeld,legacyAppointmentToolUnavailable} from '../../server/modules/comms/legacy-appointment-hold.ts';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
test('legacy flow-calendar router mounts read-only replacements and all six original mutations are explicitly held',()=>{
 const router=read('server/routes/flow-automation-routes.ts');
 assert.match(router,/registerAppointmentHistoryRoutes\(router\)/);assert.doesNotMatch(router,/registerAppointmentRoutes\(router\)/);
 const source=read('server/routes/flow-automation/appointment-history.ts');
 for(const [method,path] of [['post','/appointments'],['patch','/appointments/:id'],['post','/appointments/:id/sync-calendar'],['delete','/appointments/:id'],['put','/appointment-settings'],['post','/appointments/sync']])
  assert.ok(source.includes('router.'+method+'("'+path+'",holdMutation)'));
 assert.doesNotMatch(source,/\.insert\(|\.update\(|\.delete\(appointments|emitBridgeEvent|createCalendarEvent/);
});
test('all legacy voice handler entrypoints fail closed before legacy DB/provider work',()=>{
 assert.equal(legacyAppointmentWritesHeld(),true);assert.deepEqual(legacyAppointmentToolUnavailable().success,false);
 const guard='if (legacyAppointmentWritesHeld()) return';
 const entries=[['server/engines/plivo/services/openai-agent-factory.ts',2],['server/engines/twilio-openai/services/openai-agent-factory.ts',1],['server/services/openai-voice-agent/hydrator.ts',1],['server/routes/webhook-modules/appointment-tool-webhook.ts',1]];
 for(const [file,count] of entries){
  const source=read(file);assert.equal(source.split(guard).length-1,count,file);
  if(file.includes('webhook'))assert.ok(source.indexOf(guard)>source.indexOf('if (!auth.ok)')&&source.indexOf(guard)<source.indexOf('Authentication successful'),file);
  else assert.match(source,/params: Record<string, unknown>\) => \{\s*if \(legacyAppointmentWritesHeld\(\)\) return legacyAppointmentToolUnavailable\(\);/,file);
 }
 const ui=read('client/src/App.tsx');assert.equal(ui.match(/component=\{LegacyAppointmentHistoryPage\}/g)?.length,2);
 assert.match(ui,/path="\/app\/bookings" component=\{BusinessBookingsPage\}/);
 assert.doesNotMatch(read('client/src/pages/LegacyAppointmentHistoryPage.tsx'),/useMutation|apiRequest\("(POST|PATCH|DELETE|PUT)"|google-calendar/);
});

test('retired post-call relinking cannot read legacy appointments or write false booking outcomes',()=>{
 const source=read('server/routes/webhook-modules/elevenlabs-post-call-sync.ts');
 const start=source.indexOf('if (!legacyAppointmentWritesHeld()) {');
 const end=source.indexOf('// Refresh appointment tool date context',start);
 assert.ok(start>0&&end>start);
 const legacy=source.slice(start,end);
 assert.match(legacy,/\.from\(appointments\)/);assert.match(legacy,/\.update\(appointments\)/);
 assert.match(legacy,/primaryOutcome: 'appointment_booked'/);assert.match(legacy,/\.update\(calls\)/);
 assert.equal(source.split('.from(appointments)').length-1,1);
 assert.equal(source.split('.update(appointments)').length-1,1);
 assert.equal(source.split("primaryOutcome: 'appointment_booked'").length-1,1);
 assert.match(source.slice(end),/if \(!legacyAppointmentWritesHeld\(\) && callRecord\.callDirection === 'incoming' && agent_id\) \{[\s\S]*?refreshAppointmentToolWithCurrentDate\(agent_id\)/);
 assert.equal(legacyAppointmentWritesHeld(),true);
});
