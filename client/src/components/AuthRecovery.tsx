import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export function AuthLoading() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 p-6" role="status" aria-live="polite" data-testid="auth-loading">
      <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
      <p className="text-sm text-muted-foreground">Checking your session…</p>
    </div>
  );
}

export function AuthRecovery({ retry, signIn, offline }: { retry: () => void; signIn: () => void; offline?: boolean }) {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <section className="w-full max-w-md rounded-lg border bg-card p-6 space-y-4 text-center" role="alert" data-testid="auth-recovery">
        <AlertTriangle className="mx-auto h-9 w-9 text-amber-500" aria-hidden="true" />
        <h1 className="text-lg font-semibold">{offline ? "You’re offline" : "We couldn’t verify your session"}</h1>
        <p className="text-sm text-muted-foreground">
          {offline ? "Check your connection and try again." : "The sign-in service may be temporarily unavailable. Try again, or sign in again if the issue persists."}
          {" "}We haven't signed you out.
        </p>
        <div className="flex flex-wrap gap-2 justify-center">
          <Button type="button" onClick={retry} data-testid="auth-retry">Retry</Button>
          <Button type="button" variant="outline" onClick={signIn} data-testid="auth-sign-in-again">Sign in again</Button>
        </div>
      </section>
    </main>
  );
}
