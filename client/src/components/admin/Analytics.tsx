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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useState } from "react";
import { 
  Loader2, 
  TrendingUp, 
  TrendingDown,
  Users, 
  Phone, 
  CreditCard,
  Activity,
  BarChart3,
  PieChartIcon,
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  Zap,
  Target,
  UserPlus,
  PhoneCall,
  ContactRound,
  Package
} from "lucide-react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import { useTranslation } from "react-i18next";
import { queryClient } from "@/lib/queryClient";

interface AnalyticsData {
  totalUsers: number;
  totalCampaigns: number;
  totalCalls: number;
  successRate: number;
  qualifiedLeads: number;
  activeUsers: number;
  proPlanUsers: number;
  freePlanUsers: number;
  totalPhoneNumbers: number;
  totalContacts: number;
  totalKnowledgeBases: number;
  growthData: {
    date: string;
    users: number;
    calls: number;
    campaigns: number;
  }[];
  userGrowthPercent: number;
  callGrowthPercent: number;
  campaignGrowthPercent: number;
}

function verifiedAdminAnalytics(value: unknown): AnalyticsData | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as AnalyticsData;
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const finite = (n: unknown) => typeof n === "number" && Number.isFinite(n);
  if (![data.totalUsers, data.totalCampaigns, data.totalCalls, data.qualifiedLeads, data.activeUsers,
      data.proPlanUsers, data.freePlanUsers, data.totalPhoneNumbers, data.totalContacts, data.totalKnowledgeBases].every(count) ||
      !finite(data.successRate) || data.successRate < 0 || data.successRate > 100 ||
      ![data.userGrowthPercent, data.callGrowthPercent, data.campaignGrowthPercent].every(finite) ||
      !Array.isArray(data.growthData) || !data.growthData.every(point => point && typeof point === "object" && !Array.isArray(point) &&
        typeof point.date === "string" && !!point.date && [point.users, point.calls, point.campaigns].every(count))) return null;
  return data;
}

const timeRanges = [
  { value: "7d", label: "7 Days", key: "7d" },
  { value: "30d", label: "30 Days", key: "30d" },
  { value: "90d", label: "90 Days", key: "90d" },
  { value: "all", label: "All Time", key: "all" },
];

const CHART_COLORS = {
  users: "#6366f1",
  calls: "#22c55e",
  campaigns: "#f59e0b",
  pro: "#6366f1",
  free: "#94a3b8",
  success: "#22c55e",
  qualified: "#8b5cf6",
};

