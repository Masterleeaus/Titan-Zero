/// <reference types="vite/client" />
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
import { Switch, Route, useLocation, Redirect } from "wouter";
import { queryClient, retryAuthRecovery } from "./lib/queryClient";
import { AuthSessionEndedError, AuthUnavailableError, isAuthSessionEnded } from "./lib/auth-transport";
import { markTerminalScope, terminalScope, terminalScopeMatches, sameTerminalScope } from "./lib/terminal-session-scope";
import { AuthLoading, AuthRecovery } from "@/components/AuthRecovery";
import { loginForLocation, frontDeskIntentDestination, FRONT_DESK_UPGRADE_PATH, FRONT_DESK_TRIAL_PATH, FRONT_DESK_CONNECT_PATH, PLUGIN_CONNECT } from "@/lib/plugin-billing-intent";
import { afterSignInPath } from "@/lib/two-step";
import { frontDeskUpgradeTarget } from "@/lib/front-desk-links";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Loader2, AlertTriangle, RefreshCw } from "lucide-react";
import { AppSidebar } from "@/components/app-sidebar";
import { TeamMemberSidebar } from "@/components/TeamMemberSidebar";
import { AdminTeamMemberSidebar } from "@/components/AdminTeamMemberSidebar";
import { ThemeProvider } from "@/components/ThemeProvider";
import { BrandingProvider, useBranding } from "@/components/BrandingProvider";
import { DirectionProvider } from "@/components/DirectionProvider";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { lazy, Suspense, useEffect, useState, useCallback, useRef, type ComponentType } from "react";
import { AuthStorage } from "./lib/auth-storage";
import { TeamAuth } from "./lib/team-auth";
import Dashboard from "@/pages/Dashboard";
import { IntelligenceWorkspace } from "@/components/business/AssistantReadPanel";
import Campaigns from "@/pages/Campaigns";
import CampaignDetail from "@/pages/CampaignDetail";
import Calls from "@/pages/Calls";
import CallDetail from "@/pages/CallDetail";
import Analytics from "@/pages/Analytics";
import Billing from "@/pages/Billing";
import PaymentResult from "@/pages/PaymentResult";
import KnowledgeBase from "@/pages/KnowledgeBase";
import Agents from "@/pages/Agents";
import Voices from "@/pages/Voices";
import PhoneNumbers from "@/pages/PhoneNumbers";
import AllContacts from "@/pages/AllContacts";
import ContactsPage from "@/pages/ContactsPage";
import { customerContactsHref, contactsHref } from "@/lib/contact-categories";
import BusinessServicesPage from "@/pages/BusinessServicesPage";
import BusinessProcurementPage from "@/pages/BusinessProcurementPage";
import BusinessQuotesPage from "@/pages/BusinessQuotesPage";
import BusinessJobsPage from "@/pages/BusinessJobsPage";
import AssignedVisitsPage from "@/pages/AssignedVisitsPage";
import AttendancePage from "@/pages/AttendancePage";
import AssetsPage from "@/pages/AssetsPage";
import BusinessInvoicesPage from "@/pages/BusinessInvoicesPage";
import BusinessBookingsPage from "@/pages/BusinessBookingsPage";
import Settings from "@/pages/Settings";
import WorkforceRoster from "@/pages/workforce/Roster";
import WorkforceHierarchy from "@/pages/workforce/Hierarchy";
import WorkforceTasks from "@/pages/workforce/Tasks";
import WorkforceAgentDetail from "@/pages/workforce/AgentDetail";
import Login from "@/pages/Login";
import LandingPage from "@/pages/LandingPage";
import AdminDashboard from "@/pages/AdminDashboard";
import AdminCampaignDetail from "@/pages/AdminCampaignDetail";
import PrivacyPolicy from "@/pages/policies/PrivacyPolicy";
import TermsOfService from "@/pages/policies/TermsOfService";
import CookiePolicy from "@/pages/policies/CookiePolicy";
import InstallWizard from "@/pages/InstallWizard";
import NotFound from "@/pages/not-found";
import FlowsPage from "@/pages/FlowsPage";
import WidgetsPage from "@/pages/WidgetsPage";
import FlowBuilderPage from "@/pages/FlowBuilderPage";
import FlowExecutionLogsPage from "@/pages/FlowExecutionLogsPage";
import WebhookConfigPage from "@/pages/WebhookConfigPage";
import FormsPage from "@/pages/FormsPage";
import LegacyAppointmentHistoryPage from "@/pages/LegacyAppointmentHistoryPage";
import FlowTemplatesPage from "@/pages/FlowTemplatesPage";
import IncomingConnections from "@/pages/IncomingConnections";
import ToolsPage from "@/pages/ToolsPage";
import GoogleCallbackPage from "@/pages/GoogleCallbackPage";
import PromptTemplates from "@/pages/PromptTemplates";
import TransactionHistory from "@/pages/TransactionHistory";
import Blog from "@/pages/Blog";
import BlogPost from "@/pages/BlogPost";
import Contact from "@/pages/Contact";
import LoginPage from "@/pages/LoginPage";
import AcceptInvitation from "@/pages/AcceptInvitation";
import PublicInvoicePage from "@/pages/PublicInvoicePage";
import TwoStepSignIn from "@/pages/TwoStepSignIn";
import TeamMemberLogin from "@/pages/TeamMemberLogin";
import AdminTeamLogin from "@/pages/AdminTeamLogin";
import FeaturesPage from "@/pages/FeaturesPage";
import PricingPage from "@/pages/PricingPage";
import UseCasesPage from "@/pages/UseCasesPage";
import IntegrationsPage from "@/pages/IntegrationsPage";
import { StartCleaningBusinessPage, CleaningAcademyPage, ExpandCleaningBusinessPage, CleaningOpportunitiesPage, CleaningBusinessSoftwarePage, AIForCleaningBusinessesPage } from "@/pages/CleaningJourneyPages";
import { CleaningHubPage, CleaningPricingPage, CleaningQuotingPage, CleaningJobCostingPage, CleaningChecklistsPage, CleaningRecurringPage, CleaningRoutePlanningPage, CleaningFollowUpPage, CleaningTrainingPage } from "@/pages/CleaningPages";
import { CleaningToolsHubPage, CleaningInteractiveToolPage, CleaningServiceToolPage } from "@/pages/CleaningTools";
import { PluginSuitePage, SchedulingPluginPage, SchedulingPluginFreePage, SchedulingPluginAssistantPage, SchedulingPluginTeamPage, SchedulingPluginCompatibilityPage, SchedulingPluginInstallationPage, SchedulingPluginBillingPage, SchedulingPluginFaqPage, SchedulingPluginPrivacyPage, SchedulingPluginTermsPage } from "@/pages/PluginPages";

