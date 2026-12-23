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
  </div>;
}

function hasUnconfirmedFleetSave(scope: AssetScope, assetId: string) {
  try { return (["fuel", "service"] as const).some((k) => localStorage.getItem(attemptKey(scope.companyId, scope.actorId, k, assetId)) !== null); }
  catch { return false; }
}

function AssetRow({ scope, asset, refresh }: { scope: AssetScope; asset: Asset; refresh: () => void }) {
  // An unconfirmed fuel or service save reopens its fleet log, so it is seen and retried rather than re-entered.
  const [open, setOpen] = useState(() => fleetEnabled && asset.assetType === "vehicle" && hasUnconfirmedFleetSave(scope, asset.id));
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
    </div>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {open && <FleetPanel scope={scope} asset={asset} />}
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
