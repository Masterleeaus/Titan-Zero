// #1153/#1154: owner/admin workspace for the asset register and vehicle fuel and service logs.
// Shown only when VITE_BUSINESS_ASSETS_ENABLED is true; fleet panels also need VITE_BUSINESS_FLEET_ENABLED.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ASSET_CONDITIONS, ASSET_TYPES, ASSET_TYPE_LABELS, assetScope, changeCondition, listAssets, litresToMl, odometer,
  readFleet, recordFuel, recordService, registerAsset, serviceTypeKey, type Asset, type AssetScope, type FleetOverview,
} from "@/lib/asset-register-client";

const fleetEnabled = import.meta.env.VITE_BUSINESS_FLEET_ENABLED === "true";
const today = () => new Date().toISOString().slice(0, 10);
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Refresh and try again.");

function RegisterForm({ scope, done }: { scope: AssetScope; done: () => void }) {
  const [assetType, setAssetType] = useState<string>("equipment");
  const [name, setName] = useState("");
  const [serial, setSerial] = useState("");
  const [condition, setCondition] = useState<string>("unknown");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setError("");
    try { await registerAsset(scope, { assetType, name, serialNumber: serial || null, conditionState: condition }); setName(""); setSerial(""); done(); }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="grid gap-3 sm:grid-cols-5 items-end" aria-label="Register an asset">
    <Label className="grid gap-1">Type<select className="h-9 rounded-md border px-2" value={assetType} onChange={(e) => setAssetType(e.target.value)}>{ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}</option>)}</select></Label>
    <Label className="grid gap-1">Name<Input value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} placeholder="Carpet extractor" /></Label>
    <Label className="grid gap-1">Serial number<Input value={serial} maxLength={128} onChange={(e) => setSerial(e.target.value)} placeholder="Optional" /></Label>
    <Label className="grid gap-1">Condition<select className="h-9 rounded-md border px-2" value={condition} onChange={(e) => setCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}</select></Label>
    <Button type="submit" disabled={busy || !name.trim()}>Register asset</Button>
    {error && <p role="alert" className="text-sm sm:col-span-5">{error}</p>}
  </form>;
}

function FleetPanel({ scope, asset }: { scope: AssetScope; asset: Asset }) {
  const [data, setData] = useState<FleetOverview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [litres, setLitres] = useState(""); const [fuelKm, setFuelKm] = useState(""); const [full, setFull] = useState(true);
  const [serviceLabel, setServiceLabel] = useState(""); const [serviceKm, setServiceKm] = useState(""); const [servicedOn, setServicedOn] = useState(today());
  const load = async () => { setError(""); try { setData(await readFleet(scope, asset.id, today())); } catch (e) { setError(message(e)); } };
  useEffect(() => { void load(); }, [asset.id]);
  async function run(work: () => Promise<unknown>) { if (busy) return; setBusy(true); setError(""); try { await work(); await load(); } catch (e) { setError(message(e)); } finally { setBusy(false); } }
  const fuelMl = litresToMl(litres), fuelOdo = odometer(fuelKm), serviceOdo = odometer(serviceKm), serviceType = serviceTypeKey(serviceLabel);
  return <div className="space-y-3 border-t pt-3">
    {error && <p role="alert" className="text-sm">{error}</p>}
    {data && <div className="text-sm space-y-1">
      <p>Odometer: {data.currentOdometerKm === null ? "not known yet" : `${data.currentOdometerKm.toLocaleString()} km`}</p>
      <p>Fuel use: {data.fuel.rolling ? `${data.fuel.rolling.litresPer100Km} L/100 km over the last ${data.fuel.rolling.distanceKm.toLocaleString()} km` : "needs two full-tank fills with odometer readings"}</p>
      {data.serviceDues.map((d) => <p key={d.serviceType}>Service {d.serviceType.replace(/_/g, " ")}: {d.status}{d.dueDate ? `, due ${d.dueDate}` : ""}{d.dueOdometerKm !== null ? ` or at ${d.dueOdometerKm.toLocaleString()} km` : ""}</p>)}
      {data.renewalDues.map((r) => <p key={r.renewalType}>Renewal {r.renewalType.replace(/_/g, " ")}: {r.status}, due {r.dueOn}</p>)}
    </div>}
    <form className="grid gap-2 sm:grid-cols-4 items-end" aria-label="Record fuel" onSubmit={(e) => { e.preventDefault(); if (fuelMl && fuelOdo !== undefined) void run(() => recordFuel(scope, asset.id, { filledAt: new Date().toISOString(), odometerKm: fuelOdo, fuelMl, isFullTank: full })).then(() => { setLitres(""); setFuelKm(""); }); }}>
      <Label className="grid gap-1">Litres<Input inputMode="decimal" value={litres} onChange={(e) => setLitres(e.target.value)} /></Label>
      <Label className="grid gap-1">Odometer km<Input inputMode="numeric" value={fuelKm} onChange={(e) => setFuelKm(e.target.value)} placeholder="Optional" /></Label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />Full tank</label>
      <Button type="submit" variant="outline" disabled={busy || !fuelMl || fuelOdo === undefined}>Record fuel</Button>
    </form>
    <form className="grid gap-2 sm:grid-cols-4 items-end" aria-label="Record a service" onSubmit={(e) => { e.preventDefault(); if (serviceType && serviceOdo !== undefined) void run(() => recordService(scope, asset.id, { servicedOn, serviceType, odometerKm: serviceOdo })).then(() => { setServiceLabel(""); setServiceKm(""); }); }}>
      <Label className="grid gap-1">Service<Input value={serviceLabel} maxLength={64} onChange={(e) => setServiceLabel(e.target.value)} placeholder="Oil change" /></Label>
      <Label className="grid gap-1">Date<Input type="date" value={servicedOn} max={today()} onChange={(e) => setServicedOn(e.target.value)} /></Label>
      <Label className="grid gap-1">Odometer km<Input inputMode="numeric" value={serviceKm} onChange={(e) => setServiceKm(e.target.value)} placeholder="Optional" /></Label>
      <Button type="submit" variant="outline" disabled={busy || !serviceType || serviceOdo === undefined || !servicedOn}>Record service</Button>
    </form>
  </div>;
}

