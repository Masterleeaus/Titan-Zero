/**
 * Team Member Authentication Utilities
 * Handles JWT-based authentication for team members
 */

import { AuthUnavailableError, withAuthDeadline } from './auth-transport';
import { purgePwaCaches } from './pwa';

const STORAGE_KEYS = {
  TEAM_TOKEN: 'team_member_token',
  TEAM_MEMBER_DATA: 'team_member_data',
  TEAM_DATA: 'team_data',
  TEAM_PERMISSIONS: 'team_permissions',
} as const;

export interface TeamMemberData {
  id: string;
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  status?: string;
  role?: {
    id: string;
    name: string;
  };
}

export interface TeamData {
  id: string;
  name: string;
  type: 'user' | 'admin';
  parentUserId?: string;
}

export type TeamLoginSnapshot = Readonly<{
  token: string | null;
  member: string | null;
  team: string | null;
  permissions: string | null;
}>;

function safeGetItem(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return localStorage.getItem(key);
  } catch (error) {
    console.error(`[TeamAuth] Failed to get item "${key}":`, error);
    return null;
  }
}

function safeSetItem(key: string, value: string): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.error(`[TeamAuth] Failed to set item "${key}":`, error);
    return false;
  }
}

function safeRemoveItem(key: string): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    localStorage.removeItem(key);
    return true;
  } catch (error) {
    console.error(`[TeamAuth] Failed to remove item "${key}":`, error);
    return false;
  }
}

