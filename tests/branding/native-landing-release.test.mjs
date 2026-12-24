import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
test('five planned commercial segments, one funding authority, no unapproved checkout or price',()=>{
 const s=read('client/src/pages/PricingPage.tsx');
 for(const name of ['Free — Smart Tasks','Solo Operator','Small Team','Large Team','Multi-Location / Multi-Site'])assert.ok(s.includes(name),name);
 assert.match(s,/one company subscription/i);assert.match(s,/owner-approved monthly/i);assert.doesNotMatch(s,/\$\d|Buy now|Start.*Trial|\/checkout/i);
});
test('public connected capability pages distinguish funding and existing subscription management from any new offer',()=>{
 const pricing=read('client/src/pages/PricingPage.tsx'),plugin=read('client/src/pages/PluginPages.tsx');
 const assistant=plugin.slice(plugin.indexOf('const assistant:'),plugin.indexOf('const team:'));
 const team=plugin.slice(plugin.indexOf('const team:'),plugin.indexOf('const compatibility:'));
 const billing=plugin.slice(plugin.indexOf('const billing:'),plugin.indexOf('const faq:'));
 for(const copy of [pricing,assistant,billing]){assert.match(copy,/managed AI uses Titan Zero’s configured provider funding/);assert.match(copy,/BYOK uses the business’s own provider key and provider billing/);assert.doesNotMatch(copy,/\$\d|Buy now|Start.*Trial|\/checkout/i);}
 assert.match(pricing,/not purchase or trial offers/);assert.match(billing,/not a purchase or trial offer/);assert.match(billing,/Existing Titan Zero subscription access and cancellation/);assert.doesNotMatch(billing,/Paid plan checkout/);
 assert.match(assistant,/supported availability/);assert.match(team,/supported availability must be verified/);assert.match(team,/local status alone does not establish a provider action was stopped/);
});
test('the Academy presents all 23 tracks with qualification and availability boundaries',()=>{
 const s=read('client/src/pages/CleaningJourneyPages.tsx');
 assert.match(s,/15 core cleaning tracks/);assert.match(s,/8 adjacent service tracks/);assert.match(s,/cleaningServices\.slice\(0, 15\)/);assert.match(s,/cleaningServices\.slice\(15\)/);
 assert.match(s,/does not confer/i);assert.doesNotMatch(s,/Course knowledge available to Titan Zero AI/i);
 const serviceSource=read('client/src/pages/CleaningTools.tsx');
 const catalogue=serviceSource.slice(serviceSource.indexOf('export const cleaningServices:'),serviceSource.indexOf('];',serviceSource.indexOf('export const cleaningServices:')));
 const tracks=[...catalogue.matchAll(/slug: "([^"]+)"/g)].map(m=>m[1]);assert.equal(tracks.length,23);assert.equal(new Set(tracks).size,23);assert.ok(tracks.includes('construction-site-clean-up')&&tracks.includes('medical-equipment-external'));assert.ok(!tracks.some(t=>/handyman|property-maintenance/.test(t)));
});
test('policy home logo is keyboard reachable and no unverified legal entity or compliance representation remains',()=>{
 for(const p of ['CookiePolicy','PrivacyPolicy','TermsOfService']){
  const s=read('client/src/pages/policies/'+p+'.tsx');assert.match(s,/<Link href="\/" aria-label="Titan Zero home"/);assert.doesNotMatch(s,/div[^>]+onClick=\{\(\) => setLocation\("\/"\)/);assert.doesNotMatch(s,/Titan Zero Private Limited|We handle information in line with applicable Australian privacy requirements|Contact page on titanzero\.io/);
  assert.match(s,/href="\/contact"/);assert.match(s,/noIndex/);
 }
});

test('contact and blog do not revive voice-agent promises or nonfunctional newsletter signup via legacy translations',()=>{
 const contact=read('client/src/pages/Contact.tsx'),blog=read('client/src/pages/Blog.tsx');
 assert.doesNotMatch(contact,/landing\.contactPage\.subtitle|landing\.contactPage\.form\.privacyNotice|landing\.contactPage\.form\.successDescription|landing\.contactPage\.faq\.questions\.\$\{item\.key\}/);
 assert.match(contact,/cleaning business/i);assert.match(contact,/message was submitted/i);
 assert.doesNotMatch(blog,/landing\.blogPage\.subtitle|landing\.blogPage\.newsletter|button-subscribe|input-newsletter-email/);
 assert.match(blog,/cleaning business guides/i);
});

test('shared raw HTML is noindex by default and unknown SPA fallback never asserts canonical marketing URL',()=>{
 assert.match(read('client/index.html'),/name="robots" content="noindex, nofollow"/);
 assert.match(read('client/src/pages/LandingPage.tsx'),/window\.location\.pathname/);
 assert.match(read('client/src/pages/LandingPage.tsx'),/noIndex: true, noFollow: true/);
});
