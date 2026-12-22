export const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),co=id(1),observedAt='2026-12-19T12:00:00.000Z';
export const job={id:id(2),companyId:co,linkKind:'job',linkId:id(2),title:'Cleaning'};
export const envelope=items=>({companyId:co,observedAt,items});
