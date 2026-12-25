// #1153/#1154: owner/admin workspace for the asset register and vehicle fuel and service logs.
// Shown only when VITE_BUSINESS_ASSETS_ENABLED is true; fleet panels also need VITE_BUSINESS_FLEET_ENABLED.
// A save whose result is unknown keeps its exact attempt (same id and body), so Retry can only replay that
// record and never creates a second one; entered values are cleared only after a confirmed save.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ASSET_CONDITIONS, ASSET_TYPES, ASSET_TYPE_LABELS, assetPaging, assetScope, changeCondition, latestRequests, listAssets, litresToMl, runAttemptDiscard, runAttemptSave,
  attemptKey, odometer, prepareFuel, prepareRegistration, prepareService, readAttempt, readFleet, recordFuel, recordService, registerAsset, serviceTypeKey,
  type Asset, type AssetScope, type AttemptKind, type AttemptLock, type FleetOverview,
} from "@/lib/asset-register-client";
import { custodyHistory, maintenancePlans, eligibleJobs, eligibleVisits, saveAssetExtension } from "@/lib/asset-extension-api";
import { issueEligible, returnEligible, optionalInterval, validDay, returnConditions, type ReturnCondition, type CustodyAttempt, type MaintenanceAttempt } from "@/lib/asset-extension-contract";

const fleetEnabled = import.meta.env.VITE_BUSINESS_FLEET_ENABLED === "true";
const today = () => new Date().toISOString().slice(0, 10);
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const newId = () => crypto.randomUUID();

// Web Locks coordinate saves and discards between tabs; without them nothing is sent.
const browserLock: AttemptLock | null = typeof navigator !== "undefined" && navigator.locks
  ? (key, work) => navigator.locks.request(key, { mode: "exclusive", ifAvailable: true }, (lock) => (lock ? work() : null))
  : null;

/** Runs one save for a fixed attempt. The attempt is journaled in local storage under a cross-tab lock until the
 * server confirms it, so leaving, remounting or another tab can only retry the same record. Returns true only on a
 * confirmed save. The ref lock stops a second submit in this tab before state updates. */
function useAttempt<A>(scope: AssetScope, kind: AttemptKind, assetId?: string) {
  const key = attemptKey(scope.companyId, scope.actorId, kind, assetId);
  // The exact journal text this tab has seen; a discard only ever removes that text.
  const [initial] = useState(() => {
    try { const raw = localStorage.getItem(key); return { raw, ...readAttempt<A>(localStorage, key, kind) }; }
    catch { return { raw: null, attempt: null, unreadable: true }; }
  });
  const [observedRaw, setObservedRaw] = useState<string | null>(initial.raw);
  const [pending, setPending] = useState<A | null>(initial.attempt);
  // "cleanup": the server confirmed the save but this browser couldn't remove its note, so there is nothing to retry.
  const [mode, setMode] = useState<"unconfirmed" | "cleanup">("unconfirmed");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initial.unreadable ? "A saved attempt in this browser could not be read." : "");
  const running = useRef(false);
  async function guarded<T>(work: () => Promise<T>): Promise<T | null> {
    if (running.current) return null;
    running.current = true; setBusy(true);
    try { return await work(); } finally { running.current = false; setBusy(false); }
  }
  function observe(out: { pending: A | null; raw?: string | null }) {
    setPending(out.pending);
    if (out.raw !== undefined) setObservedRaw(out.raw);
  }
  async function save(attempt: A, send: (a: A) => Promise<unknown>): Promise<boolean> {
    const out = await guarded(() => runAttemptSave({ store: localStorage, key, kind, attempt, send, lock: browserLock }));
    if (!out) return false;
    observe(out);
    setMode(out.status === "saved_cleanup_failed" ? "cleanup" : "unconfirmed");
    switch (out.status) {
      case "saved": setError(""); return true;
      case "saved_cleanup_failed": setError(""); return true;
      case "failed": setError(message(out.error)); return false;
      case "conflict": setError(out.pending ? "Another tab has an unconfirmed save for this record. Retry or discard that one first." : "A saved attempt in this browser could not be read. Check the list, then dismiss it."); return false;
      case "busy": setError("Another tab is saving this record right now. Wait for it to finish, then refresh."); return false;
      case "unavailable": setError("This browser can't coordinate saves between tabs, so nothing was sent. Use a current browser."); return false;
      default: setError("This browser can't keep a copy of the save, so nothing was sent. Check browser storage and try again."); return false;
    }
  }
  async function discard() {
    const out = await guarded(() => runAttemptDiscard({ store: localStorage, key, kind, observedRaw, shown: pending, lock: browserLock }));
    if (!out) return;
    observe(out);
    if (out.status === "discarded") { setError(""); setMode("unconfirmed"); }
    else if (out.status === "changed") { setMode("unconfirmed"); setError(out.raw === null ? "" : out.pending ? "This record changed in another tab. Check it before discarding." : "A saved attempt in this browser could not be read. Check the list, then dismiss it."); }
    else if (out.status === "busy") setError("Another tab is saving this record right now. Try again shortly.");
    else setError("This browser couldn't remove its note of the save, so it is kept. Check browser storage and try again.");
  }
  // Anything still in the journal that this tab knows about keeps the form locked until it is retried or discarded.
  return { pending, mode, busy, error, save, discard: () => void discard(), locked: busy || pending !== null || observedRaw !== null };
}

