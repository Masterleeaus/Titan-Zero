export const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),co=id(1),actor=id(2);
export const date='2026-12-19',timezone='UTC',start=date+'T00:00:00Z',end='2026-12-20T00:00:00Z',observedAt=date+'T12:00:00Z';
export const visit=(n,from,to,extra={})=>({id:id(n),jobId:id(100),companyId:co,assignedUserId:actor,title:'Cleaning',status:'scheduled',jobStatus:'scheduled',scheduledStart:date+'T'+from+':00Z',scheduledEnd:date+'T'+to+':00Z',arrivedAt:null,completedAt:null,...extra});
export const row=visits=>({companyId:co,actorId:actor,start,end,observedAt,visits});
