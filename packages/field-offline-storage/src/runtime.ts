// Test-only dependency bridge for the imported storage package.
// Deliberately do not import the donor's second runtime/visual/decision engines.
// This normalizes donor fixture context; it is NOT Titan Zero membership or tenant authority.
import {createCompanyExecutionContext as raw} from "./ported/titan-runtime/company-context.js";
type Input={company_id?:string;tenant_id?:string;tenant_company_id?:string;actor_id?:string|null;device_id?:string|null;correlation_id?:string|null;operation_id?:string|null;source?:string;[key:string]:unknown};
type Context=Readonly<{company_id:string;actor_id:string|null;device_id:string|null;correlation_id:string|null;operation_id:string|null;source:string}>;
export const createCompanyExecutionContext=raw as (input:Input,options?:{allowLegacyAliases?:boolean})=>Context;
