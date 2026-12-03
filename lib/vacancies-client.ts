'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import type {ApplicationInput,PublicVacancy,VacancyWorkspace} from '@/lib/cms/vacancies';

export type VacancyReceipt={reference:string;receivedAt:string;mailStatus:'queued'};
export type VacancyPublicPolicy={replyDays:number|null;retentionDays:number|null;poolDays:number|null};
export class VacancyRequestError extends Error {
 constructor(message:string,public status:number,public code?:string){super(message);this.name='VacancyRequestError';}
}
async function readResponse<T>(response:Response):Promise<T>{
 const value=await response.json().catch(()=>null);
 if(!response.ok)throw new VacancyRequestError(value?.message||'Ophalen of bewaren is niet gelukt. Probeer het opnieuw.',response.status,value?.code);
 return value as T;
}
export function usePublicVacancies(initialVacancies?:PublicVacancy[]){
 const [vacancies,setVacancies]=useState<PublicVacancy[]>(initialVacancies||[]),[privacy,setPrivacy]=useState<VacancyPublicPolicy|null>(null),[ready,setReady]=useState(!!initialVacancies),[error,setError]=useState(''),[conflict,setConflict]=useState(false);
 const clearError=useCallback(()=>{setError('');setConflict(false);},[]);
 const reload=useCallback(async(signal?:AbortSignal)=>{try{const result=await readResponse<{vacancies:PublicVacancy[];privacy:VacancyPublicPolicy}>(await fetch('/api/vacancies',{cache:'no-store',signal}));setVacancies(result.vacancies);setPrivacy(result.privacy);return result;}catch(reason){if(!signal?.aborted)setError(reason instanceof Error?reason.message:'Vacatures konden niet worden opgehaald.');}finally{if(!signal?.aborted)setReady(true);}},[]);
 useEffect(()=>{const controller=new AbortController();void reload(controller.signal);const focus=()=>void reload(controller.signal);window.addEventListener('focus',focus);return()=>{controller.abort();window.removeEventListener('focus',focus);};},[reload]);
 const submit=useCallback(async(input:ApplicationInput):Promise<VacancyReceipt|null>=>{try{setError('');return await readResponse<VacancyReceipt>(await fetch('/api/vacancies/applications',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}));}catch(reason){setError(reason instanceof Error?reason.message:'Je reactie kon niet worden ontvangen. Probeer het opnieuw.');setConflict(reason instanceof VacancyRequestError&&reason.status===409);return null;}},[]);
 return {vacancies,privacy,ready,error,conflict,clearError,reload,submit};
}

export type VacancyQuery={page:number;pageSize:number;query:string;status:string;vacancyId:string;assigneeId:string;pool:boolean;applicationId:string};
const initialQuery:VacancyQuery={page:1,pageSize:25,query:'',status:'all',vacancyId:'all',assigneeId:'all',pool:false,applicationId:''};

/** Private DTOs are fetched separately from the public site and the CMS bootstrap. */
export function useVacancies(){
 const [workspace,setWorkspace]=useState<VacancyWorkspace|null>(null),[ready,setReady]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[conflict,setConflict]=useState(false);
 const [query,changeQuery]=useState<VacancyQuery>(initialQuery),queryRef=useRef<VacancyQuery>(initialQuery);
 const current=useRef<VacancyWorkspace|null>(null),inFlight=useRef(false),mounted=useRef(true),generation=useRef(0),lastOperation=useRef<{payload:string;id:string}|null>(null);
 const clearError=useCallback(()=>{setError('');setConflict(false);},[]);
 const adopt=useCallback((next:VacancyWorkspace)=>{current.current=next;setWorkspace(next);setReady(true);},[]);
 const reload=useCallback(async()=>{const token=++generation.current;try{const result=await readResponse<VacancyWorkspace>(await fetch('/api/cms/vacancies?'+new URLSearchParams(Object.entries(queryRef.current).filter(([,value])=>value!==''&&value!=='all'&&value!==false).map(([key,value])=>[key,String(value)])),{cache:'no-store'}));if(mounted.current&&token===generation.current)adopt(result);return result;}catch(reason){if(mounted.current&&token===generation.current){if(reason instanceof VacancyRequestError&&(reason.status===401||reason.status===403)){current.current=null;setWorkspace(null);}setReady(true);setError(reason instanceof Error?reason.message:'De werkvoorraad kon niet worden opgehaald.');}throw reason;}},[adopt]);
 const setQuery=useCallback((patch:Partial<VacancyQuery>)=>{const next={...queryRef.current,...patch};if(JSON.stringify(next)===JSON.stringify(queryRef.current))return;queryRef.current=next;changeQuery(next);void reload().catch(()=>{});},[reload]);
 useEffect(()=>{mounted.current=true;void reload().catch(()=>{});return()=>{mounted.current=false;generation.current++;};},[reload]);
 useEffect(()=>{
  const stream=new EventSource('/api/cms/vacancies/events');
  const refresh=()=>{if(!inFlight.current)void reload().catch(()=>{});};
  stream.onmessage=event=>{try{const value=JSON.parse(event.data);if(value.revision!==current.current?.revision)refresh();}catch{}};
  stream.onopen=refresh;stream.onerror=refresh;
  stream.addEventListener('access-changed',()=>{current.current=null;setWorkspace(null);setReady(true);setError('Je toegang is gewijzigd. De werkvoorraad wordt opnieuw gecontroleerd.');refresh();});
  window.addEventListener('focus',refresh);
  return()=>{stream.close();window.removeEventListener('focus',refresh);};
 },[reload]);
 const command=useCallback(async(command:string,id:string|undefined,expectedVersion:number,input:unknown={}):Promise<VacancyWorkspace|null>=>{
  if(inFlight.current)return null;inFlight.current=true;setBusy(true);setError('');setConflict(false);
  const payload=JSON.stringify({command,id,expectedVersion,input});
  if(lastOperation.current?.payload!==payload)lastOperation.current={payload,id:crypto.randomUUID()};
  const operationId=lastOperation.current.id;
  try{const response=await fetch('/api/cms/vacancies/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operationId,command,id,expectedVersion,input})});const result=await readResponse<VacancyWorkspace>(response);generation.current++;if(mounted.current)adopt(result);lastOperation.current=null;await reload().catch(()=>{});return result;}
  catch(reason){if(mounted.current){setError(reason instanceof Error?reason.message:'Bewaren is niet gelukt. Je invoer is behouden.');setConflict(reason instanceof VacancyRequestError&&reason.status===409);if(reason instanceof VacancyRequestError&&(reason.status===401||reason.status===403)){current.current=null;setWorkspace(null);}else if(reason instanceof VacancyRequestError&&reason.status===409)void reload().catch(()=>{});}return null;}
  finally{inFlight.current=false;if(mounted.current)setBusy(false);}
 },[adopt,reload]);
 return {workspace,ready,error,busy,conflict,clearError,reload,command,query,setQuery};
}
