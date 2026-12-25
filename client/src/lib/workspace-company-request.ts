// Client-side stale-form guard only. Server JWT verification and membership
// remain authoritative. Check the exact bearer that will go on the request.
function workspaceClaims(authorization: string | null | undefined): { companyId?: unknown; userId?: unknown } | null {
  try {
    const match = /^Bearer [A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/i.exec(authorization ?? "");
    if (match) {
      const payload: unknown = JSON.parse(atob(match[1].replace(/-/g, "+").replace(/_/g, "/")));
      if (payload && typeof payload === "object") return payload;
    }
  } catch {
    // Unreadable claims must never fall back to cookie authorization.
  }
  return null;
}

export function validWorkspaceActor(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    value.trim() === value && !/\s/.test(value);
}

export function workspaceActorId(authorization: string | null | undefined, expectedCompanyId: string): string {
  const claims = workspaceClaims(authorization);
  if (expectedCompanyId && claims?.companyId === expectedCompanyId && validWorkspaceActor(claims.userId)) return claims.userId;
  throw new Error("Your payment session changed. Reload the workspace before saving.");
}

export function checkedWorkspaceAuthorization(
  authorization: string | null | undefined,
  expectedCompanyId: string,
  expectedActorId?: string,
): string {
  const claims = workspaceClaims(authorization);
  if (authorization && expectedCompanyId && claims?.companyId === expectedCompanyId &&
      (expectedActorId === undefined || (validWorkspaceActor(expectedActorId) && claims.userId === expectedActorId))) {
    return authorization;
  }
  throw new Error("Your company or user session changed. Reload the workspace before saving.");
}

// Non-authoritative client claim parsing for a scoped, server-verified discovery.
export function workspaceIdentity(authorization: string | null | undefined): { companyId: string; actorId: string } | null {
  const claims = workspaceClaims(authorization);
  if (typeof claims?.companyId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(claims.companyId) || !validWorkspaceActor(claims.userId)) return null;
  return { companyId: claims.companyId, actorId: claims.userId };
}

// Native invitations may be accepted before the account has an active company.
// This is a client-side identity consistency hint; the server authenticates it.
export function workspaceNativeActor(authorization: string | null | undefined): string | null {
  const actor = workspaceClaims(authorization)?.userId;
  return validWorkspaceActor(actor) ? actor : null;
}

// A native refresh can begin before an account has an active company.
// These client claims only protect continuity; the server authenticates JWTs.
export function nativeSessionIdentity(authorization: string | null | undefined): { actorId: string; companyId: string | null } | null {
  const claims = workspaceClaims(authorization);
  if (!claims || !validWorkspaceActor(claims.userId)) return null;
  if (claims.companyId === undefined) return { actorId: claims.userId, companyId: null };
  if (typeof claims.companyId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claims.companyId)) return null;
  return { actorId: claims.userId, companyId: claims.companyId.toLowerCase() };
}
export function sameNativeRefreshScope(before: string | null | undefined, after: string | null | undefined): boolean {
  const original = nativeSessionIdentity(before), next = nativeSessionIdentity(after);
  return !!original && !!next && original.actorId === next.actorId &&
    (original.companyId === null || original.companyId === next.companyId);
}

// A response or retry of an already-dispatched request has an exact actor and company.
export function sameNativeRequestScope(before: string | null | undefined, after: string | null | undefined): boolean {
  const original = nativeSessionIdentity(before), next = nativeSessionIdentity(after);
  return !!original && !!next && original.actorId === next.actorId && original.companyId === next.companyId;
}
