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
import { PLATFORM_UI_NAME } from "@shared/brand";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Megaphone, Plus } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { withAuthDeadline } from "@/lib/auth-transport";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { CampaignDraftDialog } from "@/components/CampaignDraftDialog";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { DeskCockpit } from "@/components/cockpit/DeskCockpit";
import { AssistantReadPanel } from "@/components/business/AssistantReadPanel";
import { BusinessSetupEntry } from "@/components/business/BusinessSetupEntry";
import { BusinessOverview } from "@/components/business/BusinessOverview";
import { ActivityStreamPanel } from "@/components/activity/ActivityStreamPanel";
import { useWorkspaceNavigation } from "@/hooks/useWorkspaceNavigation";

type Workspace = ReturnType<typeof useWorkspaceNavigation>;

function VerifiedDashboard({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const canCreateDraft=workspace.manager&&!!workspace.companyId&&!!workspace.actorId;
  return (
    <div className="space-y-4 md:space-y-6" data-testid="native-business-dashboard">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-foreground" data-testid="text-dashboard-title">
            {t("dashboard.businessTitle", { defaultValue: "Your business today" })}
          </h1>
          <p className="text-xs md:text-sm text-muted-foreground mt-0.5">{t("dashboard.businessSubtitle", { defaultValue: "Manage your bookings, customers and work in one place." })}</p>
        </div>
        {canCreateDraft && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button data-testid="button-quick-actions"><Plus className="h-4 w-4 mr-2" />{t("dashboard.quickActions")}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={()=>setCreateDialogOpen(true)} data-testid="menu-create-campaign"><Megaphone className="h-4 w-4 mr-2" />Create campaign draft</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
      {workspace.manager && <BusinessSetupEntry companyId={workspace.companyId} actorId={workspace.actorId} />}
      {workspace.manager && <BusinessOverview companyId={workspace.companyId} actorId={workspace.actorId} />}
      <section aria-labelledby="business-shortcuts-title" className="space-y-3" data-testid="business-home-shortcuts">
        <h2 id="business-shortcuts-title" className="text-lg font-semibold">{t("dashboard.businessShortcuts", { defaultValue: "What would you like to do?" })}</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {workspace.features.filter(feature => feature.shortcut).map(feature => ({ href: feature.href, icon: feature.icon, label: t(feature.labelKey, { defaultValue: feature.label }) })).map(({ href, icon: Icon, label }) => <Button key={href} asChild variant="outline" className="h-auto min-h-12 justify-start gap-2 whitespace-normal p-3 text-left"><Link href={href}><Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{label}</Link></Button>)}
        </div>
      </section>
      <DeskCockpit companyId={workspace.companyId} actorId={workspace.actorId} />
      <AssistantReadPanel />
      <ActivityStreamPanel />
      {createDialogOpen&&canCreateDraft&&<CampaignDraftDialog workspace={workspace} onClose={()=>setCreateDialogOpen(false)}/>}
    </div>
  );
}

export default function Dashboard() {
  // A separate observer avoids a refetch/remount loop when scoped child panels
  // independently verify membership. It is never treated as cached authority.
  const workspace = useWorkspaceNavigation("dashboard");
  const verified = !!workspace.role && !!workspace.companyId && !!workspace.actorId && !workspace.loading;
  const demo = useQuery({
    queryKey: ["dashboard-demo-status", workspace.companyId, workspace.actorId],
    enabled: verified, staleTime: 0, gcTime: 0, retry: false, refetchOnMount: "always", refetchOnWindowFocus: true,
    queryFn: async ({signal}) => {
      const result = await withAuthDeadline(async requestSignal => (await apiRequest("GET", "/api/auth/dashboard-mode", undefined, {expectedCompanyId:workspace.companyId, expectedActorId:workspace.actorId}, requestSignal)).json(), undefined, signal);
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), workspace.companyId, workspace.actorId);
      if (typeof result?.enabled !== "boolean") throw Error("Dashboard access mode unavailable.");
      return result.enabled;
    },
  });
  if (workspace.loading) return <p role="status" data-testid="dashboard-company-check">Checking company access…</p>;
  if (!workspace.role || !workspace.companyId || !workspace.actorId) return <section data-testid="dashboard-company-required" className="space-y-3">
    <h1 className="text-xl font-semibold">{PLATFORM_UI_NAME}</h1>
    <p role="alert">A verified native company membership is required. Select a company you belong to or sign in again.</p>
    {workspace.native && <Button variant="outline" onClick={()=>void workspace.retry()}>Check company access again</Button>}
  </section>;
  if (demo.isError) return <section data-testid="dashboard-mode-required" className="space-y-3"><p role="alert">Dashboard access mode could not be verified.</p><Button variant="outline" onClick={()=>void demo.refetch()}>Retry</Button></section>;
  if (!demo.isSuccess || demo.isFetching || !demo.isFetchedAfterMount) return <p role="status" data-testid="dashboard-mode-check">Checking dashboard access mode…</p>;
  if (demo.data) return <section data-testid="dashboard-demo-held"><h1 className="text-xl font-semibold">{PLATFORM_UI_NAME} demonstration</h1><p role="status">A separate sample dashboard is unavailable. No business records are displayed here.</p></section>;
  return <VerifiedDashboard key={workspace.companyId+":"+workspace.actorId+":"+workspace.role} workspace={workspace} />;
}
