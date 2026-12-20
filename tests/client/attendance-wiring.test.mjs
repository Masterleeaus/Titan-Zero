import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
test('attendance is wired but remains default off on both server and client',()=>{
 assert.match(read('server/routes.ts'),/registerWorkforceCommsRoutes\(app,/);
 assert.match(read('server/routes/core/workforce-comms-routes.ts'),/registerAttendanceRoutes\(app, \{ pool, authenticate:/);
 assert.match(read('server/routes/core/attendance-routes.ts'),/public\.business_list_staff/);
 assert.match(read('server/routes/core/attendance-routes.ts'),/STAFF_ATTENDANCE_ENABLED!=='true'/);
 assert.match(read('client/src/App.tsx'),/VITE_STAFF_ATTENDANCE_ENABLED==="true".*\/app\/attendance/);
 assert.match(read('client/src/lib/workspace-navigation.ts'),/feature\.attendance/);
});
test('attendance API authenticates current identity before every operation',()=>{
 const code=read('server/routes/core/attendance-routes.ts');
 assert.match(code,/deps\.authenticate/);assert.match(code,/attendanceIdentity\(c,co,actor,target,manager\)/);assert.match(code,/appRole:'desk_app'/);
 assert.match(code,/\/staff\/:staffId\/export/);
});


test('dismissing the current clock attempt requires explicit scoped confirmation',()=>{
 const code=read('client/src/pages/AttendancePage.tsx');
 assert.doesNotMatch(code,/window\.confirm\(/);
 assert.match(code,/setDismissCommandId\(pending\.body\.commandId\)/);
 assert.match(code,/dismissCommandId!==pending\.body\.commandId/);
 assert.match(code,/Keep saved command/);
 assert.match(code,/Confirm dismissal/);
 assert.match(code,/authorize\(scope\);clearClockAttempt\(scope,localStorage,pending\)/);
});
