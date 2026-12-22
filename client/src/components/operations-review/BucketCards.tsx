import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {bucketLabels} from "@/lib/operations-review-labels";
import type {Bucket,Summary} from "@/lib/operations-review-contract";
export function BucketCards({summary,selected,select}:{summary:Summary;selected:Bucket|null;select:(b:Bucket)=>void}){return <div className="grid gap-2 sm:grid-cols-2">{summary.buckets.map(b=><Card key={b.key} className="p-3 space-y-2"><p className="font-medium">{bucketLabels[b.key].title}</p><p className="text-xl font-semibold tabular-nums">{b.count}</p><p className="text-xs">{bucketLabels[b.key].detail}</p><Button type="button" variant={selected===b.key?"default":"outline"} aria-pressed={selected===b.key} onClick={()=>select(b.key)}>Review records</Button></Card>)}</div>;}
