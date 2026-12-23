import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { TeamAuth } from "@/lib/team-auth";
import { IntelligenceHomeLink, IntelligenceNavigation } from "./IntelligenceNavigation";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { assistantReadPath, assistantQuestion, parseAssistantRead, draftContext, addTurn, conversationHistory, AI_OUTPUT_NOTICE, copyableDraft, type ConversationTurn, type DraftContext, type AssistantReadResult, type AssistantOverview } from "@/lib/assistant-read";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }> };

function currentScope(companyId: string, actorId: string): boolean {
  try {
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId);
    return true;
  } catch { return false; }
}

function Overview({ facts }: { facts: AssistantOverview }) {
  return <div className="space-y-2"><p className="font-medium">Verified business counts</p><dl className="grid grid-cols-1 gap-2 sm:grid-cols-3"><div><dt>Customers</dt><dd className="font-semibold">{facts.customers}</dd></div><div><dt>Total jobs</dt><dd className="font-semibold">{facts.jobs}</dd></div><div><dt>Overdue invoices</dt><dd className="font-semibold">{facts.overdueInvoices}</dd></div></dl><p className="text-xs text-muted-foreground">Fresh separate reads, not a simultaneous snapshot.</p>{facts.recommendation === 'review_overdue' && <p>Review overdue invoices in your invoice workspace before contacting customers.</p>}</div>;
}
/** Shown with every AI output, inside the same block so a copied draft keeps it. */
function AiNotice() {
  return <p className="whitespace-pre-wrap text-xs text-muted-foreground mt-2">{AI_OUTPUT_NOTICE}</p>;
}
/** Copies the draft with its notice. Clipboard access can be refused; the draft stays on screen either way. */
function CopyDraft({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try { await navigator.clipboard.writeText(copyableDraft(text)); setState("copied"); }
    catch { setState("failed"); }
  }
  return <div className="flex items-center gap-2 mt-2"><Button type="button" variant="outline" size="sm" onClick={copy}>Copy draft</Button>{state !== "idle" && <span role="status" className="text-xs text-muted-foreground">{state === "copied" ? "Copied with the AI notice." : "Couldn't copy. Select the text above instead."}</span>}</div>;
}
function TurnResult({ result, administrator, busy, onPrepareReview }: { result: AssistantReadResult; administrator: boolean; busy: boolean; onPrepareReview: () => void }) {
  if (result.kind === "answer") return <p className="text-sm">{result.text}</p>;
  if (result.kind === "overview" || result.kind === "review") return <div className="text-sm space-y-3"><Overview facts={result.kind === "overview" ? result : result.overview} />{result.kind === "review" ? <div><p className="font-medium">AI suggestions — review before use</p><p className="whitespace-pre-wrap">{result.text}</p><AiNotice /></div> : administrator && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onPrepareReview}>Prepare AI review request</Button>}</div>;
  if (result.kind === "draft") return <div className="text-sm"><p className="font-medium">AI draft — review before use</p><p className="whitespace-pre-wrap">{result.text}</p><AiNotice /><CopyDraft text={result.text} /></div>;
  if (result.kind === "reply") return <div className="text-sm"><p className="font-medium">AI answer: general guidance, it can't see your records</p><p className="whitespace-pre-wrap">{result.text}</p><AiNotice /></div>;
  if (result.kind === "limit") return <p className="text-sm">Your business has reached its AI usage limit for now. Verified counts and the business overview still work, and AI answers come back when the limit resets.</p>;
  if (result.kind === "clarify" && result.reason === "unclear_request") return <p className="text-sm">Which one do you mean? I can't act on records here. Ask a verified question such as business overview, or start with Draft to get text you can use. No records were changed.</p>;
  if (result.kind === "clarify") return <p className="text-sm">Which count do you need? {administrator ? "Choose one of the verified business counts above. Total invoice count is not supported." : "Choose customer count above. Other business counts require additional access."} No records were changed.</p>;
  return <p className="text-sm text-muted-foreground">This question isn't covered by the verified read tools, and AI answers aren't available for your business right now (they need a paid plan with AI set up). Try one of the suggested questions.</p>;
}

