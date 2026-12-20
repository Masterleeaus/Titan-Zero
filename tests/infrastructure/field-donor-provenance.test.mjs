import test from "node:test";
import assert from "node:assert/strict";
import {auditManifest,summarize,isManifestPath} from "../../scripts/audit-field-donor-provenance.mjs";
const a="a".repeat(40),b="b".repeat(40),c="c".repeat(40),repo="Masterleeaus/Titan-Zero-Field-Service-Workforce";
const src=new Map([["src/a.ts",a],["src/b.ts",b]]);
const dst=new Map([["vendor/field-a/a.ts",a],["vendor/field-a/b.ts",c],["vendor/field-b/a.ts",a]]);
function audit(files,meta={}){return auditManifest("packages/field-a/SOURCE-MANIFEST.json",{donor:repo,revision:c,files,...meta},src,dst,repo,c);}
test("verifies original and explicit derivative independently",()=>{
 const result=audit([{source:"src/a.ts",destination:"vendor/field-a/a.ts",sha:a},{source:"src/b.ts",target:"vendor/field-a/b.ts",sourceBlob:b,targetBlob:c}]);
 assert.deepEqual(result.rows.map(r=>[r.kind,r.sourceStatus,r.targetStatus]),[["original","verified","verified"],["derivative","verified","verified"]]);
});
test("reports unavailable references, missing ordinary targets and mismatches separately",()=>{
 const result=audit([{source:"src/a.ts",destination:"missing/ref.ts",blob:a,disposition:"canonical_source_in_earlier_PR_1197_not_copied_here"},{source:"src/a.ts",destination:"missing/file.ts",blob:a},{source:"src/b.ts",destination:"vendor/field-a/b.ts",blob:a}]);
 assert.deepEqual(result.rows.map(r=>[r.sourceStatus,r.targetStatus]),[["verified","reference_pending"],["verified","missing"],["hash_mismatch","hash_mismatch"]]);
});
test("rejects traversal, malformed/conflicting hash aliases and conflicting source pin",()=>{
 assert.equal(audit([{source:"../a",target:"vendor/field-a/a.ts",sha:a}]).rows[0].targetStatus,"invalid");
 assert.equal(audit([{source:"src/a.ts",target:"vendor/field-a/a.ts",sha:a,blob:b}]).rows[0].sourceStatus,"invalid");
 assert.equal(audit([],{pinnedCommit:b}).meta.manifestStatus,"invalid");
});
test("distinguishes duplicate destination claims from source aliases and counts conflicts",()=>{
 const result=audit([{source:"src/a.ts",target:"vendor/field-a/a.ts",sha:a},{source:"src/a.ts",target:"vendor/field-b/a.ts",sha:a},{source:"src/b.ts",target:"vendor/field-a/a.ts",sha:b}]);
 const s=summarize([result]);
 assert.equal(s.rows,3);assert.equal(s.duplicateDestinationGroups.length,1);assert.equal(s.duplicateDestinationGroups[0].conflictingHashes,true);assert.equal(s.sourceAliasGroups.length,1);
});
test("caller tracking is file existence only, no production mount inferred",()=>{
 const result=audit([],{nativeCaller:"vendor/field-a/a.ts",runtimeAdapter:"missing/a.ts"});
 assert.equal(result.meta.declaredCallerTracked,true);assert.equal(result.meta.declaredAdapterTracked,false);
 assert.equal(isManifestPath("packages/field-a/SOURCE-MANIFEST-P003.json"),true);
 assert.equal(isManifestPath("vendor/field-a/nested/PROVENANCE.json"),false);
});

test("discovers governed archive manifests without admitting arbitrary nested vendor trees",()=>{
 for(const path of ["vendor/field-service-workforce-originals/field-interaction-engine/SOURCE-MANIFEST.json","vendor/field-service-workforce-originals/field-workforce-domain/SOURCE-MANIFEST-P010.json","vendor/field-service-workforce-originals/field-workforce-source/SOURCE-MANIFEST-P007.json"])assert.equal(isManifestPath(path),true);
 for(const path of ["vendor/field-service-workforce-originals/unrelated/SOURCE-MANIFEST.json","vendor/field-service-workforce-originals/field-workforce-source/src/SOURCE-MANIFEST.json"])assert.equal(isManifestPath(path),false);
});
