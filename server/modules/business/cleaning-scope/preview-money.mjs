import {snapshotServicePrice} from '../service-pricing.mjs';
import {integer} from './validation.mjs';
const max=2147483647n;
const bounded=n=>{if(n<0n||n>max)throw RangeError('Planning amount exceeds supported range');return Number(n);};
export function previewMoney(co,service,tasks,discountBps,minimumCents){
 integer(discountBps,0,10000);
 // Service base duration remains authoritative. Task extra minutes are incremental.
 const duration=service.durationMinutes+tasks.reduce((sum,t)=>sum+t.extraMinutes*t.quantity,0);
 const base=snapshotServicePrice(co,service,duration);
 const extras=tasks.reduce((sum,t)=>sum+BigInt(t.extraCents)*BigInt(t.quantity),0n);
 const scoped=BigInt(base.subtotalCents)+extras;bounded(scoped);
 const discount=(scoped*BigInt(discountBps)+5000n)/10000n;
 const net=scoped-discount,min=BigInt(minimumCents??0),subtotal=net<min?min:net;
 return {currency:base.currency,baseCents:base.subtotalCents,extraCents:bounded(extras),scopedCents:bounded(scoped),discountCents:bounded(discount),minimumApplied:subtotal>net,subtotalCents:bounded(subtotal),durationMinutes:duration,taxCents:null,totalCents:null};
}
