import type {Answers,Question,Config} from "./job-intake-contract";
export function visibleAnswers(questions:Question[],answers:Answers){const out:Answers={},visible:Question[]=[];for(const q of questions){if(q.condition&&out[q.condition.questionId]!==q.condition.equals)continue;visible.push(q);out[q.id]=answers[q.id]??null;}return {visible,answers:out,missing:visible.filter(q=>q.required&&out[q.id]===null)};}
export function newQuestion():Question{return {id:crypto.randomUUID(),label:"",type:"text",required:true,options:[],condition:null};}
export function newConfig():Config{return {name:"",category:"regular",description:"",questions:[newQuestion()],active:true};}
export function removeQuestion(config:Config,id:string):Config{return {...config,questions:config.questions.filter(q=>q.id!==id).map(q=>q.condition?.questionId===id?{...q,condition:null}:q)};}
