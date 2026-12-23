import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exactWidgetWallTime } from "../../server/modules/widget/widget-canonical-booking.ts";
const read=name=>readFileSync(new URL("../../server/modules/widget/"+name,import.meta.url),"utf8");
const tools=read("widget-session-tool-routes.ts"),route=read("widget-booking-route.ts"),booking=read("widget-canonical-booking.ts"),start=read("widget-session-routes.ts");
test("actual widget route is mounted, validates exact session and uses no legacy booking writer",()=>{
 assert.match(tools,/registerWidgetBookingRoute\(router, \{ db \}\)/);
 assert.match(route,/router\.post\("\/widget\/session\/:sessionId\/book-appointment"/);
 assert.match(route,/await bookWidgetAppointment\(deps,/);
 assert.doesNotMatch(tools+route,/\.insert\(appointments\)|emitBridgeEvent|captureLead/);
 assert.match(tools,/name: 'book_appointment'/);
 assert.match(start,/widgetStorage\.createSession\(\{[\s\S]*?companyId: widget\.companyId \?\? null/);
 assert.match(booking,/FOR UPDATE OF s,w/);
 assert.match(booking,/b\.session_company===b\.widget_company&&b\.session_user===b\.widget_user/);
 assert.match(booking,/b\.booking_enabled===true/);
 assert.match(booking,/SET LOCAL ROLE desk_app/);
 assert.match(booking,/set_config\('app\.company_id'/);
 assert.match(booking,/createBookingService\(/);
 assert.match(booking,/bridgeEvent:\(\.\.\.args\)=>afterCommit\.push\(args\)/);
 assert.ok(booking.indexOf("for(const args of afterCommit)")>booking.indexOf("outcome=await deps.db.transaction"));
});
test("exact civil date and time rejects calendar overflow and DST gaps/folds",()=>{
 assert.equal(exactWidgetWallTime("2027-02-02","10:00","Australia/Melbourne").toISOString(),"2027-02-01T23:00:00.000Z");
 for(const [d,t] of [["2027-02-31","10:00"],["2027-13-01","10:00"],["2027-10-03","02:30"],["2027-04-04","02:30"]])assert.equal(exactWidgetWallTime(d,t,"Australia/Melbourne"),null);
 assert.equal(exactWidgetWallTime("2027-04-04","03:00","Australia/Melbourne").toISOString(),"2027-04-03T17:00:00.000Z");
});
