import {Button} from "@/components/ui/button";
import {materialModes,type Material,type Task} from "@/lib/cleaning-scope-contract";
import {Text,Choice,NumberField} from "./Controls";
export function MaterialEditor({row,tasks,change,remove}:{row:Material;tasks:Task[];change:(m:Material)=>void;remove:()=>void}){
 return <div className="grid gap-2 rounded border p-3"><label className="grid gap-1">Linked task<select className="rounded border bg-background p-2" value={row.taskId} onChange={e=>change({...row,taskId:e.target.value})}>{tasks.map(t=><option key={t.id} value={t.id}>{t.label||"Unnamed task"}</option>)}</select></label><Text label="Material" value={row.name} change={name=>change({...row,name})}/><Text label="Unit" value={row.unit} max={50} change={unit=>change({...row,unit})}/><NumberField label="Quantity per task unit (1000 = 1 unit)" value={row.quantityMilli} min={1} max={1000000000} change={quantityMilli=>change({...row,quantityMilli})}/><Choice label="Supply inclusion" value={row.inclusion} choices={materialModes} change={inclusion=>change({...row,inclusion})}/><Button type="button" variant="outline" onClick={remove}>Remove material</Button></div>;
}
