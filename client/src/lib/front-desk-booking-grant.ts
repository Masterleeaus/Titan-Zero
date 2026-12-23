/** Client receipt validation only. Native identity + database pairing remains authoritative. */
export type BookingGrant = {allowed:boolean;revision:string;pairedAt:string;companyId:string;connectionId:string;actorId:string};
export type BookingGrantChange = {allowed:boolean;revision:string};
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION=/^-?\d{1,16}(?:\.\d{1,6})?:(?:none|-?\d{1,16}(?:\.\d{1,6})?)$/;
export function verifyBookingGrant(value:unknown,companyId:string,connectionId:string,pairedAt:string|null,actorId:string):BookingGrant {
  if(!value||typeof value!=="object"||!ID.test(companyId)||!ID.test(connectionId)||!pairedAt||!actorId)throw new Error("Booking grant unavailable");
  const row=value as Record<string,unknown>;
  if(row.companyId!==companyId||row.connectionId!==connectionId||row.pairedAt!==pairedAt||row.actorId!==actorId||
    typeof row.allowed!=="boolean"||typeof row.revision!=="string"||!REVISION.test(row.revision))throw new Error("Booking grant or pairing changed. Refresh connected sites.");
  return {allowed:row.allowed,revision:row.revision,pairedAt,companyId,connectionId,actorId};
}
function revisionStamp(value:string):bigint|null {
  if(value==="none")return null;
  const negative=value.startsWith("-");
  const [whole,decimal=""]=value.replace(/^-/,"").split(".");
  const micros=BigInt(whole)*1000000n+BigInt(decimal.padEnd(6,"0"));
  return negative?-micros:micros;
}
export function verifyBookingGrantSave(value:unknown,previous:BookingGrant,change:BookingGrantChange):BookingGrant {
  const saved=verifyBookingGrant(value,previous.companyId,previous.connectionId,previous.pairedAt,previous.actorId);
  const changed=change.allowed!==previous.allowed;
  const priorStamp=revisionStamp(previous.revision.split(":")[1]);
  const nextStamp=revisionStamp(saved.revision.split(":")[1]);
  const validRevision=changed ? nextStamp!==null&&(priorStamp===null||nextStamp>priorStamp) : saved.revision===previous.revision;
  if(change.revision!==previous.revision||saved.allowed!==change.allowed||
    saved.revision.split(":")[0]!==previous.revision.split(":")[0]||!validRevision)throw new Error("Booking grant save could not be confirmed. Reload before trying again.");
  return saved;
}
