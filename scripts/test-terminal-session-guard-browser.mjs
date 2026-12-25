// Run from the repository root after npm ci: node scripts/test-terminal-session-guard-browser.mjs
// Set CHROMIUM_BIN for a non-default Chromium executable.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";

const app = await readFile("client/src/App.tsx", "utf8");
const begin = app.indexOf("function useTerminalSignIn("), end = app.indexOf("async function validateGuardTeam(", begin);
if (begin < 0 || end < 0) throw new Error("Current mounted terminal guard hook unavailable");
const hook = app.slice(begin, end);
const fixture = `import React, {act,useLayoutEffect,useEffect,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {AuthStorage} from "./client/src/lib/auth-storage";
import {AuthSessionEndedError,isAuthSessionEnded} from "./client/src/lib/auth-transport";
import {terminalScope,markTerminalScope,terminalScopeMatches} from "./client/src/lib/terminal-session-scope";
let cleared=0;
function signInAgain(team:boolean,_path:string){cleared++;if(team)AuthStorage.clearTeamAuth();else AuthStorage.clearAuth();}
${hook}
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message);}
function Harness({error,team,replace}:{error:unknown;team:boolean;replace?:()=>void}){
 const ended=useTerminalSignIn(error,team,team?"/team/login":"/login");
 useLayoutEffect(()=>{replace?.();},[replace]);
 return <div id="guard-result">{ended?"loading":"recovery"}</div>;
}
async function run(){
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.getElementById("terminal-scope-test")!;AuthStorage.clearAuth();AuthStorage.clearTeamAuth();
 try{
  AuthStorage.setToken("old-native");
  const stale=markTerminalScope(new AuthSessionEndedError(),terminalScope(AuthStorage));
  let root=createRoot(host);
  await act(async()=>root.render(<Harness error={stale} team={false} replace={()=>{AuthStorage.setToken("new-native");AuthStorage.setTeamToken("new-team");}}/>));
  check(cleared===0&&AuthStorage.getToken()==="new-native"&&AuthStorage.getTeamToken()==="new-team"&&host.textContent==="recovery","stale native cleared winner or spun");
  await act(async()=>root.unmount());
  const staleTeam=markTerminalScope(new AuthSessionEndedError(),terminalScope(AuthStorage));
  root=createRoot(host);
  await act(async()=>root.render(<Harness error={staleTeam} team={true} replace={()=>{AuthStorage.setTeamToken("replacement-team");}}/>));
  check(cleared===0&&AuthStorage.getTeamToken()==="replacement-team"&&host.textContent==="recovery","stale team cleared winner or spun");
  await act(async()=>root.unmount());
  const current=markTerminalScope(new AuthSessionEndedError(),terminalScope(AuthStorage));
  root=createRoot(host);await act(async()=>root.render(<Harness error={current} team={true}/>));
  check(Number(cleared)===1&&AuthStorage.getTeamToken()===null&&AuthStorage.getToken()==="new-native","current team terminal did not clear only own session");
  await act(async()=>root.unmount());
  root=createRoot(host);await act(async()=>root.render(<Harness error={new AuthSessionEndedError()} team={false}/>));
  check(Number(cleared)===1&&AuthStorage.getToken()==="new-native"&&host.textContent==="recovery","untagged cached terminal cleared current session");
  await act(async()=>root.unmount());
 }finally{AuthStorage.clearAuth();AuthStorage.clearTeamAuth();}
}
void run().then(()=>console.log("TERMINAL_SCOPE_BROWSER_PASS"),error=>console.error("TERMINAL_SCOPE_BROWSER_FAIL: "+String(error)));
`;
const dir = await mkdtemp(join(tmpdir(), "titan-terminal-session-guard-browser-"));
try {
  await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: "tsx"},
    platform: "browser",
    bundle: true,
    target: "chrome120",
    outfile: join(dir, "login.js"),
    define: { "process.env.NODE_ENV": '"development"' },
    logLevel: "error",
  });
  const page = join(dir, "index.html");
  await writeFile(page, '<!doctype html><meta charset="utf-8"><div id="terminal-scope-test"></div><script defer src="login.js"></script>');
  const flags = [
    "--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run",
    "--enable-logging=stderr", `--user-data-dir=${  join(dir, "profile")}`,
  ];
  if (process.env.CHROMIUM_NO_SANDBOX === "1") flags.push("--no-sandbox");
  const browser = spawn(process.env.CHROMIUM_BIN || "chromium", [...flags, pathToFileURL(page).href], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = once(browser, "close");
  let timer;
  try {
    await new Promise((resolve, reject) => {
      let output = "";
      timer = setTimeout(() => reject(new Error(`Chromium did not finish the terminal session guard fixture: ${  output}`)), 20000);
      browser.once("error", reject);
      browser.once("exit", (status) => reject(new Error(`Chromium exited ${  status  }: ${  output}`)));
      browser.stderr.setEncoding("utf8").on("data", (chunk) => {
        output = (output + chunk).slice(-8000);
        const verdict = /"(TERMINAL_SCOPE_BROWSER_(?:PASS|FAIL:[^"]+))", source:/.exec(output)?.[1];
        if (verdict === "TERMINAL_SCOPE_BROWSER_PASS") resolve();
        else if (verdict) reject(new Error(verdict));
      });
    });
  } finally {
    clearTimeout(timer);
    browser.kill();
    await closed.catch(() => {});
  }
  console.log("Terminal guard browser: stale native and team session effects refused.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