export default function Analytics() {
  const { t } = useTranslation();
  const [timeRange, setTimeRange] = useState("30d");

  const { data: rawAnalytics, isLoading, isError, refetch } = useQuery<unknown>({
    queryKey: [`/api/admin/analytics?timeRange=${timeRange}`],
  });
  const analytics = verifiedAdminAnalytics(rawAnalytics);

  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: [`/api/admin/analytics?timeRange=${timeRange}`] });
    refetch();
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-8">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (isError || !analytics) {
    return <div className="space-y-3 p-4" role="alert" data-testid="admin-analytics-unavailable">
      <p>{t("adminDashboard.analytics.unavailable", { defaultValue: "Analytics could not be verified. No estimated figures are displayed." })}</p>
      <Button variant="outline" onClick={handleRefresh}>{t("common.retry", { defaultValue: "Retry" })}</Button>
    </div>;
  }
  const growthData = analytics.growthData;
  const planDistribution = [
    { name: t("adminDashboard.analytics.distribution.pro"), value: analytics.proPlanUsers, fill: CHART_COLORS.pro },
    { name: t("adminDashboard.analytics.distribution.free"), value: analytics.freePlanUsers, fill: CHART_COLORS.free },
  ];
  const userGrowthPercent = analytics?.userGrowthPercent ?? 0;
  const callGrowthPercent = analytics?.callGrowthPercent ?? 0;
  const campaignGrowthPercent = analytics?.campaignGrowthPercent ?? 0;
  const conversionRate = ((analytics?.qualifiedLeads || 0) / Math.max(analytics?.totalCalls || 1, 1)) * 100;
  const isAllTime = timeRange === "all";

  return (
    <div className="space-y-6">
      {/* Filters at top - apply to all metrics */}
      <div className="flex items-center justify-end gap-2 flex-wrap">
        <div className="flex items-center bg-muted rounded-lg p-1">
          {timeRanges.map((range) => (
            <Button
              key={range.value}
              variant={timeRange === range.value ? "default" : "ghost"}
              size="sm"
              onClick={() => setTimeRange(range.value)}
              className={timeRange === range.value ? "" : "text-muted-foreground"}
              data-testid={`button-range-${range.value}`}
            >
              {t(`adminDashboard.analytics.timeRanges.${range.key}`)}
            </Button>
          ))}
        </div>
        <Button variant="outline" size="icon" onClick={handleRefresh} data-testid="button-refresh-analytics">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>

      {/* Combined 8-tile grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Row 1: Core metrics */}
        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-indigo-50 to-white dark:from-indigo-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-indigo-500/20 to-transparent rounded-full blur-2xl" />    
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.totalUsers")}</CardTitle>
            <div className="p-2 bg-indigo-500/10 rounded-lg ring-1 ring-indigo-500/20">
              <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.totalUsers?.toLocaleString() || 0}</div>
            <div className="flex items-center gap-1 mt-1">
              {isAllTime ? (
                <span className="text-xs text-muted-foreground">{t("adminDashboard.analytics.metrics.totalUsersDesc")}</span>
              ) : (
                <>
                  <Badge variant="secondary" className={`gap-1 text-xs border-0 ${userGrowthPercent >= 0 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                    {userGrowthPercent >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                    {userGrowthPercent >= 0 ? '+' : ''}{userGrowthPercent.toFixed(1)}%
                  </Badge>
                  <span className="text-xs text-muted-foreground">{t("adminDashboard.analytics.metrics.vsLastPeriod")}</span>
                </>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-emerald-50 to-white dark:from-emerald-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-emerald-500/20 to-transparent rounded-full blur-2xl" />   
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.totalCalls")}</CardTitle>
            <div className="p-2 bg-emerald-500/10 rounded-lg ring-1 ring-emerald-500/20">
              <PhoneCall className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.totalCalls?.toLocaleString() || 0}</div>
            <div className="flex items-center gap-1 mt-1">
              {isAllTime ? (
                <span className="text-xs text-muted-foreground">{analytics?.successRate?.toFixed(1) || 0}% {t("adminDashboard.analytics.metrics.successRate")}</span>
              ) : (
                <>
                  <Badge variant="secondary" className={`gap-1 text-xs border-0 ${callGrowthPercent >= 0 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                    {callGrowthPercent >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                    {callGrowthPercent >= 0 ? '+' : ''}{callGrowthPercent.toFixed(1)}%
                  </Badge>
                  <span className="text-xs text-muted-foreground">{analytics?.successRate?.toFixed(1) || 0}% {t("adminDashboard.analytics.metrics.success")}</span>
                </>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-amber-50 to-white dark:from-amber-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-amber-500/20 to-transparent rounded-full blur-2xl" />     
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.activeCampaigns")}</CardTitle>
            <div className="p-2 bg-amber-500/10 rounded-lg ring-1 ring-amber-500/20">
              <Zap className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.totalCampaigns?.toLocaleString() || 0}</div>
            <div className="flex items-center gap-1 mt-1">
              {isAllTime ? (
                <span className="text-xs text-muted-foreground">{t("adminDashboard.analytics.metrics.totalCampaignsDesc")}</span>
              ) : (
                <>
                  <Badge variant="secondary" className={`gap-1 text-xs border-0 ${campaignGrowthPercent >= 0 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                    {campaignGrowthPercent >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                    {campaignGrowthPercent >= 0 ? '+' : ''}{campaignGrowthPercent.toFixed(1)}%
                  </Badge>
                  <span className="text-xs text-muted-foreground">{t("adminDashboard.analytics.metrics.acrossPlatform")}</span>
                </>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-violet-50 to-white dark:from-violet-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-violet-500/20 to-transparent rounded-full blur-2xl" />    
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.qualifiedLeads")}</CardTitle>
            <div className="p-2 bg-violet-500/10 rounded-lg ring-1 ring-violet-500/20">
              <Target className="h-4 w-4 text-violet-600 dark:text-violet-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.qualifiedLeads?.toLocaleString() || 0}</div>
            <div className="flex items-center gap-1 mt-1">
              <Badge variant="secondary" className="gap-1 text-xs bg-violet-500/10 text-violet-600 dark:text-violet-400 border-0">
                {conversionRate.toFixed(1)}%
              </Badge>
              <span className="text-xs text-muted-foreground">{t("adminDashboard.analytics.metrics.conversionRate")}</span>
            </div>
          </CardContent>
        </Card>

        {/* Row 2: Platform resources */}
        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-cyan-50 to-white dark:from-cyan-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-cyan-500/20 to-transparent rounded-full blur-2xl" />      
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.phoneNumbers")}</CardTitle>
            <div className="p-2 bg-cyan-500/10 rounded-lg ring-1 ring-cyan-500/20">
              <Phone className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.totalPhoneNumbers?.toLocaleString() || 0}</div>
            <p className="text-xs text-muted-foreground mt-1">{t("adminDashboard.analytics.metrics.activeAcrossPlatform")}</p>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-rose-50 to-white dark:from-rose-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-rose-500/20 to-transparent rounded-full blur-2xl" />      
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.totalContacts")}</CardTitle>
            <div className="p-2 bg-rose-500/10 rounded-lg ring-1 ring-rose-500/20">
              <ContactRound className="h-4 w-4 text-rose-600 dark:text-rose-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.totalContacts?.toLocaleString() || 0}</div>
            <p className="text-xs text-muted-foreground mt-1">{t("adminDashboard.analytics.metrics.contactsInSystem")}</p>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-brand/5 to-background dark:from-brand/10 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-brand/20 to-transparent rounded-full blur-2xl" />
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.knowledgeBases")}</CardTitle>
            <div className="p-2 bg-brand/10 rounded-lg ring-1 ring-brand/20">
              <Package className="h-4 w-4 text-brand" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.totalKnowledgeBases?.toLocaleString() || 0}</div>
            <p className="text-xs text-muted-foreground mt-1">{t("adminDashboard.analytics.metrics.ragDocuments")}</p>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border-0 bg-gradient-to-br from-fuchsia-50 to-white dark:from-fuchsia-950/30 dark:to-background">
          <div className="absolute top-0 right-0 w-20 h-20 bg-gradient-to-br from-fuchsia-500/20 to-transparent rounded-full blur-2xl" />   
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-foreground/80">{t("adminDashboard.analytics.metrics.proUsers")}</CardTitle>
            <div className="p-2 bg-fuchsia-500/10 rounded-lg ring-1 ring-fuchsia-500/20">
              <UserPlus className="h-4 w-4 text-fuchsia-600 dark:text-fuchsia-400" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-foreground">{analytics?.proPlanUsers?.toLocaleString() || 0}</div>
            <p className="text-xs text-muted-foreground mt-1">{t("adminDashboard.analytics.metrics.freeUsers", { count: analytics?.freePlanUsers || 0 })}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <TrendingUp className="h-5 w-5 text-emerald-500" />
                {t("adminDashboard.analytics.growth.title")}
              </CardTitle>
              <CardDescription>
                {t("adminDashboard.analytics.growth.description")}
              </CardDescription>
            </div>
            <div className="flex items-center gap-4 text-sm">
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full bg-indigo-500" />
                <span className="text-muted-foreground">{t("adminDashboard.analytics.growth.users")}</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full bg-emerald-500" />
                <span className="text-muted-foreground">{t("adminDashboard.analytics.growth.calls")}</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full bg-amber-500" />
                <span className="text-muted-foreground">{t("adminDashboard.analytics.growth.campaigns")}</span>
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={350}>
            <AreaChart data={growthData}>
              <defs>
                <linearGradient id="colorUsers" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.users} stopOpacity={0.3} />
                  <stop offset="95%" stopColor={CHART_COLORS.users} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="colorCalls" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.calls} stopOpacity={0.3} />
                  <stop offset="95%" stopColor={CHART_COLORS.calls} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="colorCampaigns" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.campaigns} stopOpacity={0.3} />
                  <stop offset="95%" stopColor={CHART_COLORS.campaigns} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              <XAxis
                dataKey="date"
                tick={{ fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                className="fill-muted-foreground"
              />
              <YAxis
                tick={{ fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                className="fill-muted-foreground"
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'hsl(var(--card))',
                  border: '1px solid hsl(var(--border))',
                  borderRadius: '8px',
                }}
                labelStyle={{ color: 'hsl(var(--foreground))' }}
              />
              <Area
                type="monotone"
                dataKey="users"
                stroke={CHART_COLORS.users}
                strokeWidth={2}
                fill="url(#colorUsers)"
                name={t("adminDashboard.analytics.growth.users")}
              />
              <Area
                type="monotone"
                dataKey="calls"
                stroke={CHART_COLORS.calls}
                strokeWidth={2}
                fill="url(#colorCalls)"
                name={t("adminDashboard.analytics.growth.calls")}
              />
              <Area
                type="monotone"
                dataKey="campaigns"
                stroke={CHART_COLORS.campaigns}
                strokeWidth={2}
                fill="url(#colorCampaigns)"
                name={t("adminDashboard.analytics.growth.campaigns")}
              />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <PieChartIcon className="h-5 w-5 text-indigo-500" />
              {t("adminDashboard.analytics.distribution.title")}
            </CardTitle>
            <CardDescription>
              {t("adminDashboard.analytics.distribution.description")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-center">
              <ResponsiveContainer width="100%" height={280}>
                <PieChart>
                  <Pie
                    data={planDistribution}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={100}
                    paddingAngle={4}
                    dataKey="value"
                  >
                    {planDistribution.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.fill} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'hsl(var(--card))',
                      border: '1px solid hsl(var(--border))',
                      borderRadius: '8px',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex items-center justify-center gap-6 mt-4">
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full" style={{ backgroundColor: CHART_COLORS.pro }} />
                <span className="text-sm">{t("adminDashboard.analytics.distribution.pro")}: {analytics?.proPlanUsers || 0}</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full" style={{ backgroundColor: CHART_COLORS.free }} />
                <span className="text-sm">{t("adminDashboard.analytics.distribution.free")}: {analytics?.freePlanUsers || 0}</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-emerald-500" />
              {t("adminDashboard.analytics.performance.title")}
            </CardTitle>
            <CardDescription>
              {t("adminDashboard.analytics.performance.description")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart
                data={[
                  {
                    metric: t("adminDashboard.analytics.performance.successRate"),
                    value: analytics?.successRate || 0,
                    fill: CHART_COLORS.success
                  },
                  {
                    metric: t("adminDashboard.analytics.performance.qualifiedRate"),
                    value: conversionRate,
                    fill: CHART_COLORS.qualified
                  }
                ]}
                layout="vertical"
                margin={{ left: 20 }}
              >
                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" horizontal={false} />
                <XAxis
                  type="number"
                  domain={[0, 100]}
                  tick={{ fontSize: 12 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value) => `${value}%`}
                  className="fill-muted-foreground"
                />
                <YAxis
                  type="category"
                  dataKey="metric"
                  tick={{ fontSize: 12 }}
                  tickLine={false}
                  axisLine={false}
                  width={100}
                  className="fill-muted-foreground"
                />
                <Tooltip
                  formatter={(value) => [`${Number(value).toFixed(1)}%`, ""]}
                  contentStyle={{
                    backgroundColor: 'hsl(var(--card))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: '8px',
                  }}
                />
                <Bar
                  dataKey="value"
                  radius={[0, 4, 4, 0]}
                  barSize={40}
                >
                  {[
                    { metric: t("adminDashboard.analytics.performance.successRate"), fill: CHART_COLORS.success },
                    { metric: t("adminDashboard.analytics.performance.qualifiedRate"), fill: CHART_COLORS.qualified }
                  ].map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            <div className="flex items-center justify-center gap-6 mt-4">
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full" style={{ backgroundColor: CHART_COLORS.success }} />
                <span className="text-sm">{t("adminDashboard.analytics.performance.success")}: {(analytics?.successRate || 0).toFixed(1)}%</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full" style={{ backgroundColor: CHART_COLORS.qualified }} />
                <span className="text-sm">{t("adminDashboard.analytics.performance.qualified")}: {conversionRate.toFixed(1)}%</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
