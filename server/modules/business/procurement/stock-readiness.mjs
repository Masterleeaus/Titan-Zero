import {quantity,quantityText,requireIds,id} from './validation.mjs';
// Behavioral reference: donor inventory/runtime/reorder-recommendations.mjs and domain/supply.ts.
// A recorded threshold is not a target stock level or a purchase authorization.
export function reorderPreview(row){
 requireIds(row.companyId,row.id);
 const onHand=quantity(row.quantity),threshold=quantity(row.reorderLevel);
 return Object.freeze({status:onHand<=threshold?'review_replenishment':'sufficient_recorded_stock',
  shortfallToThreshold:quantityText(Math.max(0,threshold-onHand)),targetStock:null,
  purchaseAuthorized:false,automaticOrderAuthorized:false});
}
export function materialAvailability(line,stock,{aggregateJobDemand=false}={}){
 requireIds(line.companyId,line.id);
 if(!Array.isArray(stock))throw TypeError('Invalid inventory snapshot');
 const clean=v=>typeof v==='string'?v.trim().toLowerCase():'';
 if(!line.unitLabel||!clean(line.unitLabel))return {status:'unit_unconfirmed',inventoryId:null,available:null,shortfall:null,reservationAuthorized:false};
 const scoped=stock.filter(row=>{if(row.companyId!==line.companyId||!id(row.id))throw Error('Inventory scope mismatch');return true;});
 const sku=clean(line.sku),unit=clean(line.unitLabel);
 const matches=scoped.filter(row=>clean(row.unitLabel)===unit&&(sku?clean(row.sku)===sku:clean(row.name)===clean(line.name)));
 if(matches.length!==1)return {status:matches.length?'ambiguous_match':'no_matching_record',inventoryId:null,available:null,shortfall:null,reservationAuthorized:false};
 const row=matches[0],available=quantity(row.quantity);
 const demand=aggregateJobDemand?decimalMilli(row.demand):BigInt(quantity(line.quantity,true));
 const shortfall=demand>BigInt(available)?demand-BigInt(available):0n;
 return {status:shortfall===0n?'recorded_stock_sufficient':'recorded_stock_shortfall',inventoryId:row.id,available:quantityText(available),shortfall:(shortfall/1000n)+'.'+String(shortfall%1000n).padStart(3,'0'),reservationAuthorized:false};
}

function decimalMilli(value){
 if(typeof value!=='string'||!/^\d+(?:\.\d{1,3})?$/.test(value))throw Error('Invalid aggregate inventory demand');
 const [whole,fraction='']=value.split('.');
 return BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'));
}
