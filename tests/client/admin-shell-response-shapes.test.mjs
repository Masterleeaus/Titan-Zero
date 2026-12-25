import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const header=read('client/src/components/HeaderBannerNotifications.tsx'),analytics=read('client/src/components/admin/Analytics.tsx');
const a=header.indexOf('type RenderableBanner'),b=header.indexOf('export function HeaderBannerNotifications',a);assert.ok(a>=0&&b>a);
const iconNames=['AlertCircle','Sparkles','Clock','CheckCircle','XCircle','Pause','Phone','PhoneOff','PhoneCall','Zap','Bell','Info','AlertTriangle','Gift','Megaphone','CreditCard','Settings'];
const mocks=Object.fromEntries(iconNames.map(name=>[name,name]));
const bannerCode=stripTypeScriptTypes(header.slice(a,b));
const banner=runInNewContext(bannerCode+'\n({renderableBanners,getIcon,getAccentColor})',mocks);
const valid={id:'fixture-banner',type:'system',title:'Synthetic notice',dismissible:true};

test('header tolerates malformed lists and individual rows while preserving valid optional values',()=>{
 for(const bad of [null,undefined,{}, {length:1},'not an array',42])assert.equal(banner.renderableBanners(bad).length,0);
 for(const bad of [null,{},[],{...valid,id:''},{...valid,id:1},{...valid,type:null},{...valid,type:7},{...valid,title:{}},{...valid,dismissible:'true'},{...valid,link:1},{...valid,icon:[]}])assert.deepEqual(Array.from(banner.renderableBanners([bad,valid])),[valid]);
 const linked={...valid,link:'/app/contacts',icon:'info'};assert.deepEqual(Array.from(banner.renderableBanners([valid,linked])),[valid,linked]);
});
test('known notification icons remain valid and inherited map properties never render as pseudo-components',()=>{
 assert.equal(banner.getIcon(valid),'Bell');assert.equal(banner.getIcon({...valid,icon:'info'}),'Info');assert.equal(banner.getIcon({...valid,type:'unknown'}),'Bell');assert.equal(banner.getIcon({...valid,type:'constructor',icon:'__proto__'}),'Bell');assert.match(banner.getAccentColor('campaign_failed').icon,/red/);
});
test('valid notification click and dismiss callbacks retain existing behavior without opening real links',()=>{
 const from=header.indexOf('const handleNotificationClick ='),to=header.indexOf('if (isLoading || notifications.length',from);assert.ok(from>=0&&to>from);
 const calls=[];const callbacks=runInNewContext(stripTypeScriptTypes(header.slice(from,to))+'\n({handleNotificationClick,handleDismiss})',{setLocation:v=>calls.push(['internal',v]),window:{open:(...args)=>calls.push(['external',...args])},dismissMutation:{mutate:id=>calls.push(['dismiss',id])}});
 callbacks.handleNotificationClick({...valid,link:'/app/contacts'});callbacks.handleNotificationClick({...valid,link:'https://example.invalid/fixture'});callbacks.handleNotificationClick({...valid,link:null});callbacks.handleDismiss({stopPropagation:()=>calls.push(['stop'])},valid.id);
 assert.deepEqual(calls,[['internal','/app/contacts'],['external','https://example.invalid/fixture','_blank','noopener,noreferrer'],['stop'],['dismiss',valid.id]]);
 assert.match(header,/renderableBanners\(rawNotifications\)/);assert.match(header,/if \(isLoading \|\| notifications.length === 0\)/);
});
const start=analytics.indexOf('function verifiedAdminAnalytics('),end=analytics.indexOf('const timeRanges',start);assert.ok(start>=0&&end>start);
const verify=runInNewContext(stripTypeScriptTypes(analytics.slice(start,end))+'\nverifiedAdminAnalytics');
const metrics={totalUsers:10,totalCampaigns:2,totalCalls:3,successRate:66.7,qualifiedLeads:2,activeUsers:7,proPlanUsers:3,freePlanUsers:7,totalPhoneNumbers:2,totalContacts:4,totalKnowledgeBases:1,growthData:[{date:'Dec 25',users:1,calls:2,campaigns:0}],userGrowthPercent:-2.5,callGrowthPercent:0,campaignGrowthPercent:20};
test('valid real admin aggregate including negative growth and empty series remains intact',()=>{assert.equal(verify(metrics),metrics);const empty={...metrics,growthData:[],totalUsers:0};assert.equal(verify(empty),empty);});
test('malformed or missing analytics do not render invented values',()=>{for(const invalid of [null,{},[],{...metrics,userGrowthPercent:'1.2'},{...metrics,successRate:'98.5'},{...metrics,successRate:101},{...metrics,successRate:-1},{...metrics,campaignGrowthPercent:NaN},{...metrics,totalCalls:Infinity},{...metrics,totalUsers:-1},{...metrics,qualifiedLeads:.5},{...metrics,growthData:null},{...metrics,growthData:{}},{...metrics,growthData:[null]},{...metrics,growthData:[{...metrics.growthData[0],date:''}]},{...metrics,growthData:[{...metrics.growthData[0],calls:'2'}]}])assert.equal(verify(invalid),null);assert.doesNotMatch(analytics,/generateMockGrowthData|Math.random/);assert.match(analytics,/if \(isError \|\| !analytics\)/);assert.match(analytics,/const growthData = analytics.growthData/);});
const bell=read('client/src/components/NotificationBell.tsx');
const bellStart=bell.indexOf('type RenderableNotification'),bellEnd=bell.indexOf('export function NotificationBell',bellStart);
assert.ok(bellStart>=0&&bellEnd>bellStart);
const bellVerify=runInNewContext(stripTypeScriptTypes(bell.slice(bellStart,bellEnd))+'\n({isRenderableNotification,verifiedNotificationList,verifiedUnreadCount})',{Date});
const notification={id:'fixture-notification',type:'system',title:'Synthetic notice',message:'Safe test',isRead:false,link:null,createdAt:'2026-12-25T12:00:00Z'};
test('notification bell distinguishes malformed responses from real empty lists and preserves valid rows',()=>{
 for(const bad of [null,undefined,{}, {length:1},'invalid',42]){
  const list=bellVerify.verifiedNotificationList(bad);assert.equal(list.status,'unavailable');assert.equal(list.rows.length,0);
 }
 const empty=bellVerify.verifiedNotificationList([]);assert.equal(empty.status,'valid');assert.equal(empty.rows.length,0);
 const valid=[notification,{...notification,id:'other',link:'/app/contacts',createdAt:new Date('2026-12-25T12:00:00Z')}];
 assert.deepEqual(Array.from(bellVerify.verifiedNotificationList(valid).rows),valid);
 const bad=[null,{},[],{...notification,id:''},{...notification,id:42},{...notification,type:null},{...notification,title:[]},{...notification,message:{}},{...notification,isRead:'false'},{...notification,link:1},{...notification,createdAt:'invalid'},{...notification,createdAt:new Date(NaN)},{...notification,createdAt:null}];
 for(const row of bad){const list=bellVerify.verifiedNotificationList([row,notification]);assert.equal(list.status,'partial');assert.deepEqual(Array.from(list.rows),[notification]);}
 assert.equal(bellVerify.verifiedNotificationList(bad).status,'partial');
});
test('unread counts accept only known nonnegative safe integers and do not default to zero',()=>{
 for(const bad of [null,undefined,[],{}, {count:null},{count:'3'},{count:-1},{count:.5},{count:NaN},{count:Infinity},{count:Number.MAX_SAFE_INTEGER+1}])assert.equal(bellVerify.verifiedUnreadCount(bad),null);
 for(const count of [0,1,9,10,Number.MAX_SAFE_INTEGER])assert.equal(bellVerify.verifiedUnreadCount({count}),count);
 assert.match(bell,/unreadCount !== null && unreadCount > 0/);
 assert.match(bell,/unreadCount === null \|\| unreadCount === 0/);
 assert.match(bell,/Object.hasOwn\(iconMap, type\)/);
});
test('notification bell keeps valid internal and external link actions and read receipts',()=>{
 const start=bell.indexOf('const handleNotificationClick ='),end=bell.indexOf('const getNotificationIcon',start);assert.ok(start>=0&&end>start);
 const calls=[];const handle=runInNewContext(stripTypeScriptTypes(bell.slice(start,end))+'\nhandleNotificationClick',{markAsReadMutation:{mutate:id=>calls.push(['read',id])},setIsOpen:v=>calls.push(['open',v]),setLocation:v=>calls.push(['internal',v]),window:{open:(...args)=>calls.push(['external',...args])}});
 handle({...notification,link:'/app/contacts'});handle({...notification,isRead:true,link:'https://example.invalid/fixture'});handle({...notification,isRead:true,link:null});
 assert.deepEqual(calls,[['read',notification.id],['open',false],['internal','/app/contacts'],['open',false],['external','https://example.invalid/fixture','_blank','noopener,noreferrer']]);
 assert.match(bell,/deleteNotificationMutation.mutate\(notification.id\)/);assert.match(bell,/markAllAsReadMutation.mutate\(\)/);
});
