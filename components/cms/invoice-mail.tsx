'use client';

import {useEffect,useRef,useState} from 'react';
import {Dialog} from 'radix-ui';
import {CheckCircle2,FileText,Mail,RefreshCw,X} from 'lucide-react';
import {money} from '@/lib/cms/sponsorship';
import {useDialogFocusReturn} from './dialog-focus';
import {MailDeliveryStatus,MolliePaymentStatus,type MollieStatusData} from './provider-delivery-status';
import type {ResendDeliveryStatus} from '@/lib/cms/resend-status';
import './invoice-payment.css';
import './invoice-mail.css';

type Delivery={webhook?:ResendDeliveryStatus;id:string;status:'queued'|'accepted'|'failed'|'cancelled';recipient:string;createdAt:string;acceptedAt:string|null;error:string|null};
type MailDetails={invoice:{number:string;status:'open'|'paid'|'cancelled';totalCents:number;recipient:string};payment:{enabled:boolean;mode:'test'|'live';reason:string;attempt:MollieStatusData|null};deliveries:Delivery[]};
type Intent={operationId:string;action:'send'|'retry';deliveryId?:string};
const statusLabels:Record<Delivery['status'],string>={queued:'In de verzendwachtrij',accepted:'Door de mailprovider geaccepteerd',failed:'Verzending mislukt',cancelled:'Verzending geannuleerd'};
const dateLabel=(value:string)=>new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));

