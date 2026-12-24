/**
 * Team Management Plugin Adapter
 * 
 * Provides optional dynamic loading of the Team Management plugin.
 * Returns no-op stubs when the plugin is not installed, allowing
 * the core application to function without the plugin.
 * 
 * Uses async dynamic import() for ES module compatibility.
 * Supports both .ts (development) and .js (production) files.
 */

import { isRetiredCrmPath } from "../connectors/leads/legacy-crm-hold.ts";
import { isRetiredAnalyticsPath } from "../routes/core/legacy-analytics-hold.ts";
import { isNativeDeskCustomerPath } from "../routes/core/customer-transaction-access.ts";
import { isNativeV1Path } from "../api/v1/native-auth.ts";
import { isRetiredDashboardPath } from "../routes/core/legacy-dashboard-hold.ts";
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_DIR = path.resolve(__dirname, '..', '..', 'plugins', 'team-management');

export interface TeamMemberContext {
  memberId: string;
  teamId: string;
  userId: string | number;
  roleId: string;
  roleName?: string;
  permissions: unknown;
  isAdminTeam?: boolean;
}

export interface AdminTeamMemberContext extends TeamMemberContext {
  isAdminTeam: boolean;
  adminId: string;
}

interface TeamAuthServiceLike {
  validateSession(token: string): Promise<TeamMemberContext | null>;
}

interface AdminTeamSessionLike {
  memberId: string;
  teamId: string;
  adminId: string;
  roleId: string;
  roleName?: string;
  permissions: unknown;
}

interface AdminTeamServiceLike {
  validateSession(token: string): Promise<AdminTeamSessionLike | null>;
}

/** Shape of the Team Management plugin's TeamService, as this adapter calls it. */
export interface TeamServiceLike {
  logActivity(
    teamId: string,
    memberId: string,
    action: string,
    targetType: string,
    targetId: unknown,
    metadata: unknown,
    ip?: string,
  ): Promise<unknown>;
}

type ApplyTeamContextFactory = () => unknown;

let pluginAvailable: boolean | null = null;
let cachedServices: {
  TeamAuthService?: TeamAuthServiceLike;
  AdminTeamService?: AdminTeamServiceLike;
  TeamService?: TeamServiceLike;
  applyTeamContext?: ApplyTeamContextFactory;
} = {};
let loadAttempted = false;

function isPluginInstalled(): boolean {
  if (pluginAvailable === null) {
    try {
      pluginAvailable = fs.existsSync(PLUGIN_DIR) && 
                        fs.existsSync(path.join(PLUGIN_DIR, 'services'));
    } catch {
      pluginAvailable = false;
    }
  }
  return pluginAvailable;
}

