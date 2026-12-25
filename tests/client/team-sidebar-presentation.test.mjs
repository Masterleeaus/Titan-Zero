import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { register } from 'tsx/esm/api';
import ts from 'typescript';

register();
const source = path => readFileSync(new URL('../../client/src/' + path, import.meta.url), 'utf8');
const store = new Map();
globalThis.window = { localStorage: { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,String(v)), removeItem: k => store.delete(k) }, location: { pathname: '/app', search: '', href: '/app' } };
globalThis.localStorage = window.localStorage;
const { AuthStorage } = await import('../../client/src/lib/auth-storage.ts');
const { TeamAuth } = await import('../../client/src/lib/team-auth.ts');
const transport = await import('../../client/src/lib/auth-transport.ts');
const scopes = await import('../../client/src/lib/terminal-session-scope.ts');
const presentation = await import('../../client/src/lib/team-sidebar-presentation.ts');
const app = source('App.tsx');
const start = app.indexOf('async function validateGuardTeam(');
const end = app.indexOf('function RecoveryView(', start);
assert.ok(start >= 0 && end > start);
const guard = runInNewContext(stripTypeScriptTypes(app.slice(start,end)) + '\nvalidateGuardTeam', { AuthStorage, TeamAuth, ...transport, ...scopes });
let state, clears = 0, retries = 0;
const jsx = (type,props) => { assert.ok(type, 'component must be defined'); return { type, props }; };
const symbols = new Proxy({}, { get: (_obj,key) => String(key) });
function fakeRequire(id) {
  if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
  if (id === '@tanstack/react-query') return { useQuery: () => ({ ...state, refetch: () => { retries++; } }) };
  if (id === 'wouter') return { Link: 'Link', useLocation: () => [window.location.pathname, () => {}] };
  if (id === 'react-i18next') return { useTranslation: () => ({ t: (k,d) => typeof d === 'string' ? d : k }) };
  if (id.endsWith('/BrandingProvider')) return { useBranding: () => ({ branding: { app_name: 'Fixture App' }, showLogo: false, showFavicon: false }) };
  if (id.endsWith('/ui/sidebar')) return new Proxy({ useSidebar: () => ({ setOpenMobile() {}, isMobile: false }) }, { get: (obj,key) => obj[key] ?? String(key) });
  if (id.endsWith('/team-auth')) return { TeamAuth: { getToken: () => 'synthetic-team', clearAuth: () => { clears++; } } };
  if (id.endsWith('/team-sidebar-presentation')) return presentation;
  return symbols;
}
const sidebars = {};
for (const name of ['TeamMemberSidebar','AdminTeamMemberSidebar']) {
  const js = ts.transpileModule(source('components/' + name + '.tsx'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  runInNewContext(js, { require: fakeRequire, module: mod, exports: mod.exports, window });
  sidebars[name === 'TeamMemberSidebar' ? 'user' : 'admin'] = mod.exports[name];
}
function inspect(node, out = { links: [], words: [], nodes: [] }) {
  if (node == null || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) inspect(child,out); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.words.push(String(node)); return out; }
  assert.ok(node.type && node.props, 'non-element object rendered as a child');
  out.nodes.push(node);
  if (node.type === 'Link') out.links.push(node.props.href);
  inspect(node.props.children,out);
  return out;
}
function render(type, query) {
  state = query;
  window.location.pathname = type === 'admin' ? '/admin' : '/app';
  window.location.href = window.location.pathname;
  return inspect(sidebars[type]());
}
const member = { id:'fixture-member', status:'active', email:'fixture@example.invalid', firstName:'Fixture', lastName:'Member', role:{ name:'Staff' } };
const team = type => ({ id:'fixture-team', type, name:'Fixture Team' });
const body = (type, patch = {}) => ({ member, team:team(type), permissions:{}, ...patch });
async function guarded(type,data) {
  store.clear();
  assert.equal(TeamAuth.setToken('synthetic-team'),true);
  TeamAuth.setTeam(team(type));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(data));
  try { return await guard(new AbortController().signal,true); }
  finally { globalThis.fetch = originalFetch; }
}
function permitted(type) { return type === 'admin' ? ['/admin','/admin?tab=users'] : ['/app']; }
function baseline(type) { return type === 'admin' ? ['/admin'] : []; }
function grants(type,flag) { return type === 'admin' ? { user_management:{ users:{ canRead:flag } } } : { dashboard:{ home:{ canRead:flag } } }; }

test('guard-accepted optional and malformed metadata renders both actual sidebars', async () => {
  for (const type of ['user','admin']) {
    const variants = [
      body(type,{ permissions:undefined }),
      body(type,{ member:{ id:member.id,status:'active' } }),
      body(type,{ permissions:type === 'admin' ? {user_management:{users:null}} : {dashboard:{home:null}} }),
      body(type,{ member:{...member, firstName:{},lastName:{},email:{},role:{name:{}}},team:{...team(type),name:{}} }),
    ];
    for (const input of variants) {
      const data = await guarded(type,input);
      assert.equal(data.valid,true);
      const view = render(type,{data,isLoading:false});
      assert.ok(view.words.length > 0);
      assert.deepEqual(view.links,baseline(type));
    }
  }
  assert.equal(clears,0);
});
test('normal grants retain navigation; malformed flags never add access', async () => {
  for (const type of ['user','admin']) {
    const good = render(type,{data:await guarded(type,body(type,{permissions:grants(type,true)}))});
    assert.deepEqual(good.links,permitted(type));
    assert.ok(good.words.includes('Fixture Member'));
    const bad = render(type,{data:await guarded(type,body(type,{permissions:grants(type,'true')}))});
    assert.deepEqual(bad.links,baseline(type));
    assert.ok(bad.words.some(word => /permission/i.test(word)));
  }
});
test('loading and failures are visible, retryable and never auto-logout', () => {
  for (const type of ['user','admin']) {
    const loading = render(type,{isLoading:true});
    assert.ok(loading.words.length > 0);
    for (const query of [{error:new Error('synthetic')},{data:{member:null,team:null}}]) {
      const view = render(type,query);
      assert.ok(view.words.length > 0);
      const retry = view.nodes.find(node => node.props.children === 'Retry');
      assert.equal(typeof retry?.props.onClick,'function');
      const before = retries;
      retry.props.onClick();
      assert.equal(retries,before+1);
      assert.equal(window.location.href,window.location.pathname);
    }
  }
  assert.equal(clears,0);
});
test('normalization accepts known empty permission maps and only own exact true flags', () => {
  const inherited = Object.create({ canRead:true });
  const normalized = presentation.teamSidebarPresentation(body('user',{permissions:{dashboard:{home:inherited}}}));
  assert.equal(normalized.permissions.dashboard.home.canRead,false);
  assert.equal(presentation.teamSidebarPresentation(body('user')).permissionsIncomplete,false);
});
