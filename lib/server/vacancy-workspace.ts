import {randomUUID} from 'node:crypto';
import {sqlClient} from '../../db';
import type {VacancyWorkspace} from '../cms/vacancies';
import {actorPrincipal,verifyOrigin} from './permissions';
import {freshActor,workspaceActor,workspaceLocks,workspaceRate,type WorkspaceActor} from './sponsor-access';
import {CmsError} from './errors';
import {vacancyContext,vacancyHash,vacancyScopeHash,type VacancyContext} from './vacancy-access';
import {loadVacancyState,persistVacancyState,prepareVacancyDomain,projectVacancyWorkspace,type VacancyProjectionOptions} from './vacancy-store';

export type VacancyOperation={operationId:string;command:string;id?:string;expectedVersion:number;input:unknown};
export type VacancyAuthorize=(context:VacancyContext,state:VacancyWorkspace)=>void|Promise<void>;
export type VacancyRecipe=(tx:any,context:VacancyContext,state:VacancyWorkspace)=>Promise<void|{recordId?:string}>;
/** Lock order matches account/person/planning writes, followed by this domain. */
export async function vacancyLocks(tx:any){await workspaceLocks(tx);await tx`select pg_advisory_xact_lock(736590)`;}
async function applyVacancyOperation(tx:any,p:Awaited<ReturnType<typeof actorPrincipal>>,input:VacancyOperation,authorize:VacancyAuthorize,recipe:VacancyRecipe){
 const context=await vacancyContext(tx,p),state=prepareVacancyDomain(await loadVacancyState(tx),context),before=structuredClone(state);
 // Replays still require current object authority, including changed assignments.
 await authorize(context,state);const requestHash=vacancyHash(input),scopeHash=vacancyScopeHash(context);
 const [prior]=await tx`select request_hash,scope_hash from cms_vacancy_operations where actor_id=${p.id} and operation_id=${input.operationId}::uuid`;
 if(prior){if(prior.request_hash!==requestHash)throw new CmsError('operation-conflict','Deze aanvraagcode hoort bij andere invoer. Je formulier blijft open.',409);if(prior.scope_hash!==scopeHash)throw new CmsError('forbidden','Je bevoegdheid of scope is gewijzigd. Laad de actuele werkruimte opnieuw.',403);const includeApplicationId=state.applications.some(a=>a.id===input.id)?input.id:state.onboarding.find(o=>o.id===input.id)?.applicationId;return projectVacancyWorkspace(tx,context,state,{includeApplicationId});}
 let result:void|{recordId?:string};try{result=await recipe(tx,context,state);}catch(error){if(error instanceof CmsError)throw error;if(error instanceof Error&&error.constructor===Error)throw new CmsError('vacancy-validation',error.message,422);throw error;}
 await persistVacancyState(tx,before,state,p.id);const recordId=result?.recordId||input.id||null;
 await tx`insert into cms_vacancy_operations(actor_id,operation_id,request_hash,scope_hash,command,record_id,result) values (${p.id},${input.operationId}::uuid,${requestHash},${scopeHash},${input.command},${recordId},${tx.json({recordId} as any)})`;
 await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${randomUUID()},${p.id},${'vacancy-'+input.command},${recordId},${input.operationId},${tx.json({command:input.command,version:state.version+1} as any)})`;
 const includeApplicationId=state.applications.some(a=>a.id===recordId)?recordId:state.onboarding.find(o=>o.id===recordId)?.applicationId;return projectVacancyWorkspace(tx,context,await loadVacancyState(tx),{includeApplicationId:includeApplicationId||undefined});
}
export async function vacancyTransaction(request:Request,input:VacancyOperation,authorize:VacancyAuthorize,recipe:VacancyRecipe){
 verifyOrigin(request);const session=await workspaceActor(request.headers);await workspaceRate('vacancy-write:'+session.p.id,180,3600);
 return sqlClient().begin(async tx=>{await vacancyLocks(tx);const p=await freshActor(tx,session);return applyVacancyOperation(tx,p,input,authorize,recipe);});
}
/** Same production transaction boundary; tests may supply their isolated rollback transaction. */
export async function vacancyTransactionForActor(userId:string,input:VacancyOperation,authorize:VacancyAuthorize,recipe:VacancyRecipe,transaction?:any){
 const run=async(tx:any)=>{await vacancyLocks(tx);return applyVacancyOperation(tx,await actorPrincipal(userId,tx),input,authorize,recipe);};return transaction?run(transaction):sqlClient().begin(run);
}
export async function readVacancies(request:Request,options:VacancyProjectionOptions={}){
 const session=await workspaceActor(request.headers);return sqlClient().begin('isolation level repeatable read read only',async tx=>{const context=await vacancyContext(tx,await freshActor(tx,session));return projectVacancyWorkspace(tx,context,await loadVacancyState(tx),options);});
}
export async function readVacanciesForActor(userId:string,transaction?:any,options:VacancyProjectionOptions={}){const run=async(tx:any)=>{const context=await vacancyContext(tx,await actorPrincipal(userId,tx));return projectVacancyWorkspace(tx,context,await loadVacancyState(tx),options);};return transaction?run(transaction):sqlClient().begin('isolation level repeatable read read only',run);}

/** Internal authority fingerprint is never included in the wire event. */
export async function readVacancySignal(request:Request){
 const session=await workspaceActor(request.headers);
 return sqlClient().begin('isolation level repeatable read read only',async tx=>{const context=await vacancyContext(tx,await freshActor(tx,session)),projection=await projectVacancyWorkspace(tx,context,await loadVacancyState(tx));return {revision:projection.revision,scopeHash:vacancyScopeHash(context)};});
}
export async function vacancySignalForActor(userId:string,transaction?:any){const run=async(tx:any)=>{const context=await vacancyContext(tx,await actorPrincipal(userId,tx)),projection=await projectVacancyWorkspace(tx,context,await loadVacancyState(tx));return {revision:projection.revision,scopeHash:vacancyScopeHash(context)};};return transaction?run(transaction):sqlClient().begin('isolation level repeatable read read only',run);}
