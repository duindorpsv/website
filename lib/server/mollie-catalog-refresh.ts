import {randomUUID} from 'node:crypto';
import {sqlClient} from '../../db';
import {mollieCatalogFresh} from '../cms/mollie';
import {mollieSettingsSchema} from '../cms/mollie-schema';
import type {MollieSettings} from '../cms/mollie-types';
import {CmsError} from './errors';
import {fetchMollieCatalog,type MollieCredential} from './mollie-provider';
import {assertMollieConnection,readMollieConfiguration} from './mollie-settings';

const REFRESH_AFTER_MS=12*60*60*1000;
/** Renew verified metadata before its 24-hour execution limit; never activate a connection. */
export function mollieCatalogRefreshDue(settings:MollieSettings,now=Date.now()){
 const env=settings.environments[settings.mode],catalog=env.catalog;
 return env.paymentsEnabled&&catalog.source==='provider'&&!!catalog.bindingId&&(!mollieCatalogFresh(catalog,now)||now-Date.parse(catalog.fetchedAt)>=REFRESH_AFTER_MS);
}

/** One deadline aborts every request and body read, leaving the worker time for mail jobs. */
export function fetchMollieMaintenanceCatalog(credential:MollieCredential,fetcher:typeof fetch=fetch,deadline=AbortSignal.timeout(45000)){
 const bounded:typeof fetch=(input,init)=>{const signal=AbortSignal.any([deadline,...(init?.signal?[init.signal]:[])]);signal.throwIfAborted();return fetcher(input,{...init,signal});};
 return fetchMollieCatalog(credential,bounded);
}

/** Worker maintenance only. Read-only pages and public capability scanners never call Mollie. */
export async function refreshActiveMollieCatalog(runtime:{fetchCatalog?:typeof fetchMollieCatalog}={}){
 const initial=await readMollieConfiguration();
 if(!mollieCatalogRefreshDue(initial.settings))return false;
 const mode=initial.settings.mode,credential=await assertMollieConnection(initial.settings,mode);
 // Network requests do not retain a transaction or block a staff settings change.
 const catalog=await(runtime.fetchCatalog||fetchMollieMaintenanceCatalog)(credential);
 if(catalog.source!=='provider'||catalog.bindingId!==credential.binding.id||catalog.organizationId!==credential.binding.organizationId||!mollieCatalogFresh(catalog))throw new CmsError('mollie-refresh-invalid','De vernieuwde betaalgegevens konden niet veilig worden gecontroleerd.',502);
 return sqlClient().begin(async tx=>{
  await tx`select pg_advisory_xact_lock(736497)`;
  const current=await readMollieConfiguration(tx);
  if(current.version!==initial.version||current.settings.mode!==mode||!mollieCatalogRefreshDue(current.settings))return false;
  const active=await assertMollieConnection(current.settings,mode,tx);
  if(active.binding.id!==credential.binding.id||active.binding.organizationId!==credential.binding.organizationId)return false;
  const settings=structuredClone(current.settings),env=settings.environments[mode];
  // Provider inventories do not prove a new profile/balance association. Retain
  // only earlier evidence for this exact binding and still-present destinations.
  catalog.links=env.catalog.bindingId===catalog.bindingId?env.catalog.links.filter(link=>catalog.profiles.some(profile=>profile.id===link.profileId)&&catalog.balances.some(balance=>balance.id===link.balanceId)):[];
  env.catalog=catalog;
  env.streams=env.streams.map(stream=>!stream.profileId||catalog.profiles.some(profile=>profile.id===stream.profileId)?stream:{...stream,enabled:false,profileId:''});
  const validated=mollieSettingsSchema.parse(settings),version=current.version+1;
  const updated=await tx`update cms_records set draft=${tx.json(validated as any)},version=${version},live=null,updated_at=now() where id='site-mollie' and module='mollieSettings' and deleted_at is null and version=${current.version} returning id`;
  if(!updated.length)return false;
  await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${randomUUID()},null,'mollie-catalog-refreshed','site-mollie',${randomUUID()},${tx.json({mode,version})})`;
  return true;
 });
}