import Approvals from "@/pages/Approvals";
import ConnectorsPage from "@/pages/ConnectorsPage";
import FollowUpSchedulesPage from "@/pages/FollowUpSchedulesPage";
import LeadInboxPage from "@/pages/LeadInboxPage";
import AcademyPage from "@/pages/AcademyPage";
import ConnectorCallbackPage from "@/pages/ConnectorCallbackPage";
import ChatbotBuilder from "@/pages/ChatbotBuilder";
import ChatbotWizard from "@/pages/chatbot-builder/wizard-shell";
import ChatbotInboxPage from "@/pages/chatbot-inbox/inbox-page";
import MarketingHome from "@/pages/modes/MarketingHome";
import InboxHome from "@/pages/modes/InboxHome";
import { ModeRouteGuard } from "@/components/modes/ModeRouteGuard";
import {
  AnalyticsPage as ChatbotAnalyticsPage,
  CannedResponsesPage as ChatbotCannedResponsesPage,
  ContactsPage as ChatbotContactsPage,
  KnowledgeBasePage as ChatbotKnowledgeBasePage,
} from "@/pages/chatbot-admin";
import { ScrollToTop } from "@/components/ScrollToTop";
import { NotificationBell } from "@/components/NotificationBell";
import { HeaderBannerNotifications } from "@/components/HeaderBannerNotifications";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { CookieConsentBanner } from "@/components/CookieConsentBanner";
import { AnalyticsScripts } from "@/components/AnalyticsScripts";
import { SessionTimeoutDialog } from "@/components/SessionTimeoutDialog";
import { useActivityTimeout } from "@/hooks/useActivityTimeout";
import { apiRequest } from "@/lib/queryClient";
import { PluginRegistryProvider, usePluginRegistry } from "@/contexts/plugin-registry";
import { PluginBootstrapper } from "@/components/plugin-bootstrapper";
import { DynamicLanguagesProvider } from "@/contexts/dynamic-languages";

function PluginConversationsPage() {
  const registry = usePluginRegistry();
  const routes = registry.getRoutes();
  const conversationRoute = routes.find(r => r.id === 'messaging-conversations');
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (conversationRoute) return;
    const timer = setTimeout(() => setTimedOut(true), 10000);
    return () => clearTimeout(timer);
  }, [conversationRoute]);

  if (!conversationRoute) {
    if (timedOut) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-center gap-4">
          <AlertTriangle className="w-10 h-10 text-amber-500" />
          <div>
            <h3 className="text-lg font-medium mb-1" data-testid="text-conversations-error">Conversations Unavailable</h3>
            <p className="text-sm text-muted-foreground max-w-md mb-4">
              The messaging plugin could not be loaded. This may be due to a configuration issue or a temporary error.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
              data-testid="button-conversations-retry"
            >
              <RefreshCw className="w-4 h-4" />
              Refresh page
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center justify-center h-full text-center gap-4">
        <Loader2 className="w-10 h-10 text-muted-foreground animate-spin" />
        <div>
          <h3 className="text-lg font-medium mb-1" data-testid="text-conversations-loading">Loading Conversations</h3>
          <p className="text-sm text-muted-foreground max-w-md">
            The messaging plugin is loading. Please wait a moment or refresh the page.
          </p>
        </div>
      </div>
    );
  }

  const ConversationComponent = conversationRoute.component;

  return (
    <div className="-mx-4 md:-mx-10 lg:-mx-16 xl:-mx-20 -my-4 md:-my-6 h-[calc(100vh-3.5rem)]">
      <ConversationComponent />
    </div>
  );
}

