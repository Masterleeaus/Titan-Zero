import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, ApiError } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { checkedOverdueChange, checkedOverdueConfiguration, nextOverdueAction, overdueChangePayload, overdueRunLabel, type OverdueTaskView } from "@/lib/overdue-task-settings";
import { QUOTE_TASK_PATH, QUOTE_HISTORY_PATH, QUOTE_CONFIGURATION_PATH, QUOTE_VERSIONS_PATH, checkedQuoteTask, checkedQuoteHistory, checkedQuoteVersions, checkedQuoteRestore, quoteMinimumPayload } from "@/lib/quote-task-settings";
import { overdueRestorePayload, type OverdueVersion } from "@/lib/overdue-version-history";

function message(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "Your current company permissions do not allow this change.";
    if (error.status === 409) return "Settings changed. Reload and confirm the current settings.";
    if (error.status === 503) return "Smart Task settings are unavailable. Check your business calendar and try again.";
  }
  return "Settings could not be verified. Reload before making another change.";
}

/** Quote follow-up review: one internal task each morning for quotes waiting on a customer answer. */
export function QuoteFollowUpSettings({ companyId, actorId }: { companyId: string; actorId: string }) {
  const [confirmation, setConfirmation] = useState<OverdueTaskView | null>(null);
  const [restore, setRestore] = useState<{ selected: OverdueVersion; confirmed: OverdueTaskView } | null>(null);
  const [minimum, setMinimum] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [sessionValid, setSessionValid] = useState(true);
  const running = useRef(false);
  const scope = { expectedCompanyId: companyId, expectedActorId: actorId };
  function verifySession() { checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId); }
  async function read() {
    verifySession();
    const payload: unknown = await (await apiRequest("GET", QUOTE_TASK_PATH, undefined, scope)).json();
    verifySession();
    return checkedQuoteTask(payload, companyId);
  }
  const query = useQuery({ queryKey: ["quote-task-settings", companyId, actorId], queryFn: read, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true });
  useEffect(() => {
    const sync = () => {
      try { checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId); setSessionValid(true); }
      catch { setSessionValid(false); setConfirmation(null); setRestore(null); setNotice(""); }
    };
    sync();
    window.addEventListener("storage", sync); window.addEventListener("focus", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("focus", sync); };
  }, [companyId, actorId]);
  const history = useQuery({ queryKey: ["quote-task-history", companyId, actorId], enabled: sessionValid, queryFn: async () => {
    verifySession();
    const payload: unknown = await (await apiRequest("GET", QUOTE_HISTORY_PATH, undefined, scope)).json();
    verifySession();
    return checkedQuoteHistory(payload, companyId);
  }, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true });
  const current = sessionValid && query.isSuccess ? query.data : null;
  // Saved conditions, re-read whenever the settings revision changes.
  const versions = useQuery({ queryKey: ["quote-task-versions", companyId, actorId, current?.revision], enabled: !!current && sessionValid, queryFn: async () => {
    if (!current) throw new Error("No verified settings");
    verifySession();
    const payload: unknown = await (await apiRequest("GET", QUOTE_VERSIONS_PATH, undefined, scope)).json();
    verifySession();
    return checkedQuoteVersions(payload, current);
  }, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true });
  const action = current ? nextOverdueAction(current) : null;
  const locked = busy || query.isFetching || !sessionValid;
  const editable = !!current && ["not_configured", "draft", "paused"].includes(current.state);
  const requested = Number(minimum);

  async function confirm() {
    if (!confirmation || locked || running.current) return;
    running.current = true; setBusy(true); setNotice(""); setError("");
    try {
      const fresh = await read();
      const body = overdueChangePayload(confirmation, fresh);
      verifySession();
      const payload: unknown = await (await apiRequest("PUT", QUOTE_TASK_PATH, body, scope)).json();
      verifySession();
      const result = checkedOverdueChange(payload, fresh, body);
      setNotice(result.state === "paused" ? "Quote follow-up paused." : "Quote follow-up scheduled.");
    } catch (e) { setError(message(e)); }
    finally { setConfirmation(null); try { await query.refetch(); } finally { running.current = false; setBusy(false); } }
  }
  async function restoreVersion() {
    if (!restore || locked || running.current) return;
    running.current = true; setBusy(true); setNotice(""); setError("");
    try {
      const fresh = await read();
      const body = overdueRestorePayload(restore.selected, restore.confirmed, fresh);
      verifySession();
      const payload: unknown = await (await apiRequest("PUT", QUOTE_VERSIONS_PATH, body, scope)).json();
      verifySession();
      checkedQuoteRestore(payload, fresh, restore.selected);
      setNotice("Previous minimum restored as a new saved version. Enable the follow-up separately when ready.");
    } catch (e) { setError(message(e)); }
    finally { setRestore(null); try { await query.refetch(); } finally { running.current = false; setBusy(false); } }
  }
  async function saveMinimum() {
    if (!current || locked || running.current) return;
    running.current = true; setBusy(true); setNotice(""); setError("");
    try {
      const fresh = await read();
      const body = quoteMinimumPayload(current, fresh, requested);
      verifySession();
      const payload: unknown = await (await apiRequest("PUT", QUOTE_CONFIGURATION_PATH, body, scope)).json();
      verifySession();
      checkedOverdueConfiguration(payload, fresh, requested);
      setNotice("Minimum saved. Enable the follow-up separately when ready."); setMinimum("");
    } catch (e) { setError(message(e)); }
    finally { try { await query.refetch(); } finally { running.current = false; setBusy(false); } }
  }

  return <Card className="space-y-4 p-4 md:p-6" data-testid="quote-task-settings">
    <div className="space-y-1">
      <h2 className="text-lg font-semibold">Quote follow-up</h2>
      <p className="text-sm text-muted-foreground">Each morning at 9:30 am in your business calendar timezone, count quotes sent at least 3 days ago that still have no customer answer, and create one internal task for your team to follow them up. No customer messages, payments or AI usage.</p>
    </div>
    {!sessionValid && <p role="alert">Your company or user session changed. Reload Settings before continuing.</p>}
    {query.isPending && <p role="status">Checking saved settings…</p>}
    {query.isError && <p role="alert" className="text-destructive">{message(query.error)}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {notice && sessionValid && <p role="status">{notice}</p>}
    {current && <div className="space-y-2">
      <p className="font-medium">{current.state === "active" ? (current.scheduleRegistered ? (current.rolloutEnabled ? "Scheduled" : "Configured — execution disabled") : "Not scheduled — pause before restarting") : current.state === "paused" ? "Paused" : current.state === "cancelled" ? "Cancelled" : "Not enabled"}</p>
      {current.scheduleRegistered && <p className="text-sm">Daily at 9:30 am · {current.timezone}</p>}
      <p className="text-sm">Create the task when at least {current.minimumCount} {current.minimumCount === 1 ? "quote is" : "quotes are"} waiting.</p>
      {!current.rolloutEnabled && <p className="text-sm text-muted-foreground">This automation is not enabled for your business yet. You can still pause a saved schedule.</p>}
    </div>}
    <div className="flex flex-wrap gap-2">
      {action && !confirmation && <Button disabled={locked} onClick={() => { if (current) { setConfirmation(current); setRestore(null); setError(""); setNotice(""); } }}>{action === "pause" ? "Pause follow-up" : "Enable follow-up"}</Button>}
      <Button variant="outline" disabled={locked} onClick={() => { setConfirmation(null); setRestore(null); setNotice(""); setError(""); void query.refetch(); }}>Reload settings</Button>
    </div>
    {confirmation && sessionValid && <div className="space-y-3 rounded-md border p-3">
      <p className="font-medium">{nextOverdueAction(confirmation) === "pause" ? "Pause the daily quote follow-up?" : "Enable the daily quote follow-up?"}</p>
      <p className="text-sm text-muted-foreground">{nextOverdueAction(confirmation) === "pause" ? "Future scheduled checks will stop. Existing staff tasks remain available." : "The server will use your existing business calendar timezone. It will only create internal tasks; it will never contact customers."}</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={locked || !current || JSON.stringify(current) !== JSON.stringify(confirmation)} onClick={() => void confirm()}>{busy ? "Saving…" : "Confirm"}</Button>
        <Button variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</Button>
      </div>
      {current && JSON.stringify(current) !== JSON.stringify(confirmation) && <p role="alert">Settings changed. Cancel and review the new settings.</p>}
    </div>}
    {current && sessionValid && <form className="space-y-2 border-t pt-4" onSubmit={e => { e.preventDefault(); void saveMinimum(); }}>
      <Label htmlFor="quote-minimum">Only create the task when at least this many quotes are waiting</Label>
      <Input id="quote-minimum" type="number" min={1} max={1000} step={1} value={minimum} placeholder={String(current.minimumCount)} disabled={locked || !editable} onChange={e => setMinimum(e.target.value)} />
      {!editable && <p className="text-xs text-muted-foreground">Pause the follow-up before changing the minimum.</p>}
      <Button type="submit" variant="outline" disabled={locked || !editable || !Number.isInteger(requested) || requested < 1 || requested > 1000 || requested === current.minimumCount}>Save minimum</Button>
    </form>}
    {sessionValid && current && <div className="space-y-2 border-t pt-4" data-testid="quote-version-history">
      <h3 className="font-medium">Saved minimums</h3>
      <p className="text-xs text-muted-foreground">Last 20 saved settings. Restoring an earlier minimum saves it as a new version, keeps the history and doesn't turn the follow-up on.</p>
      {versions.isError && <p role="alert">Saved settings history unavailable. You can still pause the follow-up.</p>}
      {versions.isFetching && <p role="status">Checking saved settings…</p>}
      {!versions.isFetching && versions.isSuccess && versions.data.length === 0 && <p className="text-sm">No saved versions yet.</p>}
      {!versions.isFetching && versions.isSuccess && versions.data.map(v => <div key={v.version} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
        <div><p>At least {v.minimumCount} waiting {v.minimumCount === 1 ? "quote" : "quotes"}</p><p className="text-xs text-muted-foreground">Version {v.version}{v.version === current.version ? " · Current" : ""} · {new Date(v.createdAt).toLocaleString()}</p></div>
        {v.version !== current.version && <Button variant="outline" size="sm" disabled={locked || !["draft", "paused"].includes(current.state)} onClick={() => { setRestore({ selected: v, confirmed: current }); setConfirmation(null); setNotice(""); setError(""); }}>Restore minimum</Button>}
      </div>)}
      {!["draft", "paused"].includes(current.state) && versions.isSuccess && versions.data.length > 1 && <p className="text-xs text-muted-foreground">Pause the follow-up before restoring an earlier minimum.</p>}
      {restore && <div className="space-y-2 rounded border p-3">
        <p>Restore the minimum of {restore.selected.minimumCount} from version {restore.selected.version}? The follow-up stays off until you enable it.</p>
        <div className="flex flex-wrap gap-2"><Button disabled={locked || JSON.stringify(current) !== JSON.stringify(restore.confirmed)} onClick={() => void restoreVersion()}>Confirm restore</Button><Button variant="outline" disabled={busy} onClick={() => setRestore(null)}>Cancel</Button></div>
        {JSON.stringify(current) !== JSON.stringify(restore.confirmed) && <p role="alert">Settings changed. Cancel and review the new settings.</p>}
      </div>}
    </div>}
    {sessionValid && <div className="space-y-2 border-t pt-4" data-testid="quote-task-history">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">Recent runs</h3>
        <Button type="button" variant="outline" size="sm" disabled={history.isFetching} onClick={() => void history.refetch()}>Refresh history</Button></div>
      {history.isPending && <p role="status">Checking recorded runs…</p>}
      {history.isError && <p role="alert">History unavailable. This does not prevent pausing the task.</p>}
      {history.isSuccess && history.isFetchedAfterMount && history.data.length === 0 && <p className="text-sm">No runs recorded.</p>}
      {history.isSuccess && history.isFetchedAfterMount && history.data.map(run => <div key={run.runRef} className="space-y-1 rounded-md border p-3 text-sm">
        <p className="font-medium">{overdueRunLabel[run.phase]}</p><p>Updated <time dateTime={run.updatedAt}>{new Date(run.updatedAt).toLocaleString()}</time></p>
        <p className="text-xs text-muted-foreground">Task version {run.version}</p>
      </div>)}
    </div>}
  </Card>;
}
