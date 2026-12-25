import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const pages=[
  {path:"CustomersPage.tsx",staleTime:Infinity,key:["customer-directory","company","actor","detail","selected"]},
  {path:"BusinessQuotesPage.tsx",staleTime:0,key:["business-quotes","company","actor","detail","selected"]},
];
for(const fixture of pages){
  test(fixture.path+" selected detail offers an explicit scoped retry, disabled during busy/fetching",()=>{
    const source=readFileSync(new URL("../../client/src/pages/"+fixture.path,import.meta.url),"utf8");
    const retry=source.match(/\{selected\s*&&\s*detail\.isError\s*&&\s*<Button variant="outline" disabled=\{([^}]+)\} onClick=\{\(\)=>void detail\.refetch\(\)\}>Try again<\/Button>\}/);
    assert.ok(retry,"selected error retry must use existing detail query");
    const disabled=(busy,fetching,pending=null)=>runInNewContext(retry[1],{busy,pending,detail:{isFetching:fetching}});
    assert.equal(disabled(false,false),false);
    assert.equal(disabled(true,false),true);
    assert.equal(disabled(false,true),true);
    if(fixture.path==="BusinessQuotesPage.tsx")assert.equal(disabled(false,false,{}),true);
    assert.match(source,/queryKey:[^\n]*"detail"[^\n]*selected[^\n]*retry:\s*false/);
  });
  test(fixture.path+" unchanged selection cannot retry a failed detail, explicit retry recovers same key",async()=>{
    const client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
    let calls=0,unsubscribe=()=>{};
    const options={queryKey:fixture.key,queryFn:async()=>{
      if(++calls===1)throw Error("Synthetic temporary failure");
      return {id:"selected"};
    },retry:false,staleTime:fixture.staleTime};
    const observer=new QueryObserver(client,options);
    try{
      await new Promise(resolve=>{
        unsubscribe=observer.subscribe(result=>{if(result.isError&&!result.isFetching)resolve();});
      });
      assert.equal(calls,1);
      observer.setOptions({...options,queryKey:[...fixture.key]});
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(calls,1);
      assert.equal(observer.getCurrentResult().isError,true);
      const recovered=await observer.refetch();
      assert.equal(calls,2);assert.equal(recovered.isSuccess,true);
      assert.equal(recovered.data.id,"selected");
      assert.deepEqual(observer.getCurrentQuery().queryKey,fixture.key);
    }finally{unsubscribe();client.clear();}
  });
}
