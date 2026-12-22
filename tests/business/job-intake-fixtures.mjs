export const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),co=id(1),jobId=id(2);
export const q1={id:id(3),label:'Pets present?',type:'boolean',required:true,options:[],condition:null};
export const q2={id:id(4),label:'Pet arrangements',type:'text',required:true,options:[],condition:{questionId:q1.id,equals:true}};
export const config={name:'Regular cleaning intake',category:'regular',description:'Confirm site requirements',questions:[q1,q2],active:true};
export const template={id:id(5),companyId:co,templateId:id(6),version:1,actorId:'owner',config};
export const assessment={id:id(7),companyId:co,jobId,version:1,templateRevisionId:template.id,actorId:'owner',answers:{[q1.id]:false},decision:'approved',reason:'Confirmed'};