export function SessionTimeoutWrapper({ children }: { children: React.ReactNode }) {
  const logoutStarted = useRef(false);

  const handleTimeout = useCallback(() => {
    if (logoutStarted.current) return;
    let scope: ReturnType<typeof AuthStorage.captureNativeLoginState>;
    try { scope = AuthStorage.captureNativeLoginState(); } catch { return; }
    const team = !!scope.team;
    if (!team && !scope.native) return;
    let destination: string;
    if (team) {
      let admin = false;
      try { admin = JSON.parse(scope.teamData ?? "null")?.type === "admin"; } catch { /* use the team login */ }
      destination = admin ? "/admin/team/login" : "/team/login";
    } else {
      destination = loginForLocation(window.location.pathname, window.location.search);
    }
    logoutStarted.current = true;
    const cleared = AuthStorage.clearOwnedIdleSession(scope, team);
    if (!cleared) { logoutStarted.current = false; return; }
    queryClient.clear();
    if (!AuthStorage.isNativeLoginStateCurrent(cleared)) { logoutStarted.current = false; return; }
    if (!team) {
      // Only a native logout revokes the native refresh cookie.
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
      }).catch(() => {});
    }
    if (!AuthStorage.isNativeLoginStateCurrent(cleared)) { logoutStarted.current = false; return; }
    // A document navigation also resets the Router's stored authentication snapshot.
    window.location.assign(destination);
  }, []);

  const { isWarningVisible, remainingTime, dismissWarning } = useActivityTimeout({
    enabled: AuthStorage.isAuthenticated(),
    onTimeout: handleTimeout,
    warningThresholdMs: 5 * 60 * 1000,
  });

  return (
    <>
      {children}
      <SessionTimeoutDialog
        open={isWarningVisible}
        remainingTime={remainingTime}
        onContinue={dismissWarning}
        onLogout={handleTimeout}
      />
    </>
  );
}


function PublicRouter() {
  return (
    <>
      <ScrollToTop />
      <Switch>
        <Route path="/" component={LandingPage} />
        <Route path="/login" component={LoginPage} />
        <Route path="/two-step" component={TwoStepSignIn} />
        <Route path="/invite/:token" component={AcceptInvitation} />
        <Route path="/register" component={LoginPage} />
        <Route path="/team/login" component={TeamMemberLogin} />
        <Route path="/admin/team/login" component={AdminTeamLogin} />
        <Route path="/features" component={FeaturesPage} />
        <Route path="/pricing" component={PricingPage} />
        <Route path="/use-cases" component={UseCasesPage} />
        <Route path="/integrations" component={IntegrationsPage} />
        <Route path="/start-cleaning-business" component={StartCleaningBusinessPage} />
        <Route path="/cleaning-academy" component={CleaningAcademyPage} />
        <Route path="/expand-cleaning-business" component={ExpandCleaningBusinessPage} />
        <Route path="/cleaning-opportunities" component={CleaningOpportunitiesPage} />
        <Route path="/cleaning-business-software" component={CleaningBusinessSoftwarePage} />
        <Route path="/ai-for-cleaning-businesses" component={AIForCleaningBusinessesPage} />
        <Route path="/cleaning/tools/:slug" component={CleaningInteractiveToolPage} />
        <Route path="/cleaning/services/:slug" component={CleaningServiceToolPage} />
        <Route path="/cleaning/tools" component={CleaningToolsHubPage} />
        <Route path="/cleaning/training" component={CleaningTrainingPage} />
        <Route path="/cleaning/pricing" component={CleaningPricingPage} />
        <Route path="/cleaning/quoting" component={CleaningQuotingPage} />
        <Route path="/cleaning/job-costing" component={CleaningJobCostingPage} />
        <Route path="/cleaning/checklists" component={CleaningChecklistsPage} />
        <Route path="/cleaning/recurring-services" component={CleaningRecurringPage} />
        <Route path="/cleaning/route-planning" component={CleaningRoutePlanningPage} />
        <Route path="/cleaning/follow-up" component={CleaningFollowUpPage} />
        <Route path="/cleaning" component={CleaningHubPage} />
        <Route path="/plugins" component={PluginSuitePage} />
        <Route path="/plugins/scheduling-enquiries-manager/free" component={SchedulingPluginFreePage} />
        <Route path="/plugins/scheduling-enquiries-manager/assistant" component={SchedulingPluginAssistantPage} />
        <Route path="/plugins/scheduling-enquiries-manager/team" component={SchedulingPluginTeamPage} />
        <Route path="/plugins/scheduling-enquiries-manager/compatibility" component={SchedulingPluginCompatibilityPage} />
        <Route path="/plugins/scheduling-enquiries-manager/installation" component={SchedulingPluginInstallationPage} />
        <Route path="/plugins/scheduling-enquiries-manager/billing" component={SchedulingPluginBillingPage} />
        <Route path="/plugins/scheduling-enquiries-manager/faq" component={SchedulingPluginFaqPage} />
        <Route path="/plugins/scheduling-enquiries-manager/privacy" component={SchedulingPluginPrivacyPage} />
        <Route path="/plugins/scheduling-enquiries-manager/terms" component={SchedulingPluginTermsPage} />
        <Route path="/plugins/scheduling-enquiries-manager" component={SchedulingPluginPage} />
        <Route path="/contact" component={Contact} />
        <Route path="/blog/:slug" component={BlogPost} />
        <Route path="/blog" component={Blog} />
        <Route path="/privacy" component={PrivacyPolicy} />
        <Route path="/terms" component={TermsOfService} />
        <Route path="/cookies" component={CookiePolicy} />
        <Route component={LandingPage} />
      </Switch>
    </>
  );
}

