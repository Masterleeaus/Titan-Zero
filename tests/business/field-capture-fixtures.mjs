export const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),co=id(1),j=id(2),now='2026-12-19T00:00:00.000Z';
export const note={id:id(3),companyId:co,jobId:j,actorId:'owner',source:'manual_note',originalText:'I promised to confirm the date.',visitId:null,consentConfirmed:true,createdAt:now};
export const input={id:id(4),expectedVersion:0,action:'confirm',title:'Confirm date',dueAt:'2026-12-18T00:00:00.000Z',reason:'Reviewed original'};
export const review={id:input.id,companyId:co,jobId:j,captureId:note.id,actorId:'owner',version:1,action:'confirm',state:'confirmed',title:input.title,dueAt:input.dueAt,reason:input.reason,snoozedUntil:null,recordedAt:now};
