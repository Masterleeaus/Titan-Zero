import test from "node:test";
import assert from "node:assert/strict";
import { calendarSettingsPath, calendarHours, checkedCalendarSettings, calendarSettingsPayload, noticeMinutes, noticeParts } from "../../client/src/lib/calendar-booking-settings.ts";

const row={id:3,name:"Crew",timezone:"Australia/Melbourne",availability:{tuesday:{enabled:true,start:"09:00",end:"17:00",breaks:[{start:"12:00",end:"12:30"}]}},bufferMinutes:15,minNoticeMinutes:120,slotIntervalMinutes:30,version:4,updatedAt:"2026-12-20T00:00:00.000Z"};

test("calendar settings are checked against the calendar asked for (#630)",()=>{
 assert.equal(calendarSettingsPath(3),"/api/desk/business/booking-calendars/3/settings");
 assert.throws(()=>calendarSettingsPath(0));
 assert.equal(checkedCalendarSettings(row,3).version,4);
 assert.throws(()=>checkedCalendarSettings(row,4));
 assert.throws(()=>checkedCalendarSettings({...row,minNoticeMinutes:43201},3));
 assert.throws(()=>checkedCalendarSettings({...row,availability:{monday:{enabled:true,start:"17:00",end:"09:00"}}},3));
});

test("an edit sends the whole set with the version read, and keeps other day keys such as breaks",()=>{
 const hours=calendarHours(row.availability);
 assert.equal(hours.monday.enabled,false);
 const body=calendarSettingsPayload(row,{...hours,tuesday:{...hours.tuesday,end:"16:00"}},30,1440);
 assert.equal(body.expected_version,4);
 assert.equal(body.buffer_minutes,30);
 assert.equal(body.min_notice_minutes,1440);
 assert.equal(body.availability.tuesday.end,"16:00");
 assert.deepEqual(body.availability.tuesday.breaks,[{start:"12:00",end:"12:30"}]);
 assert.equal(body.slot_interval_minutes,30,"the interval is kept when not changed");
 assert.equal(calendarSettingsPayload(row,hours,0,0,null).slot_interval_minutes,null);
 assert.throws(()=>calendarSettingsPayload(row,hours,0,0,3));
 assert.throws(()=>checkedCalendarSettings({...row,slotIntervalMinutes:241},3));
 assert.throws(()=>calendarSettingsPayload(row,hours,241,0));
 assert.throws(()=>calendarSettingsPayload(row,hours,0,-1));
});

test("notice converts between minutes and what the owner types",()=>{
 assert.equal(noticeMinutes("2","hours"),120);
 assert.equal(noticeMinutes("1","days"),1440);
 assert.equal(noticeMinutes("45","minutes"),45);
 assert.throws(()=>noticeMinutes("31","days"));
 assert.throws(()=>noticeMinutes("1.5","hours"));
 assert.deepEqual(noticeParts(2880),{amount:"2",unit:"days"});
 assert.deepEqual(noticeParts(180),{amount:"3",unit:"hours"});
 assert.deepEqual(noticeParts(0),{amount:"0",unit:"minutes"});
});

test("calendar breaks are read, edited and sent as the server stores them (#630)",()=>{
 const h=calendarHours({tuesday:{enabled:true,start:"09:00",end:"17:00",breaks:[{start:"12:00",end:"12:30"}]}});
 assert.deepEqual(h.tuesday.breaks,[{start:"12:00",end:"12:30"}]);
 assert.equal("breaks" in h.monday,false);
 const edited={...h,tuesday:{...h.tuesday,breaks:[{start:"12:00",end:"13:00"},{start:"15:00",end:"15:15"}]}};
 const body=calendarSettingsPayload(row,edited,0,0);
 assert.deepEqual(body.availability.tuesday.breaks,[{start:"12:00",end:"13:00"},{start:"15:00",end:"15:15"}]);
 const cleared=calendarSettingsPayload(row,{...h,tuesday:{...h.tuesday,breaks:[]}},0,0);
 assert.equal("breaks" in cleared.availability.tuesday,false,"no breaks key once the last break is removed");
 assert.throws(()=>calendarHours({tuesday:{enabled:true,start:"09:00",end:"17:00",breaks:[{start:"13:00",end:"12:00"}]}}));
 assert.throws(()=>calendarHours({tuesday:{enabled:true,start:"09:00",end:"17:00",breaks:Array.from({length:5},()=>({start:"12:00",end:"12:10"}))}}));
});
