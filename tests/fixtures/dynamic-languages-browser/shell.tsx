import {act} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {DynamicLanguagesProvider,useDynamicLanguages} from "@/contexts/dynamic-languages";
import {LanguageSelector} from "@/components/LanguageSelector";
import i18n from "@/i18n";
const delay=(n:number)=>new Promise<void>(resolve=>setTimeout(resolve,n));
function check(v:unknown,m:string):asserts v{if(!v)throw Error(m);}
async function wait(fn:()=>unknown,m:string){for(let i=0;i<100;i++){if(fn())return;await act(async()=>{await delay(30);});}throw Error(m);}
const french={code:"fr",name:"French",nativeName:"Français",flag:"FR",direction:"ltr",isEnabled:true,isDefault:true,translations:{fixture_label:"Fixture translation"}};
const english={code:"en",name:"English",nativeName:"English",flag:"US",direction:"ltr",isEnabled:true,isDefault:false,translations:{}};
const key=["/api/public/platform-languages"];
function Consumer(){const d=useDynamicLanguages();return <div id="language-shell" data-source={d.isUsingDatabase?"database":"bundled"} data-codes={d.languages.map(x=>x.code).join(",")}><LanguageSelector variant="compact"/><div id="child-alive">Fixture child</div></div>;}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 await i18n.changeLanguage("en");
 let payload:unknown={length:1};let reads=0;const client=new QueryClient({defaultOptions:{queries:{queryFn:async({queryKey})=>{check(queryKey[0]===key[0],"unexpected query");reads++;return payload;},retry:false}}});
 const root=createRoot(document.getElementById('dynamic-languages-test')!);
 await act(async()=>root.render(<QueryClientProvider client={client}><DynamicLanguagesProvider><Consumer/></DynamicLanguagesProvider></QueryClientProvider>));
 await wait(()=>reads>=1&&document.querySelector('#language-shell[data-source="bundled"]')&&document.getElementById('child-alive'),"malformed list did not preserve bundled fallback");
 check(document.querySelector('[data-testid="button-language-selector"]'),"actual language selector not mounted");
 payload=[null,{...french,code:undefined},{...english,flag:42}];await act(async()=>{await client.invalidateQueries({queryKey:key});});
 await wait(()=>reads>=2&&document.querySelector('#language-shell[data-source="bundled"]'),"malformed rows did not preserve fallback");
 const get=Storage.prototype.getItem;
 Storage.prototype.getItem=function(k){if(k==="i18nextLng")throw new Error("fixture blocked storage");return get.call(this,k);};
 try{
  payload=[null,french,{...english,flag:42},english,{...french,name:"Duplicate"}];await act(async()=>{await client.invalidateQueries({queryKey:key});});
  await wait(()=>document.querySelector('#language-shell[data-source="database"][data-codes="fr,en"]')&&document.getElementById('child-alive'),"valid rows did not recover or denied storage crashed");
  check(i18n.language==="en","storage refusal overrode unknown user choice");
 }finally{Storage.prototype.getItem=get;}
 await act(async()=>{client.setQueryData(key,{length:1});await delay(0);});
 await wait(()=>document.querySelector('#language-shell[data-source="bundled"]')&&document.getElementById('child-alive'),"malformed cache did not recover");
 await act(async()=>root.unmount());client.clear();
}
void run().then(()=>console.log('DYNAMIC_LANGUAGES_BROWSER_PASS'),e=>console.error('DYNAMIC_LANGUAGES_BROWSER_FAIL: '+String(e)));
