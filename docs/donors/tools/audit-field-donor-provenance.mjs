function isManifestPath(path){return /^(?:packages\/field-[^/]+|vendor\/field-[^/]+|vendor\/field-service-workforce-originals\/field-[^/]+|server\/workforce\/settings\/hierarchy-source)\/(?:SOURCE[-_]MANIFEST[^/]*|PROVENANCE[^/]*)\.json$/i.test(path);}

function safePath(p){return typeof p==="string"&&p.length>0&&!p.startsWith("/")&&!p.includes("\\")&&!p.includes("\0")&&p.split("/").every(x=>x&&x!=="."&&x!=="..");}

function shaValue(s){return typeof s==="string"&&/^[a-f0-9]{40}$/.test(s);}

function oneField(o,keys){const values=keys.filter(k=>o[k]!==undefined).map(k=>o[k]);return values.length&&values.every(v=>v===values[0])?values[0]:null;}

function auditManifest(path,manifest,sourceTree,targetTree,donorRepo,donorPin){
 const repo=oneField(manifest,["repository","donor","sourceRepository","source"]);const pin=oneField(manifest,["revision","commit","sourceCommit","pinnedCommit","pin"]);
 const meta={path,sourceRepository:repo,sourceCommit:pin,manifestStatus:repo===donorRepo&&pin===donorPin&&Array.isArray(manifest.files)?"valid":"invalid",declaredCaller:manifest.runtimeCaller??manifest.nativeCaller??null,declaredAdapter:manifest.runtimeAdapter??null,declaredRegression:manifest.nativeRegression??null};
 for(const name of ["declaredCaller","declaredAdapter","declaredRegression"]){meta[name+"Tracked"]=safePath(meta[name])?targetTree.has(meta[name]):null;}
 if(meta.manifestStatus!=="valid")return {meta,rows:[]};
 const rows=manifest.files.map((item,index)=>{
 const r=item&&typeof item==="object"&&!Array.isArray(item)?item:{};
 const source=r.source??null,destination=oneField(r,["destination","target"]),sourceSha=oneField(r,["sha","blob","blobSha","sourceBlob","gitBlobSha"]),expectedTargetSha=r.targetBlob===undefined?sourceSha:r.targetBlob;
 const valid=safePath(source)&&safePath(destination)&&shaValue(sourceSha)&&shaValue(expectedTargetSha);
 const reference=typeof r.disposition==="string"&&/^canonical_source_.*not_copied/.test(r.disposition);
 const src=valid?sourceTree.get(source):undefined,dst=valid?targetTree.get(destination):undefined;
 return {index,source,destination,sourceSha,expectedTargetSha,actualSourceSha:src??null,actualTargetSha:dst??null,kind:reference?"reference":sourceSha!==expectedTargetSha?"derivative":"original",sourceStatus:!valid?"invalid":!src?"missing":src!==sourceSha?"hash_mismatch":"verified",targetStatus:!valid?"invalid":!dst?reference?"reference_pending":"missing":dst!==expectedTargetSha?"hash_mismatch":"verified"};
 });
 return {meta,rows};
}

function summarize(audits){
 const out={manifests:audits.length,invalidManifests:0,rows:0,source:{},target:{},kinds:{},duplicateDestinationGroups:[],sourceAliasGroups:[]};const byDest=new Map(),bySource=new Map();
 for(const a of audits){if(a.meta.manifestStatus!=="valid")out.invalidManifests++;for(const r of a.rows){out.rows++;for(const [k,v] of [["source",r.sourceStatus],["target",r.targetStatus],["kinds",r.kind]])out[k][v]=(out[k][v]??0)+1;if(r.sourceStatus==="invalid")continue;const entry={manifest:a.meta.path,index:r.index,source:r.source,destination:r.destination,expectedTargetSha:r.expectedTargetSha};if(!byDest.has(r.destination))byDest.set(r.destination,[]);byDest.get(r.destination).push(entry);if(!bySource.has(r.source))bySource.set(r.source,[]);bySource.get(r.source).push(entry);}}
 for(const [path,rows] of byDest){if(rows.length>1)out.duplicateDestinationGroups.push({path,conflictingHashes:new Set(rows.map(r=>r.expectedTargetSha)).size>1,rows});}
 for(const [path,rows] of bySource){if(new Set(rows.map(r=>r.destination)).size>1)out.sourceAliasGroups.push({path,rows});}
 return out;
}

import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";

const DONOR_REPO = "Masterleeaus/Titan-Zero-Field-Service-Workforce";
function git(cwd,args){
  return execFileSync("git",["-C",cwd,...args],{encoding:"utf8",maxBuffer:64*1024*1024,stdio:["ignore","pipe","pipe"]});
}
function treeAt(cwd,commit){
  if(!shaValue(commit)||git(cwd,["rev-parse","--verify",commit+"^{commit}"]).trim()!==commit)throw Error("Expected a full commit hash");
  const out=new Map();
  for(const record of git(cwd,["ls-tree","-r","-z","--full-tree",commit]).split("\0")){
    if(!record)continue;
    const tab=record.indexOf("\t"),[mode,type,sha]=record.slice(0,tab).split(" "),path=record.slice(tab+1);
    if(tab<0||!shaValue(sha)||!safePath(path))throw Error("Malformed Git tree record");
    if(type==="blob"&&(mode==="100644"||mode==="100755"))out.set(path,sha);
  }
  return out;
}
export {auditManifest,summarize,isManifestPath};
export function auditCommits(targetRepo,targetCommit,donorRepo,donorCommit){
  const targetTree=treeAt(targetRepo,targetCommit),sourceTree=treeAt(donorRepo,donorCommit),audits=[];
  for(const path of [...targetTree.keys()].filter(isManifestPath).sort()){
    let m;
    try{m=JSON.parse(git(targetRepo,["cat-file","blob",targetTree.get(path)]));}
    catch{m={};}
    audits.push(auditManifest(path,m&&typeof m==="object"?m:{},sourceTree,targetTree,DONOR_REPO,donorCommit));
  }
  return {schemaVersion:1,targetCommit,donorCommit,summary:summarize(audits),audits};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [targetCommit,donorRepo,donorCommit]=process.argv.slice(2);
    if(!targetCommit||!donorRepo||!donorCommit||process.argv.length!==5)throw Error("Usage: node docs/donors/tools/audit-field-donor-provenance.mjs <target-commit> <local-donor-repo> <donor-commit>");
    const result=auditCommits(".",targetCommit,donorRepo,donorCommit);
    console.log(JSON.stringify(result,null,2));
    const s=result.summary;
    if(!s.manifests||s.invalidManifests||Object.keys(s.source).some(k=>k!=="verified")||Object.keys(s.target).some(k=>k!=="verified")||s.duplicateDestinationGroups.some(g=>g.conflictingHashes))process.exitCode=1;
  }catch(error){console.error(error instanceof Error?error.message:"Audit failed");process.exitCode=1;}
}
