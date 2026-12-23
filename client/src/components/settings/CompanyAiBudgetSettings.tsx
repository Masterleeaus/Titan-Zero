// #1089: owner-only monthly AI caps, independent from plan and provider activation.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { checkedBudget, checkedBudgetSave, formatBudgetAud, parseBudgetInputs, type MonthlyAiBudget } from "@/lib/company-ai-budget";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }> };
const path = "/api/workforce/company-ai-budget";

export function CompanyAiBudgetSettings() {
  const companies = useQuery({
    queryKey: ["/api/auth/companies"],
    queryFn: async () => (await apiRequest("GET", "/api/auth/companies")).json() as Promise<CompanyList>,
    retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true,
  });
  if (companies.isPending || companies.isFetching) return <p role="status">Checking company access…</p>;
  if (companies.isError) return <div><p role="alert">Company access unavailable.</p><Button onClick={() => void companies.refetch()}>Try again</Button></div>;
  const active = companies.data?.companies.find(c => c.id === companies.data?.activeCompanyId);
  if (active?.role !== "owner") return <p role="alert">Only a company owner can view or manage monthly AI budgets.</p>;
  let actorId: string;
  try { actorId = workspaceActorId(AuthStorage.getAuthHeader(), active.id); }
  catch { return <p role="alert">Your session changed. Reload Settings.</p>; }
  return <BudgetEditor key={`${active.id}:${actorId}`} companyId={active.id} actorId={actorId} />;
}

function saveFailureMessage(failure: unknown): string {
  if (failure instanceof ApiError) {
    if (failure.status === 409) return "Another session changed the budget. Cancel and review the current settings.";
    return "The budget could not be confirmed. Reload the saved budget before trying again.";
  }
  return failure instanceof Error ? failure.message : "The budget could not be confirmed.";
}

function BudgetSummary({ saved }: { saved: MonthlyAiBudget | null }) {
  return !saved ? <p>No monthly AI budget is configured. Hosted workforce model admission requires a valid company cap.</p> :
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div><dt className="text-sm">Monthly token ceiling</dt><dd>{saved.companyMonthlyTokens?.toLocaleString() ?? "Not set"}</dd></div>
          <div><dt className="text-sm">Monthly AUD ceiling</dt><dd>{saved.companyMonthlyAudMicros ? `AUD $${formatBudgetAud(saved.companyMonthlyAudMicros)}` : "Not set"}</dd></div>
        </dl>;
}

function BudgetEditor({ companyId, actorId }: { companyId: string; actorId: string }) {
  const [draft, setDraft] = useState<{ tokens: string; dollars: string; revision: number | null } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sessionValid, setSessionValid] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const queryClient = useQueryClient();
  const lock = useRef(false);
  const active = useRef(true);
  const key = ["company-ai-budget", companyId, actorId];
  const scope = { expectedCompanyId: companyId, expectedActorId: actorId };

  function verifySession() {
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId);
  }
  useEffect(() => {
    active.current = true;
    function sync() {
      try { verifySession(); setSessionValid(true); }
      catch { setSessionValid(false); setDraft(null); setNotice(""); }
    }
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener("focus", sync);
    return () => {
      active.current = false;
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", sync);
    };
  }, [companyId, actorId]);

  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      verifySession();
      const response = await apiRequest("GET", path, undefined, scope);
      const data: unknown = await response.json();
      verifySession();
      return checkedBudget(data, companyId, actorId);
    },
    enabled: sessionValid,
    retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true,
  });

  function startEditing(current: MonthlyAiBudget | null) {
    setError(""); setNotice(""); setUncertain(false);
    setDraft({ tokens: current?.companyMonthlyTokens?.toString() ?? "", dollars: formatBudgetAud(current?.companyMonthlyAudMicros), revision: current?.revision ?? null });
  }

  async function save() {
    if (!draft || lock.current || !sessionValid || !query.isSuccess || query.isFetching || uncertain) return;
    setError(""); setNotice("");
    if ((query.data?.revision ?? null) !== draft.revision) { setError("The saved budget changed. Cancel and review the current settings."); return; }
    let change: ReturnType<typeof parseBudgetInputs> & {expectedRevision: number | null};
    try {
      change = { ...parseBudgetInputs(draft.tokens, draft.dollars), expectedRevision: draft.revision };
    } catch (failure) {
      setError(saveFailureMessage(failure)); return;
    }
    lock.current = true; setSaving(true);
    try {
      verifySession();
      const response = await apiRequest("PUT", path, change, scope);
      const payload: unknown = await response.json();
      verifySession();
      const saved = checkedBudgetSave(payload, companyId, actorId, change);
      queryClient.setQueryData(key, saved);
      if (active.current) { setDraft(null); setNotice("Monthly AI budget saved."); }
    } catch (failure) {
      if (active.current) {
        try { verifySession(); } catch { setDraft(null); setSessionValid(false); return; }
        setError(saveFailureMessage(failure));
        // Preserve the draft and require explicit review of the reloaded
        // authoritative settings. Never report success or blindly retry it.
        setUncertain(true);
        await query.refetch();
      }
    } finally {
      lock.current = false;
      if (active.current) setSaving(false);
    }
  }

  const saved = query.data;
  const stale = !!draft && (saved?.revision ?? null) !== draft.revision;
  const disabled = saving || query.isFetching || !query.isSuccess || !sessionValid;
  const reviewRequired = stale || uncertain;
  return <Card className="space-y-4 p-5">
    <h2 className="text-xl font-semibold">Monthly business AI budget</h2>
    <p className="text-sm text-muted-foreground">Set a business-wide token ceiling, an AUD cost ceiling, or both for the shared workforce model runtime. These limits cover its managed AI and bring-your-own-key requests, independently of subscriptions and per-request limits. Other hosted chatbot paths are not yet verified against this cap and must stay disabled. Saving a budget does not activate AI or make provider calls. Local deterministic tools do not require a hosted AI budget.</p>
    {!sessionValid && <p role="alert">Your company or user session changed. Reload Settings.</p>}
    {query.isPending && sessionValid && <p role="status">Checking saved budget…</p>}
    {query.isError && <div><p role="alert">Saved budget unavailable.</p><Button onClick={() => void query.refetch()}>Reload budget</Button></div>}
    {sessionValid && query.isSuccess && <>
      <BudgetSummary saved={saved ?? null} />
      {!draft ? <Button disabled={disabled} onClick={() => startEditing(saved ?? null)}>Set monthly budget</Button> :
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
          <div><Label htmlFor="ai-monthly-tokens">Monthly token ceiling (optional)</Label><Input id="ai-monthly-tokens" inputMode="numeric" maxLength={16} value={draft.tokens} disabled={disabled} onChange={e => setDraft({ ...draft, tokens: e.target.value })} /></div>
          <div><Label htmlFor="ai-monthly-aud">Monthly AUD ceiling (optional)</Label><Input id="ai-monthly-aud" inputMode="decimal" maxLength={17} value={draft.dollars} disabled={disabled} onChange={e => setDraft({ ...draft, dollars: e.target.value })} /></div>
          <p className="text-sm">Set at least one ceiling. Leave a field empty to remove only that ceiling.</p>
          {reviewRequired && <p role="alert">Cancel and review the saved settings before another change.</p>}
          <div className="flex flex-wrap gap-2"><Button type="submit" disabled={disabled || reviewRequired}>Save budget</Button><Button type="button" variant="outline" disabled={saving} onClick={() => { setDraft(null); setError(""); setUncertain(false); }}>Cancel</Button></div>
        </form>}
    </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </Card>;
}
