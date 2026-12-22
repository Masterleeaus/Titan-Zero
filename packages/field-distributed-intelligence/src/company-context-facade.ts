// Narrow extraction from donor runtime.ts @ e74cfa4523de1fc33fa7c7b867cc90accecc2923; blob d17178627c994645b764e59284eb6c2e1ebdb396.
// Retain only company context exports needed by Retriever; no unrelated runtime imports.
import {
  createCompanyExecutionContext as createCompanyExecutionContextRaw,
  normalizeCompatibilityCompanyInput as normalizeCompatibilityCompanyInputRaw,
  assertCompanyBoundaryMatch as assertCompanyBoundaryMatchRaw,
  bindCompanyBoundary as bindCompanyBoundaryRaw,
} from "./ported/titan-runtime/company-context.ts";

export type TitanCompanyExecutionContext = Readonly<{
  company_id: string;
  actor_id: string | null;
  device_id: string | null;
  correlation_id: string | null;
  operation_id: string | null;
  source: string;
}>;

export type TitanCompanyContextInput = {
  company_id?: string;
  tenant_id?: string;
  tenant_company_id?: string;
  actor_id?: string | null;
  device_id?: string | null;
  correlation_id?: string | null;
  operation_id?: string | null;
  source?: string;
  [key: string]: unknown;
};

export const createCompanyExecutionContext = createCompanyExecutionContextRaw as (
  input: TitanCompanyContextInput,
  options?: { allowLegacyAliases?: boolean },
) => TitanCompanyExecutionContext;

export const normalizeCompatibilityCompanyInput = normalizeCompatibilityCompanyInputRaw as (
  input: TitanCompanyContextInput,
  options?: { allowLegacyAliases?: boolean },
) => Readonly<TitanCompanyContextInput & { company_id: string }>;

export const assertCompanyBoundaryMatch = assertCompanyBoundaryMatchRaw as (
  expectedCompanyId: string,
  candidate: Record<string, unknown>,
  stage?: string,
) => string;

export const bindCompanyBoundary = bindCompanyBoundaryRaw as <T extends Record<string, unknown>>(
  context: TitanCompanyExecutionContext,
  stage: "authorization" | "storage" | "projection" | "decision" | "execution",
  payload: T & { company_id: string },
) => Readonly<T & { company_id: string; company_boundary_stage: string }>;

