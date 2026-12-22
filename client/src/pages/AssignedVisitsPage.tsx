import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { buildFieldVisitTimeline } from "@/lib/field-visit-timeline";
import FieldDayWorkspace from "@/components/field-day/FieldDayWorkspace";
import { AuthStorage } from "@/lib/auth-storage";
import { apiRequest } from "@/lib/queryClient";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";

type Scope = { companyId: string; actorId: string };
type Visit = { id: string; jobId: string; companyId: string; assignedUserId: string; title: string; status: string; jobStatus: string; scheduledStart: string; scheduledEnd: string; arrivedAt: string | null; completedAt: string | null };
type Page = { companyId: string; actorId: string; rows: Visit[]; offset: number; hasMore: boolean };
function scope(): Scope | null {
  try {
    const header = AuthStorage.getAuthHeader();
    if (!header || AuthStorage.isSessionTimedOut()) return null;
    const part = header.split(".")[1];
    const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof claims.companyId !== "string") return null;
    return { companyId: claims.companyId, actorId: workspaceActorId(header, claims.companyId) };
  } catch { return null; }
}
const scopeKey = (s: Scope | null) => s ? s.companyId + ":" + s.actorId : "";
const displayTime = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
function VisitTimeline({ row }: { row: Visit }) {
  const events = buildFieldVisitTimeline(row);
  return <div className="space-y-1">
    <h3 className="text-sm font-medium">Visit timeline</h3>
    {!events.length ? <p className="text-sm text-muted-foreground">No valid visit timestamps recorded.</p> :
      <ol className="space-y-2 border-l pl-3">
        {events.map(event => <li key={event.kind} className="text-sm">
          <span className="font-medium">{event.label}</span>
          <span className="ml-2 text-xs text-muted-foreground">{event.evidence === "planned" ? "Planned" : "Recorded"}</span>
          <div><time dateTime={event.at}>{displayTime(event.at)}</time>{event.end && <> – <time dateTime={event.end}>{displayTime(event.end)}</time></>}</div>
        </li>)}
      </ol>}
  </div>;
}
function VisitAction({ row, disabled, note, onNoteChange, perform }: { row: Visit; disabled: boolean; note: string; onNoteChange: (note: string) => void; perform: (row: Visit, status: string, note?: string) => void }) {
  const next = row.jobStatus === "draft" || row.jobStatus === "cancelled" || row.jobStatus === "completed" ? null :
    row.status === "scheduled" ? "arrived" : row.status === "arrived" ? "in_progress" : row.status === "in_progress" && row.jobStatus === "in_progress" ? "completed" : null;
  if (!next) return row.status === "in_progress" && row.jobStatus === "scheduled" ? <p className="text-sm">Your administrator must start the parent job before completion.</p> : null;
  return <form className="space-y-2" onSubmit={event => { event.preventDefault(); if (!disabled && (next !== "completed" || note.trim())) perform(row,next,note); }}>
    {next === "completed" && <Textarea aria-label="Completion evidence" value={note} maxLength={4000} disabled={disabled} onChange={event => onNoteChange(event.target.value)} required />}
    <Button type="submit" disabled={disabled || (next === "completed" && !note.trim())}>{next === "arrived" ? "Record arrival" : next === "in_progress" ? "Start visit" : "Submit completion evidence"}</Button>
  </form>;
}
function ScopedVisits({ companyId, actorId }: Scope) {
  const [offset, setOffset] = useState(0), [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<Page | null>(null), [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false), [notice, setNotice] = useState<string | null>(null);
  // Keep evidence in the keyed actor/company view, not the card that a refresh unmounts.
  const [notes, setNotes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const pending = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setPage(null); setError(null);
    const authorize = () => checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId);
    void (async () => {
      try {
        authorize();
        const response = await apiRequest("GET", "/api/desk/business/my-visits?offset=" + offset, undefined, { expectedCompanyId: companyId, expectedActorId: actorId });
        const result = await response.json();
        authorize();
        const data = result.data as Page;
        if (!data || data.companyId !== companyId || data.actorId !== actorId || data.offset !== offset || !Array.isArray(data.rows) || data.rows.length > 100 || typeof data.hasMore !== "boolean" || data.rows.some(row => row.companyId !== companyId || row.assignedUserId !== actorId)) throw Error("Visit scope could not be verified.");
        if (active) {
          const editable = new Set(data.rows.filter(row => row.status === "in_progress" && row.jobStatus === "in_progress").map(row => row.id));
          setNotes(previous => new Map([...previous].filter(([id]) => editable.has(id))));
          setPage(data);
        }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : "Assigned visits unavailable."); }
    })();
    const invalidate = () => { if (active && !pending.current) { setPage(null); setRefresh(n => n + 1); } };
    window.addEventListener("focus", invalidate);
    const poll = window.setInterval(invalidate, 30000);
    return () => { active = false; window.removeEventListener("focus", invalidate); window.clearInterval(poll); };
  }, [companyId, actorId, offset, refresh]);
  async function perform(row: Visit, status: string, note?: string) {
    if (pending.current || !page || page.offset !== offset || !page.rows.some(item => item.id === row.id && item.status === row.status)) return;
    pending.current = true; setSaving(true); setNotice(null);
    try {
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      const response = await apiRequest("PATCH", "/api/desk/business/my-visits/" + encodeURIComponent(row.jobId) + "/" + encodeURIComponent(row.id) + "/status", status === "completed" ? {status,completionNote:note?.trim()} : {status}, {expectedCompanyId:companyId,expectedActorId:actorId});
      const result = (await response.json()).data;
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
      if (!result || result.id !== row.id || result.companyId !== companyId || result.assignedUserId !== actorId || result.status !== status) throw Error("Visit update could not be confirmed.");
      if (alive.current) setNotice("Visit updated. Refreshing canonical records.");
    } catch (e) { if (alive.current) setNotice((e instanceof Error ? e.message : "Visit update failed.") + " Review the refreshed visit before retrying."); }
    finally { pending.current = false; if (alive.current) { setPage(null); setRefresh(n => n+1); setSaving(false); } }
  }
  if (scopeKey(scope()) !== scopeKey({ companyId, actorId })) return null;
  const current = page?.offset === offset ? page : null;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2"><Button variant="outline" disabled={saving} onClick={() => { setPage(null); setRefresh(n => n + 1); }}>Refresh visits</Button>
      <Button variant="outline" disabled={saving || offset === 0} onClick={() => setOffset(n => Math.max(0,n-100))}>Previous</Button>
      <Button variant="outline" disabled={saving || !current?.hasMore} onClick={() => setOffset(n => n+100)}>Next</Button></div>
    {notice && <p role="status">{notice}</p>}
    {error ? <p role="alert" className="text-destructive">{error}</p> : !current ? <p role="status">Checking current assignments…</p> : current.rows.length === 0 ? <p>No assigned visits on this page.</p> : current.rows.map(row => <Card key={row.id} className="space-y-2 p-4">
      <h2 className="font-semibold break-words">{row.title}</h2>
      <p className="text-sm">Visit: {row.status.replaceAll("_"," ")} · Job: {row.jobStatus.replaceAll("_"," ")}</p>
      <VisitTimeline row={row} />
      <VisitAction row={row} disabled={saving} note={notes.get(row.id) ?? ""} onNoteChange={value => setNotes(previous => {
        const next = new Map(previous);
        if (value) next.set(row.id, value);
        else next.delete(row.id);
        return next;
      })} perform={(item,status,note) => void perform(item,status,note)} />
    </Card>)}
  </div>;
}
export default function AssignedVisitsPage() {
  const [current, setCurrent] = useState(scope);
  useEffect(() => {
    const update = () => { const next = scope(); setCurrent(old => scopeKey(old) === scopeKey(next) ? old : next); };
    window.addEventListener("storage", update); window.addEventListener("focus", update);
    const timer = window.setInterval(update,1000);
    return () => { window.removeEventListener("storage", update); window.removeEventListener("focus", update); window.clearInterval(timer); };
  }, []);
  return <div className="mx-auto max-w-3xl space-y-4">
    <h1 className="text-2xl font-semibold">My visits</h1>
    <p className="text-sm text-muted-foreground">Only your current company assignments are displayed. Record arrival, start your visit and submit completion evidence. Your administrator manages the parent job, assignments and invoicing.</p>
    {current && scopeKey(current) === scopeKey(scope()) ? <>{import.meta.env.VITE_FIELD_DAY_ENABLED==="true"&&<FieldDayWorkspace key={scopeKey(current)} scope={current}/>}<div id="assigned-visit-list"><ScopedVisits key={scopeKey(current)} {...current}/></div></> : <p role="status">Select a company and sign in to view assignments.</p>}
  </div>;
}