export function InvoiceMail({sourceKind,sourceId,invoiceNumber,totalCents,previouslySent=false,onClose,onUpdated}:{sourceKind:'sponsors'|'donors';sourceId:string;invoiceNumber:string;totalCents:number;previouslySent?:boolean;onClose:()=>void;onUpdated:()=>Promise<void>}){
 const focusReturn=useDialogFocusReturn();
 const [details,setDetails]=useState<MailDetails|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[refreshing,setRefreshing]=useState(false),[pending,setPending]=useState<Intent|null>(null);
 const controller=useRef<AbortController|null>(null),locked=useRef(false),pendingIntent=useRef<Intent|null>(null),loadVersion=useRef(0),updated=useRef(onUpdated);
 updated.current=onUpdated;
 const params=new URLSearchParams({sourceKind,sourceId}).toString();
 async function load(signal?:AbortSignal){
  const version=++loadVersion.current;
  const response=await fetch('/api/sponsorship/invoice-mail?'+params,{cache:'no-store',signal}),body=await response.json();
  if(!response.ok)throw Error(body.message||'De factuurmail kon niet worden geladen.');
  if(!signal?.aborted&&version===loadVersion.current){
   setDetails(body);
   if(!body.deliveries.some((delivery:Delivery)=>delivery.status==='queued'))setNotice(previous=>previous==='De factuurmail staat in de verzendwachtrij.'?'':previous);
  }
 }
 useEffect(()=>{
  const current=new AbortController();controller.current=current;pendingIntent.current=null;setPending(null);setDetails(null);setError('');setNotice('');setBusy(false);
  const refresh=()=>{if(locked.current)return;void load(current.signal).catch(reason=>{if(!current.signal.aborted)setError(reason instanceof Error?reason.message:'Laden mislukt.');});};
  refresh();window.addEventListener('focus',refresh);const interval=window.setInterval(refresh,5000);
  return()=>{current.abort();window.removeEventListener('focus',refresh);window.clearInterval(interval);};
 },[sourceKind,sourceId]);
 const queued=!!details?.deliveries.some(delivery=>delivery.status==='queued');
 useEffect(()=>{
  if(!queued)return;
  const interval=window.setInterval(()=>void load(controller.current?.signal).catch(()=>{}),2000);
  return()=>window.clearInterval(interval);
 },[queued,sourceKind,sourceId]);
 const canSend=!!details&&details.invoice.status==='open'&&!!details.invoice.recipient&&details.payment.enabled&&details.payment.mode==='live';
 async function act(action:'send'|'retry',deliveryId?:string){
  if(locked.current||!canSend||queued)return;
  const existing=pendingIntent.current;
  if(existing&&(existing.action!==action||existing.deliveryId!==deliveryId))return;
  const intent=existing||{operationId:crypto.randomUUID(),action,...(deliveryId?{deliveryId}:{})};
  pendingIntent.current=intent;setPending(intent);locked.current=true;setBusy(true);setError('');setNotice('');
  const signal=controller.current?.signal;
  let acknowledged=false;
  try{
   const response=await fetch('/api/sponsorship/invoice-mail',{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({sourceKind,sourceId,...intent})}),body=await response.json();
   if(!response.ok){
    // A rejected command can be corrected; an uncertain response keeps its identity.
    if(response.status>=400&&response.status<500&&![408,429].includes(response.status)){pendingIntent.current=null;setPending(null);}
    throw Error(body.message||'De factuurmail kon niet worden aangevraagd.');
   }
   if(signal?.aborted)return;
   acknowledged=true;
   pendingIntent.current=null;setPending(null);++loadVersion.current;
   const delivery=body.delivery as Delivery;
   setDetails(previous=>previous?{...previous,deliveries:[delivery,...previous.deliveries.filter(row=>row.id!==delivery.id)]}:previous);
   setNotice(delivery.status==='accepted'?'De mailprovider heeft de factuurmail geaccepteerd.':delivery.status==='queued'?'De factuurmail staat in de verzendwachtrij.':statusLabels[delivery.status]);
   await load(signal);
   await updated.current();
  }catch(reason){
   if(!signal?.aborted){setError(acknowledged?'De verzendaanvraag is bevestigd, maar de actuele status kon niet worden geladen. Gebruik ‘Status verversen’.':reason instanceof TypeError?'De verbinding is onderbroken. Herstel dezelfde aanvraag om een dubbele verzending te voorkomen.':reason instanceof Error?reason.message:'De factuurmail kon niet worden aangevraagd.');await load(signal).catch(()=>{});}
  }finally{locked.current=false;if(!signal?.aborted)setBusy(false);}
 }
 async function refresh(){
  if(refreshing)return;setRefreshing(true);setError('');const signal=controller.current?.signal;
  try{await load(signal);}catch(reason){if(!signal?.aborted)setError(reason instanceof Error?reason.message:'Laden mislukt.');}finally{if(!signal?.aborted)setRefreshing(false);}
 }
 function close(){if(!locked.current)onClose();}
 const hasHistory=previouslySent||!!details?.deliveries.length;
 return <Dialog.Root open onOpenChange={open=>!open&&close()}><Dialog.Portal><Dialog.Overlay className="mip-overlay"/><Dialog.Content {...focusReturn} className="mip-dialog iml-dialog" aria-busy={busy}><header><div><Dialog.Title>Factuur versturen</Dialog.Title><Dialog.Description>Verstuur de factuur als PDF, met een directe Mollie-betaallink.</Dialog.Description></div><Dialog.Close aria-label="Sluiten" disabled={busy}><X size={19}/></Dialog.Close></header><div className="mip-body">
  <div className="mip-invoice"><FileText size={24}/><div><strong>{details?.invoice.number||invoiceNumber}</strong><span>{money(details?.invoice.totalCents??totalCents)} inclusief btw</span></div></div>
  {!details&&!error&&<p role="status">Factuurmail laden…</p>}
  {details&&<><div className="iml-recipient"><span>Aan</span><strong>{details.invoice.recipient||'Geen factuuradres vastgelegd'}</strong></div><p className="mip-note">De ontvanger krijgt de factuur als PDF en kan direct via Mollie betalen. Inloggen is niet nodig. Bij opnieuw versturen blijven de factuur en het factuurnummer gelijk.</p>
   {details.invoice.status!=='open'&&<p className="mip-note">Deze factuur is {details.invoice.status==='paid'?'betaald':'geannuleerd'}. Een betaalverzoek versturen is niet meer mogelijk.</p>}
   {details.invoice.status==='open'&&(!details.payment.enabled||details.payment.mode!=='live')&&<div className="mip-note"><p>Stel Mollie in voor livebetalingen om een factuurmail met een betaallink te versturen.{details.payment.mode==='test'?' Er staat nu een testomgeving ingesteld.':''}</p><a href="/beheer?koppeling=mollie#instellingen" className="cms-button">Mollie instellen</a></div>}
   {!details.invoice.recipient&&<p className="mip-error">Deze factuur heeft geen vastgelegd e-mailadres.</p>}
   {details.payment.attempt&&<section className="iml-payment" aria-label="Mollie-betaalstatus"><MolliePaymentStatus attempt={details.payment.attempt}/></section>}<section className="iml-history" aria-label="Verzendgeschiedenis"><h3>Verzendgeschiedenis</h3>{!details.deliveries.length?<p>{previouslySent?'Deze factuur is eerder verstuurd. Nieuwe verzendingen verschijnen hier.':'Deze factuur is nog niet via deze verzendwijze verstuurd.'}</p>:<ul>{details.deliveries.slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(delivery=><li key={delivery.id} data-mail-status={delivery.status}><div><MailDeliveryStatus status={delivery.status} webhook={delivery.webhook}/><small>{delivery.recipient} · {dateLabel(delivery.createdAt)}</small>{delivery.error&&<p>{delivery.error}</p>}</div>{delivery.status==='failed'&&<button className="cms-button" type="button" disabled={busy||queued||!canSend||!!pending} onClick={()=>void act('retry',delivery.id)}><RefreshCw size={13}/>Dezelfde verzending proberen</button>}</li>)}</ul>}</section>
  </>}
  {notice&&<p className="iml-success" role="status"><CheckCircle2 size={16}/>{notice}</p>}
  {queued&&<p className="mip-note" role="status">De verzending wordt verwerkt. De status wordt automatisch bijgewerkt.</p>}
  {error&&<p className="mip-error" role="alert">{error}</p>}
  {pending&&!busy&&<p className="mip-help">De aanvraag is nog niet bevestigd. Gebruik ‘Dezelfde aanvraag herstellen’ om de status van deze verzending te herstellen.</p>}
  <div className="mip-actions"><button className="cms-button" type="button" disabled={busy} onClick={close}>Sluiten</button><button className="cms-button" type="button" disabled={busy||refreshing} onClick={()=>void refresh()}><RefreshCw size={14}/>{refreshing?'Status laden…':'Status verversen'}</button><button className="cms-button primary" type="button" disabled={busy||queued||!canSend} onClick={()=>void act(pending?.action||'send',pending?.deliveryId)}><Mail size={14}/>{busy?'Verzending aanvragen…':queued?'Verzending wordt verwerkt':pending?'Dezelfde aanvraag herstellen':hasHistory?'Opnieuw versturen':'Factuur versturen'}</button></div>
 </div></Dialog.Content></Dialog.Portal></Dialog.Root>;
}
