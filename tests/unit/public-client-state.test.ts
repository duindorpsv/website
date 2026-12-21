import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createCmsSeed} from '../../lib/cms/seed';
import {publicClientState,restorePublicClientState} from '../../lib/cms/public-client-state';
import {cmsArticlesForSite} from '../../lib/cms/public-adapters';
import {contentHref} from '../../lib/cms/content';
import {heroPageOptions} from '../../lib/cms/hero-pages';
import {isFeatured} from '../../lib/cms/featured';

test('public wire state sends each published body once and restores the existing article/page contract',()=>{
 const state=createCmsSeed(),article=state.articles.find(row=>row.live)!;
 article.live={...article.live!,seo:{title:'Published SEO',description:'Published description',noIndex:true},featured:true,featuredUntil:'2030-01-01T00:00:00Z'};
 article.title='PRIVATE WORKING TITLE';article.body={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'PRIVATE WORKING BODY'}]}]};
 state.articles.push({...structuredClone(article),id:'unpublished',live:undefined},{...structuredClone(article),id:'deleted',deletedAt:'2026-12-09'});
 const page=state.pages.find(row=>row.live)!;page.system=true;
 state.pages.push({...structuredClone(page),id:'unpublished-page',slug:'club/unpublished-test',live:undefined},{...structuredClone(page),id:'deleted-page',slug:'club/deleted-test',live:{...structuredClone(page.live!),slug:'club/deleted-test'},deletedAt:'2026-12-09'});
 const before=structuredClone(state),wire=publicClientState(state),bytes=JSON.stringify(wire),restored=restorePublicClientState(JSON.parse(bytes));
 assert.ok(!bytes.includes('PRIVATE WORKING'));assert.ok(!wire.articles.some(row=>row.id==='unpublished'||row.id==='deleted'));
 assert.ok(!('body' in wire.articles[0]),'body belongs to the single authoritative live object on the wire');
 const decoded=restored.articles.find(row=>row.id===article.id)!;
 assert.deepEqual(decoded.live,article.live);assert.deepEqual(decoded.body,article.live.body);assert.equal(decoded.body,decoded.live!.body);
 assert.deepEqual(decoded.seo,article.live.seo);assert.equal(contentHref(decoded.live!),contentHref(article.live));
 assert.equal(isFeatured(decoded.live!,Date.parse('2026-12-09T12:00:00Z')),true);
 assert.deepEqual(cmsArticlesForSite(restored),cmsArticlesForSite(state));
 assert.deepEqual(cmsArticlesForSite(restored,'story'),cmsArticlesForSite(state,'story'));
 assert.ok(!wire.pages.some(row=>row.id==='unpublished-page'||row.id==='deleted-page'));
 assert.equal(restored.pages.find(row=>row.id===page.id)!.system,true);
 assert.deepEqual(heroPageOptions(restored.pages),heroPageOptions(state.pages));
 for(const page of restored.pages){assert.equal(page.slug,page.live!.slug);assert.deepEqual(page.body,page.live!.body);assert.deepEqual(page.seo,page.live!.seo);}
 assert.deepEqual(state,before,'public projection must not mutate editor history or cached server state');
 assert.ok(!('publicContentFormat' in restored));
 assert.equal(restorePublicClientState(state),state,'unpacked editor/preview state retains its original identity and draft history');
});

test('large public article bodies are serialized once without truncating their published text',()=>{
 const state=createCmsSeed(),source=state.articles.find(row=>row.live)!;
 const text='Gepubliceerde clubgeschiedenis met volledige inhoud. '.repeat(4000);
 const live={...source.live!,body:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]}};
 state.articles=Array.from({length:10},(_,index)=>({...source,...live,id:'public-'+index,live}));
 const original=JSON.stringify(state),wire=JSON.stringify(publicClientState(state)),decoded=restorePublicClientState(JSON.parse(wire));
 assert.ok(original.length-wire.length>2_000_000);
 assert.equal(JSON.stringify(decoded.articles[0].live!.body),JSON.stringify(live.body));
 assert.equal(decoded.articles.length,10);
});
