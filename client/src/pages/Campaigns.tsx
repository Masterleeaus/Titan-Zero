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
import { useLocation } from "wouter";
import { useTranslation } from 'react-i18next';
import { CampaignCard } from "@/components/CampaignCard";
import { Status } from "@/components/StatusBadge";
import {CampaignDraftDialog} from "@/components/CampaignDraftDialog";
import { CampaignDetailsDialog } from "@/components/CampaignDetailsDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, Search, Target, Play, CheckCircle2, Clock, Trash2, RotateCcw, AlertTriangle, Phone, Video } from "lucide-react";
import { Card } from "@/components/ui/card";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { DataPagination, usePagination } from "@/components/ui/data-pagination";
import { useDemoMode } from "@/components/DemoModeBanner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {useWorkspaceNavigation} from "@/hooks/useWorkspaceNavigation";
import {fetchNativeCampaignMetadata} from "@/lib/native-campaign-read";
import {campaignMatchesWorkspace,scopedCampaignContactAction} from "@/lib/scoped-campaign-contacts";
import { LoadError } from "@/components/ui/load-error";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface Campaign {
  companyId?:string|null;userId?:string|null;
  canManageDraft?:boolean;nativeMetadataDraft?:boolean;goal?:string|null;
  id: string;
  name: string;
  type: string;
  status: string;
  totalContacts: number;
  completedCalls: number;
  successfulCalls: number;
  deletedAt?: string | null;
  phoneNumberId?: string | null;
  sipPhoneNumberId?: string | null;
  plivoPhoneNumberId?: string | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  retryEnabled?: boolean;
  currentRetryPass?: number;
  retryMaxAttempts?: number;
}

interface User {
  id: string;
  name: string;
  email: string;
  planType: string;
}

const mockCampaigns = [
  {
    id: "1",
    name: "Q4 Lead Qualification Drive",
    type: "Lead Qualification",
    status: "in_progress" as const,
    totalContacts: 500,
    completedCalls: 325,
    successRate: 87.3,
  },
  {
    id: "2",
    name: "Customer Feedback Survey",
    type: "Feedback Collection",
    status: "pending" as const,
    totalContacts: 1000,
    completedCalls: 0,
  },
  {
    id: "3",
    name: "Holiday Promotion 2024",
    type: "Promotional",
    status: "scheduled" as const,
    totalContacts: 2500,
    completedCalls: 0,
    schedule: "Dec 15, 2024 at 9:00 AM",
  },
  {
    id: "4",
    name: "Payment Reminder Q3",
    type: "Payment Reminder",
    status: "completed" as const,
    totalContacts: 750,
    completedCalls: 750,
    successRate: 92.1,
  },
  {
    id: "5",
    name: "Product Launch Announcement",
    type: "Promotional",
    status: "in_progress" as const,
    totalContacts: 1200,
    completedCalls: 480,
    successRate: 84.5,
  },
  {
    id: "6",
    name: "Event Registration Follow-up",
    type: "Event Promotion",
    status: "pending" as const,
    totalContacts: 300,
    completedCalls: 0,
  },
];