function PendingNotice({ pending, mode, error, busy, discard, children }: { pending: unknown; mode: "unconfirmed" | "cleanup"; error: string; busy: boolean; discard: () => void; children: ReactNode }) {
  if (!pending && !error) return null;
  const cleanup = !!pending && mode === "cleanup";
  return <div role="alert" className="text-sm space-y-2 sm:col-span-full">
    {error && <p>{error}</p>}
    {cleanup ? <p>Saved. This browser couldn't remove its note of the save; dismiss it to continue.</p>
      : pending ? <p>A save from this browser wasn't confirmed, so it may or may not have been recorded. Retry sends the same record again; discard it only after checking the list.</p> : null}
    <div className="flex gap-2">{pending && !cleanup ? children : null}<Button type="button" variant="ghost" disabled={busy} onClick={discard}>{pending && !cleanup ? "Discard after checking" : "Dismiss"}</Button></div>
  </div>;
}

function RegisterForm({ scope, saved }: { scope: AssetScope; saved: () => void }) {
  const [assetType, setAssetType] = useState<string>("equipment");
  const [name, setName] = useState("");
  const [serial, setSerial] = useState("");
  const [condition, setCondition] = useState<string>("unknown");
  const a = useAttempt<ReturnType<typeof prepareRegistration>>(scope, "register");
  const locked = a.locked;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (locked || !name.trim()) return;
    if (await a.save(prepareRegistration({ assetType, name, serialNumber: serial || null, conditionState: condition }, newId), (x) => registerAsset(scope, x))) { setName(""); setSerial(""); saved(); }
  }
  async function retry() { if (a.pending && await a.save(a.pending, (x) => registerAsset(scope, x))) { setName(""); setSerial(""); saved(); } }
  return <form onSubmit={submit} className="grid gap-3 sm:grid-cols-5 items-end" aria-label="Register an asset">
    <Label className="grid gap-1">Type<select className="h-9 rounded-md border px-2" value={assetType} disabled={locked} onChange={(e) => setAssetType(e.target.value)}>{ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}</option>)}</select></Label>
    <Label className="grid gap-1">Name<Input value={name} maxLength={200} required disabled={locked} onChange={(e) => setName(e.target.value)} placeholder="Carpet extractor" /></Label>
    <Label className="grid gap-1">Serial number<Input value={serial} maxLength={128} disabled={locked} onChange={(e) => setSerial(e.target.value)} placeholder="Optional" /></Label>
    <Label className="grid gap-1">Condition<select className="h-9 rounded-md border px-2" value={condition} disabled={locked} onChange={(e) => setCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}</select></Label>
    <Button type="submit" disabled={locked || !name.trim()}>Register asset</Button>
    <PendingNotice pending={a.pending} mode={a.mode} error={a.error} busy={a.busy} discard={a.discard}><Button type="button" disabled={a.busy} onClick={() => void retry()}>Retry saving</Button></PendingNotice>
  </form>;
}

