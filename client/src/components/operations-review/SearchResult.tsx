import {Card} from "@/components/ui/card";
import type {Scope,SearchRow} from "@/lib/operations-review-contract";
import {RecordLink} from "./RecordLink";
export function SearchResult({row,scope}:{row:SearchRow;scope:Scope}){return <Card className="space-y-1 p-3"><p className="text-xs text-muted-foreground">{row.kind}</p><p className="font-medium break-words">{row.title}</p>{row.subtitle&&<p className="text-sm break-words">{row.subtitle}</p>}<RecordLink row={row} scope={scope}>{row.kind==="property"?"Open customer and properties":"Open record"}</RecordLink></Card>;}
