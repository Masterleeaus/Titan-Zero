// Adapted from Field Service Workforce intelligence-runtime/context-budget.ts,
// e74cfa4523de1fc33fa7c7b867cc90accecc2923, blob 01c746c72c5781b8aa943a789c36893e147d482f.
// Reserve output room before admitting input; use the host's conservative token
// accounting, not the donor's prompt.length / 4 estimate or implicit ratio.
export type ContextBudgetPlan = Readonly<{
  inputTokens: number; reservedOutputTokens: number; contextWindow: number;
  acceptedInputTokens: number; compactionRequired: boolean;
}>;
export function planContextBudget(inputTokens:number,reservedOutputTokens:number,contextWindow:number):ContextBudgetPlan {
  if(!Number.isSafeInteger(contextWindow)||contextWindow<=0||
    !Number.isSafeInteger(inputTokens)||inputTokens<0||
    !Number.isSafeInteger(reservedOutputTokens)||reservedOutputTokens<=0||
    reservedOutputTokens>=contextWindow)throw Error('Invalid context budget');
  const acceptedInputTokens=contextWindow-reservedOutputTokens;
  return Object.freeze({inputTokens,reservedOutputTokens,contextWindow,acceptedInputTokens,
    compactionRequired:inputTokens>acceptedInputTokens});
}
// Explicit operator configuration only; undefined keeps legacy caps unchanged.
// Null denotes invalid configuration, not an unlimited window.
export function readContextWindow(raw:string|undefined):number|undefined|null {
  if(raw===undefined||raw.trim()==='')return undefined;
  const value=raw.trim();
  if(!/^[1-9][0-9]*$/.test(value))return null;
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>=2?n:null;
}
