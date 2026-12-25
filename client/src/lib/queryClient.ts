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
import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { AuthStorage } from "./auth-storage";
import { checkedWorkspaceAuthorization, sameNativeRefreshScope, sameNativeRequestScope } from "./workspace-company-request";

import { AuthUnavailableError, createRefreshController, isAuthSessionEnded, withAuthDeadline } from "./auth-transport";
import { markTerminalScope, terminalScope } from "./terminal-session-scope";

const refreshController = createRefreshController(AuthStorage);
const refreshAccessToken = refreshController.refresh;
export const retryAuthRecovery = refreshController.resetFailure;

// These bootstrap reads are public by contract. They must not wait behind a
// stalled refresh or send an obsolete bearer token. Other routes keep the
// existing authenticated request semantics.
const publicBootstrapPaths = new Set(["/api/installer/status","/api/branding","/api/public/platform-languages","/api/public/analytics-scripts","/api/public/seo"]);
const isPublicBootstrap = (url: string) => publicBootstrapPaths.has(url.split("?")[0]);
const isSessionValidation = (url: string) => ["/api/auth/me","/api/admin/team/auth/me","/api/team/auth/me"].includes(url.split("?")[0]);

// Several requests can receive a 401 for the old token after another request
// already refreshed it. Retry with the newer header rather than rotate again.
async function refreshFor401(sentHeader: string | null): Promise<boolean> {
  const current = AuthStorage.getAuthHeader();
  if (AuthStorage.isTeamMember()) {
    if (current !== sentHeader) throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
    return false;
  }
  if (!current) return false;
  if (current !== sentHeader) {
    if (!sameNativeRequestScope(sentHeader, current)) throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
    if (!AuthStorage.isTokenExpired()) return true;
  }
  return refreshAccessToken();
}

// Preserve the identity of the request that was started, even if the session
// refresh or a concurrent login finishes before its first fetch.
function captureRequestAuth() {
  const team = AuthStorage.getTeamToken();
  if (team) return { header: `Bearer ${team}`, team: true };
  const token = AuthStorage.getToken();
  return { header: token ? `Bearer ${token}` : null, team: false };
}
function checkResponseScope(header: string | null, originalTeam: boolean) {
  const after = captureRequestAuth();
  if (after.header === header && after.team === originalTeam) return;
  if (!originalTeam && !after.team && sameNativeRequestScope(header, after.header)) return;
  throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
}
function nativeTerminalError<T extends Error>(error: T, sentHeader: string | null, sentTeam: boolean): T {
  const scope = terminalScope(AuthStorage);
  if (sentTeam || scope.team !== null || (scope.native !== null && `Bearer ${scope.native}` !== sentHeader)) {
    throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
  }
  return markTerminalScope(error, scope);
}
function checkedInitialHeader(before: ReturnType<typeof captureRequestAuth>, valid: boolean, sessionRead: boolean, refreshWasNeeded: boolean): string | null {
  const after = captureRequestAuth();
  if (before.header === after.header && before.team === after.team) return after.header;
  if (!before.team && !after.team && (sameNativeRequestScope(before.header, after.header) || (valid && refreshWasNeeded && sameNativeRefreshScope(before.header, after.header)))) return after.header;
  // Definitive session loss must still let the canonical GET validation return
  // its normal unauthenticated response rather than retry under a new account.
  if (sessionRead && !valid && !after.header) return null;
  throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
}

async function ensureValidToken(): Promise<boolean> {
  if (!AuthStorage.isAuthenticated()) {
    return false;
  }

  if (AuthStorage.isSessionTimedOut()) {
    // Clear appropriate auth based on login type
    if (AuthStorage.isTeamMember()) {
      AuthStorage.clearTeamAuth();
    } else {
      AuthStorage.clearAuth();
    }
    return false;
  }

  // Team members use session tokens that don't need JWT refresh
  // Only regular users need JWT refresh
  if (AuthStorage.isTeamMember()) {
    AuthStorage.updateLastActivity();
    return true;
  }

  if (AuthStorage.isTokenExpired()) {
    const refreshed = await refreshAccessToken();
    return refreshed;
  }

  return true;
}

