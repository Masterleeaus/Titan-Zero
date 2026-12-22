import {text,pick,ids} from './validation.mjs';
export function captureInput(v){
 ids(v.id);const source=pick(v.source,['manual_note','manual_transcript']),originalText=text(v.originalText,6000,true),visitId=v.visitId??null;
 if(visitId!==null)ids(visitId);if(v.consentConfirmed!==true||Buffer.byteLength(originalText,'utf8')>24000)throw TypeError('Capture consent and bounded text required');
 return {id:v.id,source,originalText,visitId,consentConfirmed:true};
}