function AdminRouter() {
  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };
  const { branding, currentLogo } = useBranding();

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <div className="flex flex-col h-screen w-full">
        <DemoModeBanner />
        <div className="flex flex-1 overflow-hidden">
          <AppSidebar />
          <div className="flex flex-col flex-1 overflow-hidden">
            <header className="flex items-center justify-between h-14 px-4 md:px-6 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
            <div className="flex items-center gap-3">
              <SidebarTrigger className="md:hidden" data-testid="button-mobile-menu" />
              <div className="md:hidden">
                {currentLogo ? (
                  <img 
                    src={currentLogo} 
                    alt={branding.app_name} 
                    className="h-7 w-auto max-w-[120px] object-contain"
                  />
                ) : (
                  <span className="block max-w-[120px] truncate text-sm font-semibold text-primary" title={branding.app_name}>{branding.app_name}</span>
                )}
              </div>
            </div>
            <div className="flex-1" />
            <div className="flex items-center gap-2">
              <HeaderBannerNotifications />
              <NotificationBell />
              <LanguageSelector variant="compact" />
              <ThemeToggle />
            </div>
          </header>
          <main className="flex-1 overflow-auto">
            <div className="max-w-7xl mx-auto px-4 md:px-8 py-6">
              <Switch>
                <Route path="/">
                  <Redirect to="/admin" />
                </Route>
                <Route path="/admin" component={AdminDashboard} />
                <Route path="/admin/dashboard" component={AdminDashboard} />
                <Route path="/admin/campaigns/:id" component={AdminCampaignDetail} />
                <Route component={NotFound} />
              </Switch>
            </div>
          </main>
          </div>
        </div>
      </div>
    </SidebarProvider>
  );
}

// Proprietary Interaction Engine browser code is optional; omit its dynamic import in default builds.
const OfflineVisitsPage=import.meta.env.VITE_OFFLINE_FIELD_OPERATIONS_ENABLED==="true"?lazy(()=>import("@/pages/BusinessOfflineVisitsPage")):null;
function OfflineVisitsRoute(){return OfflineVisitsPage?<Suspense fallback={<p role="status">Loading field operations…</p>}><OfflineVisitsPage/></Suspense>:null;}

export function FrontDeskUpgradeLink() { return <Redirect to={frontDeskUpgradeTarget(window.location.search)} />; }
export function FrontDeskTrialLink() { return <Redirect to={frontDeskUpgradeTarget(window.location.search, true)} />; }
export function FrontDeskConnectLink() { return <Redirect to={PLUGIN_CONNECT} />; }

