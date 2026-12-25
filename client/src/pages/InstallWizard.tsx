/**
 * ============================================================
 * © 2025 Titan Zero Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */
import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, CheckCircle, XCircle, AlertTriangle, Rocket, Shield, Database, Server } from "lucide-react";

import { parseInstallerChecks, parseInstallerSuccess, type InstallerChecks } from "@/lib/installer-response";

export default function InstallWizard() {
  const { t } = useTranslation();
  const [step, setStep] = useState<"checking" | "form" | "installing" | "success">("checking");
  const [formData, setFormData] = useState({
    adminEmail: "",
    adminPassword: "",
    confirmPassword: "",
    companyName: "",
  });
  const [setupToken, setSetupToken] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [adminEmail, setAdminEmail] = useState("");

  const { data: rawChecks, isLoading: isChecking, isFetching: checkingCurrent, error: requestError } = useQuery<InstallerChecks>({
    queryKey: ["/api/installer/check"],
    retry: false,
    queryFn: async () => {
      const response = await fetch("/api/installer/check", {
        cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("System check failed");
      const parsed = parseInstallerChecks(await response.json());
      if (!parsed) throw new Error("System check failed");
      return parsed;
    },
  });

  const checkData = requestError ? null : parseInstallerChecks(rawChecks);
  const checkError = requestError ?? (rawChecks !== undefined && !checkData ? new Error("System check failed") : null);
  useEffect(() => {
    if (checkData?.canInstall && !isChecking && !checkingCurrent && !checkError && step === "checking") {
      setStep("form");
    } else if (step === "form" && !checkingCurrent && (checkError || !checkData?.canInstall)) {
      setSetupToken("");
      setFormData(previous => ({ ...previous, adminPassword: "", confirmPassword: "" }));
      setStep("checking");
    }
  }, [checkData, checkError, isChecking, checkingCurrent, step]);

  const installMutation = useMutation({
    mutationFn: async () => {
      // The operator supplies this server-side secret once for this request.
      // Never persist it, put it in a URL/body, or use the authenticated API helper.
      const token = setupToken;
      setSetupToken("");
      const response = await fetch("/api/installer/install", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Install-Token": token },
        body: JSON.stringify({
          adminEmail: formData.adminEmail,
          adminPassword: formData.adminPassword,
          companyName: formData.companyName,
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) {
        if (response.status === 403) throw new Error("Setup token rejected or installation already completed. Verify the token and check installation status.");
        if (response.status === 409) throw new Error("Installation is already in progress. Check installation status before retrying.");
        throw new Error("Installation failed. Check server configuration and installation status before retrying.");
      }
      let reply: unknown;
      try { reply = await response.json(); }
      catch { throw new Error("Installation response was incomplete. Check status before retrying."); }
      const data = parseInstallerSuccess(reply);
      if (!data) throw new Error("Installation response was incomplete. Check status before retrying.");
      return data;
    },
    retry: false,
    onSuccess: (data) => {
      setAdminEmail(data.admin.email);
      setFormData({ adminEmail: "", adminPassword: "", confirmPassword: "", companyName: "" });
      setStep("success");
      // Don't immediately invalidate here: the outer router would unmount
      // this success screen. The explicit login action reloads current status.
    },
    onError: (error: Error) => {
      setFormData(previous => ({ ...previous, adminPassword: "", confirmPassword: "" }));
      setErrors({ submit: error.name === "TimeoutError" || error.name === "AbortError"
        ? "Installation status is uncertain after a timeout. Check status before retrying."
        : error.message || t("install.validation.installFailed") });
      setStep("form");
    },
  });

  const checkStatus = () => window.location.reload();

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (window.location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) {
      newErrors.submit = "Open the installer using HTTPS before entering credentials.";
    }
    if (!setupToken.trim()) {
      newErrors.setupToken = "Enter the setup token configured by your server operator.";
    }

    if (!formData.adminEmail) {
      newErrors.adminEmail = t("install.validation.emailRequired");
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.adminEmail)) {
      newErrors.adminEmail = t("install.validation.emailInvalid");
    }

    if (!formData.adminPassword) {
      newErrors.adminPassword = t("install.validation.passwordRequired");
    } else if (formData.adminPassword.length < 8) {
      newErrors.adminPassword = t("install.validation.passwordMinLength");
    }

    if (formData.adminPassword !== formData.confirmPassword) {
      newErrors.confirmPassword = t("install.validation.passwordsNoMatch");
    }

    if (!formData.companyName) {
      newErrors.companyName = t("install.validation.companyRequired");
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleInstall = () => {
    if (checkData?.canInstall && !checkError && !checkingCurrent && !installMutation.isPending && validateForm()) {
      setStep("installing");
      installMutation.mutate();
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case "success":
        return <CheckCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />;
      case "warning":
        return <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />;
      case "error":
        return <XCircle className="h-5 w-5 text-rose-600 dark:text-rose-400" />;
      default:
        return null;
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-2xl">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-gradient-to-br from-slate-900 to-slate-800 dark:from-slate-100 dark:to-slate-200 mb-4">
            <Rocket className="h-8 w-8 text-slate-100 dark:text-slate-900" />
          </div>
          <h1 className="text-3xl font-bold mb-2">{t("install.title")}</h1>
          <p className="text-muted-foreground">
            {t("install.subtitle")}
          </p>
        </div>

        {step === "checking" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Server className="h-5 w-5" />
                {t("install.checking.title")}
              </CardTitle>
              <CardDescription>
                {t("install.checking.description")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isChecking && (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
              )}

              {checkError && (
                <Alert variant="destructive">
                  <XCircle className="h-4 w-4" />
                  <AlertDescription>
                    {t("install.checking.failed")}
                  </AlertDescription>
                </Alert>
              )}

              {!isChecking && (checkError || !checkData?.canInstall) && (
                <Button variant="outline" onClick={checkStatus}>Check again</Button>
              )}

              {checkData && (
                <div className="space-y-4">
                  {checkData.checks.map((check, index) => (
                    <div
                      key={index}
                      className="flex items-start gap-3 p-3 rounded-lg border bg-card"
                      data-testid={`check-${check.name.toLowerCase().replace(/\s+/g, '-')}`}
                    >
                      <div className="mt-0.5">{getStatusIcon(check.status)}</div>
                      <div className="flex-1">
                        <div className="font-medium">{check.name}</div>
                        <div className="text-sm text-muted-foreground">
                          {check.message}
                        </div>
                      </div>
                    </div>
                  ))}

                  {!checkData.canInstall && (
                    <Alert variant="destructive">
                      <XCircle className="h-4 w-4" />
                      <AlertDescription>
                        {t("install.checking.fixErrors")}
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {step === "form" && checkData?.canInstall && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Shield className="h-5 w-5" />
                {t("install.form.title")}
              </CardTitle>
              <CardDescription>
                {t("install.form.description")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="p-4 rounded-lg border bg-muted/50">
                <div className="flex items-center gap-2 text-sm text-emerald-600 dark:text-emerald-400">
                  <CheckCircle className="h-4 w-4" />
                  <span className="font-medium">{t("install.form.checksPassed")}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {t("install.form.serverMeetsRequirements")}
                </p>
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="setupToken">Server setup token</Label>
                  <Input id="setupToken" type="password" autoComplete="off"
                    spellCheck={false} value={setupToken}
                    onChange={(e) => setSetupToken(e.target.value)}
                    data-testid="input-setup-token" />
                  <p className="text-xs text-muted-foreground">Enter the INSTALL_SETUP_TOKEN configured privately on the server. Use HTTPS, or a local loopback connection.</p>
                  {errors.setupToken && <p className="text-sm text-rose-600 dark:text-rose-400">{errors.setupToken}</p>}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="companyName">{t("install.form.companyName")}</Label>
                  <Input
                    id="companyName"
                    type="text"
                    placeholder={t("install.form.companyNamePlaceholder")}
                    value={formData.companyName}
                    onChange={(e) => setFormData({ ...formData, companyName: e.target.value })}
                    data-testid="input-company-name"
                  />
                  {errors.companyName && (
                    <p className="text-sm text-rose-600 dark:text-rose-400">{errors.companyName}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="adminEmail">{t("install.form.adminEmail")}</Label>
                  <Input
                    id="adminEmail"
                    type="email"
                    placeholder={t("install.form.adminEmailPlaceholder")}
                    value={formData.adminEmail}
                    onChange={(e) => setFormData({ ...formData, adminEmail: e.target.value })}
                    data-testid="input-admin-email"
                  />
                  {errors.adminEmail && (
                    <p className="text-sm text-rose-600 dark:text-rose-400">{errors.adminEmail}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="adminPassword">{t("install.form.adminPassword")}</Label>
                  <Input
                    id="adminPassword"
                    type="password"
                    placeholder={t("install.form.adminPasswordPlaceholder")}
                    value={formData.adminPassword}
                    onChange={(e) => setFormData({ ...formData, adminPassword: e.target.value })}
                    data-testid="input-admin-password"
                  />
                  {errors.adminPassword && (
                    <p className="text-sm text-rose-600 dark:text-rose-400">{errors.adminPassword}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="confirmPassword">{t("install.form.confirmPassword")}</Label>
                  <Input
                    id="confirmPassword"
                    type="password"
                    placeholder={t("install.form.confirmPasswordPlaceholder")}
                    value={formData.confirmPassword}
                    onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                    data-testid="input-confirm-password"
                  />
                  {errors.confirmPassword && (
                    <p className="text-sm text-rose-600 dark:text-rose-400">{errors.confirmPassword}</p>
                  )}
                </div>

              </div>

              {errors.submit && (
                <Alert variant="destructive">
                  <XCircle className="h-4 w-4" />
                  <AlertDescription>{errors.submit}
                    <Button variant="outline" size="sm" className="mt-2 block" onClick={checkStatus}>Check installation status</Button>
                  </AlertDescription>
                </Alert>
              )}

              <Button
                onClick={handleInstall}
                className="w-full"
                size="lg"
                disabled={installMutation.isPending || checkingCurrent || !!checkError}
                data-testid="button-install"
              >
                {installMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t("install.form.installButton")}
              </Button>
            </CardContent>
          </Card>
        )}

        {step === "installing" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Database className="h-5 w-5" />
                {t("install.installing.title")}
              </CardTitle>
              <CardDescription>
                {t("install.installing.description")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col items-center justify-center py-8 space-y-4">
                <Loader2 className="h-12 w-12 animate-spin text-primary" />
                <div className="text-center space-y-2">
                  <p className="font-medium">{t("install.installing.settingUp")}</p>
                  <p className="text-sm text-muted-foreground">
                    {t("install.installing.creatingDatabase")}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {step === "success" && adminEmail && (
          <Card className="border-emerald-600/20 dark:border-emerald-400/20">
            <CardHeader>
              <div className="flex items-center justify-center mb-4">
                <div className="w-12 h-12 rounded-full bg-emerald-600/10 dark:bg-emerald-400/10 flex items-center justify-center">
                  <CheckCircle className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
                </div>
              </div>
              <CardTitle className="text-center">{t("install.success.title")}</CardTitle>
              <CardDescription className="text-center">
                {t("install.success.description")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <Alert>
                <Shield className="h-4 w-4" />
                <AlertDescription>
                  <span className="font-medium">{t("install.success.important")}</span> {t("install.success.saveCredentials")}
                </AlertDescription>
              </Alert>

              <div className="space-y-3 p-4 rounded-lg border bg-muted/50">
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">{t("install.success.adminEmail")}</p>
                  <p className="font-mono font-medium" data-testid="text-admin-email">{adminEmail}</p>
                </div>

              </div>

              <div className="space-y-3">
                <h4 className="font-medium">{t("install.success.nextSteps")}</h4>
                <ol className="list-decimal list-inside space-y-2 text-sm text-muted-foreground">
                  <li>{t("install.success.step1")}</li>
                  <li>{t("install.success.step2")}</li>
                  <li>{t("install.success.step3")}</li>
                  <li>{t("install.success.step4")}</li>
                  <li>{t("install.success.step5")}</li>
                </ol>
              </div>

              <Button
                onClick={() => window.location.href = "/login"}
                className="w-full"
                size="lg"
                data-testid="button-go-to-login"
              >
                {t("install.success.goToLogin")}
              </Button>
            </CardContent>
          </Card>
        )}

        <div className="text-center mt-8 text-sm text-muted-foreground">
          <p>{t("install.footer.needHelp")} <a href="/INSTALLATION.md" className="underline hover:text-foreground">{t("install.footer.installationGuide")}</a></p>
        </div>
      </div>
    </div>
  );
}
