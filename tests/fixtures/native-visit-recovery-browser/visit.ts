import { prepareNativeVisit, readNativeVisitMarker, confirmNativeVisit, sameNativeVisitMarker } from "../../../client/src/lib/native-visit-recovery";
const companyId="11111111-1111-1111-1111-111111111111",jobId="22222222-2222-2222-2222-222222222222";
const scope={companyId,actorId:"synthetic-native-visit-owner"};
const interval={start:"2027-01-05T00:00:00Z",end:"2027-01-05T01:00:00Z"};
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message);}
async function run(){
  check(!!navigator.locks,"Web Locks unavailable");
  check(!!crypto.subtle,"digest unavailable");
  const [a,b]=await Promise.all([prepareNativeVisit(localStorage,scope,jobId,interval,null),prepareNativeVisit(localStorage,scope,jobId,interval,null)]);
  check(a.key===b.key,"concurrent native operations generated different recovery keys");
  check(sameNativeVisitMarker(readNativeVisitMarker(localStorage,scope),a),"persisted marker not readable");
  await confirmNativeVisit(localStorage,scope,a);
  let rejected=false;
  try{await prepareNativeVisit(localStorage,scope,jobId,interval,b);}catch{rejected=true;}
  check(rejected&&readNativeVisitMarker(localStorage,scope)===null,"delayed retry allocated new key");
  const next=await prepareNativeVisit(localStorage,scope,jobId,interval,null);
  check(next.key!==a.key,"distinct deliberate operation reused prior key");
  rejected=false;
  try{await confirmNativeVisit(localStorage,scope,b);}catch{rejected=true;}
  check(rejected&&sameNativeVisitMarker(readNativeVisitMarker(localStorage,scope),next),"old confirmation cleared newer marker");
  await confirmNativeVisit(localStorage,scope,next);
  check(readNativeVisitMarker(localStorage,scope)===null,"confirmed marker remained");
}
void run().then(()=>console.log("NATIVE_VISIT_RECOVERY_BROWSER_PASS"),e=>console.error("NATIVE_VISIT_RECOVERY_BROWSER_FAIL: "+String(e)));
