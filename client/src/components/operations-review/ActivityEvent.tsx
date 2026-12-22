import {Card} from "@/components/ui/card";
import {activityLabels} from "@/lib/operations-review-labels";
import type {Scope,ActivityRow} from "@/lib/operations-review-contract";
import {RecordLink} from "./RecordLink";
export function ActivityEvent({scope,row}:{scope:Scope;row:ActivityRow}){return <Card className="space-y-1 p-3"><p className="text-xs">{activityLabels[row.kind]} · {new Date(row.at).toLocaleString()}</p><p className="font-medium break-words">{row.title}</p>{row.kind==="payment_recorded"&&<p className="text-xs">Recorded receipt, not verified settlement.</p>}<RecordLink row={row} scope={scope}>Open record</RecordLink></Card>;}
