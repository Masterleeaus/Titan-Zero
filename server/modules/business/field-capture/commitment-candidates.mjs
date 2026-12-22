// Donor promise-capture.ts: firm-language excerpts, deliberately NOT confidence or action authority.
import {text} from './validation.mjs';
const firm=/\b(?:I promised|I will|we will|I said I would|we promised)\b/i;
const uncertain=/\b(?:maybe|might|could|perhaps|probably|not|never|if|unless|wouldn't|won't|cannot|can't)\b/i;
export function commitmentCandidates(original){
 text(original,6000,true);const out=[];
 for(const raw of original.split(/(?<=[.!?])\s+|\r?\n/)){const excerpt=raw.trim();if(excerpt.length>=10&&excerpt.length<=500&&firm.test(excerpt)&&!uncertain.test(excerpt)&&!out.some(x=>x.excerpt===excerpt)){out.push({excerpt,reviewRequired:true,automaticActionAuthorized:false});if(out.length===5)break;}}
 return out;
}