export const TeamAuth = {
  captureLoginState(): TeamLoginSnapshot {
    const storage = window.localStorage;
    return {
      token: storage.getItem(STORAGE_KEYS.TEAM_TOKEN),
      member: storage.getItem(STORAGE_KEYS.TEAM_MEMBER_DATA),
      team: storage.getItem(STORAGE_KEYS.TEAM_DATA),
      permissions: storage.getItem(STORAGE_KEYS.TEAM_PERMISSIONS),
    };
  },

  // The snapshot belongs to the sign-in request, not just its eventual reply.
  // Recheck exact ownership before each synchronous mutation and rollback.
  persistGuestLogin(token: string, member: TeamMemberData, team: TeamData, snapshot: TeamLoginSnapshot, native: string | null, readNative: () => string | null): boolean {
    const keys = [STORAGE_KEYS.TEAM_TOKEN, STORAGE_KEYS.TEAM_MEMBER_DATA, STORAGE_KEYS.TEAM_DATA, STORAGE_KEYS.TEAM_PERMISSIONS];
    let storage: Storage;
    try { storage = window.localStorage; } catch { return false; }
    const baseline = new Map<string, string | null>([
      [STORAGE_KEYS.TEAM_TOKEN, snapshot.token],
      [STORAGE_KEYS.TEAM_MEMBER_DATA, snapshot.member],
      [STORAGE_KEYS.TEAM_DATA, snapshot.team],
      [STORAGE_KEYS.TEAM_PERMISSIONS, snapshot.permissions],
    ]);
    const expected = new Map(baseline);
    const touched: string[] = [];
    const owned = () => keys.every(key => storage.getItem(key) === expected.get(key));
    const write = (key: string, value: string | null) => {
      if (value === null) storage.removeItem(key); else storage.setItem(key, value);
      expected.set(key, value);
    };
    try {
      if (snapshot.token !== null || !owned() || readNative() !== native) return false;
      const writes: [string, string | null][] = [
        [STORAGE_KEYS.TEAM_MEMBER_DATA, JSON.stringify(member)],
        [STORAGE_KEYS.TEAM_DATA, JSON.stringify(team)],
        [STORAGE_KEYS.TEAM_PERMISSIONS, null],
        [STORAGE_KEYS.TEAM_TOKEN, token],
      ];
      for (const [key, value] of writes) {
        if (!owned() || readNative() !== native) throw new AuthUnavailableError();
        write(key, value);
        touched.push(key);
      }
      if (!owned() || readNative() !== native) throw new AuthUnavailableError();
      return true;
    } catch {
      // Unknown reads or another writer's partial metadata are not ownership.
      // Restore only this attempt's exact intermediate state, token first.
      for (const key of touched.reverse()) {
        try {
          if (!owned()) break;
          write(key, baseline.get(key) ?? null);
        } catch { break; }
      }
      return false;
    }
  },
  getToken(): string | null {
    return safeGetItem(STORAGE_KEYS.TEAM_TOKEN);
  },

  setToken(token: string): boolean {
    return safeSetItem(STORAGE_KEYS.TEAM_TOKEN, token);
  },

  removeToken(): boolean {
    return safeRemoveItem(STORAGE_KEYS.TEAM_TOKEN);
  },

  isAuthenticated(): boolean {
    const token = this.getToken();
    return token !== null && token.length > 0;
  },

  getMember(): TeamMemberData | null {
    const data = safeGetItem(STORAGE_KEYS.TEAM_MEMBER_DATA);
    if (!data) return null;
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  },

  setMember(member: TeamMemberData): boolean {
    try {
      return safeSetItem(STORAGE_KEYS.TEAM_MEMBER_DATA, JSON.stringify(member));
    } catch {
      return false;
    }
  },

  getTeam(): TeamData | null {
    const data = safeGetItem(STORAGE_KEYS.TEAM_DATA);
    if (!data) return null;
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  },

  setTeam(team: TeamData): boolean {
    try {
      return safeSetItem(STORAGE_KEYS.TEAM_DATA, JSON.stringify(team));
    } catch {
      return false;
    }
  },

  getAuthHeader(): string | null {
    const token = this.getToken();
    return token ? `Bearer ${token}` : null;
  },

  getPermissions(): Record<string, Record<string, boolean>> | null {
    const data = safeGetItem(STORAGE_KEYS.TEAM_PERMISSIONS);
    if (!data) return null;
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  },

  setPermissions(permissions: Record<string, Record<string, boolean>>): boolean {
    try {
      return safeSetItem(STORAGE_KEYS.TEAM_PERMISSIONS, JSON.stringify(permissions));
    } catch {
      return false;
    }
  },

  hasPermission(section: string, subsection?: string): boolean {
    const permissions = this.getPermissions();
    if (!permissions) return false;
    if (!permissions[section]) return false;
    if (subsection) {
      return permissions[section][subsection] === true;
    }
    return Object.values(permissions[section]).some(v => v === true);
  },

  getTeamType(): 'user' | 'admin' | null {
    const team = this.getTeam();
    return team?.type || null;
  },

  isAdminTeamMember(): boolean {
    return this.isAuthenticated() && this.getTeamType() === 'admin';
  },

  async validateSession(signal?: AbortSignal): Promise<{ valid: boolean; member?: TeamMemberData; team?: TeamData; permissions?: Record<string, Record<string, boolean>> }> {
    const token = this.getToken();
    if (!token) return { valid: false };
    const endpoint = this.getTeamType() === 'admin' ? '/api/admin/team/auth/me' : '/api/team/auth/me';
    const result = await withAuthDeadline(async requestSignal => {
      let response: Response;
      try {
        response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` }, signal: requestSignal });
      } catch (error) {
        if (requestSignal.aborted) throw error;
        throw new AuthUnavailableError();
      }
      if (response.status === 401) return { valid: false as const };
      // A 403 can be an authorization/proxy failure, not necessarily a revoked
      // session. Keep local credentials until the server explicitly says invalid.
      if (!response.ok) throw new AuthUnavailableError();
      let data: { member?: TeamMemberData; team?: TeamData; permissions?: Record<string, Record<string, boolean>> };
      try { data = await response.json(); } catch { throw new AuthUnavailableError(); }
      if (!data?.member?.id || !data?.team?.id) throw new AuthUnavailableError("The sign-in response could not be verified. Please try again.");
      return { valid: true as const, member: data.member, team: data.team, permissions: data.permissions };
    }, undefined, signal);
    // Ignore late validation if another sign-in/logout replaced this token.
    if (this.getToken() !== token) throw new AuthUnavailableError("Your session changed. Please try again.");
    if (!result.valid) { this.clearAuth(); return result; }
    this.setMember(result.member);
    this.setTeam(result.team);
    if (result.permissions) this.setPermissions(result.permissions);
    return result;
  },

  clearAuth(): boolean {
    void purgePwaCaches();
    const tokenRemoved = this.removeToken();
    safeRemoveItem(STORAGE_KEYS.TEAM_MEMBER_DATA);
    safeRemoveItem(STORAGE_KEYS.TEAM_DATA);
    safeRemoveItem(STORAGE_KEYS.TEAM_PERMISSIONS);
    return tokenRemoved;
  },
};

export default TeamAuth;
