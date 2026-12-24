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
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from 'react-i18next';
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataPagination, usePagination } from "@/components/ui/data-pagination";
import { Search, Users, Phone, PhoneIncoming, PhoneOutgoing, Upload, Target } from "lucide-react";
import { useState } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiRequest } from "@/lib/queryClient";
import { useWorkspaceNavigation } from "@/hooks/useWorkspaceNavigation";

interface DeduplicatedContact {
  id: string;
  phone: string;
  email: string | null;
  names: Array<{ firstName: string; lastName: string | null }>;
  campaigns: Array<{ id: string; name: string }>;
  status: string;
  source: 'campaign' | 'call';
  callCount: number;
}

export default function AllContacts() {
  const workspace = useWorkspaceNavigation();
  if (!workspace.manager) return <p role="alert">Legacy contacts require an active native owner or administrator session. Sign in to the business workspace to view contacts.</p>;
  return <LegacyContactList key={workspace.companyId+":"+workspace.actorId} companyId={workspace.companyId} actorId={workspace.actorId}/>;
}

function LegacyContactList({companyId,actorId}:{companyId:string;actorId:string}) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState("");
  const directory = useQuery<DeduplicatedContact[]>({
    queryKey: ["legacy-contacts",companyId,actorId],
    queryFn: async ()=> (await apiRequest("GET","/api/contacts/deduplicated",undefined,{expectedCompanyId:companyId,expectedActorId:actorId})).json(),
    retry:false,staleTime:0,gcTime:0,
  });
  const contacts=directory.isFetching||directory.isError?[]:directory.data??[];
  const isLoading=directory.isPending||directory.isFetching;

  const filteredContacts = contacts.filter((contact) => {
    const searchLower = searchQuery.toLowerCase();
    const allNames = contact.names.map(n => `${n.firstName} ${n.lastName || ""}`).join(" ").toLowerCase();
    return (
      allNames.includes(searchLower) ||
      contact.phone.toLowerCase().includes(searchLower) ||
      contact.email?.toLowerCase().includes(searchLower)
    );
  });

  const {
    currentPage,
    totalPages,
    totalItems,
    itemsPerPage,
    paginatedItems,
    handlePageChange,
    handleItemsPerPageChange,
  } = usePagination(filteredContacts, 10);

  const campaignContactsCount = contacts.filter(c => c.source === 'campaign').length;
  const callOnlyContactsCount = contacts.filter(c => c.source === 'call').length;
  const totalCallCount = contacts.reduce((sum, c) => sum + (c.callCount || 0), 0);
  const campaignCount = new Set(contacts.flatMap(c => c.campaigns.map(camp => camp.id))).size;

  if (directory.isError) return <p role="alert">Could not load contacts for this company. <Button variant="outline" onClick={()=>void directory.refetch()}>Try again</Button></p>;
  return (
    <div className="space-y-6">
      {/* Page Header with Light Gradient */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand/5 via-brand/3 to-brand/5 dark:from-brand/10 dark:via-brand/5 dark:to-brand/10 border border-brand/20 dark:border-brand/20 p-6 md:p-8">
        <div className="absolute inset-0 bg-grid-slate-200/50 dark:bg-grid-slate-700/20 [mask-image:linear-gradient(0deg,transparent,rgba(255,255,255,0.5))]" />
        <div className="relative flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="h-14 w-14 rounded-2xl bg-gradient-to-br from-brand to-brand/90 flex items-center justify-center shadow-lg shadow-brand/25">
              <Users className="h-7 w-7 text-white" />
            </div>
            <div>
              <h1 className="text-2xl md:text-3xl font-bold text-foreground">{t('contacts.title')}</h1>
              <p className="text-muted-foreground mt-0.5">{t('contacts.description')}</p>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">Read-only legacy communications contacts. Export and deletion are disabled.</p>
        </div>
        
        {/* Stats Row */}
        <div className="relative mt-6 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Total Contacts */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-brand/20 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-brand/70 text-xs font-semibold uppercase tracking-wider">{t('contacts.stats.uniqueContacts')}</span>
              <div className="h-8 w-8 rounded-lg bg-brand/10 flex items-center justify-center text-brand">
                <Users className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-brand mb-2" data-testid="text-total-contacts">{contacts.length}</div>
            <div className="w-full bg-brand/10 h-1.5 rounded-full overflow-hidden">
              <div className="bg-gradient-to-r from-brand to-brand/80 h-full rounded-full" style={{ width: '100%' }} />
            </div>
          </div>

          {/* From Campaigns */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-emerald-100/60 dark:border-emerald-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-emerald-600/70 dark:text-emerald-400/70 text-xs font-semibold uppercase tracking-wider">{t('contacts.stats.fromCampaigns')}</span>
              <div className="h-8 w-8 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <Upload className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-emerald-700 dark:text-emerald-300 mb-2">{campaignContactsCount}</div>
            <div className="w-full bg-emerald-100/50 dark:bg-emerald-950/25 h-1.5 rounded-full overflow-hidden">
              <div 
                className="bg-emerald-500 h-full rounded-full transition-all duration-500" 
                style={{ width: `${contacts.length > 0 ? (campaignContactsCount / contacts.length) * 100 : 0}%` }} 
              />
            </div>
          </div>

          {/* From Calls */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-violet-100/60 dark:border-violet-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-violet-600/70 dark:text-violet-400/70 text-xs font-semibold uppercase tracking-wider">{t('contacts.stats.fromCalls')}</span>
              <div className="h-8 w-8 rounded-lg bg-violet-100 dark:bg-violet-950/40 flex items-center justify-center text-violet-600 dark:text-violet-400">
                <Phone className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-violet-700 dark:text-violet-300 mb-2">{callOnlyContactsCount}</div>
            <div className="w-full bg-violet-100/50 dark:bg-violet-950/25 h-1.5 rounded-full overflow-hidden">
              <div 
                className="bg-violet-500 h-full rounded-full transition-all duration-500" 
                style={{ width: `${contacts.length > 0 ? (callOnlyContactsCount / contacts.length) * 100 : 0}%` }} 
              />
            </div>
          </div>

          {/* Total Campaigns */}
          <div className="bg-white/70 dark:bg-zinc-900/60 backdrop-blur-md rounded-xl p-6 border border-cyan-100/60 dark:border-cyan-900/30 hover-elevate transition-all shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-cyan-600/70 dark:text-cyan-400/70 text-xs font-semibold uppercase tracking-wider">{t('contacts.stats.campaigns')}</span>
              <div className="h-8 w-8 rounded-lg bg-cyan-100 dark:bg-cyan-950/40 flex items-center justify-center text-cyan-600 dark:text-cyan-400">
                <Target className="h-4 w-4" />
              </div>
            </div>
            <div className="text-3xl font-extrabold text-cyan-700 dark:text-cyan-300 mb-2">{campaignCount}</div>
            <div className="w-full bg-cyan-100/50 dark:bg-cyan-950/20 h-1.5 rounded-full overflow-hidden">
              <div className="bg-cyan-500 h-full rounded-full" style={{ width: '100%' }} />
            </div>
          </div>
        </div>
      </div>

      {/* Search */}
      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder={t('contacts.searchPlaceholder')}
          className="pl-9"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          data-testid="input-search-contacts"
        />
      </div>

      <Card>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('contacts.fields.source')}</TableHead>
                <TableHead>{t('contacts.fields.names')}</TableHead>
                <TableHead>{t('contacts.fields.phone')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('contacts.fields.email')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('contacts.fields.campaigns')}</TableHead>
                <TableHead>{t('contacts.fields.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    {t('contacts.loading')}
                  </TableCell>
                </TableRow>
              ) : paginatedItems.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    {searchQuery ? t('contacts.noMatchingSearch') : t('contacts.noContacts')}
                  </TableCell>
                </TableRow>
              ) : (
                paginatedItems.map((contact) => (
                  <TableRow key={contact.id} data-testid={`row-contact-${contact.id}`}>
                    <TableCell>
                      {contact.source === 'campaign' ? (
                        <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-700">
                          <Upload className="h-3 w-3 mr-1" />
                          {t('contacts.source.campaign')}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:text-violet-400 dark:border-violet-700">
                          {contact.status === 'incoming_call' ? (
                            <PhoneIncoming className="h-3 w-3 mr-1" />
                          ) : (
                            <PhoneOutgoing className="h-3 w-3 mr-1" />
                          )}
                          {t('contacts.source.call')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="font-medium" data-testid={`cell-names-${contact.id}`}>
                      {contact.names.length > 0 ? (
                        <div className="flex flex-col gap-1">
                          {contact.names.map((name, idx) => (
                            <div key={idx} className="text-sm">
                              {name.firstName} {name.lastName || ""}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted-foreground italic">{t('contacts.unknown')}</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-sm">{contact.phone}</TableCell>
                    <TableCell className="text-muted-foreground hidden md:table-cell">
                      {contact.email || "-"}
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden lg:table-cell">
                      {contact.campaigns.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {contact.campaigns.map((campaign) => (
                            <Badge key={campaign.id} variant="secondary" className="text-xs">
                              {campaign.name}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-1 text-xs font-medium ${
                          contact.status === "completed"
                            ? "bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400"
                            : contact.status === "pending"
                            ? "bg-yellow-50 text-yellow-700 dark:bg-yellow-500/10 dark:text-yellow-400"
                            : contact.status === "incoming_call"
                            ? "bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-400"
                            : contact.status === "outgoing_call"
                            ? "bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-400"
                            : "bg-gray-50 text-gray-700 dark:bg-gray-500/10 dark:text-gray-400"
                        }`}
                      >
                        {contact.status === 'incoming_call' ? t('calls.filters.incoming') : 
                         contact.status === 'outgoing_call' ? t('calls.filters.outgoing') : contact.status}
                      </span>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>

      <DataPagination
        currentPage={currentPage}
        totalPages={totalPages}
        totalItems={totalItems}
        itemsPerPage={itemsPerPage}
        onPageChange={handlePageChange}
        onItemsPerPageChange={handleItemsPerPageChange}
        showItemsPerPage={true}
      />

    </div>
  );
}
