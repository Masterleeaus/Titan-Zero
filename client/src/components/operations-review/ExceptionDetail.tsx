import {Card} from "@/components/ui/card";
import type {ExceptionRow,Scope} from "@/lib/operations-review-contract";
import {RecordLink} from "./RecordLink";
export function ExceptionDetail({row,scope}:{row:ExceptionRow;scope:Scope}){return <Card className="space-y-1 p-3"><p className="font-medium break-words">{row.title}</p><p className="text-sm">Current recorded status: {row.status.replaceAll("_"," ")}</p>{row.at&&<p className="text-xs">Related timestamp: {new Date(row.at).toLocaleString()}</p>}<RecordLink row={row} scope={scope}>Open canonical workspace</RecordLink></Card>;}
