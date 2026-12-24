/** Client receipt validation only; native actor, tenant and pairing checks remain authoritative. */
export type PaidGrant = {assistant:boolean;team:boolean;revision:string;pairedAt:string;companyId:string;actorId:string;connectionId:string};
export type PaidGrantChange = {assistant:boolean;team:boolean;revision:string};
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION=/^-?\d{1,16}(?:\.\d{1,6})?:(?:none|-?\d{1,16}(?:\.\d{1,6})?)$/;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export function verifyPaidGrant(value:unknown,companyId:string,actorId:string,connectionId:string,pairedAt:string|null):PaidGrant {
  if(!record(value)||!ID.test(companyId)||!ID.test(connectionId)||!actorId||!pairedAt||
    value.companyId!==companyId||value.actorId!==actorId||value.connectionId!==connectionId||!record(value.grant))throw Error("Site permissions unavailable. Refresh connected sites.");
  const grant=value.grant;
  if(grant.pairedAt!==pairedAt||typeof grant.assistant!=='boolean'||typeof grant.team!=='boolean'||
    typeof grant.revision!=='string'||!REVISION.test(grant.revision))throw Error("Site pairing changed. Refresh connected sites.");
  return {assistant:grant.assistant,team:grant.team,revision:grant.revision,pairedAt,companyId,actorId,connectionId};
}
function stamp(value:string):bigint|null {
  if(value==='none')return null;
  const negative=value.startsWith('-');
  const [whole,decimal='']=value.replace(/^-/,'').split('.');
  const micros=BigInt(whole)*1000000n+BigInt(decimal.padEnd(6,'0'));
  return negative?-micros:micros;
}
export function verifyPaidGrantSave(value:unknown,previous:PaidGrant,change:PaidGrantChange):PaidGrant {
  const saved=verifyPaidGrant(value,previous.companyId,previous.actorId,previous.connectionId,previous.pairedAt);
  const [beforePair,beforeStamp]=previous.revision.split(':'),[afterPair,afterStamp]=saved.revision.split(':');
  const prior=stamp(beforeStamp),next=stamp(afterStamp);
  const changed=change.assistant!==previous.assistant||change.team!==previous.team;
  const validRevision=changed?next!==null&&(prior===null||next>prior):saved.revision===previous.revision;
  if(change.revision!==previous.revision||saved.assistant!==change.assistant||saved.team!==change.team||beforePair!==afterPair||!validRevision)
    throw Error("Site permission save could not be confirmed. Reload before trying again.");
  return saved;
}