function FleetPanel({ scope, asset }: { scope: AssetScope; asset: Asset }) {
  const [data, setData] = useState<FleetOverview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [litres, setLitres] = useState(""); const [fuelKm, setFuelKm] = useState(""); const [full, setFull] = useState(true);
  const [serviceLabel, setServiceLabel] = useState(""); const [serviceKm, setServiceKm] = useState(""); const [servicedOn, setServicedOn] = useState(today());
  const fuel = useAttempt<ReturnType<typeof prepareFuel>>(scope, "fuel", asset.id), service = useAttempt<ReturnType<typeof prepareService>>(scope, "service", asset.id);
  const latest = useRef(latestRequests());
  const load = async () => {
    const n = latest.current.begin(); setLoadError("");
    try { const next = await readFleet(scope, asset.id, today()); if (latest.current.isCurrent(n)) setData(next); }
    catch (e) { if (latest.current.isCurrent(n)) setLoadError(message(e) + " Use Refresh to try again."); }
  };
  useEffect(() => { void load(); }, [asset.id]);
  const fuelMl = litresToMl(litres), fuelOdo = odometer(fuelKm), serviceOdo = odometer(serviceKm), serviceType = serviceTypeKey(serviceLabel);
  const inactive = ["retired","lost"].includes(asset.lifecycleState);
  const fuelLocked = fuel.locked || inactive, serviceLocked = service.locked || inactive;
  const sendFuel = (x: ReturnType<typeof prepareFuel>) => recordFuel(scope, asset.id, x), sendService = (x: ReturnType<typeof prepareService>) => recordService(scope, asset.id, x);
  const afterFuel = (ok: boolean) => { if (ok) { setLitres(""); setFuelKm(""); void load(); } };
  const afterService = (ok: boolean) => { if (ok) { setServiceLabel(""); setServiceKm(""); void load(); } };
  return <div className="space-y-3 border-t pt-3">
    {inactive && <p role="status" className="text-sm">This vehicle is retired or lost; new fuel and service records cannot be added. Existing unconfirmed records can still be reconciled.</p>}
    {loadError && <p role="alert" className="text-sm">{loadError} <Button size="sm" variant="ghost" onClick={() => void load()}>Refresh</Button></p>}
    {data && <div className="text-sm space-y-1">
      <p>Odometer: {data.currentOdometerKm === null ? "not known yet" : `${data.currentOdometerKm.toLocaleString()} km`}</p>
      <p>Fuel use: {data.fuel.rolling ? `${data.fuel.rolling.litresPer100Km} L/100 km over the last ${data.fuel.rolling.distanceKm.toLocaleString()} km` : "needs two full-tank fills with odometer readings"}</p>
      {data.serviceDues.map((d) => <p key={d.serviceType}>Service {d.serviceType.replace(/_/g, " ")}: {d.status}{d.dueDate ? `, due ${d.dueDate}` : ""}{d.dueOdometerKm !== null ? ` or at ${d.dueOdometerKm.toLocaleString()} km` : ""}</p>)}
      {data.renewalDues.map((r) => <p key={r.renewalType}>Renewal {r.renewalType.replace(/_/g, " ")}: {r.status}, due {r.dueOn}</p>)}
    </div>}
    <form className="grid gap-2 sm:grid-cols-4 items-end" aria-label="Record fuel" onSubmit={(e) => { e.preventDefault(); if (!fuelLocked && fuelMl && fuelOdo !== undefined) void fuel.save(prepareFuel({ odometerKm: fuelOdo, fuelMl, isFullTank: full }, new Date(), newId), sendFuel).then(afterFuel); }}>
      <Label className="grid gap-1">Litres<Input inputMode="decimal" value={litres} disabled={fuelLocked} onChange={(e) => setLitres(e.target.value)} /></Label>
      <Label className="grid gap-1">Odometer km<Input inputMode="numeric" value={fuelKm} disabled={fuelLocked} onChange={(e) => setFuelKm(e.target.value)} placeholder="Optional" /></Label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={full} disabled={fuelLocked} onChange={(e) => setFull(e.target.checked)} />Full tank</label>
      <Button type="submit" variant="outline" disabled={fuelLocked || !fuelMl || fuelOdo === undefined}>Record fuel</Button>
      <PendingNotice pending={fuel.pending} mode={fuel.mode} error={fuel.error} busy={fuel.busy} discard={fuel.discard}><Button type="button" disabled={fuel.busy} onClick={() => { if (fuel.pending) void fuel.save(fuel.pending, sendFuel).then(afterFuel); }}>Retry saving</Button></PendingNotice>
    </form>
    <form className="grid gap-2 sm:grid-cols-4 items-end" aria-label="Record a service" onSubmit={(e) => { e.preventDefault(); if (!serviceLocked && serviceType && serviceOdo !== undefined && servicedOn) void service.save(prepareService({ servicedOn, serviceType, odometerKm: serviceOdo }, newId), sendService).then(afterService); }}>
      <Label className="grid gap-1">Service<Input value={serviceLabel} maxLength={64} disabled={serviceLocked} onChange={(e) => setServiceLabel(e.target.value)} placeholder="Oil change" /></Label>
      <Label className="grid gap-1">Date<Input type="date" value={servicedOn} max={today()} disabled={serviceLocked} onChange={(e) => setServicedOn(e.target.value)} /></Label>
      <Label className="grid gap-1">Odometer km<Input inputMode="numeric" value={serviceKm} disabled={serviceLocked} onChange={(e) => setServiceKm(e.target.value)} placeholder="Optional" /></Label>
      <Button type="submit" variant="outline" disabled={serviceLocked || !serviceType || serviceOdo === undefined || !servicedOn}>Record service</Button>
      <PendingNotice pending={service.pending} mode={service.mode} error={service.error} busy={service.busy} discard={service.discard}><Button type="button" disabled={service.busy} onClick={() => { if (service.pending) void service.save(service.pending, sendService).then(afterService); }}>Retry saving</Button></PendingNotice>
    </form>
    {maintenanceEnabled && <MaintenancePanel scope={scope} asset={asset} refresh={() => void load()} />}
  </div>;
}