function AssetRow({ scope, asset, refresh }: { scope: AssetScope; asset: Asset; refresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function setCondition(next: string) {
    if (busy || next === asset.conditionState) return;
    setBusy(true); setError("");
    try { await changeCondition(scope, asset, next); refresh(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  return <li className="py-3 space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <span className="font-medium">{asset.name}</span>
      <span className="text-sm text-muted-foreground">{ASSET_TYPE_LABELS[asset.assetType]}{asset.serialNumber ? ` · ${asset.serialNumber}` : ""} · {asset.lifecycleState.replace(/_/g, " ")}</span>
      <Label className="flex items-center gap-2 text-sm">Condition<select className="h-8 rounded-md border px-2" value={asset.conditionState} disabled={busy} onChange={(e) => void setCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}</select></Label>
      {fleetEnabled && asset.assetType === "vehicle" && <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? "Hide fleet log" : "Fleet log"}</Button>}
    </div>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {open && <FleetPanel scope={scope} asset={asset} />}
  </li>;
}

export default function AssetsPage() {
  const [scope] = useState(assetScope);
  const [filter, setFilter] = useState<string>("");
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState("");
  const loading = useRef(false);
  const load = async () => {
    if (!scope || loading.current) return;
    loading.current = true; setError("");
    try { setAssets(await listAssets(scope, filter || null)); } catch (e) { setError(message(e)); setAssets(null); } finally { loading.current = false; }
  };
  useEffect(() => { void load(); }, [filter]);
  if (!scope) return <div className="p-4"><p role="alert">Sign in to a business workspace to manage assets.</p></div>;
  return <div className="space-y-4 p-4">
    <h1 className="text-xl font-semibold">Assets</h1>
    <p className="text-sm text-muted-foreground">Equipment, tools and vehicles your team uses. Condition changes and fuel or service records are kept as evidence.</p>
    <Card className="p-4"><RegisterForm scope={scope} done={() => void load()} /></Card>
    <Card className="p-4 space-y-2">
      <Label className="flex items-center gap-2 text-sm">Show<select className="h-8 rounded-md border px-2" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All assets</option>{ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}</option>)}</select></Label>
      {error && <p role="alert">{error}</p>}
      {assets && assets.length === 0 && <p className="text-sm">No assets yet.</p>}
      {assets && <ul className="divide-y">{assets.map((a) => <AssetRow key={a.id + ":" + a.version} scope={scope} asset={a} refresh={() => void load()} />)}</ul>}
    </Card>
  </div>;
}