function UserRouter() {
  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };
  const { branding, currentLogo } = useBranding();

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <div className="flex h-screen w-full">
        <AppSidebar />
        <div className="flex flex-col flex-1 overflow-hidden">
          <header className="flex items-center justify-between h-14 px-4 md:px-6 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
            <div className="flex items-center gap-3">
              <SidebarTrigger className="md:hidden" data-testid="button-mobile-menu" />
              <div className="md:hidden">
                {currentLogo ? (
                  <img 
                    src={currentLogo} 
                    alt={branding.app_name} 
                    className="h-7 w-auto max-w-[120px] object-contain"
                  />
                ) : (
                  <span className="block max-w-[120px] truncate text-sm font-semibold text-primary" title={branding.app_name}>{branding.app_name}</span>
                )}
              </div>
            </div>
            <div className="flex-1" />
            <div className="flex items-center gap-2">
              <HeaderBannerNotifications />
              <NotificationBell />
              <LanguageSelector variant="compact" />
              <ThemeToggle />
            </div>
          </header>
          <main className="flex-1 overflow-auto">
            <div className="w-full px-4 md:px-10 lg:px-16 xl:px-20 py-4 md:py-6">
              <Switch>
                <Route path="/">
                  <Redirect to="/app" />
                </Route>
                <Route path="/app" component={Dashboard} />
                <Route path="/app/academy" component={AcademyPage} />
                <Route path="/app/dashboard" component={Dashboard} />
                <Route path="/app/intelligence" component={IntelligenceWorkspace} />
                <Route path="/app/campaigns/:id" component={CampaignDetail} />
                <Route path="/app/campaigns" component={Campaigns} />
                <Route path="/app/calls/:id" component={CallDetail} />
                <Route path="/app/calls" component={Calls} />
                <Route path="/app/contacts" component={ContactsPage} />
                <Route path="/app/customers"><Redirect to={customerContactsHref(window.location.search)} /></Route>
                <Route path="/app/services" component={BusinessServicesPage} />
                {import.meta.env.VITE_PROCUREMENT_ENABLED === "true" && <Route path="/app/procurement" component={BusinessProcurementPage} />}
                <Route path="/app/quotes" component={BusinessQuotesPage} />
                <Route path="/app/jobs" component={BusinessJobsPage} />
                <Route path="/app/my-visits" component={AssignedVisitsPage} />
                {import.meta.env.VITE_STAFF_ATTENDANCE_ENABLED==="true"&&<Route path="/app/attendance" component={AttendancePage} />}
                {import.meta.env.VITE_BUSINESS_ASSETS_ENABLED==="true"&&<Route path="/app/assets" component={AssetsPage} />}
                <Route path="/app/workforce/roster" component={WorkforceRoster} />
                <Route path="/app/workforce/hierarchy" component={WorkforceHierarchy} />
                <Route path="/app/workforce/tasks" component={WorkforceTasks} />
                <Route path="/app/workforce/agents/:agentId" component={WorkforceAgentDetail} />
                {OfflineVisitsPage&&<Route path="/app/offline-visits" component={OfflineVisitsRoute} />}
                <Route path="/app/bookings" component={BusinessBookingsPage} />
                <Route path="/app/invoices" component={BusinessInvoicesPage} />
                <Route path="/app/analytics" component={Analytics} />
                <Route path="/app/crm"><Redirect to={contactsHref("leads",true)} /></Route>
                <Route path="/app/tools/widgets" component={WidgetsPage} />
                <Route path="/app/billing" component={Billing} />
                <Route path="/app/payment-result" component={PaymentResult} />
                <Route path="/app/transaction-history">
                  <Redirect to="/app/billing?tab=history" />
                </Route>
                <Route path={FRONT_DESK_UPGRADE_PATH} component={FrontDeskUpgradeLink} />
                <Route path={FRONT_DESK_TRIAL_PATH} component={FrontDeskTrialLink} />
                <Route path={FRONT_DESK_CONNECT_PATH} component={FrontDeskConnectLink} />
                <Route path="/app/upgrade">
                  <Redirect to="/app/billing?tab=plans" />
                </Route>
                <Route path="/app/knowledge-base" component={KnowledgeBase} />
                <Route path="/app/agents" component={Agents} />
                <Route path="/app/conversations" component={PluginConversationsPage} />
                <Route path="/app/prompt-templates" component={PromptTemplates} />
                <Route path="/app/incoming-connections" component={IncomingConnections} />
                <Route path="/app/voices" component={Voices} />
                <Route path="/app/phone-numbers" component={PhoneNumbers} />
                <Route path="/app/google-callback" component={GoogleCallbackPage} />
                <Route path="/app/tools" component={ToolsPage} />
                <Route path="/app/flows/new" component={FlowBuilderPage} />
                <Route path="/app/flows/execution">
                  <Redirect to="/app/flows?tab=execution" />
                </Route>
                <Route path="/app/flows/webhooks" component={WebhookConfigPage} />
                <Route path="/app/flows/forms" component={FormsPage} />
                <Route path="/app/flows/appointments" component={LegacyAppointmentHistoryPage} />
                <Route path="/app/flows/templates">
                  <Redirect to="/app/flows?tab=templates" />
                </Route>
                <Route path="/app/flows/:id" component={FlowBuilderPage} />
                <Route path="/app/flows" component={FlowsPage} />
                <Route path="/app/approvals" component={Approvals} />
                <Route path="/app/connectors/callback" component={ConnectorCallbackPage} />
                <Route path="/app/connectors" component={ConnectorsPage} />
                <Route path="/app/follow-ups" component={FollowUpSchedulesPage} />
                <Route path="/app/lead-inbox"><Redirect to={contactsHref("leads",true)} /></Route>
                <Route path="/app/modes/marketing">{() => <ModeRouteGuard mode="marketing"><MarketingHome /></ModeRouteGuard>}</Route>
                <Route path="/app/modes/inbox">{() => <ModeRouteGuard mode="inbox"><InboxHome /></ModeRouteGuard>}</Route>
                <Route path="/app/chatbot-builder">{() => <ModeRouteGuard mode="chatbot"><ChatbotBuilder /></ModeRouteGuard>}</Route>
                <Route
                  path="/app/chatbot-builder/wizard/:id?"
                  component={() => <ModeRouteGuard mode="chatbot">{chatbotBuilderFlagOn ? <ChatbotWizard /> : <ChatbotBuilder />}</ModeRouteGuard>}
                />
                <Route
                  path="/app/chatbot-inbox"
                  component={() => <ModeRouteGuard mode="inbox">{chatbotInboxFlagOn ? <ChatbotInboxPage /> : <InboxHome />}</ModeRouteGuard>}
                />
                <Route
                  path="/app/chatbot-admin/knowledge-base"
                  component={(chatbotAdminFlagOn ? ChatbotKnowledgeBasePage : NotFound) as ComponentType}
                />
                <Route
                  path="/app/chatbot-admin/canned-responses"
                  component={chatbotAdminFlagOn ? ChatbotCannedResponsesPage : NotFound}
                />
                <Route
                  path="/app/chatbot-admin/analytics"
                  component={chatbotAdminFlagOn ? ChatbotAnalyticsPage : NotFound}
                />
                <Route
                  path="/app/chatbot-admin/contacts"
                  component={chatbotAdminFlagOn ? ChatbotContactsPage : NotFound}
                />
                <Route path="/app/settings" component={Settings} />
                <Route path="/invite/:token" component={AcceptInvitation} />
                <Route component={NotFound} />
              </Switch>
            </div>
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}