// Separate optional panels; do not query their endpoints until an owner opens one.
const custodyEnabled = import.meta.env?.VITE_BUSINESS_ASSET_CUSTODY_ENABLED === "true";
const maintenanceEnabled = fleetEnabled && import.meta.env?.VITE_BUSINESS_FLEET_MAINTENANCE_CONFIG_ENABLED === "true";
function useExtensionRead<T>(key: string | null, read: () => Promise<T>) {
  const [state, setState] = useState<{key: string | null; data: T | null; error: string; busy: boolean}>({key: null,data:null,error:"",busy:false});
  const [revision,setRevision] = useState(0);
  const sequence=useRef(0);
  useEffect(() => {
    let active = true; const generation=++sequence.current;
    if (key === null) { setState({key,data:null,error:"",busy:false}); return; }
    setState({key,data:null,error:"",busy:true});
    void read().then(data => { if(active&&sequence.current===generation) setState({key,data,error:"",busy:false}); }, e => { if(active&&sequence.current===generation) setState({key,data:null,error:message(e),busy:false}); });
    return () => { active = false; };
  }, [key,revision]);
  return {...(state.key===key?state:{key,data:null,error:"",busy:key!==null}),refresh:()=>{sequence.current++;setState({key,data:null,error:"",busy:key!==null});setRevision(v=>v+1);}};
}
function ExtensionLoad({busy,error,refresh}:{busy:boolean;error:string;refresh:()=>void}) {
  return <div className="flex flex-wrap items-center gap-2 text-sm"><Button type="button" size="sm" variant="outline" disabled={busy} onClick={refresh}>Refresh</Button>{busy&&<span role="status">Checking current records…</span>}{error&&<span role="alert">{error} No current record verified.</span>}</div>;
}
function extensionPending(scope:AssetScope,assetId:string,kind:"custody"|"maintenance") {
  try { return localStorage.getItem(attemptKey(scope.companyId,scope.actorId,kind,assetId))!==null; } catch { return false; }
}
function CustodyPanel({scope,asset,refresh}:{scope:AssetScope;asset:Asset;refresh:()=>void}) {
  const [offset,setOffset]=useState(0),[job,setJob]=useState(""),[visit,setVisit]=useState(""),[returnId,setReturnId]=useState(""),[condition,setReturnCondition]=useState<ReturnCondition>("unknown");
  const journal=useAttempt<CustodyAttempt>(scope,"custody",asset.id);
  const history=useExtensionRead(scope.companyId+":"+asset.id+":"+offset,()=>custodyHistory(scope,asset.id,offset));
  const canIssue=issueEligible(asset);
  const jobs=useExtensionRead(canIssue?scope.companyId+":"+scope.actorId:null,()=>eligibleJobs(scope));
  const jobValid=!!jobs.data?.rows.some(j=>j.id===job);
  const visits=useExtensionRead(canIssue&&jobValid?job:null,()=>eligibleVisits(scope,job));
  const visitValid=visit===""||!!visits.data?.rows.some(v=>v.id===visit);
  const active=history.data?.rows.find(r=>r.returnedAt===null);
  const readyIssue=canIssue&&offset===0&&!!history.data&&!active&&jobValid&&visitValid&&!journal.locked;
  const readyReturn=!!active&&returnEligible(asset,active)&&returnId===active.id&&!journal.locked;
  async function save(attempt:CustodyAttempt){
    if(await journal.save(attempt,x=>saveAssetExtension(scope,asset.id,x))){setJob("");setVisit("");setReturnId("");setReturnCondition("unknown");setOffset(0);history.refresh();refresh();}
  }
  return <section className="border-t pt-3 space-y-3" aria-label="Equipment custody">
    <h3 className="font-medium">Equipment custody</h3><p className="text-sm">Record physical issue and return against an existing job. This does not certify equipment safety or reserve it for a future job.</p>
    <ExtensionLoad {...history}/>
    {history.data&&<><div className="space-y-2">{history.data.rows.map(row=><div key={row.id} className="rounded border p-2 text-sm"><p>{row.returnedAt?"Returned":"Issued"} · {new Date(row.issuedAt).toLocaleString()}</p><p>Job: {row.jobId}{row.visitId&&` · Visit: ${row.visitId}`}</p>{row.returnedAt&&<p>Returned {new Date(row.returnedAt).toLocaleString()} · {row.returnCondition}</p>}{returnEligible(asset,row)&&<Button size="sm" variant="outline" disabled={journal.locked} onClick={()=>{setReturnId(row.id);setReturnCondition("unknown");}}>Record return</Button>}</div>)}{history.data.rows.length===0&&<p className="text-sm">No custody records on this page.</p>}</div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={offset===0||history.busy} onClick={()=>setOffset(Math.max(0,offset-50))}>Previous</Button><Button size="sm" variant="outline" disabled={!history.data.hasMore||offset>=100000||history.busy} onClick={()=>setOffset(offset+50)}>Next</Button>{history.data.hasMore&&offset>=100000&&<span className="text-sm">Review limit reached.</span>}</div></>}
    {canIssue&&<form aria-label="Issue equipment" className="space-y-2" onSubmit={e=>{e.preventDefault();if(readyIssue)void save({kind:"issue",body:{id:newId(),jobId:job,visitId:visit||null,expectedVersion:asset.version}});}}>
      <ExtensionLoad {...jobs}/>{jobs.data?.possiblyTruncated&&<p className="text-sm">Only the latest 100 job records were checked. Other jobs may exist.</p>}
      <Label className="grid gap-1">Open job<select className="h-9 rounded border" value={job} disabled={journal.locked||!jobs.data} onChange={e=>{setJob(e.target.value);setVisit("");}}><option value="">Choose job</option>{jobs.data?.rows.map(j=><option key={j.id} value={j.id}>{j.title} · {j.status}</option>)}</select></Label>
      {jobValid&&<><ExtensionLoad {...visits}/>{visits.data?.possiblyTruncated&&<p className="text-sm">Only the first 100 visits were checked.</p>}<Label className="grid gap-1">Visit (optional)<select className="h-9 rounded border" value={visit} disabled={journal.locked||!visits.data} onChange={e=>setVisit(e.target.value)}><option value="">Job only</option>{visits.data?.rows.map(v=><option key={v.id} value={v.id}>{new Date(v.scheduledStart).toLocaleString()} · {v.status}</option>)}</select></Label></>}
      <Button type="submit" disabled={!readyIssue}>Issue equipment</Button>
    </form>}
    {returnId&&<form aria-label="Return equipment" className="space-y-2" onSubmit={e=>{e.preventDefault();if(readyReturn)void save({kind:"return",body:{id:returnId,commandId:newId(),expectedVersion:asset.version,conditionState:condition}});}}><Label className="grid gap-1">Observed return condition<select className="h-9 rounded border" value={condition} disabled={journal.locked} onChange={e=>setReturnCondition(e.target.value as ReturnCondition)}>{returnConditions.map(c=><option key={c} value={c}>{c}</option>)}</select></Label><p className="text-sm">Poor, damaged, unknown or unserviceable returns remain unavailable.</p><Button type="submit" disabled={!readyReturn}>Confirm return</Button></form>}
    {!canIssue&&asset.lifecycleState!=="assigned"&&<p className="text-sm">This asset is not eligible for a new issue.</p>}
    {journal.pending&&<p className="text-sm">Unconfirmed {journal.pending.kind} command for custody {journal.pending.body.id}. Retry sends the original revision and fields.</p>}
    <PendingNotice pending={journal.pending} mode={journal.mode} error={journal.error} busy={journal.busy} discard={journal.discard}><Button type="button" disabled={journal.busy} onClick={()=>{if(journal.pending)void save(journal.pending);}}>Retry exact custody command</Button></PendingNotice>
  </section>;
}
function MaintenancePanel({scope,asset,refresh}:{scope:AssetScope;asset:Asset;refresh:()=>void}) {
  const plans=useExtensionRead(scope.companyId+":"+asset.id,()=>maintenancePlans(scope,asset.id));
  const journal=useAttempt<MaintenanceAttempt>(scope,"maintenance",asset.id);
  const [kind,setKind]=useState<"schedule"|"renewal">("schedule"),[label,setLabel]=useState(""),[km,setKm]=useState(""),[months,setMonths]=useState(""),[date,setDate]=useState(""),[enabled,setEnabled]=useState(true),[version,setVersion]=useState(0);
  const type=serviceTypeKey(label),intervalKm=optionalInterval(km,1000000),intervalMonths=optionalInterval(months,120);
  const existing=kind==="schedule"?plans.data?.schedules.find(r=>r.serviceType===type):plans.data?.renewals.find(r=>r.renewalType===type);
  const truncated=kind==="schedule"?plans.data?.schedulesTruncated:plans.data?.renewalsTruncated;
  const full=(kind==="schedule"?plans.data?.schedules.length:plans.data?.renewals.length)===100;
  const inactive=["retired","lost"].includes(asset.lifecycleState);
  const ready=!!plans.data&&!journal.locked&&!inactive&&!!type&&(existing?.version??0)===version&&version<=2147483646&&(version>0||!truncated&&!full)&&(kind==="schedule"?intervalKm!==undefined&&intervalMonths!==undefined&&(intervalKm!==null||intervalMonths!==null):validDay(date));
  function reset(next:typeof kind){setKind(next);setLabel("");setKm("");setMonths("");setDate("");setEnabled(true);setVersion(0);}
  async function save(attempt:MaintenanceAttempt){if(await journal.save(attempt,x=>saveAssetExtension(scope,asset.id,x))){reset(kind);plans.refresh();refresh();}}
  return <section aria-label="Vehicle maintenance configuration" className="border-t pt-3 space-y-3"><h3 className="font-medium">Maintenance and renewals</h3><p className="text-sm">Configure reminders and due-date inputs. Saving does not authorize dispatch or certify roadworthiness.</p><ExtensionLoad {...plans}/>
    {plans.data&&<><div className="grid gap-2 sm:grid-cols-2">{plans.data.schedules.map(row=><div key={row.serviceType} className="rounded border p-2 text-sm"><p>{row.serviceType.replace(/_/g," ")} · {row.isActive?"Active":"Inactive"}</p><p>{row.intervalKm===null?"":`${row.intervalKm} km `}{row.intervalMonths===null?"":`${row.intervalMonths} months`}</p><Button size="sm" variant="outline" disabled={journal.locked||inactive} onClick={()=>{reset("schedule");setLabel(row.serviceType);setKm(row.intervalKm?.toString()??"");setMonths(row.intervalMonths?.toString()??"");setEnabled(row.isActive);setVersion(row.version);}}>Edit schedule</Button></div>)}{plans.data.renewals.map(row=><div key={row.renewalType} className="rounded border p-2 text-sm"><p>{row.renewalType.replace(/_/g," ")} · {row.isActive?"Active":"Inactive"}</p><p>Due {row.dueOn}</p><Button size="sm" variant="outline" disabled={journal.locked||inactive} onClick={()=>{reset("renewal");setLabel(row.renewalType);setDate(row.dueOn);setEnabled(row.isActive);setVersion(row.version);}}>Edit renewal</Button></div>)}</div>{(plans.data.schedulesTruncated||plans.data.renewalsTruncated)&&<p role="status" className="text-sm">Additional plans exist beyond this review limit. New plans of that kind are blocked.</p>}</>}
    <form className="space-y-2" aria-label="Configure maintenance" onSubmit={e=>{e.preventDefault();if(!ready||!type)return;const common={commandId:newId(),expectedVersion:version,isActive:enabled};if(kind==="schedule"&&intervalKm!==undefined&&intervalMonths!==undefined)void save({kind,body:{...common,serviceType:type,intervalKm,intervalMonths}});if(kind==="renewal")void save({kind,body:{...common,renewalType:type,dueOn:date}});}}>
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={journal.locked||inactive} onClick={()=>reset("schedule")}>New schedule</Button><Button type="button" variant="outline" disabled={journal.locked||inactive} onClick={()=>reset("renewal")}>New renewal</Button></div>
      <p className="text-sm">{version?`Editing revision ${version}`:`New ${kind}`}</p><Label className="grid gap-1">{kind==="schedule"?"Service type":"Renewal type"}<Input value={label} maxLength={64} disabled={journal.locked||inactive||version>0} onChange={e=>setLabel(e.target.value)}/></Label>
      {kind==="schedule"?<div className="grid gap-2 sm:grid-cols-2"><Label className="grid gap-1">Every km (optional)<Input inputMode="numeric" value={km} disabled={journal.locked||inactive} onChange={e=>setKm(e.target.value)}/></Label><Label className="grid gap-1">Every months (optional)<Input inputMode="numeric" value={months} disabled={journal.locked||inactive} onChange={e=>setMonths(e.target.value)}/></Label></div>:<Label className="grid gap-1">Renewal date<Input type="date" value={date} disabled={journal.locked||inactive} onChange={e=>setDate(e.target.value)}/></Label>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} disabled={journal.locked||inactive} onChange={e=>setEnabled(e.target.checked)}/>Active</label>{existing&&existing.version!==version&&<p role="alert" className="text-sm">This plan exists or has changed. Select its current version before saving.</p>}<Button type="submit" disabled={!ready}>Save {kind}</Button>
    </form>{journal.pending&&<p className="text-sm">Unconfirmed {journal.pending.kind} configuration: {journal.pending.kind==="schedule"?journal.pending.body.serviceType:journal.pending.body.renewalType}. Retry sends the original revision and fields.</p>}<PendingNotice pending={journal.pending} mode={journal.mode} error={journal.error} busy={journal.busy} discard={journal.discard}><Button type="button" disabled={journal.busy} onClick={()=>{if(journal.pending)void save(journal.pending);}}>Retry exact configuration command</Button></PendingNotice>
  </section>;
}

