import type {Config,Task,Material,Tier} from "./cleaning-scope-contract";
export function newTask(tier:Tier="budget"):Task{return {id:crypto.randomUUID(),label:"",tier,unit:"task",quantity:1,extraMinutes:0,extraCents:0,optional:false};}
export function newMaterial(taskId:string):Material{return {id:crypto.randomUUID(),taskId,name:"",unit:"each",quantityMilli:1000,inclusion:"included"};}
export function newConfig():Config{return {name:"",category:"regular",assumptions:[],exclusions:[],minimumCents:null,frequencyDiscountBps:{once:0,weekly:0,fortnightly:0,monthly:0},tasks:[newTask("budget"),newTask("standard"),newTask("premium")],materials:[],active:true};}
export function removeTask(config:Config,id:string):Config{return {...config,tasks:config.tasks.filter(t=>t.id!==id),materials:config.materials.filter(m=>m.taskId!==id)};}
export function lines(value:string){return value.split("\n").map(s=>s.trim()).filter(Boolean);}