function TeamMemberRouter() {
  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };
  const { branding, currentLogo } = useBranding();

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <div className="flex h-screen w-full">
        <TeamMemberSidebar />
        <div className="flex flex-col flex-1 overflow-hidden">
          <header className="flex items-center justify-between h-14 px-4 md:px-6 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
            <div className="flex items-center gap-3">
              <SidebarTrigger className="md:hidden" data-testid="button-mobile-menu" />
              <div className="md:hidden">
                {currentLogo ? (
                  <img 
                    src={currentLogo} 
                    alt={branding.app_name} 
                    className="h-7 w-auto max-w-[120px] object-contain"
                  />
                ) : (
                  <span className="block max-w-[120px] truncate text-sm font-semibold text-primary" title={branding.app_name}>{branding.app_name}</span>
                )}
              </div>
            </div>
            <div className="flex-1" />
            <div className="flex items-center gap-2">
              <LanguageSelector variant="compact" />
              <ThemeToggle />
            </div>
          </header>
          <main className="flex-1 overflow-auto">
            <div className="w-full px-4 md:px-10 lg:px-16 xl:px-20 py-4 md:py-6">
              <Switch>
                <Route path="/">
                  <Redirect to="/app" />
                </Route>
                <Route path="/app" component={Dashboard} />
                <Route path="/app/dashboard" component={Dashboard} />
                <Route path="/app/campaigns/:id" component={CampaignDetail} />
                <Route path="/app/campaigns" component={Campaigns} />
                <Route path="/app/calls/:id" component={CallDetail} />
                <Route path="/app/calls" component={Calls} />
                <Route path="/app/contacts" component={AllContacts} />
                <Route path="/app/analytics" component={Analytics} />
                <Route path="/app/lead-inbox" component={LeadInboxPage} />
                <Route path="/app/crm"><Redirect to="/app/lead-inbox" /></Route>
                <Route path="/app/tools/widgets" component={WidgetsPage} />
                <Route path="/app/tools" component={ToolsPage} />
                <Route path="/app/billing" component={Billing} />
                <Route path="/app/transaction-history">
                  <Redirect to="/app/billing?tab=history" />
                </Route>
                <Route path={FRONT_DESK_UPGRADE_PATH} component={FrontDeskUpgradeLink} />
                <Route path={FRONT_DESK_TRIAL_PATH} component={FrontDeskTrialLink} />
                <Route path={FRONT_DESK_CONNECT_PATH} component={FrontDeskConnectLink} />
                <Route path="/app/upgrade">
                  <Redirect to="/app/billing?tab=plans" />
                </Route>
                <Route path="/app/knowledge-base" component={KnowledgeBase} />
                <Route path="/app/agents" component={Agents} />
                <Route path="/app/conversations" component={PluginConversationsPage} />
                <Route path="/app/prompt-templates" component={PromptTemplates} />
                <Route path="/app/incoming-connections" component={IncomingConnections} />
                <Route path="/app/voices" component={Voices} />
                <Route path="/app/phone-numbers" component={PhoneNumbers} />
                <Route path="/app/flows/new" component={FlowBuilderPage} />
                <Route path="/app/flows/execution">
                  <Redirect to="/app/flows?tab=execution" />
                </Route>
                <Route path="/app/flows/webhooks" component={WebhookConfigPage} />
                <Route path="/app/flows/forms" component={FormsPage} />
                <Route path="/app/flows/appointments" component={LegacyAppointmentHistoryPage} />
                <Route path="/app/flows/templates">
                  <Redirect to="/app/flows?tab=templates" />
                </Route>
                <Route path="/app/flows/:id" component={FlowBuilderPage} />
                <Route path="/app/flows" component={FlowsPage} />
                <Route path="/app/settings" component={Settings} />
                <Route path="/invite/:token" component={AcceptInvitation} />
                <Route path="/admin" component={AdminDashboard} />
                <Route component={NotFound} />
              </Switch>
            </div>
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}

function AdminTeamMemberRouter() {
  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };
  const { branding, currentLogo } = useBranding();

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <div className="flex h-screen w-full">
        <AdminTeamMemberSidebar />
        <div className="flex flex-col flex-1 overflow-hidden">
          <header className="flex items-center justify-between h-14 px-4 md:px-6 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
            <div className="flex items-center gap-3">
              <SidebarTrigger className="md:hidden" data-testid="button-mobile-menu" />
              <div className="md:hidden">
                {currentLogo ? (
                  <img 
                    src={currentLogo} 
                    alt={branding.app_name} 
                    className="h-7 w-auto max-w-[120px] object-contain"
                  />
                ) : (
                  <span className="block max-w-[120px] truncate text-sm font-semibold text-primary" title={branding.app_name}>{branding.app_name}</span>
                )}
              </div>
            </div>
            <div className="flex-1" />
            <div className="flex items-center gap-2">
              <LanguageSelector variant="compact" />
              <ThemeToggle />
            </div>
          </header>
          <main className="flex-1 overflow-auto">
            <div className="max-w-7xl mx-auto px-4 md:px-8 py-6">
              <Switch>
                <Route path="/">
                  <Redirect to="/admin" />
                </Route>
                <Route path="/admin" component={AdminDashboard} />
                <Route path="/admin/dashboard" component={AdminDashboard} />
                <Route path="/admin/campaigns/:id" component={AdminCampaignDetail} />
                <Route component={NotFound} />
              </Switch>
            </div>
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}

interface User {
  id: string;
  name: string;
  email: string;
  role?: string;
  credits?: number;
}

function signInAgain(team: boolean, loginPath: string) {
  if (team) TeamAuth.clearAuth(); else AuthStorage.clearAuth();
  queryClient.clear();
  // Full navigation resets the Router's stored-session snapshot.
  window.location.assign(!team && loginPath === "/login" ? loginForLocation(window.location.pathname, window.location.search) : loginPath);
}

function useTerminalSignIn(error: unknown, team: boolean, loginPath: string): boolean {
  const ended = isAuthSessionEnded(error);
  const handled = useRef<unknown>(null);
  const [ignored, setIgnored] = useState<unknown>(null);
  useEffect(() => {
    if (!ended || handled.current === error) return;
    handled.current = error;
    if (!terminalScopeMatches(error, AuthStorage)) { setIgnored(error); return; }
    signInAgain(team, loginPath);
  }, [ended, error, team, loginPath]);
  return ended && ignored !== error;
}

async function validateGuardTeam(signal: AbortSignal, requireActive: boolean) {
  const before = terminalScope(AuthStorage);
  const changed = () => new AuthUnavailableError("Your session changed. Sign in again before continuing.");
  if (!before.team) throw changed();
  const result = await TeamAuth.validateSession(signal);
  const after = terminalScope(AuthStorage);
  if (result.valid === false) {
    if (after.native !== before.native || (after.team !== null && after.team !== before.team)) throw changed();
    throw markTerminalScope(new AuthSessionEndedError(), after);
  }
  if (!sameTerminalScope(before, after)) throw changed();
  if (result.valid !== true || typeof result.member?.id !== "string" || !result.member.id.trim() || typeof result.team?.id !== "string" || !result.team.id.trim()) throw new AuthUnavailableError();
  if (requireActive) {
    const status = result.member.status;
    if (status !== "active" && status !== "invited" && status !== "suspended" && status !== "deactivated") throw new AuthUnavailableError();
    if (status !== "active") throw markTerminalScope(new AuthSessionEndedError(), after);
  }
  return result;
}

