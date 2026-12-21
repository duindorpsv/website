'use client';
import {RecordAction} from './record-action';
import {createRefreshQueue,startCompletionPolling} from '@/lib/cms/refresh-queue';
import {SponsorMailAttachments} from './sponsor-mail-attachments';
import type {SponsorMailAttachment} from '@/lib/cms/sponsor-mail-attachments';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {Dialog} from 'radix-ui';
import {ArrowLeft,CheckCircle2,Download,FileText,History,Mail,Send,ShieldCheck,X} from 'lucide-react';
import {useCMS} from './sponsor-workspace-provider';
import {useDialogFocusReturn} from './dialog-focus';
import {MailDeliveryStatus} from './provider-delivery-status';
import {mailDeliveryLabel} from '@/lib/cms/mail-delivery-labels';
import {getSponsorConceptHtml,type SponsorConceptSource,type SponsorConceptDelivery} from '@/lib/cms/sponsor-concept';
import {prepareSponsorConceptIntent,confirmSponsorConceptIntent,refreshSponsorConceptIntent,type SponsorConceptIntent} from '@/lib/cms/sponsor-concept-intent';
import {money} from '@/lib/cms/sponsorship';
import './sponsor-concept-composer.css';
type Prepared={source:SponsorConceptSource|null;html:string;error:string;deliveries:SponsorConceptDelivery[];defaultAttachments?:SponsorMailAttachment[]};
const timestamp=(value:string)=>new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const status=(row:SponsorConceptDelivery)=>mailDeliveryLabel(row.status,row.webhook);
export function SponsorConceptComposer({proposalId,initialDeliveryId,onClose}:{proposalId:string;initialDeliveryId?:string;onClose:()=>void}){
 const {state,can,notify,roleId,contextSignal,request,reload}=useCMS(),focusReturn=useDialogFocusReturn(),allowed=can('sponsors');
 const [prepared,setPrepared]=useState<Prepared|null>(null),[deliveryId,setDeliveryId]=useState(initialDeliveryId||''),[recipient,setRecipient]=useState(''),[subject,setSubject]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attachments,setAttachments]=useState<SponsorMailAttachment[]>([]),[attachmentBusy,setAttachmentBusy]=useState(false);
 const blocked=busy||attachmentBusy;
 const historical=!!initialDeliveryId,proposal=state.sponsorship?.proposals.find(row=>row.id===proposalId);
 const revising=(proposal?.revisionNumber||1)>1;
 const mounted=useRef(true),operation=useRef<SponsorConceptIntent|undefined>(undefined);
 const activeProposal=useRef(proposalId);activeProposal.current=proposalId;
 const load=useCallback(async(signal:AbortSignal)=>{
  const context=contextSignal();let response:Response,value:Prepared;
  try{response=await fetch('/api/sponsorship/concepts/'+encodeURIComponent(proposalId),{cache:'no-store',signal:AbortSignal.any([signal,context])});value=await response.json();}
  catch(reason){if(signal.aborted||context.aborted)return;throw reason;}
  if(signal.aborted||context.aborted||!mounted.current||activeProposal.current!==proposalId)return;
  if(!response.ok)throw new Error((value as {message?:string}).message||'Het concept kon niet worden geladen.');
  setPrepared(value);operation.current=refreshSponsorConceptIntent(operation.current,value.deliveries.map(row=>row.id));
 },[proposalId,contextSignal]);
 const read=useRef(load);read.current=load;
 const refreshQueue=useRef<ReturnType<typeof createRefreshQueue>|null>(null);
 if(!refreshQueue.current)refreshQueue.current=createRefreshQueue(signal=>read.current(signal));
 const loader=useRef(()=>refreshQueue.current!.refresh(true));
 useEffect(()=>{
  mounted.current=true;
  const stop=startCompletionPolling(()=>refreshQueue.current!.refresh(),5000,reason=>{if(mounted.current)setError(reason instanceof Error?reason.message:'Het concept kon niet worden geladen.')});
  return()=>{mounted.current=false;stop();refreshQueue.current!.cancel();};
 },[proposalId]);
 const delivery=prepared?.deliveries.find(row=>row.id===deliveryId),source=delivery||(!deliveryId?prepared?.source:null);
 useEffect(()=>{if(delivery){setRecipient(delivery.recipient);setSubject(delivery.subject);setMessage(delivery.message);setAttachments(delivery.attachments||[])}else if(source){setAttachments(prepared?.defaultAttachments||[]);setRecipient(source.snapshot.sponsorEmail);setSubject(`${revising?'Herzien conceptvoorstel':'Conceptvoorstel'} · ${source.snapshot.name} | Duindorp SV`.slice(0,180));setMessage(`Beste sponsor,\n\nHierbij ontvang je ons ${revising?'herziene conceptvoorstel':'conceptvoorstel'} voor ${source.snapshot.name}. We bespreken graag of de voorgestelde samenwerking aansluit bij jouw wensen.\n\nJe hoeft dit conceptvoorstel niet te ondertekenen. Laat gerust weten welke aanvullingen of wijzigingen je wilt bespreken.\n\nMet sportieve groet,\nTeam Sponsoring · Duindorp SV`)}},[deliveryId,source?.documentHash]);
 async function send(event?:FormEvent,retryId?:string){
  event?.preventDefault();if(!allowed||blocked||historical||!source||deliveryId&&!retryId)return;setError('');setBusy(true);
  const body=retryId?{action:'retry',deliveryId:retryId}:{action:'create',expectedHash:source.documentHash,recipient,subject,message,attachmentIds:attachments.map(row=>row.id)};
  let confirmedId='';
  try{
   operation.current=prepareSponsorConceptIntent(operation.current,body);
   const result=await request<{id:string}>('/api/sponsorship/concepts/'+encodeURIComponent(proposalId),{...body,operationId:operation.current.id});
   confirmedId=result.id;operation.current=confirmSponsorConceptIntent(operation.current,result.id);
   if(!mounted.current)return;
   // A queue receipt is definitive even when the following GET/reload fails.
   setDeliveryId(result.id);notify('Conceptvoorstel staat in de verzendwachtrij.');
   await loader.current();if(mounted.current)await reload();
  }catch(reason){if(mounted.current)setError(confirmedId||operation.current?.deliveryId?'Het conceptvoorstel staat in de verzendwachtrij. De verzendstatus kon nog niet worden vernieuwd.':reason instanceof Error?reason.message:'Het concept kon niet worden verstuurd.');}
  finally{if(mounted.current)setBusy(false)}
 }
 async function download(){if(!source||blocked)return;setBusy(true);setError('');try{const path=delivery?'/api/sponsorship/concept-versions/'+encodeURIComponent(delivery.id)+'/pdf':'/api/sponsorship/concepts/'+encodeURIComponent(proposalId)+'/pdf',signal=contextSignal(),response=await fetch(path,{cache:'no-store',signal});if(!response.ok)throw new Error((await response.json()).message||'Downloaden is mislukt.');const blob=await response.blob();if(!mounted.current||signal.aborted)return;const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`Duindorp-SV-CONCEPTVOORSTEL-v${source.version}.pdf`;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'Downloaden is mislukt.')}finally{if(mounted.current)setBusy(false)}}
 const html=delivery?getSponsorConceptHtml(delivery,typeof window!=='undefined'?window.location.origin+'/fonts/club-font-9.ttf':undefined):prepared?.html||'';
 return <Dialog.Root open onOpenChange={open=>!open&&!blocked&&onClose()}><Dialog.Portal><Dialog.Overlay className="sb-overlay"/><Dialog.Content {...focusReturn} className="sb-modal wide sc-modal" aria-busy={blocked}><header><div><Dialog.Title>{delivery?'Vastgelegde conceptversie':'Conceptvoorstel versturen'}</Dialog.Title><Dialog.Description>Bespreek de mogelijkheden met de sponsor. Een conceptvoorstel is optioneel. De sponsorovereenkomst kun je ook direct versturen.</Dialog.Description></div><Dialog.Close aria-label="Sluiten" disabled={blocked}><X size={19}/></Dialog.Close></header><div className="sb-modal-body">
 <div className={`sc-notice ${delivery?.status==='accepted'?'recorded':''}`}><span className="sc-notice-icon">{delivery?.status==='accepted'?<CheckCircle2 size={23}/>:<Mail size={23}/>}</span><div><strong>{delivery?status(delivery):'Eerst samen de mogelijkheden bespreken.'}</strong><p>{delivery?'Deze conceptversie en bijlage blijven bewaard. Het voorstel blijft bewerkbaar; er is geen ondertekenverzoek aangemaakt.':'De bijlage krijgt op iedere pagina het watermerk CONCEPTVOORSTEL. De sponsor ontvangt geen ondertekenlink.'}</p></div><span className="sb-badge amber">{delivery?`Versie ${delivery.version}`:'Zonder ondertekening'}</span></div>
 {error&&<p className="sb-error" role="alert">{error}</p>}{!prepared&&!error&&<p role="status">Conceptvoorstel laden…</p>}{deliveryId&&!delivery&&<div className="sc-notice"><div><strong>Conceptvoorstel staat in de verzendwachtrij.</strong><p>Vernieuw de status om deze vastgelegde conceptversie te bekijken.</p></div><button type="button" className="cms-button" disabled={blocked} onClick={()=>{setError('');void loader.current().catch(reason=>{if(mounted.current)setError(reason instanceof Error?reason.message:'De status kon niet worden geladen.')})}}>Verzendstatus vernieuwen</button></div>}{prepared?.error&&!delivery&&<p className="sb-error" role="alert">{prepared.error}</p>}
 {source&&<div className="sc-compose-grid"><form className="sc-compose-form" onSubmit={event=>void send(event)}><div className="sc-section-heading"><Mail size={17}/><h3>{delivery?'Vastgelegde conceptverzending':'Bericht aan de sponsor'}</h3></div><label className="cms-field"><span>Aan · e-mailadres</span><input type="email" required maxLength={254} autoComplete="off" value={recipient} readOnly={!!delivery} disabled={blocked} onChange={event=>setRecipient(event.target.value)}/><small>Controleer het adres van de contactpersoon voordat je het voorstel verstuurt.</small></label><label className="cms-field"><span>Onderwerp</span><input required maxLength={180} value={subject} readOnly={!!delivery} disabled={blocked} onChange={event=>setSubject(event.target.value)}/></label><label className="cms-field"><span>Persoonlijk bericht</span><textarea maxLength={5000} rows={10} value={message} readOnly={!!delivery} disabled={blocked} onChange={event=>setMessage(event.target.value)}/></label><div className="sc-attachment"><span className="sc-file-icon"><FileText size={23}/></span><div><strong>Conceptvoorstel · versie {source.version}</strong><small>PDF met watermerk op iedere pagina</small><small>{source.snapshot.lines.length} tegenprestaties · {money(source.snapshot.totals.totalCents)} incl. btw</small></div><button type="button" className="cms-button" disabled={blocked} onClick={()=>void download()}><Download size={13}/>PDF</button></div><SponsorMailAttachments attachments={attachments} scope={{sponsorId:source.sponsorId}} readOnly={!!delivery||historical||!allowed} disabled={busy} onBusyChange={setAttachmentBusy} onChange={setAttachments} templateIds={delivery?[]:(prepared?.defaultAttachments||[]).map(row=>row.id)} description={delivery?"Deze extra bestanden zijn bij deze verzending vastgelegd.":"De concept-PDF hierboven wordt altijd meegestuurd. Voeg extra bestanden toe of laat een templatebijlage weg voor deze verzending."}/><div className="sc-send-note"><ShieldCheck size={16}/><span>Het voorstel blijft een bewerkbaar concept. Deze actie reserveert geen sponsorplek.</span></div>{delivery&&<dl className="sc-record-meta"><div><dt>Verzendstatus</dt><dd><MailDeliveryStatus status={delivery.status} webhook={delivery.webhook}/></dd></div><div><dt>Vastgelegd</dt><dd>{timestamp(delivery.createdAt)}</dd></div>{delivery.acceptedAt&&<div><dt>Verzonden</dt><dd>{timestamp(delivery.acceptedAt)}</dd></div>}{roleId==='admin'&&delivery.providerId&&<div><dt>Verzendreferentie</dt><dd>{delivery.providerId}</dd></div>}</dl>}{delivery?.error&&<p className="sb-error" role="status">{delivery.error}</p>}<div className="sc-form-actions">{delivery?<>{!historical&&prepared?.source&&proposal?.status==='draft'&&!proposal.deletedAt&&<button type="button" className="cms-button primary" disabled={blocked} onClick={()=>setDeliveryId('')}><Mail size={14}/>Nieuw conceptvoorstel</button>}{!historical&&delivery.status==='failed'&&<button type="button" className="cms-button primary" disabled={blocked} onClick={()=>void send(undefined,delivery.id)}><Send size={14}/>Dezelfde versie opnieuw proberen</button>}<button type="button" className="cms-button" disabled={blocked} onClick={onClose}>Sluiten</button></>:<><button type="button" className="cms-button" disabled={blocked} onClick={onClose}><ArrowLeft size={14}/>Terug</button><button className="cms-button primary" disabled={blocked||!allowed}><Send size={14}/>{busy?'Voorbereiden…':revising?'Herziening versturen':'Conceptvoorstel versturen'}</button></>}</div></form><section className="sc-preview"><div className="sc-section-heading"><FileText size={17}/><h3>Bijlage · conceptvoorstel</h3><span className="sb-badge">Versie {source.version}</span></div><p>De PDF bevat dezelfde vastgelegde inhoud en op iedere pagina het watermerk.</p><iframe sandbox="allow-same-origin" title={`Conceptvoorstel versie ${source.version}`} srcDoc={html}/></section></div>}
 {!!prepared?.deliveries.length&&<section className="sc-history"><div className="sc-section-heading"><History size={18}/><h3>Eerdere conceptversies</h3></div><div className="sc-history-rows">{prepared.deliveries.map(row=><div key={row.id} className={deliveryId===row.id?'selected':''}><FileText size={17}/><span><strong>Conceptvoorstel · versie {row.version}</strong><small>{timestamp(row.createdAt)} · {row.recipient}</small><small>PDF{row.attachments?.length?` · ${row.attachments.map(attachment=>attachment.name).join(', ')}`:' · Geen extra bijlagen'}</small><MailDeliveryStatus status={row.status} webhook={row.webhook} compact/></span><RecordAction action="view" label="Bekijken" disabled={blocked} onClick={()=>setDeliveryId(row.id)}/></div>)}</div></section>}
 </div></Dialog.Content></Dialog.Portal></Dialog.Root>;
}
