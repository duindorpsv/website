'use client';

import {useEffect,useId,useRef,useState} from 'react';
import {FileText,Paperclip,Plus} from 'lucide-react';
import {RecordAction} from './record-action';
import {useCMS} from './sponsor-workspace-provider';
import {MAX_SPONSOR_MAIL_ATTACHMENTS,MAX_SPONSOR_MAIL_ATTACHMENT_BYTES,MAX_SPONSOR_MAIL_ATTACHMENTS_BYTES,type SponsorMailAttachment} from '@/lib/cms/sponsor-mail-attachments';
import './sponsor-mail-attachments.css';

type Props={
 attachments:SponsorMailAttachment[];
 onChange?:(attachments:SponsorMailAttachment[])=>void;
 scope:{sponsorId:string}|{templateId:string};
 heading?:string;
 description?:string;
 templateIds?:string[];
 disabled?:boolean;
 readOnly?:boolean;
 onBusyChange?:(busy:boolean)=>void;
};
const accepted='application/pdf,image/png,image/jpeg,image/webp';
const size=(bytes:number)=>bytes<1024*1024?`${Math.max(1,Math.ceil(bytes/1024))} kB`:`${new Intl.NumberFormat('nl-NL',{maximumFractionDigits:1}).format(bytes/1024/1024)} MB`;

/** Selection is local until the template is saved or the mail is queued.
 * Removing a selection never removes a file from another or historical mail. */
export function SponsorMailAttachments({attachments,onChange,scope,heading='Extra bijlagen',description,templateIds=[],disabled=false,readOnly=false,onBusyChange}:Props){
 const {contextSignal}=useCMS(),headingId=useId(),helpId=useId(),input=useRef<HTMLInputElement>(null),mounted=useRef(true),controller=useRef<AbortController|null>(null),pending=useRef(false);
 const [busy,setBusy]=useState(false),[activity,setActivity]=useState(''),[error,setError]=useState('');
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort();};},[]);
 function start(message:string){pending.current=true;setBusy(true);setActivity(message);setError('');onBusyChange?.(true);controller.current=new AbortController();return AbortSignal.any([controller.current.signal,contextSignal()]);}
 function finish(){pending.current=false;controller.current=null;if(mounted.current){setBusy(false);setActivity('');onBusyChange?.(false);}}
 async function upload(files:FileList|null){
  if(!files?.length||readOnly||disabled||pending.current)return;
  const selected=Array.from(files),signal=start('Bijlagen controleren…');
  let next=[...attachments];
  try{
   if(next.length+selected.length>MAX_SPONSOR_MAIL_ATTACHMENTS)throw new Error(`Voeg maximaal ${MAX_SPONSOR_MAIL_ATTACHMENTS} extra bijlagen toe.`);
   if(selected.some(file=>!accepted.split(',').includes(file.type)))throw new Error('Kies een PDF, PNG, JPG of WebP-bestand.');
   if(selected.some(file=>file.size>MAX_SPONSOR_MAIL_ATTACHMENT_BYTES))throw new Error(`Een bijlage mag maximaal ${size(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES)} zijn.`);
   if(next.reduce((total,row)=>total+row.bytes,0)+selected.reduce((total,file)=>total+file.size,0)>MAX_SPONSOR_MAIL_ATTACHMENTS_BYTES)throw new Error(`De extra bijlagen mogen samen maximaal ${size(MAX_SPONSOR_MAIL_ATTACHMENTS_BYTES)} zijn.`);
   for(const file of selected){
    setActivity(`Uploaden: ${file.name}`);
    const query=new URLSearchParams(scope),response=await fetch('/api/sponsorship/mail-attachments?'+query,{method:'POST',headers:{'Content-Type':file.type,'x-file-name':encodeURIComponent(file.name)},body:file,signal}),value=await response.json();
    if(!response.ok)throw new Error(value.message||'Deze bijlage kon niet worden toegevoegd.');
    if(!mounted.current||signal.aborted)return;
    next=[...next,value.attachment as SponsorMailAttachment];onChange?.(next);
   }
  }catch(reason){if(mounted.current&&!signal.aborted)setError(reason instanceof Error?reason.message:'De bijlage kon niet worden toegevoegd.');}
  finally{if(input.current)input.current.value='';finish();}
 }
 async function download(attachment:SponsorMailAttachment){
  if(disabled||pending.current)return;
  const signal=start(`Download voorbereiden: ${attachment.name}`);
  try{
   const response=await fetch('/api/sponsorship/mail-attachments/'+encodeURIComponent(attachment.id),{cache:'no-store',signal});
   if(!response.ok)throw new Error((await response.json()).message||'Deze bijlage kon niet worden gedownload.');
   const blob=await response.blob();if(!mounted.current||signal.aborted)return;
   const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=attachment.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }catch(reason){if(mounted.current&&!signal.aborted)setError(reason instanceof Error?reason.message:'Downloaden is mislukt.');}
  finally{finish();}
 }
 return <section className="sma-root" aria-labelledby={headingId} aria-busy={busy}>
  <div className="sma-heading"><Paperclip size={16} aria-hidden="true"/><h4 id={headingId}>{heading}</h4><span>{attachments.length}/{MAX_SPONSOR_MAIL_ATTACHMENTS}</span>{!readOnly&&<button type="button" className="cms-button" disabled={disabled||busy||attachments.length>=MAX_SPONSOR_MAIL_ATTACHMENTS} onClick={()=>input.current?.click()}><Plus size={13} aria-hidden="true"/>Bijlage toevoegen</button>}</div>
  {description&&<p className="sma-description">{description}</p>}
  {!readOnly&&<><input hidden ref={input} type="file" multiple accept={accepted} aria-label="Bijlage toevoegen" aria-describedby={helpId} disabled={disabled||busy||attachments.length>=MAX_SPONSOR_MAIL_ATTACHMENTS} onChange={event=>void upload(event.target.files)}/><p className="sma-help" id={helpId}>PDF, PNG, JPG of WebP · maximaal {size(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES)} per bestand en {size(MAX_SPONSOR_MAIL_ATTACHMENTS_BYTES)} samen.</p></>}
  {attachments.length?<ul className="sma-list">{attachments.map(attachment=><li key={attachment.id}><FileText size={17} aria-hidden="true"/><div><strong>{attachment.name}</strong><small>{size(attachment.bytes)}{templateIds.includes(attachment.id)&&<span>Templatebijlage</span>}</small></div><div className="sma-actions"><RecordAction action="download" label={`${attachment.name} downloaden`} disabled={disabled||busy} onClick={()=>void download(attachment)}/>{!readOnly&&<RecordAction action="delete" label={`${attachment.name} verwijderen`} disabled={disabled||busy} onClick={()=>{setError('');onChange?.(attachments.filter(row=>row.id!==attachment.id));}}/>}</div></li>)}</ul>:<p className="sma-empty">Geen extra bijlagen.</p>}
  {busy&&<div className="sma-progress" role="status"><progress aria-label="Bijlage wordt verwerkt"/><span>{activity}</span></div>}
  {error&&<p className="sma-error" role="alert">{error}</p>}
 </section>;
}