export default function Campaigns() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { t } = useTranslation();
  const { isDemoMode } = useDemoMode();
  const workspace=useWorkspaceNavigation();
  const readable=workspace.manager&&!!workspace.companyId&&!!workspace.actorId;
  const [isVideoOpen, setIsVideoOpen] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editingDraft,setEditingDraft]=useState<Campaign|undefined>();
  const [viewingCampaign, setViewingCampaign] = useState<Campaign | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [activeTab, setActiveTab] = useState("active");
  const [restoringCampaignId, setRestoringCampaignId] = useState<string | null>(null);
  const [showPhoneNumberAlert, setShowPhoneNumberAlert] = useState(false);

  const { data: user, isLoading: userLoading } = useQuery<User>({
    queryKey: ["/api/auth/me"],
  });

  const activeQuery=useQuery<Campaign[]>({
    queryKey:["/api/campaigns",workspace.companyId,workspace.actorId],
    queryFn:()=>fetchNativeCampaignMetadata<Campaign[]>(workspace,"/api/campaigns"),
    enabled:readable,retry:false,staleTime:0,gcTime:0,
  });
  const isLoading=readable&&activeQuery.isFetching;
  const campaignsError=activeQuery.isError,refetchCampaigns=activeQuery.refetch,campaignsFetching=activeQuery.isFetching;
  const campaigns=readable&&activeQuery.isSuccess&&!activeQuery.isFetching?activeQuery.data:[];

  // Company-bound phone assignments and billing are not verified in this read-only view.
  const isPro = false;
  const campaignsWithoutPhoneNumber = campaigns.filter(c => !c.phoneNumberId && !c.sipPhoneNumberId && !c.plivoPhoneNumberId && c.status !== 'completed');
  const unassignedIds = campaignsWithoutPhoneNumber.map(c => c.id);

  useEffect(() => {
    if (userLoading || isLoading || !user || !isPro || unassignedIds.length === 0) {
      return;
    }

    const sessionKey = `phone_alert_dismissed_${user.id}`;
    try {
      const dismissedData = sessionStorage.getItem(sessionKey);
      
      if (dismissedData) {
        const { ids: dismissedIds } = JSON.parse(dismissedData);
        const dismissedSet = new Set(dismissedIds || []);
        const hasNewUnassigned = unassignedIds.some(id => !dismissedSet.has(id));
        
        if (!hasNewUnassigned) {
          return;
        }
      }
    } catch {
      sessionStorage.removeItem(sessionKey);
    }
    
    setShowPhoneNumberAlert(true);
  }, [userLoading, isLoading, user, isPro, unassignedIds.join(',')]);

  const handleDismissAlert = () => {
    if (user) {
      const sessionKey = `phone_alert_dismissed_${user.id}`;
      sessionStorage.setItem(sessionKey, JSON.stringify({ ids: unassignedIds }));
    }
    setShowPhoneNumberAlert(false);
  };

  const deletedQuery=useQuery<Campaign[]>({
    queryKey:["/api/campaigns/deleted",workspace.companyId,workspace.actorId],
    queryFn:()=>fetchNativeCampaignMetadata<Campaign[]>(workspace,"/api/campaigns/deleted"),
    enabled:readable,retry:false,staleTime:0,gcTime:0,
  });
  const deletedLoading=readable&&deletedQuery.isFetching;
  const deletedCampaigns=readable&&deletedQuery.isSuccess&&!deletedQuery.isFetching?deletedQuery.data:[];
  useEffect(()=>{setViewingCampaign(null);setCreateDialogOpen(false);setEditingDraft(undefined);setShowPhoneNumberAlert(false);},[workspace.companyId,workspace.actorId,workspace.manager]);

  const restoreMutation = useMutation({
    mutationFn: async (campaign: Campaign) => {
      if(!campaign.canManageDraft||!campaignMatchesWorkspace(workspace,campaign))throw new Error("Only a verified inert draft can be restored.");
      setRestoringCampaignId(campaign.id);
      const res = await apiRequest("PATCH", `/api/campaigns/${campaign.id}/restore`,undefined,scopedCampaignContactAction(workspace,campaign));
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns"] });
      queryClient.invalidateQueries({ queryKey: ["/api/campaigns/deleted"] });
      toast({ title: t('campaigns.restoredSuccess') });
      setRestoringCampaignId(null);
    },
    onError: (error: Error) => {
      toast({
        title: t('campaigns.restoreFailed'),
        description: error.message || t('common.tryAgain'),
        variant: "destructive",
      });
      setRestoringCampaignId(null);
    },
  });

  const filteredCampaigns = campaigns.filter((campaign) => {
    const matchesSearch = campaign.name.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === "all" || campaign.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const filteredDeletedCampaigns = deletedCampaigns.filter((campaign) => {
    const matchesSearch = campaign.name.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesSearch;
  });

  const activePagination = usePagination(filteredCampaigns, 9);
  const deletedPagination = usePagination(filteredDeletedCampaigns, 9);

  const activeCount = campaigns.filter(c => c.status === 'in_progress').length;
  const completedCount = campaigns.filter(c => c.status === 'completed').length;
  const pendingCount = campaigns.filter(c => c.status === 'pending' || c.status === 'scheduled').length;
  const deletedCount = deletedCampaigns.length;

  if(!readable)return <Card className="p-6" role="status">Select a company where you are an active owner or administrator to view campaigns.</Card>;
  return (
    <div className="space-y-6">
      <p role="status" className="rounded border p-3">Inert campaign drafts can be created, edited, archived and restored. Configured campaigns, schedules and provider activation remain unavailable until separately verified.</p>
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-orange-50 via-orange-100/50 to-amber-50 dark:from-orange-950/40 dark:via-orange-900/30 dark:to-amber-950/40 border border-orange-100 dark:border-orange-900/50 p-6 md:p-8">
        <div className="absolute inset-0 bg-grid-slate-200/50 dark:bg-grid-slate-700/20 [mask-image:linear-gradient(0deg,transparent,rgba(255,255,255,0.5))]" />
        <div className="relative flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="h-14 w-14 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center shadow-lg shadow-orange-500/25">
              <Target className="h-7 w-7 text-white" />
            </div>
            <div>
              <h1 className="text-2xl md:text-3xl font-bold text-foreground">{t('campaigns.title')}</h1>
              <p className="text-muted-foreground mt-0.5">{t('campaigns.description')}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {isDemoMode && (
              <Button
                variant="outline"
                onClick={() => setIsVideoOpen(true)}
                className="bg-white/80 dark:bg-white/10 hover:bg-white text-orange-900 dark:text-orange-100 border-orange-200 dark:border-orange-800 font-semibold shadow"
                data-testid="button-watch-demo-campaigns"
              >
                <Video className="h-4 w-4 mr-2 text-orange-600 dark:text-orange-400" />
                <span>Watch Demo Video</span>
              </Button>
            )}
            <Button 
              onClick={()=>{setEditingDraft(undefined);setCreateDialogOpen(true);}}
              className="bg-gradient-to-r from-orange-600 to-amber-600 text-white shadow-lg"
              data-testid="button-create-campaign"
            >
              <Plus className="h-4 w-4 mr-2" />
              {t('campaigns.createNew')}
            </Button>
          </div>
        </div>
        
        <div className="relative mt-6 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Total Campaigns Card */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-orange-100/60 dark:border-orange-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-orange-600/70 dark:text-orange-400/70 text-xs font-semibold uppercase tracking-wider">{t('campaigns.totalCampaigns')}</span>
              <div className="h-8 w-8 rounded-lg bg-orange-100 dark:bg-orange-950/40 flex items-center justify-center text-orange-600 dark:text-orange-400">
                <Target className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-orange-700 dark:text-orange-300 mb-2">{campaigns.length}</div>
            <div className="w-full bg-orange-100/50 dark:bg-orange-950/20 h-1.5 rounded-full overflow-hidden">
              <div className="bg-gradient-to-r from-orange-500 to-amber-500 h-full rounded-full" style={{ width: '100%' }} />
            </div>
          </div>

          {/* Active Campaigns Card */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-emerald-100/60 dark:border-emerald-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-emerald-600/70 dark:text-emerald-400/70 text-xs font-semibold uppercase tracking-wider">{t('campaigns.status.active')}</span>
              <div className="h-8 w-8 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <Play className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-emerald-700 dark:text-emerald-300 mb-2">{activeCount}</div>
            <div className="w-full bg-emerald-100/50 dark:bg-emerald-950/25 h-1.5 rounded-full overflow-hidden">
              <div 
                className="bg-emerald-500 h-full rounded-full transition-all duration-500" 
                style={{ width: `${campaigns.length > 0 ? (activeCount / campaigns.length) * 100 : 0}%` }} 
              />
            </div>
          </div>

          {/* Completed Campaigns Card */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-blue-100/60 dark:border-blue-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-blue-600/70 dark:text-blue-400/70 text-xs font-semibold uppercase tracking-wider">{t('campaigns.status.completed')}</span>
              <div className="h-8 w-8 rounded-lg bg-blue-100 dark:bg-blue-950/40 flex items-center justify-center text-blue-600 dark:text-blue-400">
                <CheckCircle2 className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-blue-700 dark:text-blue-300 mb-2">{completedCount}</div>
            <div className="w-full bg-blue-100/50 dark:bg-blue-950/25 h-1.5 rounded-full overflow-hidden">
              <div 
                className="bg-blue-500 h-full rounded-full transition-all duration-500" 
                style={{ width: `${campaigns.length > 0 ? (completedCount / campaigns.length) * 100 : 0}%` }} 
              />
            </div>
          </div>

          {/* Pending Campaigns Card */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-amber-100/60 dark:border-amber-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-amber-600/70 dark:text-amber-400/70 text-xs font-semibold uppercase tracking-wider">{t('campaigns.status.pending')}</span>
              <div className="h-8 w-8 rounded-lg bg-amber-100 dark:bg-amber-950/40 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <Clock className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-amber-700 dark:text-amber-300 mb-2">{pendingCount}</div>
            <div className="w-full bg-amber-100/50 dark:bg-amber-950/25 h-1.5 rounded-full overflow-hidden">
              <div 
                className="bg-amber-500 h-full rounded-full transition-all duration-500" 
                style={{ width: `${campaigns.length > 0 ? (pendingCount / campaigns.length) * 100 : 0}%` }} 
              />
            </div>
          </div>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <TabsList>
            <TabsTrigger value="active" data-testid="tab-active-campaigns">
              {t('campaigns.activeCampaigns')} ({campaigns.length})
            </TabsTrigger>
            <TabsTrigger value="deleted" data-testid="tab-deleted-campaigns">
              <Trash2 className="h-4 w-4 mr-1" />
              {t('campaigns.deletedCampaigns')} ({deletedCount})
            </TabsTrigger>
          </TabsList>
          
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full sm:w-auto sm:flex-1 sm:justify-end">
            <div className="relative w-full sm:w-auto sm:min-w-[250px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={t('campaigns.searchPlaceholder')}
                className="pl-9"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                data-testid="input-search-campaigns"
              />
            </div>
            {activeTab === "active" && (
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-full sm:w-[180px]" data-testid="select-filter-status">
                  <SelectValue placeholder={t('campaigns.filterByStatus')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('campaigns.allStatus')}</SelectItem>
                  <SelectItem value="pending">{t('campaigns.status.pending')}</SelectItem>
                  <SelectItem value="in_progress">{t('campaigns.status.active')}</SelectItem>
                  <SelectItem value="completed">{t('campaigns.status.completed')}</SelectItem>
                  <SelectItem value="scheduled">{t('campaigns.status.scheduled')}</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
        </div>

        <TabsContent value="active" className="space-y-4">
          {isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3].map((i) => (
                <Card key={i} className="p-6 animate-pulse">
                  <div className="h-6 bg-muted rounded w-3/4 mb-4" />
                  <div className="h-4 bg-muted rounded w-full mb-2" />
                  <div className="h-4 bg-muted rounded w-2/3" />
                </Card>
              ))}
            </div>
          ) : campaignsError ? (
            <LoadError what="campaigns" onRetry={() => { void refetchCampaigns(); }} retrying={campaignsFetching} />
          ) : campaigns.length === 0 ? (
            <div className="relative overflow-hidden rounded-2xl border border-dashed border-muted-foreground/25 p-12 text-center">
              <div className="absolute inset-0 bg-gradient-to-br from-orange-500/5 via-transparent to-amber-500/5" />
              <div className="relative">
                <div className="h-16 w-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-orange-500/20 to-amber-500/20 flex items-center justify-center">
                  <Target className="h-8 w-8 text-orange-600 dark:text-orange-400" />
                </div>
                <h3 className="text-xl font-semibold mb-2">{t('campaigns.noActiveCampaigns')}</h3>
                <p className="text-muted-foreground mb-6 max-w-md mx-auto">
                  {t('campaigns.getStartedCreate')}
                </p>
                <Button 
                  onClick={()=>{setEditingDraft(undefined);setCreateDialogOpen(true);}}
                  className="bg-gradient-to-r from-orange-600 to-amber-600 text-white"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  {t('campaigns.createFirstCampaign')}
                </Button>
              </div>
            </div>
          ) : filteredCampaigns.length === 0 ? (
            <div className="relative overflow-hidden rounded-2xl border border-dashed border-muted-foreground/25 p-12 text-center">
              <div className="absolute inset-0 bg-gradient-to-br from-orange-500/5 via-transparent to-amber-500/5" />
              <div className="relative">
                <p className="text-muted-foreground">{t('campaigns.noMatchingCampaigns')}</p>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {activePagination.paginatedItems.map((campaign) => {
                  const successRate = campaign.completedCalls > 0 
                    ? ((campaign.successfulCalls / campaign.completedCalls) * 100).toFixed(1)
                    : undefined;
                  
                  return (
                    <CampaignCard
                      key={campaign.id}
                      id={campaign.id}
                      name={campaign.name}
                      type={campaign.type}
                      status={campaign.status as Status}
                      totalContacts={campaign.totalContacts}
                      completedCalls={campaign.completedCalls}
                      successRate={successRate ? parseFloat(successRate) : undefined}
                      errorMessage={campaign.errorMessage}
                      errorCode={campaign.errorCode}
                      retryEnabled={campaign.retryEnabled}
                      currentRetryPass={campaign.currentRetryPass}
                      retryMaxAttempts={campaign.retryMaxAttempts}
                      onView={() => setLocation(`/app/campaigns/${campaign.id}`)}
                      coreChangesHeld={!campaign.canManageDraft}
                      draftMetadataOnly={campaign.nativeMetadataDraft===true}
                      onEdit={campaign.canManageDraft?()=>{setEditingDraft(campaign);setCreateDialogOpen(true);}:undefined}
                      onArchive={campaign.canManageDraft?async()=>{
                        await apiRequest("DELETE",`/api/campaigns/${campaign.id}`,undefined,scopedCampaignContactAction(workspace,campaign));
                        await queryClient.invalidateQueries({queryKey:["/api/campaigns/deleted",workspace.companyId,workspace.actorId]});
                      }:undefined}
                    />
                  );
                })}
              </div>
              <DataPagination
                currentPage={activePagination.currentPage}
                totalPages={activePagination.totalPages}
                totalItems={activePagination.totalItems}
                itemsPerPage={activePagination.itemsPerPage}
                onPageChange={activePagination.handlePageChange}
                onItemsPerPageChange={activePagination.handleItemsPerPageChange}
                itemsPerPageOptions={[9, 18, 27]}
                data-testid="pagination-active-campaigns"
              />
            </>
          )}
        </TabsContent>

        <TabsContent value="deleted" className="space-y-4">
          {deletedLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3].map((i) => (
                <Card key={i} className="p-6 animate-pulse">
                  <div className="h-6 bg-muted rounded w-3/4 mb-4" />
                  <div className="h-4 bg-muted rounded w-full mb-2" />
                  <div className="h-4 bg-muted rounded w-2/3" />
                </Card>
              ))}
            </div>
          ) : deletedQuery.isError ? (
            <LoadError what="archived campaigns" onRetry={()=>{void deletedQuery.refetch();}} retrying={deletedQuery.isFetching}/>
          ) : deletedCampaigns.length === 0 ? (
            <div className="relative overflow-hidden rounded-2xl border border-dashed border-muted-foreground/25 p-12 text-center">
              <div className="absolute inset-0 bg-gradient-to-br from-gray-500/5 via-transparent to-gray-500/5" />
              <div className="relative">
                <div className="h-16 w-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-gray-500/20 to-gray-500/20 flex items-center justify-center">
                  <Trash2 className="h-8 w-8 text-muted-foreground" />
                </div>
                <h3 className="text-xl font-semibold mb-2">{t('campaigns.noDeletedCampaigns')}</h3>
                <p className="text-muted-foreground max-w-md mx-auto">
                  {t('campaigns.permanentlyRemoved')}
                </p>
              </div>
            </div>
          ) : filteredDeletedCampaigns.length === 0 ? (
            <div className="relative overflow-hidden rounded-2xl border border-dashed border-muted-foreground/25 p-12 text-center">
              <div className="absolute inset-0 bg-gradient-to-br from-gray-500/5 via-transparent to-gray-500/5" />
              <div className="relative">
                <p className="text-muted-foreground">{t('campaigns.noMatchingDeleted')}</p>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {deletedPagination.paginatedItems.map((campaign) => (
                  <Card key={campaign.id} className="p-6 relative overflow-hidden opacity-75 hover:opacity-100 transition-opacity" data-testid={`card-deleted-campaign-${campaign.id}`}>
                    <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-gray-400 via-gray-500 to-gray-400" />
                    
                    <div className="flex items-start justify-between gap-3 mb-4">
                      <div className="flex-1 min-w-0">
                        <h3 className="text-lg font-semibold text-foreground truncate mb-1" data-testid="text-deleted-campaign-name">
                          {campaign.name}
                        </h3>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm text-muted-foreground font-medium">{campaign.type}</span>
                          <span className="text-muted-foreground">•</span>
                          <span className="text-sm text-destructive">{t('campaigns.status.deleted')}</span>
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => restoreMutation.mutate(campaign)}
                        disabled={!campaign.canManageDraft||restoringCampaignId===campaign.id} title={!campaign.canManageDraft?"Only inert drafts can be restored":undefined}
                        data-testid={`button-restore-campaign-${campaign.id}`}
                      >
                        <RotateCcw className={`h-4 w-4 mr-1 ${restoringCampaignId === campaign.id ? 'animate-spin' : ''}`} />
                        {restoringCampaignId === campaign.id ? t('campaigns.restoring') : t('campaigns.actions.restore')}
                      </Button>
                    </div>

                    <div className="space-y-2 text-sm text-muted-foreground">
                      <div className="flex justify-between gap-2">
                        <span>{t('campaigns.details.totalContacts')}</span>
                        <span className="font-medium">{campaign.totalContacts}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>{t('campaigns.completedCalls')}</span>
                        <span className="font-medium">{campaign.completedCalls}</span>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
              <DataPagination
                currentPage={deletedPagination.currentPage}
                totalPages={deletedPagination.totalPages}
                totalItems={deletedPagination.totalItems}
                itemsPerPage={deletedPagination.itemsPerPage}
                onPageChange={deletedPagination.handlePageChange}
                onItemsPerPageChange={deletedPagination.handleItemsPerPageChange}
                itemsPerPageOptions={[9, 18, 27]}
                data-testid="pagination-deleted-campaigns"
              />
            </>
          )}
        </TabsContent>
      </Tabs>

      {createDialogOpen&&(!editingDraft||campaignMatchesWorkspace(workspace,editingDraft))&&
        <CampaignDraftDialog key={`${workspace.companyId}:${workspace.actorId}:${editingDraft?.id??"new"}`} workspace={workspace} draft={editingDraft} onClose={()=>{setCreateDialogOpen(false);setEditingDraft(undefined);}}/>}
      <CampaignDetailsDialog 
        campaign={campaignMatchesWorkspace(workspace,viewingCampaign)?viewingCampaign:null}
        open={campaignMatchesWorkspace(workspace,viewingCampaign)}
        onOpenChange={(open: boolean) => !open && setViewingCampaign(null)} 
      />

      <AlertDialog open={showPhoneNumberAlert} onOpenChange={setShowPhoneNumberAlert}>
        <AlertDialogContent data-testid="dialog-phone-number-required">
          <AlertDialogHeader>
            <div className="flex items-center gap-3 mb-2">
              <div className="h-12 w-12 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center">
                <AlertTriangle className="h-6 w-6 text-amber-600 dark:text-amber-400" />
              </div>
              <AlertDialogTitle className="text-xl">
                {t('campaigns.phoneNumberRequired', 'Phone Number Required')}
              </AlertDialogTitle>
            </div>
            <AlertDialogDescription className="text-base">
              {t('campaigns.proUserPhoneNumberMessage', 
                `You have ${campaignsWithoutPhoneNumber.length} campaign(s) that need a phone number assigned. As a Pro user, you need to use your own phone number for campaigns.`
              ).replace('${count}', String(campaignsWithoutPhoneNumber.length))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          
          {campaignsWithoutPhoneNumber.length > 0 && (
            <div className="my-4 max-h-32 overflow-y-auto">
              <p className="text-sm text-muted-foreground mb-2">{t('campaigns.affectedCampaigns', 'Affected campaigns:')}</p>
              <ul className="space-y-1">
                {campaignsWithoutPhoneNumber.slice(0, 5).map(campaign => (
                  <li key={campaign.id} className="text-sm flex items-center gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    {campaign.name}
                  </li>
                ))}
                {campaignsWithoutPhoneNumber.length > 5 && (
                  <li className="text-sm text-muted-foreground">
                    {t('campaigns.andMoreCampaigns', `...and ${campaignsWithoutPhoneNumber.length - 5} more`).replace('${count}', String(campaignsWithoutPhoneNumber.length - 5))}
                  </li>
                )}
              </ul>
            </div>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel 
              onClick={handleDismissAlert}
              data-testid="button-dismiss-phone-alert"
            >
              {t('common.remindLater', 'Remind Me Later')}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setShowPhoneNumberAlert(false);
                setLocation('/app/phone-numbers');
              }}
              className="bg-gradient-to-r from-orange-600 to-amber-600 text-white"
              data-testid="button-get-phone-number"
            >
              <Phone className="h-4 w-4 mr-2" />
              {t('campaigns.getPhoneNumber', 'Get Phone Number')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {isDemoMode && (
        <Dialog open={isVideoOpen} onOpenChange={setIsVideoOpen}>
          <DialogContent className="sm:max-w-[850px] p-2 bg-slate-950 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
            <DialogHeader className="p-4 pb-2 text-left">
              <DialogTitle className="text-lg font-bold text-white flex items-center gap-2">
                <Play className="h-5 w-5 text-orange-400 fill-orange-400" />
                Campaigns Demonstration Video
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-400">
                Watch a full walkthrough on creating and managing calling campaigns.
              </DialogDescription>
            </DialogHeader>
            <div className="relative aspect-video w-full rounded-xl overflow-hidden bg-black border border-slate-800">
              {isVideoOpen && (
                <iframe
                  src="https://drive.google.com/file/d/18y1tCpdZkJ5Dpe9f262lVzP2KurVFvwW/preview"
                  className="w-full h-full border-0"
                  allow="autoplay; encrypted-media; picture-in-picture"
                  allowFullScreen
                  title="Campaigns Demo Video"
                />
              )}
            </div>
            <div className="p-3 pt-2 text-right">
              <a
                href="https://drive.google.com/file/d/18y1tCpdZkJ5Dpe9f262lVzP2KurVFvwW/view?usp=drive_link"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-orange-400 hover:underline inline-flex items-center gap-1 font-medium"
              >
                Open in Google Drive &rarr;
              </a>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
