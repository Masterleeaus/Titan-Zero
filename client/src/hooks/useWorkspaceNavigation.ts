import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Home, Users, Calendar, FileText, Briefcase, Wallet, Wrench, Workflow, UserCheck, Bot, MessageSquare } from "lucide-react";
import { AuthStorage } from "@/lib/auth-storage";
import { TeamAuth } from "@/lib/team-auth";
import { apiRequest } from "@/lib/queryClient";
import { withAuthDeadline } from "@/lib/auth-transport";
import { workspaceActorId } from "@/lib/workspace-company-request";
import { workspaceFeatures, workspaceRole, type WorkspaceRole } from "@/lib/workspace-navigation";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }>; dashboardActorId?: string };
// Shared query results can also come from another observer of /api/auth/companies.
// Validate before accepting the response and again before render; malformed success
// must produce neutral navigation, never a crash in the common authenticated shell.
function verifiedCompanyList(value: unknown): CompanyList | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as CompanyList;
  if (!Array.isArray(body.companies) || (body.activeCompanyId !== null && typeof body.activeCompanyId !== "string")) return null;
  if (!body.companies.every(item => item && typeof item === "object" && !Array.isArray(item) && typeof item.id === "string" && (item.role === null || typeof item.role === "string"))) return null;
  if (body.activeCompanyId !== null && body.companies.filter(item => item.id === body.activeCompanyId).length !== 1) return null;
  if (body.dashboardActorId !== undefined && typeof body.dashboardActorId !== "string") return null;
  return body;
}
const icons = { home: Home, customers: UserCheck, calendar: Calendar, quote: FileText, job: Briefcase, invoice: Wallet, service: Wrench, team: Users, automation: Workflow, intelligence: Bot, offline: Wrench, chat: MessageSquare } as const;

// Read the existing native membership endpoint. No local role inference and
// no permission changes; JWT decoding is only the existing stale-scope check.
export function useWorkspaceNavigation(observer?: "dashboard") {
  const [, invalidate] = useState(0);
  const native = Boolean(AuthStorage.getToken()) && !TeamAuth.isAuthenticated();
  const companies = useQuery({
    queryKey: observer ? ["/api/auth/companies", observer] : ["/api/auth/companies"],
    queryFn: async ({signal}) => {
      const before = AuthStorage.getAuthHeader();
      const raw = await withAuthDeadline(async requestSignal => (await apiRequest("GET", "/api/auth/companies", undefined, undefined, requestSignal)).json(), undefined, signal);
      const body = verifiedCompanyList(raw);
      if (!body) throw Error("Company membership unavailable.");
      if (!observer) return body;
      if (!body.activeCompanyId) return { ...body, dashboardActorId: "" };
      const actor = workspaceActorId(before, body.activeCompanyId);
      if (workspaceActorId(AuthStorage.getAuthHeader(), body.activeCompanyId) !== actor || TeamAuth.isAuthenticated()) throw Error("Company access changed.");
      return { ...body, dashboardActorId: actor };
    },
    enabled: native, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true,
  });
  useEffect(() => {
    const check = () => invalidate(value => value + 1);
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    return () => { window.removeEventListener("storage", check); window.removeEventListener("focus", check); };
  }, []);
  let role: WorkspaceRole = null;
  let companyId = "", actorId = "";
  if (native && companies.isSuccess && companies.isFetchedAfterMount && !companies.isFetching && !AuthStorage.isSessionTimedOut()) {
    const current = verifiedCompanyList(companies.data);
    const active = current?.companies.find(company => company.id === current.activeCompanyId);
    if (active) {
      try { const actor = workspaceActorId(AuthStorage.getAuthHeader(), active.id); role = observer && current?.dashboardActorId !== actor ? null : workspaceRole(active.role); if (role) { companyId = active.id; actorId = actor; } }
      catch { /* do not display stale company-specific features */ }
    }
  }
  const features = workspaceFeatures(role, import.meta.env.VITE_OFFLINE_FIELD_OPERATIONS_ENABLED === "true", import.meta.env.VITE_PROCUREMENT_ENABLED === "true")
    .map(feature => ({ ...feature, icon: icons[feature.icon] }));
  const loading = native && !companies.isError && (companies.isPending || companies.isFetching || !companies.isFetchedAfterMount);
  return { native, loading, retry: companies.refetch, role, companyId, actorId, manager: role === "owner" || role === "admin", features };
}

type ManagerMembership = {state:"loading"|"unavailable"|"denied"|"changed"} | {state:"ready";companyId:string;actorId:string};
export function verifiedBusinessManager(value:unknown,authorization:string|null,native:boolean):ManagerMembership {
  if(!native)return {state:"denied"};
  const body=verifiedCompanyList(value);
  if(!body)return {state:"unavailable"};
  const active=body.companies.find(company=>company.id===body.activeCompanyId);
  const role=workspaceRole(active?.role);
  if(!active||(role!=="owner"&&role!=="admin"))return {state:"denied"};
  try {
    const actorId=workspaceActorId(authorization,active.id);
    if(body.dashboardActorId!==actorId)return {state:"changed"};
    return {state:"ready",companyId:active.id,actorId};
  }catch{return {state:"changed"};}
}

// Keep an independently verified route record; background refresh alone must
// not unmount a service draft or a booking's pending reconciliation state.
export function useBusinessManagerMembership(){
  const [,invalidate]=useState(0);
  const native=Boolean(AuthStorage.getToken())&&!TeamAuth.isAuthenticated();
  const companies=useQuery({
    queryKey:["/api/auth/companies","business-manager"],
    queryFn:async({signal})=>{
      const before=AuthStorage.getAuthHeader();
      const raw=await withAuthDeadline(async requestSignal=>(await apiRequest("GET","/api/auth/companies",undefined,undefined,requestSignal)).json(),undefined,signal);
      const body=verifiedCompanyList(raw);
      if(!body)throw Error("Company membership unavailable.");
      if(!body.activeCompanyId)return {...body,dashboardActorId:""};
      const actorId=workspaceActorId(before,body.activeCompanyId);
      if(workspaceActorId(AuthStorage.getAuthHeader(),body.activeCompanyId)!==actorId||TeamAuth.isAuthenticated())throw Error("Company access changed.");
      return {...body,dashboardActorId:actorId};
    },
    enabled:native,retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,
  });
  useEffect(()=>{
    const check=()=>invalidate(value=>value+1);
    window.addEventListener("storage",check);window.addEventListener("focus",check);
    return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[]);
  let membership:ManagerMembership;
  if(!native)membership={state:"denied"};
  else if(companies.isError)membership={state:"unavailable"};
  else if(companies.isPending||!companies.isFetchedAfterMount)membership={state:"loading"};
  else if(AuthStorage.isSessionTimedOut())membership={state:"changed"};
  else membership=verifiedBusinessManager(companies.data,AuthStorage.getAuthHeader(),native);
  return {membership,retry:companies.refetch};
}
