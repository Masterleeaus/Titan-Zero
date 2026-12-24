// #1154: native metric adaptation of donor vehicle-mpg.ts and vehicle-next-due.ts.
// e74cfa4523de1fc33fa7c7b867cc90accecc2923; blobs f44ac738640ff6989eb2e77c53fe072ce6779202, 5ba014180faf6e0302d00bcd6c98dde5315342b0.
// Advisory only; no dispatch, billing, scheduler or execution authority.
const DAY=86400000;
export function whole(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError('Invalid fleet integer');return v;}
export function isoDay(v){
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||v<'1900-01-01'||v>'2200-12-31')throw new TypeError('Invalid fleet date');
 return v;
}
export function isoInstant(v){
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v))throw new TypeError('Invalid UTC fuel timestamp');
 isoDay(v.slice(0,10));const d=new Date(v);
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,19)!==v.slice(0,19))throw new TypeError('Invalid UTC fuel timestamp');
 return d.toISOString();
}
const odo=v=>v===null?null:whole(v,0,10000000);
const round=v=>Math.round(v*10)/10;
function fuelRow(r){
 if(!r||typeof r.isFullTank!=='boolean'||typeof r.odometerSuspect!=='boolean')throw new TypeError('Invalid fuel record');
 return {...r,filledAt:isoInstant(r.filledAt),odometerKm:odo(r.odometerKm),fuelMl:whole(r.fuelMl,1,1000000)};
}
// Consecutive full-tank deltas, including partial fills. Unlike the donor,
// a suspect/missing reading invalidates its segment rather than silently dropping fuel.
// Same-time fills and odometer regressions also reset the baseline.
export function fuelSegments(rows){
 if(!Array.isArray(rows)||rows.length>500)throw new RangeError('Invalid fuel history');
 const logs=rows.map(fuelRow).sort((a,b)=>a.filledAt.localeCompare(b.filledAt));
 const segments=[];let start=null,last=null,ml=0;
 for(let i=0;i<logs.length;i++){
  const r=logs[i];
  if(r.odometerSuspect||r.odometerKm===null||logs[i-1]?.filledAt===r.filledAt||logs[i+1]?.filledAt===r.filledAt){start=null;last=null;ml=0;continue;}
  if(last!==null&&r.odometerKm<last){start=null;ml=0;}
  if(start!==null)ml+=r.fuelMl;
  if(r.isFullTank){
   if(start!==null&&r.odometerKm>start&&ml>0){
    const km=r.odometerKm-start,litres=ml/1000;
    segments.push({startOdometerKm:start,endOdometerKm:r.odometerKm,distanceKm:km,fuelMl:ml,kmPerLitre:round(km/litres),litresPer100Km:round(litres*100/km),closedAt:r.filledAt});
   }
   start=r.odometerKm;ml=0;
  }
  last=r.odometerKm;
 }
 return segments;
}
export function summariseFuel(rows,lastN=5){
 whole(lastN,1,50);const segments=fuelSegments(rows),tail=segments.slice(-lastN);
 const km=tail.reduce((n,s)=>n+s.distanceKm,0),ml=tail.reduce((n,s)=>n+s.fuelMl,0);
 return {segments,latest:segments.at(-1)??null,rolling:km&&ml?{distanceKm:km,fuelMl:ml,kmPerLitre:round(km/(ml/1000)),litresPer100Km:round((ml/1000)*100/km)}:null};
}
function addMonths(day,months){
 const d=new Date(isoDay(day)+'T00:00:00Z'),n=d.getUTCDate();
 d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+whole(months,1,120));
 const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
 d.setUTCDate(Math.min(last,n));return isoDay(d.toISOString().slice(0,10));
}
function days(a,b){return (Date.parse(isoDay(b))-Date.parse(isoDay(a)))/DAY;}
function status(remaining,windows,unknown=false){
 if(remaining.some(v=>v!==null&&v<0))return 'overdue';
 if(remaining.some((v,i)=>v!==null&&v<=windows[i]))return 'due_soon';
 return unknown||remaining.every(v=>v===null)?'unknown':'ok';
}
export function serviceDue({schedule,records,currentOdometerKm,today,soonKm=800,soonDays=14}){
 isoDay(today);odo(currentOdometerKm);whole(soonKm,0,100000);whole(soonDays,0,365);
 if(!schedule||typeof schedule.serviceType!=='string'||!schedule.serviceType||typeof schedule.isActive!=='boolean'||!Array.isArray(records)||records.length>500)throw new TypeError('Invalid service schedule');
 const intervalKm=schedule.intervalKm===null?null:whole(schedule.intervalKm,1,1000000);
 const intervalMonths=schedule.intervalMonths===null?null:whole(schedule.intervalMonths,1,120);
 if(intervalKm===null&&intervalMonths===null)throw new TypeError('No service interval');
 if(!schedule.isActive)return {serviceType:schedule.serviceType,status:'inactive',dueOdometerKm:null,dueDate:null,kmRemaining:null,daysRemaining:null};
 const relevant=records.filter(r=>r.serviceType===schedule.serviceType).map(r=>{
  if(typeof r.odometerSuspect!=='boolean')throw new TypeError('Invalid service record');
  return {...r,servicedOn:isoDay(r.servicedOn),odometerKm:odo(r.odometerKm)};
 }).filter(r=>r.servicedOn<=today&&!r.odometerSuspect).sort((a,b)=>b.servicedOn.localeCompare(a.servicedOn)||(b.odometerKm??-1)-(a.odometerKm??-1));
 const last=relevant[0];
 // All non-suspect distance observations on the latest service day must agree.
 // A grouped row can carry a conflict from SQL; raw rows must obey the same rule.
 const latestDay=last?relevant.filter(r=>r.servicedOn===last.servicedOn):[];
 const readings=new Set(latestDay.filter(r=>r.odometerKm!==null).map(r=>r.odometerKm));
 const baseline=latestDay.some(r=>r.odometerConflict===true)||readings.size!==1?null:[...readings][0];
 // No service history is unknown, not a fabricated due date.
 const dueOdometerKm=intervalKm!==null&&baseline!==null?baseline+intervalKm:null;
 const dueDate=intervalMonths!==null&&last?addMonths(last.servicedOn,intervalMonths):null;
 const kmRemaining=dueOdometerKm!==null&&currentOdometerKm!==null&&currentOdometerKm>=baseline?dueOdometerKm-currentOdometerKm:null;
 const daysRemaining=dueDate===null?null:days(today,dueDate);
 return {serviceType:schedule.serviceType,dueOdometerKm,dueDate,kmRemaining,daysRemaining,status:status([kmRemaining,daysRemaining],[soonKm,soonDays],(intervalKm!==null&&kmRemaining===null)||(intervalMonths!==null&&daysRemaining===null))};
}
export function renewalDue({renewal,today,soonDays=30}){
 isoDay(today);whole(soonDays,0,365);
 if(!renewal||typeof renewal.isActive!=='boolean')throw new TypeError('Invalid renewal');
 const daysRemaining=days(today,renewal.dueOn);
 return {daysRemaining,status:renewal.isActive?status([daysRemaining],[soonDays]):'inactive'};
}