function resolveModulePath(basePath: string): string | null {
  const extensions = ['.ts', '.js', '.mjs'];
  
  for (const ext of extensions) {
    const fullPath = basePath + ext;
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  
  if (fs.existsSync(basePath)) {
    return basePath;
  }
  
  return null;
}

async function dynamicImport(basePath: string): Promise<Record<string, unknown>> {
  const resolvedPath = resolveModulePath(basePath);
  
  if (!resolvedPath) {
    throw new Error(`Module not found: ${basePath}`);
  }
  
  const fileUrl = pathToFileURL(resolvedPath).href;
  return import(fileUrl);
}

async function loadServices(): Promise<boolean> {
  if (!isPluginInstalled()) {
    return false;
  }
  
  try {
    const teamAuthBase = path.join(PLUGIN_DIR, 'services', 'team-auth.service');
    const adminTeamBase = path.join(PLUGIN_DIR, 'services', 'admin-team.service');
    const teamBase = path.join(PLUGIN_DIR, 'services', 'team.service');
    
    const results = await Promise.allSettled([
      dynamicImport(teamAuthBase),
      dynamicImport(adminTeamBase),
      dynamicImport(teamBase),
    ]);
    
    if (results[0].status === 'fulfilled') {
      cachedServices.TeamAuthService = results[0].value.TeamAuthService as TeamAuthServiceLike;
    }
    if (results[1].status === 'fulfilled') {
      cachedServices.AdminTeamService = results[1].value.AdminTeamService as AdminTeamServiceLike;
    }
    if (results[2].status === 'fulfilled') {
      cachedServices.TeamService = results[2].value.TeamService as TeamServiceLike;
    }
    
    const anyLoaded = results.some(r => r.status === 'fulfilled');
    if (anyLoaded) {
      logger.info('[TeamManagementAdapter] Services loaded successfully');
    }
    
    return anyLoaded;
  } catch (error) {
    logger.warn('[TeamManagementAdapter] Failed to load services:', error);
    return false;
  }
}

async function loadMiddleware(): Promise<boolean> {
  if (!isPluginInstalled()) {
    return false;
  }
  
  try {
    const middlewareBase = path.join(PLUGIN_DIR, 'middleware', 'team-auth.middleware');
    const module = await dynamicImport(middlewareBase);
    cachedServices.applyTeamContext = module.applyTeamContext as ApplyTeamContextFactory;
    logger.info('[TeamManagementAdapter] Middleware loaded successfully');
    return true;
  } catch (error) {
    logger.warn('[TeamManagementAdapter] Failed to load middleware:', error);
    return false;
  }
}

export async function initializeAdapter(): Promise<void> {
  if (loadAttempted && Object.keys(cachedServices).length > 0) {
    return;
  }
  
  loadAttempted = true;
  await Promise.all([loadServices(), loadMiddleware()]);
}

export function getTeamAuthService(): TeamAuthServiceLike | null {
  return cachedServices.TeamAuthService || null;
}

export function getAdminTeamService(): AdminTeamServiceLike | null {
  return cachedServices.AdminTeamService || null;
}

export function getTeamService(): TeamServiceLike | null {
  return cachedServices.TeamService || null;
}

export function getApplyTeamContext(): ApplyTeamContextFactory | null {
  return cachedServices.applyTeamContext || null;
}

// Native Contacts requires the actual signed-in member, never an optional
// plugin's parent user context. Express mounts this adapter below /api.
export function isNativeContactsPath(path: string): boolean {
  return /^(?:\/api)?\/(?:contacts|desk\/contacts)(?:\/|$)/i.test(path) ||
    /^(?:\/api)?\/campaigns\/[^/]+\/(?:contacts(?:\/upload)?|calls|export)\/?$/i.test(path);
}

// Exact core reads and quarantined changes use the original native JWT too.
// Other campaign actions retain their independent route authority during repair.
export function isNativeCampaignCorePath(method:string,path:string):boolean {
  const base=/^(?:\/api)?\/campaigns\/?$/i;
  const item=/^(?:\/api)?\/campaigns\/[^/]+\/?$/i;
  if(method==="GET"||method==="HEAD")return base.test(path)||item.test(path)||/^(?:\/api)?\/campaigns\/[^/]+\/batch\/?$/i.test(path);
  if(method==="POST")return base.test(path);
  if(method==="PATCH")return item.test(path)||/^(?:\/api)?\/campaigns\/[^/]+\/restore\/?$/i.test(path);
  return method==="DELETE"&&item.test(path);
}

// These provider actions are held, not granted to the optional legacy
// parent-user adapter. Match only the actual mounted paths and methods.
export function isNativeCampaignDispatchPath(method:string,path:string):boolean {
  if(method==="GET"||method==="HEAD")return /^(?:\/api)?\/campaigns\/[^/]+\/validate\/?$/i.test(path);
  return method==="POST"&&/^(?:\/api)?\/campaigns\/[^/]+\/(?:execute|cancel|retry|stop|pause|resume|test-call|batch\/(?:cancel|retry))\/?$/i.test(path);
}

// The retired CRM denial must also see the original bearer, never a parent token.
export function preserveNativeContactsAuth(middleware: (req: Request, res: Response, next: NextFunction) => void) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isNativeContactsPath(req.path)||isNativeCampaignCorePath(req.method,req.path)||isNativeCampaignDispatchPath(req.method,req.path)||isRetiredCrmPath(req.path)||isRetiredAnalyticsPath(req.path)||isNativeV1Path(req.path)||isRetiredDashboardPath(req.path)||isNativeDeskCustomerPath(req.method,req.path)) return next();
    return middleware(req,res,next);
  };
}

export function getTeamContextMiddleware(): (req: Request, res: Response, next: NextFunction) => void {
  const applyTeamContext = getApplyTeamContext();
  
  if (applyTeamContext) {
    return preserveNativeContactsAuth(applyTeamContext() as (req: Request, res: Response, next: NextFunction) => void);
  }
  
  return (_req: Request, _res: Response, next: NextFunction) => {
    next();
  };
}

export async function validateUserTeamSession(token: string): Promise<TeamMemberContext | null> {
  if (!cachedServices.TeamAuthService && !loadAttempted) {
    await loadServices();
  }
  
  const TeamAuthService = getTeamAuthService();
  
  if (!TeamAuthService) {
    return null;
  }
  
  try {
    return await TeamAuthService.validateSession(token);
  } catch (error) {
    logger.error('[TeamManagementAdapter] User team session validation error:', error);
    return null;
  }
}

export async function validateAdminTeamSession(token: string): Promise<AdminTeamMemberContext | null> {
  if (!cachedServices.AdminTeamService && !loadAttempted) {
    await loadServices();
  }
  
  const AdminTeamService = getAdminTeamService();
  
  if (!AdminTeamService) {
    return null;
  }
  
  try {
    const session = await AdminTeamService.validateSession(token);
    
    if (!session) {
      return null;
    }
    
    return {
      memberId: session.memberId,
      teamId: session.teamId,
      userId: session.adminId,
      roleId: session.roleId,
      roleName: session.roleName,
      permissions: session.permissions,
      isAdminTeam: true,
      adminId: session.adminId,
    };
  } catch (error) {
    logger.error('[TeamManagementAdapter] Admin team session validation error:', error);
    return null;
  }
}

export function isTeamManagementInstalled(): boolean {
  return isPluginInstalled();
}

export function clearCache(): void {
  pluginAvailable = null;
  cachedServices = {};
  loadAttempted = false;
}
