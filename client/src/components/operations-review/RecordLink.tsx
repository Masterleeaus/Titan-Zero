import {Link} from "wouter";
import {recordHref} from "@/lib/business-record-links";
import type {RecordRow,Scope} from "@/lib/operations-review-contract";
export function RecordLink({row,scope,children}:{row:RecordRow;scope:Scope;children:string}){const href=row.companyId===scope.companyId?recordHref(row.linkKind,row.linkId,scope.companyId):null;return href?<Link className="inline-flex min-h-11 items-center underline underline-offset-4" href={href}>{children}</Link>:<span>Record link unavailable</span>;}