/** Conflict fields the server may include in an error response body. */
interface ApiErrorConflictFields {
  conflictType?: string;
  connectedAgentName?: string;
  campaignName?: string;
  campaignStatus?: string;
}

// Custom error class that preserves HTTP status and response data
export class ApiError extends Error {
  status: number;
  data: unknown;
  conflictType?: string;
  connectedAgentName?: string;
  campaignName?: string;
  campaignStatus?: string;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;

    // Extract conflict-specific fields for easier access
    if (data) {
      const body = data as ApiErrorConflictFields;
      this.conflictType = body.conflictType;
      this.connectedAgentName = body.connectedAgentName;
      this.campaignName = body.campaignName;
      this.campaignStatus = body.campaignStatus;
    }
  }
}

const HTTP_STATUS_MESSAGES: Record<number, string> = {
  400: 'Invalid request. Please check your input and try again.',
  401: 'Session expired. Please log in again.',
  403: 'You do not have permission to perform this action.',
  404: 'The requested resource was not found.',
  408: 'Request timed out. Please try again.',
  429: 'Too many requests. Please wait a moment and try again.',
  500: 'An unexpected server error occurred. Please try again later.',
  502: 'Server is temporarily unavailable. Please try again in a moment.',
  503: 'Service is temporarily unavailable. Please try again later.',
  504: 'Server took too long to respond. Please check your settings and try again.',
};

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = await res.text();
    let message = text || res.statusText;
    let data: unknown = null;

    // Try to parse JSON error response and extract the error message
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      data = parsed;
      message = parsed.error || parsed.message || text;
    } catch {
      if (text && (text.includes('<html') || text.includes('<!DOCTYPE') || text.includes('<HTML'))) {
        message = HTTP_STATUS_MESSAGES[res.status] || `Request failed (${res.status}). Please try again.`;
      }
    }
    
    // Throw ApiError with status and full response data
    throw new ApiError(message, res.status, data);
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  options?: { expectedCompanyId: string; expectedActorId?: string; idempotencyKey?: string },
  signal?: AbortSignal,
): Promise<Response> {
  const checkAbort = () => { if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError"); };
  checkAbort();
  const bootstrap = method === 'GET' && isPublicBootstrap(url) && !options;
  const before = bootstrap ? null : captureRequestAuth();
  const refreshWasNeeded = !!before?.header && !before.team && AuthStorage.isTokenExpired();
  const valid = bootstrap ? false : await ensureValidToken();
  checkAbort();
  const initialHeader = before ? checkedInitialHeader(before, valid, method === "GET" && isSessionValidation(url), refreshWasNeeded) : null;
  
  const headers: Record<string, string> = {};
  
  if (data) {
    headers["Content-Type"] = "application/json";
  }
  
  if (options?.idempotencyKey !== undefined) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(options.idempotencyKey)) throw new Error("Invalid idempotency key.");
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  const captureAuthorization = (header: string | null) => {
    if (options) headers["Authorization"] = checkedWorkspaceAuthorization(header, options.expectedCompanyId, options.expectedActorId);
    else if (header) headers["Authorization"] = header;
    else delete headers["Authorization"];
  };
  captureAuthorization(initialHeader);
  let sentHeader = headers['Authorization'] ?? null;
  let sentTeam = !!before?.team && sentHeader !== null;

  let res = await fetch(url, {
    method,
    headers,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
    signal,
  });
  checkAbort();

  // Try token refresh on 401 if user is authenticated (refresh token is in HttpOnly cookie)
  if (!bootstrap && res.status === 401 && AuthStorage.isAuthenticated()) {
    const refreshed = await refreshFor401(sentHeader);
    checkAbort();
    if (refreshed) {
      const retry = captureRequestAuth();
      if (retry.team || !sameNativeRequestScope(sentHeader,retry.header)) throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
      captureAuthorization(retry.header);
      sentHeader = retry.header; sentTeam = false;
      res = await fetch(url, {
        method,
        headers,
        body: data ? JSON.stringify(data) : undefined,
        credentials: "include",
        signal,
      });
    }
  }

  checkAbort();
  if (!bootstrap && (res.status !== 401 || AuthStorage.isAuthenticated())) checkResponseScope(sentHeader, sentTeam);
  try { await throwIfResNotOk(res); }
  catch (error) {
    if (!bootstrap && (res.status !== 401 || AuthStorage.isAuthenticated())) checkResponseScope(sentHeader, sentTeam);
    throw error;
  }
  checkAbort();
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey, signal }) => {
    const url = queryKey.join("/") as string;
    const bootstrap = isPublicBootstrap(url);
    const before = bootstrap ? null : captureRequestAuth();
    const refreshWasNeeded = !!before?.header && !before.team && AuthStorage.isTokenExpired();
    const valid = bootstrap ? false : await ensureValidToken();
    const initialHeader = before ? checkedInitialHeader(before, valid, isSessionValidation(url), refreshWasNeeded) : null;
    const headers: Record<string, string> = {};
    const captureHeader = (header: string | null) => {
      if (header) headers.Authorization = header; else delete headers.Authorization;
      return header;
    };
    let sentHeader = captureHeader(initialHeader);
    let sentTeam = !!before?.team && sentHeader !== null;
    const request = async (requestSignal?: AbortSignal) => {
      const res = await fetch(url, { headers, credentials: "include", signal: requestSignal });
      // Body reads are part of the deadline. An incomplete JSON response must
      // not leave a protected route waiting forever after headers arrive.
      if (res.status === 401) return { res, value: null };
      if (!bootstrap) checkResponseScope(sentHeader, sentTeam);
      try { await throwIfResNotOk(res); }
      catch (error) {
        if (!bootstrap) checkResponseScope(sentHeader, sentTeam);
        if (url.split("?")[0] === "/api/auth/me" && error instanceof Error && isAuthSessionEnded(error)) throw nativeTerminalError(error, sentHeader, sentTeam);
        throw error;
      }
      const value = await res.json();
      if (!bootstrap) checkResponseScope(sentHeader, sentTeam);
      return { res, value };
    };
    const run = () => isSessionValidation(url) ? withAuthDeadline(request, undefined, signal) : request(signal);
    let result = await run();
    if (!bootstrap && result.res.status === 401 && AuthStorage.isAuthenticated()) {
      const refreshed = await refreshFor401(sentHeader);
      if (refreshed) {
        const retry = captureRequestAuth();
        if (retry.team || !sameNativeRequestScope(sentHeader,retry.header)) throw new AuthUnavailableError("Your session changed. Sign in again before continuing.");
        sentHeader = captureHeader(retry.header); sentTeam = false; result = await run();
      }
    }
    if (result.res.status === 401) {
      if (!bootstrap && AuthStorage.isAuthenticated()) checkResponseScope(sentHeader, sentTeam);
      if (unauthorizedBehavior === "returnNull") return null;
      // 401 is terminal regardless of whether its response body finishes.
      const error = new ApiError(HTTP_STATUS_MESSAGES[401], 401);
      throw url.split("?")[0] === "/api/auth/me" ? nativeTerminalError(error, sentHeader, sentTeam) : error;
    }
    return result.value;
  };

export { refreshAccessToken, ensureValidToken };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});

// Expose queryClient on window for plugins to use the same cache instance
// This ensures plugins share the same React Query cache as the main app
if (typeof window !== 'undefined') {
  Object.assign(window, {
    queryClient,
    apiRequest,
    getAuthHeader: () => AuthStorage.getAuthHeader(),
  });
}
