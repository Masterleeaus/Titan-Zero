// Donor month-range.ts, adapted to explicit UTC windows; no host timezone assumption.
export function monthRange(month){
 if(typeof month!=='string'||!/^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$/.test(month))throw TypeError('Invalid reporting month');
 const [y,m]=month.split('-').map(Number);
 return Object.freeze({month,start:new Date(Date.UTC(y,m-1,1)).toISOString(),end:new Date(Date.UTC(y,m,1)).toISOString(),timezone:'UTC'});
}
export function reportPage(input={}){
 const {offset=0,limit=50}=input;
 if(!Number.isInteger(offset)||offset<0||offset>100000||!Number.isInteger(limit)||limit<1||limit>100)throw TypeError('Invalid report page');
 return {offset,limit};
}
