// Donor report export.ts RFC4180 pattern, with formula-injection defense and unknown preservation.
type Cell=string|number|null;
export function csvField(value:Cell):string{
 if(value===null)return "";
 let text=String(value);
 if(typeof value==="string"){let i=0;while(i<text.length&&(text.charCodeAt(i)<32||/\s/.test(text[i])))i++;if("=+@-".includes(text[i]??"\uFFFF")||["\t","\r","\n"].includes(text[0]))text="'"+text;}
 return '"'+text.replace(/"/g,'""')+'"';
}
export function reportCsv(headers:readonly string[],rows:readonly (readonly Cell[])[]):string{
 if(rows.length>1000||rows.some(row=>row.length!==headers.length))throw Error("Invalid CSV rows");
 return [headers.map(csvField).join(","),...rows.map(row=>row.map(csvField).join(","))].join("\r\n")+"\r\n";
}
export function saveReportCsv(csv:string,name:string){
 if(!/^[a-z0-9_-]+\.csv$/.test(name))throw Error("Invalid report filename");
 const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");
 try{a.href=url;a.download=name;document.body.appendChild(a);a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