function hasUnconfirmedFleetSave(scope: AssetScope, assetId: string) {
  try { return (["fuel", "service"] as const).some((k) => localStorage.getItem(attemptKey(scope.companyId, scope.actorId, k, assetId)) !== null); }
  catch { return false; }
}

function AssetRow({ scope, asset, refresh }: { scope: AssetScope; asset: Asset; refresh: () => void }) {
  // An unconfirmed fuel or service save reopens its fleet log, so it is seen and retried rather than re-entered.
  const [open, setOpen] = useState(() => fleetEnabled && asset.assetType === "vehicle" && (hasUnconfirmedFleetSave(scope, asset.id) || (maintenanceEnabled && extensionPending(scope, asset.id, "maintenance"))));
  const showCustody = custodyEnabled && ["equipment","tool"].includes(asset.assetType);
  const [custodyOpen, setCustodyOpen] = useState(() => showCustody && extensionPending(scope, asset.id, "custody"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canChangeCondition = !["retired","lost","assigned","in_service"].includes(asset.lifecycleState);
  async function setCondition(next: string) {
    if (busy || !canChangeCondition || next === asset.conditionState) return;
    setBusy(true); setError("");
    // Condition changes carry the expected version, so a repeat after an unknown result is refused rather than applied twice.
    try { await changeCondition(scope, asset, next); refresh(); } catch (e) { setError(message(e) + " Refresh the list to see the current condition."); } finally { setBusy(false); }
  }
  return <li className="py-3 space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <span className="font-medium">{asset.name}</span>
      <span className="text-sm text-muted-foreground">{ASSET_TYPE_LABELS[asset.assetType]}{asset.serialNumber ? ` · ${asset.serialNumber}` : ""} · {asset.lifecycleState.replace(/_/g, " ")}</span>
      <Label className="flex items-center gap-2 text-sm">Condition<select className="h-8 rounded-md border px-2" value={asset.conditionState} disabled={busy || !canChangeCondition} onChange={(e) => void setCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}</select></Label>
      {fleetEnabled && asset.assetType === "vehicle" && <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? "Hide fleet log" : "Fleet log"}</Button>}
      {showCustody && <Button size="sm" variant="ghost" onClick={() => setCustodyOpen(!custodyOpen)}>{custodyOpen ? "Hide custody" : "Equipment custody"}</Button>}
    </div>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {open && <FleetPanel scope={scope} asset={asset} />}
    {showCustody && custodyOpen && <CustodyPanel scope={scope} asset={asset} refresh={refresh} />}
  </li>;
}

export default function AssetsPage() {
  const [scope] = useState(assetScope);
  const [filter, setFilter] = useState<string>("");
  const [offset, setOffset] = useState(0);
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(latestRequests());
  const view = useRef({ filter, offset });
  view.current = { filter, offset };
  // Every load reads the filter and page showing now, even from an older save callback, and only the newest
  // request may update the list, so no refresh is dropped and old results never fill a newer view.
  const load = async () => {
    if (!scope) return;
    const { filter: type, offset: from } = view.current;
    const n = latest.current.begin(); setLoading(true); setError("");
    try { const rows = await listAssets(scope, type || null, from); if (latest.current.isCurrent(n)) setAssets(rows); }
    catch (e) { if (latest.current.isCurrent(n)) { setError(message(e) + " Use Refresh to try again."); setAssets(null); } }
    finally { if (latest.current.isCurrent(n)) setLoading(false); }
  };
  useEffect(() => { void load(); }, [filter, offset]);
  if (!scope) return <div className="p-4"><p role="alert">Sign in to a business workspace to manage assets.</p></div>;
  const paging = assetPaging(offset, assets?.length ?? 0);
  return <div className="space-y-4 p-4">
    <h1 className="text-xl font-semibold">Assets</h1>
    <p className="text-sm text-muted-foreground">Equipment, tools and vehicles your team uses. Condition changes and fuel or service records are kept as evidence.</p>
    <Card className="p-4"><RegisterForm scope={scope} saved={() => void load()} /></Card>
    <Card className="p-4 space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Label className="flex items-center gap-2 text-sm">Show<select className="h-8 rounded-md border px-2" value={filter} onChange={(e) => { setFilter(e.target.value); setOffset(0); }}><option value="">All assets</option>{ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}</option>)}</select></Label>
        <Button size="sm" variant="ghost" onClick={() => void load()}>Refresh</Button>
        {loading && <span role="status" className="text-sm">Loading…</span>}
      </div>
      {error && <p role="alert">{error}</p>}
      {assets && assets.length === 0 && <p className="text-sm">{offset ? "No more assets." : "No assets yet."}</p>}
      {assets && <ul className="divide-y">{assets.map((a) => <AssetRow key={a.id + ":" + a.version} scope={scope} asset={a} refresh={() => void load()} />)}</ul>}
      {assets && (paging.hasPrevious || paging.hasNext) && <div className="flex items-center gap-2 text-sm">
        <span>Showing {paging.from}–{paging.to}{paging.hasNext ? "; there may be more" : ""}</span>
        <Button size="sm" variant="outline" disabled={!paging.hasPrevious || loading} onClick={() => setOffset(paging.previous)}>Previous</Button>
        <Button size="sm" variant="outline" disabled={!paging.hasNext || loading} onClick={() => setOffset(paging.next)}>Next</Button>
      </div>}
    </Card>
  </div>;
}
