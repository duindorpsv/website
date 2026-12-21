import {createHash} from 'node:crypto';
import {sqlClient} from '../../db';
import {getPublicVacancy,submitVacancyApplication,type VacancyReceipt} from '../cms/vacancies';
import {verifyOrigin} from './permissions';
import {trustedAddress,workspaceRate} from './sponsor-access';
import {CmsError} from './errors';
import {vacancyHash,canAssignVacancyApplication} from './vacancy-access';
import {publicVacancyApplicationInput} from './vacancy-command-input';
import {bumpVacancyRevision,loadVacancyState,nextVacancyReference} from './vacancy-store';
import {vacancyLocks} from './vacancy-workspace';
import {queueVacancyReceipt} from './vacancy-mail';

export async function submitPublicVacancyApplication(request:Request,value:unknown,transaction?:any):Promise<VacancyReceipt>{
 verifyOrigin(request);const input=publicVacancyApplicationInput.parse(value);
 const normalized={...input,vacancyId:input.kind==='interest'?'':input.vacancyId||'',phone:input.phone||'',motivation:input.motivation||'',availability:input.availability||'',website:input.website||''};
 const requestHash=vacancyHash(normalized),emailHash=createHash('sha256').update(input.email).digest('hex');
 const rate=async(tx?:any)=>{await workspaceRate('vacancy-public-ip:'+vacancyHash(trustedAddress(request)||'unknown'),30,3600,tx);await workspaceRate('vacancy-public-email:'+emailHash,5,3600,tx);};
 if(!transaction)await rate();
 const run=async(tx:any)=>{
  if(transaction)await rate(tx);await vacancyLocks(tx);
  const [existing]=await tx`select reference,data,request_hash from cms_vacancy_applications where operation_id=${input.operationId}::uuid`;
  if(existing){if(existing.request_hash!==requestHash)throw new CmsError('operation-conflict','Dit formulier is al verwerkt met andere invoer. Open een nieuw formulier.',409);return {reference:existing.reference,receivedAt:existing.data.createdAt,mailStatus:'queued' as const};}
  const state=await loadVacancyState(tx);
  if(input.poolConsent&&!state.settings.poolDays)throw new CmsError('pool-unconfigured','De club heeft nog geen termijn voor later contact ingesteld. Verstuur je reactie zonder deze aanvullende keuze.',422);
  if(input.kind!=='interest'){
   const vacancy=getPublicVacancy(state,input.vacancyId||'');if(!vacancy)throw new CmsError('vacancy-unavailable','Deze vacature is niet meer beschikbaar.',410);
   if(!vacancy.canApply)throw new CmsError('vacancy-closed',vacancy.closedReason,409);
   if(input.vacancyVersion!==undefined&&input.vacancyVersion!==vacancy.version)throw new CmsError('vacancy-conflict','De vacature is gewijzigd. Bekijk de actuele tekst voordat je reageert; je invoer blijft behouden.',409,{version:vacancy.version});
  }
  let application;try{application=submitVacancyApplication(state,input);}catch(error){if(error instanceof Error)throw new CmsError('vacancy-validation',error.message,422);throw error;}
  application.reference=await nextVacancyReference(tx,'REA');application.sourceVacancySnapshot=structuredClone(application.vacancySnapshot);
  const sourceVacancy=state.vacancies.find(v=>v.id===application.vacancyId),candidates=[sourceVacancy?.ownerId,sourceVacancy?.backupId,state.settings.defaultOwnerId].filter((v):v is string=>!!v);application.assigneeId='';for(const candidate of new Set(candidates))if(await canAssignVacancyApplication(tx,state,application,candidate)){application.assigneeId=candidate;break;}
  await tx`insert into cms_vacancy_applications(id,reference,vacancy_id,data,version,operation_id,request_hash) values (${application.id},${application.reference},${application.vacancyId||null},${tx.json(application as any)},1,${input.operationId}::uuid,${requestHash})`;
  for(const event of state.events.filter(e=>e.applicationId===application.id))await tx`insert into cms_vacancy_application_events(id,application_id,data) values (${event.id}::uuid,${application.id},${tx.json(event as any)})`;
  // Queueing never calls the provider; a later transport failure cannot undo receipt.
  await queueVacancyReceipt(tx,application,state.settings);await bumpVacancyRevision(tx);
  return {reference:application.reference,receivedAt:application.createdAt,mailStatus:'queued' as const};
 };
 return transaction?run(transaction):sqlClient().begin(run);
}