function ReadComposer({ companyId, actorId, administrator }: { companyId: string; actorId: string; administrator: boolean }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [prior, setPrior] = useState<DraftContext|null>(null);
  const scopeEpoch = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  const reset = () => { scopeEpoch.current++; setTurns([]); setPrior(null); setText(""); setError(""); };
  useEffect(() => {
    active.current = true;
    const checkScope = () => {
      if (!currentScope(companyId, actorId)) {
        scopeEpoch.current++;
        setTurns([]);
        setPrior(null);
        setText("");
        setError("Your company session changed. Reload the workspace.");
      }
    };
    window.addEventListener("storage", checkScope);
    window.addEventListener("focus", checkScope);
    return () => {
      active.current = false;
      window.removeEventListener("storage", checkScope);
      window.removeEventListener("focus", checkScope);
    };
  }, [companyId, actorId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    setError("");
    if (!currentScope(companyId, actorId)) {
      reset();
      setError("Your company session changed. Reload the workspace.");
      return;
    }
    const epoch = scopeEpoch.current;
    const question = text;
    pending.current = true;
    setBusy(true);
    try {
      const response = await apiRequest("POST", assistantReadPath, assistantQuestion(question,prior,conversationHistory(turns)), { expectedCompanyId: companyId, expectedActorId: actorId });
      const answer = parseAssistantRead(await response.json());
      if (active.current && epoch === scopeEpoch.current && currentScope(companyId, actorId)) {
        setTurns(current => addTurn(current, { question: question.trim(), result: answer }));
        setPrior(draftContext(question,answer));
        setText("");
      }
      else if (active.current && epoch === scopeEpoch.current) setError("Your company session changed. Reload the workspace.");
    } catch {
      if (active.current && epoch === scopeEpoch.current) { setPrior(null); setError("Assistant could not verify an answer. Check your access and try again."); }
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  const valid = currentScope(companyId, actorId);
  const examples = administrator ? ["Business overview", "Customer count", "Job count", "Overdue invoice count", "Quote follow-up count", "Unassigned visit count", "Past scheduled visit count", "Completed unbilled job count"] : ["Customer count"];
  return <Card className="space-y-3 p-4 md:p-6" data-testid="workspace-assistant-read">
    <div>
      <h2 className="text-lg font-semibold">Assistant</h2>
      <p className="text-sm text-muted-foreground">Ask for verified business counts, request a draft, rewrite or summary of text you supply, or ask any other question. On paid plans, drafts and answers to other questions use an AI provider that sees only what you type here and earlier AI answers in this conversation, never your records; do not include private customer details. No changes are made to your records.</p>
      {administrator && <p className="text-sm text-muted-foreground">Business overview uses live records without AI. The optional paid AI business review shares only these three aggregate counts with the provider.</p>}
      {administrator && <p className="text-sm text-muted-foreground">With an active team coordinator, request a text draft using “Sales team: draft …”, “Operations team: draft …” or “Finance Administration team: draft …”. No team actions are performed.</p>}
    </div>
    <div className="flex flex-wrap gap-2">
      {examples.map(question => <Button key={question} type="button" size="sm" variant="outline" disabled={busy || !valid} onClick={() => { setText(question); setError(""); }}>{question}</Button>)}
    </div>
    {administrator && <details className="space-y-2"><summary className="cursor-pointer text-sm font-medium">More verified operational counts</summary><div className="flex flex-wrap gap-2 pt-2">{["Open job without visit count", "Sent quote past expiry count", "Expiring quote count", "Draft invoice count"].map(question => <Button key={question} type="button" size="sm" variant="outline" disabled={busy || !valid} onClick={() => { setText(question); setError(""); }}>{question}</Button>)}</div></details>}
    {valid && turns.length > 0 && <ol className="space-y-3" aria-label="Conversation" data-testid="assistant-conversation">
      {turns.map((turn, index) => <li key={index} role={index === turns.length - 1 ? "status" : undefined} className="rounded-md border p-3 space-y-2"><p className="text-sm font-medium">{turn.question}</p><TurnResult result={turn.result} administrator={administrator} busy={busy} onPrepareReview={() => { setText("AI business review"); setError(""); }} /></li>)}
    </ol>}
    {valid && (turns.length > 0 || prior) && <div className="flex flex-wrap gap-2 items-center">{prior && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{setText(prior.teamPrefix+'revise previous draft: ');setError('');}}>Refine previous draft</Button>}<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reset}>Clear conversation</Button><span className="text-xs text-muted-foreground">This conversation stays on this screen only and clears when you reload or switch company. Follow-up questions send earlier AI answers, never counts, to the paid AI provider.</span></div>}
    <form onSubmit={submit} className="space-y-2">
      <Label htmlFor="assistant-read-question">Ask your business</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Textarea id="assistant-read-question" rows={2} value={text} onChange={event => { setText(event.target.value); setError(""); }} maxLength={256} required disabled={busy || !valid} placeholder="How many customers do I have?" />
        <Button type="submit" disabled={busy || !valid || !text.trim()}>{busy ? "Checking…" : "Ask"}</Button>
      </div>
    </form>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!valid && <p role="alert" className="text-sm text-destructive">Your company session changed. Reload the workspace.</p>}
  </Card>;
}

export function AssistantReadPanel({ workspace = false }: { workspace?: boolean } = {}) {
  const companies = useQuery({
    queryKey: ["/api/auth/companies"],
    queryFn: async () => (await apiRequest("GET", "/api/auth/companies")).json() as Promise<CompanyList>,
    retry: false,
    refetchOnMount: "always",
  });
  if (workspace && (!AuthStorage.getToken() || TeamAuth.isAuthenticated() || AuthStorage.isSessionTimedOut())) return <p role="alert">A verified native company session is required.</p>;
  if (companies.isPending || (workspace && (companies.isFetching || !companies.isFetchedAfterMount) && !companies.isError)) return workspace ? <p role="status">Checking company access…</p> : null;
  if (companies.isError) return workspace ? <div className="space-y-2"><p role="alert">Company access could not be verified.</p><Button onClick={() => void companies.refetch()}>Try again</Button></div> : null;
  const company = companies.data?.companies.find(item => item.id === companies.data.activeCompanyId);
  if (!company || !["owner", "admin", "member"].includes(company.role ?? "")) return workspace ? <p role="alert">Select a company with active membership.</p> : null;
  let actor: string;
  try { actor = workspaceActorId(AuthStorage.getAuthHeader(), company.id); }
  catch { return workspace ? <p role="alert">Your company session changed. Reload the workspace.</p> : null; }
  const composer = <ReadComposer key={company.id + ":" + actor + ":" + company.role} companyId={company.id} actorId={actor} administrator={company.role === "owner" || company.role === "admin"} />;
  if (workspace) return <div className="space-y-5"><IntelligenceNavigation role={company.role ?? ""}/><section id="intelligence-assistant" aria-label="Ask Assistant">{composer}</section></div>;
  return <div className="space-y-2">{AuthStorage.getToken() && !TeamAuth.isAuthenticated() && !AuthStorage.isSessionTimedOut() && <IntelligenceHomeLink/>}{composer}</div>;
}

export function IntelligenceWorkspace() {
  return <AssistantReadPanel workspace />;
}
