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
import NativeBusinessReports from "@/components/business-reporting/NativeBusinessReports";
import { useWorkspaceNavigation } from "@/hooks/useWorkspaceNavigation";
import { Link } from "wouter";

export default function Analytics() {
  const workspace=useWorkspaceNavigation();
  const enabled=import.meta.env.VITE_NATIVE_REPORTS_ENABLED==="true"&&workspace.manager&&!!workspace.companyId&&!!workspace.actorId;
  if(!enabled)return <main className="space-y-4"><header><h1 className="text-2xl font-semibold">Business reports</h1><p role="status" className="text-sm text-muted-foreground">Reports require an available business workspace and report access.</p></header><Link href="/app/dashboard" className="inline-flex rounded-md border px-3 py-2 text-sm font-medium">Return to dashboard</Link></main>;
  return <NativeBusinessReports key={workspace.companyId+":"+workspace.actorId} scope={{companyId:workspace.companyId,actorId:workspace.actorId}}/>;
}
