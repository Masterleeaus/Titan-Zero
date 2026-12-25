import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../../client/src/contexts/dynamic-languages.tsx',import.meta.url),'utf8');
const a=source.indexOf('type DatabaseLanguage'),b=source.indexOf('interface DynamicLanguagesContextType',a);
assert.ok(a>=0&&b>a);
const validate=runInNewContext(stripTypeScriptTypes(source.slice(a,b))+'\nverifiedDatabaseLanguages');
const en={code:'en',name:'English',nativeName:'English',flag:'US',direction:'ltr',isEnabled:true,isDefault:false,translations:{}};
const fr={...en,code:'fr',name:'French',nativeName:'Français',flag:null,isDefault:true};
const normal=v=>JSON.parse(JSON.stringify(v));
test('malformed public language responses do not displace bundled fallback',()=>{
 for(const bad of [null,undefined,{}, {length:1},'invalid',42,[null],[[]],[{...en,code:undefined}],[{...en,code:'x'}],[{...en,flag:5}],[{...en,isEnabled:false}],[{...en,translations:[]}],[{...en,direction:'unknown'}],[{...en,name:null}]])assert.equal(validate(bad).length,0);
 assert.match(source,/return staticLanguages;/);
});
test('enabled database languages project only renderable rows, first duplicate wins',()=>{
 const projected=normal(validate([null,en,{...en,name:'Duplicate'},fr,{...fr,code:'bad',nativeName:''}]));
 assert.deepEqual(projected,[{code:en.code,name:en.name,nativeName:en.nativeName,flag:en.flag,direction:en.direction,isDefault:en.isDefault,translations:en.translations},{code:fr.code,name:fr.name,nativeName:fr.nativeName,flag:fr.flag,direction:fr.direction,isDefault:fr.isDefault,translations:fr.translations}]);
 assert.equal(validate([{...fr,translations:new Date()}]).length,0);
});
test('storage denial, failed bundle and failed language switch remain contained',()=>{
 assert.match(source,/try\s*\{\s*userSelectedLang = localStorage.getItem/);
 assert.match(source,/hasSetDefaultRef.current = true;\s*return;/);
 assert.match(source,/loadedBundlesRef.current.has\(platformDefault\)/);
 assert.match(source,/i18n.changeLanguage\(platformDefault\).catch/);
});
