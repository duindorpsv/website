'use client';
import {createContext,useCallback,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import type {CmsState,CmsMember,Permission} from '@/lib/cms/types';
import {captureDomainCommands} from '@/lib/cms/domain-commands';
import {createRefreshQueue} from '@/lib/cms/refresh-queue';
import type {WorkspaceQuery} from '@/lib/server/sponsor-store';
import type {DirectoryPortalProjection} from '@/lib/cms/directory-types';
import type {SponsorWeeklyActionNote} from '@/lib/cms/sponsor-weekly-note';
type Listing={listingIds:string[];total:number;page:number;pageSize:number;stats:{total:number;active:number;pending:number;without_account:number}};
type Data={abilities?:Record<string,boolean>;notificationReadIds?:string[];weeklyActionReminder?:SponsorWeeklyActionNote;state:CmsState;versions:Record<string,number>;userId:string;currentUser:CmsMember;context:string;revision:string;listing?:Listing;personal?:DirectoryPortalProjection;staffOptions:{id:string;name:string;active:boolean}[]};
type Context=Data&{beginEdit:(keys:string|string[])=>void;ready:boolean;saving:boolean;notice:string;storageError:string;roleId:string;setUserId:(id:string)=>void;setRoleId:(id:string)=>void;can:(p:Permission)=>boolean;notify:(s:string)=>void;update:(recipe:(state:CmsState)=>void,message?:string)=>Promise<boolean>;reload:()=>Promise<void>;query:WorkspaceQuery;setQuery:(patch:Partial<WorkspaceQuery>)=>void;contextSignal:()=>AbortSignal;request:<T=any>(url:string,body:unknown)=>Promise<T>};
const Context=createContext<Context|null>(null);
const defaults:WorkspaceQuery={mode:'directory',companyId:'',personId:'',search:'',feature:'all',source:'all',account:'all',page:1,pageSize:25};
export function SponsorWorkspaceProvider({children,mode='directory',companyId='',personId='',showNotice=true}:{children:ReactNode;mode?:WorkspaceQuery['mode'];companyId?:string;personId?:string;showNotice?:boolean}){
 const [query,changeQuery]=useState<WorkspaceQuery>({...defaults,mode,companyId,personId}),queryRef=useRef(query);queryRef.current=query;
 const [data,setData]=useState<Data|null>(null),current=useRef<Data|null>(null),[notice,notify]=useState(''),[storageError,setError]=useState(''),[saving,setSaving]=useState(false),busy=useRef(false),editVersions=useRef<Record<string,number>>({}),[generation,setGeneration]=useState(0),contextController=useRef(new AbortController());
 const scopeKey=JSON.stringify([mode,companyId,personId]),renderScope=useRef(scopeKey);renderScope.current=scopeKey;
 const endpoint=mode==='portal'?'/api/portal/workspace':'/api/cms/sponsor-workspace';
 const read=useRef<(signal:AbortSignal)=>Promise<void>>(async()=>{}),refreshQueue=useRef<ReturnType<typeof createRefreshQueue>|null>(null),latestRevision=useRef('');
 if(!refreshQueue.current)refreshQueue.current=createRefreshQueue(signal=>read.current(signal));
 const clear=useCallback(()=>{refreshQueue.current!.cancel();latestRevision.current='';editVersions.current={};contextController.current.abort();contextController.current=new AbortController();current.current=null;setData(null);setGeneration(n=>n+1);},[]);
 const scopeProps=useRef({mode,companyId,personId});
 useEffect(()=>{const old=scopeProps.current;if(old.mode!==mode||old.companyId!==companyId||old.personId!==personId){scopeProps.current={mode,companyId,personId};clear();const next={...defaults,mode,companyId,personId};queryRef.current=next;changeQuery(next);}},[mode,companyId,personId,clear]);
 const setQuery=useCallback((patch:Partial<WorkspaceQuery>)=>{
  const previous=queryRef.current,next={...previous,...patch};
  if(Object.keys(next).every(key=>next[key as keyof WorkspaceQuery]===previous[key as keyof WorkspaceQuery]))return;
  refreshQueue.current!.cancel();
  if(next.mode!==previous.mode||next.companyId!==previous.companyId||next.personId!==previous.personId)clear();
  queryRef.current=next;changeQuery(next);
 },[clear]);
 // Background events share the current GET. An explicit reload after a mutation
 // instead waits for one read started after that mutation, even if a GET is busy.
 const reload=useCallback(()=>refreshQueue.current!.refresh(true),[]);
 const refresh=useCallback(()=>refreshQueue.current!.refresh(),[]);
 read.current=async signal=>{
  latestRevision.current='';
  const selected=queryRef.current,selectedScope=scopeKey,params=new URLSearchParams(Object.entries(selected).map(([k,v])=>[k,String(v)]));
  const response=await fetch(endpoint+'?'+params,{cache:'no-store',signal}),next=await response.json();
  if(signal.aborted||selected!==queryRef.current||selectedScope!==renderScope.current)return;
  if(!response.ok){const message=next.message||'De werkplek kon niet worden geladen.';if(response.status===401||response.status===403){clear();setError(message);}throw new Error(message);}
  if(mode==='portal'&&!selected.companyId&&next.state.sponsorship?.sponsors.length){setQuery({companyId:next.state.sponsorship.sponsors[0].id});return;}
  if(current.current&&current.current.context!==next.context){editVersions.current={};contextController.current.abort();contextController.current=new AbortController();setGeneration(n=>n+1);}
  next.state.sponsorStaffOptions=next.staffOptions;
  current.current=next;setData(next);setError('');
  // An event may arrive after the server took this snapshot. Read once more only
  // when its revision was not already included in the response.
  if(latestRevision.current&&latestRevision.current!==next.revision)void reload().catch(error=>setError(error.message));
 };
 useEffect(()=>{void refresh().catch(error=>setError(error.message));},[query,refresh]);
 useEffect(()=>{const focus=()=>void refresh().catch(error=>setError(error.message));window.addEventListener('focus',focus);return()=>window.removeEventListener('focus',focus);},[refresh]);
 useEffect(()=>{const stream=new EventSource('/api/sponsorship/events');stream.onmessage=event=>{try{const value=JSON.parse(event.data);if(current.current&&value.revision!==current.current.revision&&!busy.current){latestRevision.current=value.revision;void refresh().catch(error=>setError(error.message));}}catch{}};stream.addEventListener('access-changed',()=>{clear();setError('Je toegang is gewijzigd. Log opnieuw in.');stream.close();});return()=>stream.close();},[refresh,clear]);
 useEffect(()=>{if(contextController.current.signal.aborted)contextController.current=new AbortController();return()=>{refreshQueue.current!.cancel();contextController.current.abort();};},[]);
 const update=useCallback(async(recipe:(draft:CmsState)=>void,message?:string)=>{
  if(busy.current||!current.current)return false;busy.current=true;setSaving(true);setError('');const operationId=crypto.randomUUID(),start=current.current,signal=contextController.current.signal;
  try{
   const {commands}=captureDomainCommands(operationId,()=>recipe(structuredClone(start.state)));
   if(!commands.length)throw new Error('Deze wijziging bevat geen ondersteunde serverhandeling.');
   const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({operationId,mode:queryRef.current.mode,companyId:queryRef.current.companyId,versions:{...start.versions,...editVersions.current},commands})}),result=await response.json();
   if(!response.ok||result.ok===false)throw new Error(result.message||'Opslaan is mislukt.');if(signal.aborted)return false;
   await reload();if(signal.aborted)return false;
   // A reload may already contain a newer edit from another person. Anchor
   // this editor to exactly our committed versions, rather than that later read.
   for(const [key,version] of Object.entries(result.versions||{}))editVersions.current[key]=version as number;
   if(message)notify(message);return true;
  }catch(e){if(!signal.aborted){const message=e instanceof Error?e.message:'Opslaan is mislukt.';setError(message);notify(message);}return false;}finally{busy.current=false;setSaving(false);}
 },[endpoint,reload]);
 const beginEdit=useCallback((keys:string|string[])=>{for(const key of typeof keys==='string'?[keys]:keys)editVersions.current[key]=current.current?.versions[key]||0;},[]);
 const contextSignal=useCallback(()=>contextController.current.signal,[]);
 const request=useCallback(async<T,>(url:string,body:unknown):Promise<T>=>{const signal=contextController.current.signal;const response=await fetch(url,{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),result=await response.json();if(!response.ok)throw new Error(result.message||'De handeling is mislukt.');if(signal.aborted)throw new Error('Je toegang is gewijzigd.');return result;},[]);
 useEffect(()=>{if(notice){const timer=setTimeout(()=>notify(''),7000);return()=>clearTimeout(timer);}},[notice]);
 if(!data)return <div className="cms-panel" aria-live="polite">{storageError?<><p role="alert">{storageError}</p><a href={mode==='portal'?'/portaal/inloggen':'/beheer/login'}>Opnieuw inloggen</a></>:<p>Je werkplek wordt geladen…</p>}</div>;
 const can=(permission:Permission)=>data.abilities?.[permission]??data.state.roles.find(r=>r.id===data.currentUser.roleId)?.permissions.includes(permission)??false;
 return <Context.Provider value={{...data,ready:true,beginEdit,saving,notice,storageError,roleId:data.currentUser.roleId,setRoleId:()=>{},setUserId:()=>{},can,notify,update,reload,query,setQuery,contextSignal,request}}><div key={generation} aria-busy={saving}>{storageError&&<p className="sponsor-workspace-error" role="alert">{storageError}</p>}{children}</div>{showNotice&&notice&&<div className="sponsor-workspace-notice" role="status">{notice}</div>}</Context.Provider>;
}
export function useCMS(){const value=useContext(Context);if(!value)throw new Error('De persoonlijke werkplek ontbreekt.');return value;}
