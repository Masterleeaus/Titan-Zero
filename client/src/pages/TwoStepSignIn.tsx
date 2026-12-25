/**
 * /two-step (#471 phase 4): the second step of signing in.
 * - verify: enter the 6-digit code from the authenticator app, or one backup code.
 * - enrol: a platform admin without two-step sets it up here before getting in.
 * Large text and plain steps, so it reads well on an iPad.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthStorage } from "@/lib/auth-storage";
import { continueFrontDeskIntent } from "@/lib/plugin-billing-intent";
import { AuthUnavailableError } from "@/lib/auth-transport";
import { afterSignInPath, captureTwoStepGuestScope, clearTwoStep, persistTwoStepSession, postTwoStep, readTwoStep, readTwoStepTokenStrict, twoStepFailure,
  verifiedTwoStepSession, verifiedTwoStepSetup, type TwoStepSession } from "@/lib/two-step";

export function BackupCodeList({ codes }: { codes: string[] }) {
  return (
    <ol className="grid grid-cols-2 gap-2 font-mono text-lg" data-testid="list-backup-codes">
      {codes.map((code) => (
        <li key={code} className="rounded border px-3 py-2 text-center">{code}</li>
      ))}
    </ol>
  );
}

export default function TwoStepSignIn() {
  const { t } = useTranslation();
  const [challenge] = useState(readTwoStep);
  const [scope] = useState(() => captureTwoStepGuestScope(AuthStorage));
  const invalidScope = useRef(!scope);
  const consumedChallenge = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [scopeBlocked, setScopeBlocked] = useState(!scope);
  const scopeMessage = "Your session changed or could not be verified. Please sign in again.";
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState(scope ? "" : scopeMessage);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [finished, setFinished] = useState<TwoStepSession | null>(null);

  const blockScope = () => {
    invalidScope.current = true;
    if (mounted.current) { setScopeBlocked(true); setError(scopeMessage); }
    return false;
  };

  const checkBoundary = () => {
    if (!mounted.current || invalidScope.current || !scope || !AuthStorage.isNativeLoginStateCurrent(scope)) return blockScope();
    let liveToken: string | null;
    try { liveToken = readTwoStepTokenStrict(); } catch { return blockScope(); }
    // A consumed challenge may be absent during an explicit persistence retry,
    // but a newly issued challenge must never be overwritten or cleared.
    if (consumedChallenge.current ? liveToken !== null && liveToken !== challenge?.challengeToken : liveToken === null || liveToken !== challenge?.challengeToken) return blockScope();
    return true;
  };

  const challengeCleared = () => {
    try { return readTwoStepTokenStrict() === null; } catch { return false; }
  };

  const clearConsumedChallenge = () => {
    consumedChallenge.current = true;
    if (clearTwoStep(challenge?.challengeToken) && challengeCleared()) return true;
    if (checkBoundary()) setError("Your browser could not clear the verified sign-in challenge. Retry saving the session.");
    return false;
  };

  const signIn = (session: TwoStepSession) => {
    if (!mounted.current) return;
    if (!scope || !checkBoundary() || !clearConsumedChallenge()) { setFinished(session); return; }
    const committed = persistTwoStepSession(session, AuthStorage, scope);
    if (!committed) {
      setFinished(session);
      if (checkBoundary()) setError("Your browser could not save the verified session. Enable browser storage and retry here without entering another code.");
      return;
    }
    const destination = afterSignInPath(session.user.role);
    if (!AuthStorage.isNativeLoginStateCurrent(committed) || !challengeCleared()) { setFinished(session); blockScope(); return; }
    window.location.href = destination;
  };

  if (!challenge) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Card className="w-full max-w-md space-y-4 p-6 text-lg">
          <h1 className="text-2xl font-semibold">{t("twoStep.expiredTitle", { defaultValue: "Please sign in again" })}</h1>
          <p>{t("twoStep.expiredBody", { defaultValue: "This sign-in has expired. Signing in again takes you back here." })}</p>
          <Button className="w-full" size="lg" onClick={() => (window.location.href = continueFrontDeskIntent("/login", window.location.search))} data-testid="button-two-step-back">
            {t("twoStep.backToSignIn", { defaultValue: "Back to sign in" })}
          </Button>
        </Card>
      </div>
    );
  }

  const run = async (work: () => Promise<void>) => {
    if (inFlight.current || !checkBoundary()) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure: unknown) {
      if (mounted.current) setError(failure instanceof AuthUnavailableError ? failure.message : "Two-step sign-in is unavailable. Please try again or sign in again.");
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const handleFailure = (status: number, body: unknown) => {
    if (!checkBoundary()) return;
    const failure = twoStepFailure(status, body);
    if (failure.expired) {
      if (!clearTwoStep(challenge.challengeToken) || !challengeCleared()) { blockScope(); return; }
      invalidScope.current = true;
      window.location.href = continueFrontDeskIntent("/login", window.location.search);
      return;
    }
    setError(failure.message);
  };

  const verify = () =>
    run(async () => {
      const { ok, status, body } = await postTwoStep("/api/auth/two-step/verify", { challengeToken: challenge.challengeToken, code });
      if (!mounted.current) return;
      if (!ok) return handleFailure(status, body);
      signIn(verifiedTwoStepSession(body));
    });

  const startEnrol = () =>
    run(async () => {
      const { ok, status, body } = await postTwoStep("/api/auth/two-step/enrol/start", { challengeToken: challenge.challengeToken });
      if (!mounted.current) return;
      if (!ok) return handleFailure(status, body);
      if (checkBoundary()) setSetup(verifiedTwoStepSetup(body));
    });

  const finishEnrol = () =>
    run(async () => {
      const { ok, status, body } = await postTwoStep("/api/auth/two-step/enrol/finish", { challengeToken: challenge.challengeToken, code });
      if (!mounted.current) return;
      if (!ok) return handleFailure(status, body);
      const session = verifiedTwoStepSession(body, true);
      setFinished(session); // Backup codes stay in component memory even if session ownership changed.
      if (checkBoundary()) clearConsumedChallenge();
    });

  const codeField = (label: string) => (
    <div className="space-y-2">
      <Label htmlFor="two-step-code" className="text-lg">{label}</Label>
      <Input
        id="two-step-code"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        inputMode={challenge.mode === "enrol" ? "numeric" : "text"}
        autoComplete="one-time-code"
        autoFocus
        className="h-14 text-center text-2xl tracking-widest"
        data-testid="input-two-step-code"
      />
    </div>
  );

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-md space-y-5 p-6 text-lg">
        {finished ? (
          <>
            {finished.backupCodes ? (
              <>
                <h1 className="text-2xl font-semibold">{t("twoStep.saveCodesTitle", { defaultValue: "Save your backup codes" })}</h1>
                <p>{t("twoStep.saveCodesBody", { defaultValue: "Each code works once if you can't use your authenticator app. Keep them somewhere safe. They won't be shown again." })}</p>
                <BackupCodeList codes={finished.backupCodes} />
              </>
            ) : (
              <h1 className="text-2xl font-semibold">Code verified</h1>
            )}
            <Button className="w-full" size="lg" disabled={scopeBlocked} onClick={() => signIn(finished)} data-testid="button-two-step-continue">
              {finished.backupCodes ? t("twoStep.savedContinue", { defaultValue: "I've saved them, continue" }) : "Retry saving session"}
            </Button>
          </>
        ) : challenge.mode === "verify" ? (
          <>
            <h1 className="text-2xl font-semibold">{t("twoStep.verifyTitle", { defaultValue: "Enter your sign-in code" })}</h1>
            <p>{t("twoStep.verifyBody", { defaultValue: "Open your authenticator app and type the 6-digit code for Titan Zero. You can also use one of your backup codes." })}</p>
            {codeField(t("twoStep.codeLabel", { defaultValue: "Code" }))}
            <Button className="w-full" size="lg" disabled={scopeBlocked || busy || code.trim().length < 6} onClick={verify} data-testid="button-two-step-verify">
              {t("twoStep.verify", { defaultValue: "Sign in" })}
            </Button>
          </>
        ) : !setup ? (
          <>
            <h1 className="text-2xl font-semibold">{t("twoStep.enrolTitle", { defaultValue: "Set up two-step sign-in" })}</h1>
            <p>{t("twoStep.enrolBody", { defaultValue: "Admin accounts need a code from an authenticator app as well as a password. You'll need an app such as Google Authenticator, Microsoft Authenticator or 1Password." })}</p>
            <Button className="w-full" size="lg" disabled={scopeBlocked || busy} onClick={startEnrol} data-testid="button-two-step-enrol-start">
              {t("twoStep.enrolStart", { defaultValue: "Start setup" })}
            </Button>
          </>
        ) : (
          <>
            <h1 className="text-2xl font-semibold">{t("twoStep.enrolAddTitle", { defaultValue: "Add Titan Zero to your app" })}</h1>
            <ol className="list-decimal space-y-2 pl-6">
              <li>{t("twoStep.enrolStep1", { defaultValue: "On this device, tap the button below. On another device, type the key into your app." })}</li>
              <li>{t("twoStep.enrolStep2", { defaultValue: "Type the 6-digit code your app shows." })}</li>
            </ol>
            <Button asChild variant="outline" size="lg" className="w-full">
              <a href={setup.otpauthUrl} data-testid="link-two-step-otpauth">{t("twoStep.openApp", { defaultValue: "Open in authenticator app" })}</a>
            </Button>
            <div className="space-y-1">
              <p className="text-base text-muted-foreground">{t("twoStep.keyLabel", { defaultValue: "Setup key" })}</p>
              <p className="break-all rounded border px-3 py-2 font-mono text-xl" data-testid="text-two-step-secret">
                {setup.secret.match(/.{1,4}/g)?.join(" ")}
              </p>
            </div>
            {codeField(t("twoStep.firstCodeLabel", { defaultValue: "Code from your app" }))}
            <Button className="w-full" size="lg" disabled={scopeBlocked || busy || code.trim().length < 6} onClick={finishEnrol} data-testid="button-two-step-enrol-finish">
              {t("twoStep.enrolFinish", { defaultValue: "Turn on and sign in" })}
            </Button>
          </>
        )}
        {error && (
          <>
            <p role="alert" className="text-base text-destructive" data-testid="text-two-step-error">{error}</p>
            {(!finished || scopeBlocked) && <Button variant="outline" className="w-full" onClick={() => { invalidScope.current = true; clearTwoStep(challenge.challengeToken); window.location.href = continueFrontDeskIntent("/login", window.location.search); }}>Back to sign in</Button>}
          </>
        )}
      </Card>
    </div>
  );
}
