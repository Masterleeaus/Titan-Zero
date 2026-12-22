'use strict';
// Diagnostic render/navigation only. The source ZIP and restricted UID are verified by the workflow.
const assert = process.getBuiltinModule('node:assert/strict');
const { spawn, execFileSync } = process.getBuiltinModule('node:child_process');
const { join } = process.getBuiltinModule('node:path');
const { setTimeout: delay } = process.getBuiltinModule('node:timers/promises');
const { chromium } = process.getBuiltinModule('node:module').createRequire(__filename)('playwright');
const wpRoot = process.env.WP_DIR;
const wpCli = process.env.WP_CLI;
assert.match(wpRoot ?? '', /^\/tmp\/477-wp-pilot\.[A-Za-z0-9]+\/wp$/);
assert.equal(wpCli, join(wpRoot, '..', 'wp-cli.phar'));
const base = 'http://127.0.0.1:8090';
const fixture = join(__dirname, 'oversell-state.php');
function seeded(mode) {
  return execFileSync('php', [wpCli, '--path=' + wpRoot, '--user=1', 'eval-file', fixture], {
    encoding: 'utf8', timeout: 30000, env: {...process.env, TZSEM_OS_MODE: mode, TZSEM_OS_FIXTURE_DAYS: '30'},
  });
}
async function main() {
  const setup = seeded('setup');
  const id = setup.match(/^TZSEM_OS_PAGE=(\d+)$/m)?.[1];
  const date = setup.match(/^TZSEM_OS_DATE=(\d{4}-\d{2}-\d{2})$/m)?.[1];
  const hasName = setup.match(/^TZSEM_OS_HAS_NAME=([01])$/m)?.[1];
  assert.ok(id && date && hasName,'Pinned public booking setup did not produce page/date/control metadata');
  const php = spawn('php', ['-S', '127.0.0.1:8090', '-t', wpRoot], {stdio:'ignore'});
  let browser;
  try {
    const url=base+'/?page_id='+id;
    let ready=false;
    for(let n=0;n<30;n++){
      try{const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1500)});await r.body?.cancel();if(r.ok){ready=true;break;}}catch{}
      await delay(250);
    }
    assert.ok(ready,'Disposable public WordPress page did not start');
    browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
    const context=await browser.newContext();
    let blocked=0, post=0;
    await context.route('**/*',route=>{
      const req=route.request();
      if(new URL(req.url()).origin!==base){blocked++;return route.abort();}
      if(req.method()==='POST' && req.isNavigationRequest())post++;
      return route.continue();
    });
    const page=await context.newPage();
    const scriptFailures=[];
    page.on('response', response=>{
      if(response.request().resourceType()==='script' && response.status()>=400)scriptFailures.push([new URL(response.url()).pathname,response.status()]);
    });
    const jsErrors=[];
    page.on('pageerror', error=>jsErrors.push(error.name));
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const form=page.locator('form.tz_sem_p_form');
    await form.waitFor({state:'visible',timeout:30000});
    const seq=await form.locator('input[name="tz_sem_pform_psequence"]').inputValue();
    const email = form.locator(`[name="email${seq}"]`);
    const controlNames = await form.locator('input,select').evaluateAll(nodes=>nodes.slice(0,30).map(node=>node.getAttribute('name')??''));
    console.log('PUBLIC_BROWSER_CONTROL_NAMES',JSON.stringify(controlNames));
    try { await email.waitFor({state:'attached',timeout:10000}); }
    catch(error){
      const scripts=await page.locator('script[src]').evaluateAll(nodes=>nodes.slice(0,40).map(node=>new URL(node.src).pathname));
      console.error('PUBLIC_BROWSER_SCRIPT_DIAGNOSTIC',JSON.stringify({scripts,scriptFailures,jsErrors,blocked}));
      throw error;
    }
    const service=form.locator('.tz_sem_field_service');
    await service.selectOption({label:'Oversell visit'});
    const calendar=form.locator('.ui-datepicker-inline');
    await calendar.waitFor({state:'visible',timeout:20000});
    const [y,m,d]=date.split('-').map(Number);
    const day=calendar.locator(`td[data-handler="selectDay"][data-month="${m-1}"][data-year="${y}"] a[data-date="${d}"]`);
    for(let n=0;n<3 && !(await day.count());n++)await calendar.locator('.ui-datepicker-next').click();
    assert.equal(await day.count(),1);
    const slot=form.locator(`.slotsCalendar .slots a[d="${date}"][h1="9"][m1="0"][h2="10"][m2="0"]`);
    for(let n=0;n<3;n++){
      try{await day.click({timeout:8000});break;}catch(e){if(await slot.isVisible())break;if(n===2)throw e;}
    }
    await slot.waitFor({state:'visible',timeout:20000});
    await slot.click();
    assert.ok((await form.locator(`[name="fieldname1${seq}"]`).inputValue()).includes(date+' 09:00/10:00 0 1'));
    await page.reload({waitUntil:'domcontentloaded'});
    await form.waitFor({state:'visible',timeout:20000});
    assert.equal(post,0,'Render-only diagnostic may not submit');
    assert.equal(blocked,0,'Browser attempted an off-origin request');
    console.log('INSTALLED_WP_PUBLIC_BROWSER_READY: exact ZIP public form, rendered controls, selected offered slot, page reload; no submission or CAPTCHA interaction.');
  } finally {
    await browser?.close();
    php.kill();
    seeded('restore');
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