function RecoveryView({ retry, team = false, loginPath = "/login" }: { retry: () => void; team?: boolean; loginPath?: string }) {
  return <AuthRecovery offline={typeof navigator !== 'undefined' && !navigator.onLine} retry={() => { retryAuthRecovery(); retry(); }} signIn={() => signInAgain(team, loginPath)} />;
}

function AdminGuard({ children }: { children: React.ReactNode }) {
  const { data: user, isPending, isError, error, fetchStatus, refetch } = useQuery<User>({
    queryKey: ["/api/auth/me"], retry: false, networkMode: "always", refetchOnMount: "always",
  });
  const ended = useTerminalSignIn(isError ? error : null, false, "/login");
  if (ended) return <AuthLoading />;
  if (isError || fetchStatus === "paused") return <RecoveryView retry={() => { void refetch(); }} />;
  if (isPending) return <AuthLoading />;
  if (!user?.id) return <RecoveryView retry={() => { void refetch(); }} />;
  if (user.role !== 'admin') return <Redirect to="/app" />;
  return <>{children}</>;
}

function AdminTeamGuard({ children }: { children: React.ReactNode }) {
  const { data: authData, isPending, isError, error, fetchStatus, refetch } = useQuery({
    queryKey: ["/api/admin/team/auth/me"],
    queryFn: ({ signal }) => validateGuardTeam(signal, true),
    retry: false, networkMode: "always", refetchOnMount: "always",
  });
  const ended = useTerminalSignIn(isError ? error : null, true, "/admin/team/login");
  if (ended) return <AuthLoading />;
  if (isError || fetchStatus === "paused") return <RecoveryView retry={() => { void refetch(); }} team loginPath="/admin/team/login" />;
  if (isPending) return <AuthLoading />;
  if (typeof authData?.member?.id !== "string" || !authData.member.id.trim() || typeof authData.team?.id !== "string" || !authData.team.id.trim() || authData.member.status !== "active") return <RecoveryView retry={() => { void refetch(); }} team loginPath="/admin/team/login" />;
  return <>{children}</>;
}

export function UserGuard({ children }: { children: React.ReactNode }) {
  const [isTeamMember] = useState(() => TeamAuth.isAuthenticated());
  const regular = useQuery<User>({ queryKey: ["/api/auth/me"], retry: false, networkMode: "always", refetchOnMount: "always", enabled: !isTeamMember });
  const team = useQuery({
    queryKey: ["/api/team/auth/me"], enabled: isTeamMember, retry: false, networkMode: "always", refetchOnMount: "always",
    queryFn: ({ signal }) => validateGuardTeam(signal, false),
  });
  const selected = isTeamMember ? team : regular;
  const loginPath = isTeamMember ? "/team/login" : "/login";
  const ended = useTerminalSignIn(selected.isError ? selected.error : null, isTeamMember, loginPath);
  if (ended) return <AuthLoading />;
  const recovery = <RecoveryView retry={() => { void selected.refetch(); }} team={isTeamMember} loginPath={loginPath} />;
  if (selected.isError || selected.fetchStatus === "paused") return recovery;
  if (selected.isPending) return <AuthLoading />;
  if (isTeamMember ? (typeof team.data?.member?.id !== "string" || !team.data.member.id.trim() || typeof team.data.team?.id !== "string" || !team.data.team.id.trim()) : !regular.data?.id) return recovery;
  return <>{children}</>;
}

