'use client';

import {useEffect,useRef,useState} from 'react';
import {ArrowRight,CheckCircle2,LockKeyhole,RefreshCw,ShieldCheck} from 'lucide-react';
import {invoicePaymentTokenPattern,validatedInvoicePaymentUrl} from '@/lib/cms/invoice-payment-link';
import styles from './payment-entry.module.css';

type PaymentView={invoice:{number:string;totalCents:number;status:'open'|'paid'|'cancelled'};payment:{status:string;canPay:boolean;reason:string}};
const unavailable='Deze betaallink is niet meer beschikbaar. Vraag de club om een nieuwe factuurmail.';
function validView(value:unknown):value is PaymentView{
 if(!value||typeof value!=='object')return false;
 const data=value as PaymentView;
 return !!data.invoice&&typeof data.invoice.number==='string'&&data.invoice.number.length<=160&&Number.isSafeInteger(data.invoice.totalCents)&&data.invoice.totalCents>=0&&['open','paid','cancelled'].includes(data.invoice.status)&&!!data.payment&&typeof data.payment.status==='string'&&typeof data.payment.canPay==='boolean'&&typeof data.payment.reason==='string';
}

/** A link preview only reads state. Starting or renewing a payment requires a click. */
export function InvoicePaymentEntry(){
 const [view,setView]=useState<PaymentView|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const token=useRef(''),controller=useRef<AbortController|null>(null),locked=useRef(false),epoch=useRef(0);
 async function load(signal?:AbortSignal){
  if(!token.current){setView(null);setLoading(false);setError(unavailable);return;}
  const current=++epoch.current;setLoading(true);
  try{
   const response=await fetch('/api/sponsorship/invoice-payment',{headers:{'X-Invoice-Payment-Link':token.current},cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal});
   const value:unknown=await response.json();
   if(signal?.aborted||current!==epoch.current)return;
   if(!response.ok||!validView(value)){setView(null);setError(response.status===410?unavailable:'De factuurstatus kon niet worden geladen. Probeer de status opnieuw op te halen.');return;}
   setView(value);setError('');
  }catch{if(!signal?.aborted&&current===epoch.current){setView(null);setError('Er is geen verbinding. Probeer de status opnieuw op te halen.');}}
  finally{if(!signal?.aborted&&current===epoch.current)setLoading(false);}
 }
 useEffect(()=>{
  function readLink(){
   controller.current?.abort();const next=new AbortController();controller.current=next;locked.current=false;setBusy(false);setView(null);setError('');
   const values=new URLSearchParams(window.location.hash.slice(1)),code=values.get('code')||'';
   token.current=values.getAll('code').length===1&&invoicePaymentTokenPattern.test(code)?code:'';
   void load(next.signal);
  }
  readLink();window.addEventListener('hashchange',readLink);
  return()=>{window.removeEventListener('hashchange',readLink);controller.current?.abort();};
 },[]);
 async function pay(){
  if(locked.current||!view?.payment.canPay||!token.current)return;
  locked.current=true;setBusy(true);setError('');const signal=controller.current?.signal;
  try{
   const response=await fetch('/api/sponsorship/invoice-payment',{method:'POST',headers:{'Content-Type':'application/json','X-Invoice-Payment-Link':token.current},body:JSON.stringify({action:'pay'}),credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal});
   const value=await response.json();if(signal?.aborted)return;
   if(!response.ok){
    await load(signal);
    if(!signal?.aborted&&value?.code!=='invoice-payment-paid')setError(response.status===410?unavailable:'De betaling kan nu niet worden geopend. Controleer de actuele status voordat je opnieuw probeert.');
    return;
   }
   const checkout=validatedInvoicePaymentUrl(value?.checkoutUrl);
   if(!checkout)throw Error('Missing checkout');
   window.location.assign(checkout);
  }catch{if(!signal?.aborted){await load(signal);if(!signal?.aborted)setError('De verbinding is onderbroken. Controleer de status voordat je opnieuw probeert.');}}
  finally{locked.current=false;if(!signal?.aborted)setBusy(false);}
 }
 const paid=view?.invoice.status==='paid',cancelled=view?.invoice.status==='cancelled';
 return <main className={styles.page}><article className={styles.card} aria-busy={loading||busy}>
  <img src="/assets/logo.png" alt="Duindorp SV" width={76} height={76}/>
  <span className={styles.eyebrow}>DUINDORP SV · FACTUREN</span>
  {paid?<CheckCircle2 className={styles.symbol} size={34}/>:<ShieldCheck className={styles.symbol} size={34}/>}
  <h1>{paid?'Deze factuur is betaald':cancelled?'Deze factuur is geannuleerd':'Je factuur veilig betalen'}</h1>
  {loading&&!view&&<p role="status">Factuurstatus ophalen…</p>}
  {view&&<><dl className={styles.invoice}><div><dt>Factuurnummer</dt><dd>{view.invoice.number}</dd></div><div><dt>Bedrag</dt><dd className={styles.amount}>{new Intl.NumberFormat('nl-NL',{style:'currency',currency:'EUR'}).format(view.invoice.totalCents/100)}</dd></div></dl>
   {paid?<p>Bedankt voor je steun aan de club. Voor deze factuur is geen nieuwe betaling nodig.</p>:cancelled?<p>Deze factuur kan niet meer worden betaald. Neem bij vragen contact op met de club.</p>:<><p>{view.payment.reason||'Betaal deze factuur via de beveiligde betaalpagina van Mollie.'}</p>{view.payment.canPay&&<button type="button" className={styles.primary} disabled={busy||loading} onClick={()=>void pay()}><LockKeyhole size={17}/>{busy?'Betaalpagina openen…':'Veilig betalen via Mollie'}<ArrowRight size={17}/></button>}<p className={styles.hint}>Je kunt deze factuurlink later opnieuw gebruiken. We controleren eerst of de factuur nog openstaat. Inloggen is niet nodig.</p></>}
  </>}
  {error&&<p className={styles.error} role="alert">{error}</p>}
  {token.current&&!paid&&!cancelled&&<button type="button" className={styles.refresh} disabled={loading||busy} onClick={()=>void load(controller.current?.signal)}><RefreshCw size={15}/>{loading?'Status ophalen…':'Status controleren'}</button>}
  <a className={styles.home} href="/">Naar de clubwebsite</a>
 </article></main>;
}