function Router() {
  const [location] = useLocation();
  // Initialize auth state synchronously from localStorage to prevent flash
  // Check both regular user auth AND team member auth
  const [isAuthenticated, setIsAuthenticated] = useState(() => 
    AuthStorage.isAuthenticated() || TeamAuth.isAuthenticated()
  );
  const [isTeamMember, setIsTeamMember] = useState(() => TeamAuth.isAuthenticated());
  const [isAdminTeamMember, setIsAdminTeamMember] = useState(() => TeamAuth.isAdminTeamMember());
  const [isChecking, setIsChecking] = useState(true);

  // Check installation status
  const { data: installStatus } = useQuery<{ installed: boolean }>({
    queryKey: ["/api/installer/status"],
    retry: false,
  });

  // Verify auth state and mark checking complete
  useEffect(() => {
    // Re-verify from storage in case it changed
    const regularAuth = AuthStorage.isAuthenticated();
    const teamAuth = TeamAuth.isAuthenticated();
    const adminTeamAuth = TeamAuth.isAdminTeamMember();
    setIsAuthenticated(regularAuth || teamAuth);
    setIsTeamMember(teamAuth);
    setIsAdminTeamMember(adminTeamAuth);
    setIsChecking(false);
  }, []);

  // Debug logging
  useEffect(() => {
    console.log("Router - Current location:", location);
    console.log("Router - isAuthenticated:", isAuthenticated);
    console.log("Router - location.startsWith('/admin'):", location.startsWith('/admin'));
    console.log("Router - location.startsWith('/app'):", location.startsWith('/app'));
  }, [location, isAuthenticated]);

  if (isChecking) return <AuthLoading />;

  // Installation check - if not installed, redirect to installer unless already on /install
  if (installStatus?.installed === false && location !== '/install') {
    console.log("Router - Not installed, redirecting to /install");
    return <Redirect to="/install" />;
  }

  // Block installer if already installed
  if (location === '/install' && installStatus?.installed === true) {
    console.log("Router - Already installed, redirecting to /login");
    return <Redirect to="/login" />;
  }

  // Installer route (public, no auth required)
  if (location === '/install') {
    console.log("Router - Rendering InstallWizard");
    return <InstallWizard />;
  }

  // Redirect authenticated users away from login/register immediately
  // This prevents the flash when page reloads after login
  if (isAuthenticated && (location === '/login' || location === '/register')) {
    // Admin team members go to /admin
    if (isAdminTeamMember) {
      console.log("Router - Authenticated admin team member on auth page, redirecting to /admin");
      return <Redirect to="/admin" />;
    }
    // User team members go to /app
    if (isTeamMember) {
      console.log("Router - Authenticated team member on auth page, redirecting to /app");
      return <Redirect to="/app" />;
    }
    const user = AuthStorage.getUser();
    const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';
    const redirectTo = frontDeskIntentDestination(window.location.search) ? afterSignInPath(user?.role ?? '') : (isAdmin ? '/admin' : '/app');
    console.log("Router - Authenticated user on auth page, redirecting to", redirectTo);
    return <Redirect to={redirectTo} />;
  }

  // Redirect authenticated team members away from team login page
  if (isTeamMember && location === '/team/login') {
    const redirectTo = isAdminTeamMember ? '/admin' : '/app';
    console.log("Router - Authenticated team member on team login page, redirecting to", redirectTo);
    return <Redirect to={redirectTo} />;
  }

  // Redirect authenticated admin team members away from admin team login page
  if (isAdminTeamMember && location === '/admin/team/login') {
    console.log("Router - Authenticated admin team member on admin team login page, redirecting to /admin");
    return <Redirect to="/admin" />;
  }

  // Admin routes - protected by server-side validation
  // Check this BEFORE public routes to prevent flash during login transition
  if (location.startsWith('/admin') && !location.startsWith('/admin/team/login')) {
    // Admin team members get the AdminTeamGuard + AdminTeamMemberRouter with permission-based sidebar
    if (isAdminTeamMember) {
      console.log("Router - Rendering AdminTeamGuard + AdminTeamMemberRouter (admin team member)");
      return (
        <AdminTeamGuard>
          <AdminTeamMemberRouter />
        </AdminTeamGuard>
      );
    }
    console.log("Router - Rendering AdminGuard + AdminRouter");
    return (
      <AdminGuard>
        <AdminRouter />
      </AdminGuard>
    );
  }

  // User routes (/app) - protected by server-side validation
  // Check this BEFORE public routes to prevent flash during login transition
  if (location.startsWith('/app')) {
    // Team members get the TeamMemberRouter with permission-based sidebar
    if (isTeamMember) {
      console.log("Router - Rendering UserGuard + TeamMemberRouter (team member)");
      return (
        <UserGuard>
          <TeamMemberRouter />
        </UserGuard>
      );
    }
    console.log("Router - Rendering UserGuard + UserRouter");
    return (
      <UserGuard>
        <UserRouter />
      </UserGuard>
    );
  }

  // Public routes (landing, login, register)
  console.log("Router - Rendering PublicRouter");
  return <PublicRouter />;
}

// Same name and value as the server flag ENABLE_CHATBOT_BUILDER_ROUTES. Read at build time, so set both together.
const chatbotBuilderFlagOn = import.meta.env.VITE_ENABLE_CHATBOT_BUILDER_ROUTES === "true";
// Client-only flags. Read at build time. Off unless the env value is exactly "true".
const chatbotInboxFlagOn = import.meta.env.VITE_ENABLE_CHATBOT_INBOX === "true";
const chatbotAdminFlagOn = import.meta.env.VITE_ENABLE_CHATBOT_ADMIN === "true";

// The bearer-link page must never mount the ordinary analytics, plugin or session tree.
const privateInvoiceQueryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
const isPrivateInvoiceLocation = (path: string) => /^\/invoice-view(?:\/|$)/i.test(path.split("?")[0]);

export default function App() {
  const [location] = useLocation();
  const privateInvoice = isPrivateInvoiceLocation(location);
  const [initialPrivateInvoice] = useState(privateInvoice);
  useEffect(() => {
    // A fresh document removes scripts/listeners installed in the ordinary app.
    if (privateInvoice !== initialPrivateInvoice) window.location.reload();
  }, [privateInvoice, initialPrivateInvoice]);
  if (privateInvoice !== initialPrivateInvoice) return null;
  if (privateInvoice) {
    return <QueryClientProvider client={privateInvoiceQueryClient}>
      <Switch>
        <Route path="/invoice-view/:companyId/:token" component={PublicInvoicePage} />
        <Route><p role="alert">This invoice link is not available.</p></Route>
      </Switch>
    </QueryClientProvider>;
  }
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <DirectionProvider>
          <BrandingProvider>
            <PluginRegistryProvider>
              <PluginBootstrapper>
                <DynamicLanguagesProvider>
                  <TooltipProvider>
                    <AnalyticsScripts />
                    <SessionTimeoutWrapper>
                      <Router />
                    </SessionTimeoutWrapper>
                    <Toaster />
                    <CookieConsentBanner />
                  </TooltipProvider>
                </DynamicLanguagesProvider>
              </PluginBootstrapper>
            </PluginRegistryProvider>
          </BrandingProvider>
        </DirectionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
