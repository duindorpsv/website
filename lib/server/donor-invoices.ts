import {createHash,randomUUID} from 'node:crypto';
import {sqlClient} from '../../db';
import type {DonorInvoice} from '../cms/sponsorship-types';
import {donorInvoiceSchema} from '../cms/sponsorship-schema';
import {buildDonorInvoicePdf,donorInvoiceSnapshot} from './donor-invoice-pdf';
import {workspaceActor,freshActor,requireDonorRight,donorRight,workspaceLocks,type WorkspaceActor} from './sponsor-access';
import {actorPrincipal} from './permissions';
import {digestText,sorted} from './sponsor-store';
import {getObject,putObject} from './storage';
import {CmsError} from './errors';
import {invoicePaymentUrl} from './invoice-mail';
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
/** Issuance, permanent number, financial snapshot and metadata commit together. */
export async function archiveDonorInvoice(tx:any,invoice:DonorInvoice,actorId:string,uploaded:string[]){
 const [existing]=await tx`select invoice_id from cms_donor_invoice_documents where invoice_id=${invoice.id}`;if(existing)return;
 const snapshotBytes=JSON.stringify(donorInvoiceSnapshot(invoice)),bytes=await buildDonorInvoicePdf(invoice),key='sponsorship/donor-invoices/'+digestText(invoice.id)+'/'+randomUUID()+'.pdf';
 uploaded.push(key);await putObject(key,bytes,'application/pdf');
 await tx`insert into cms_donor_invoice_documents(invoice_id,snapshot_bytes,document_hash,storage_key,file_hash,bytes,created_by) values (${invoice.id},${snapshotBytes},${digestText(snapshotBytes)},${key},${hash(bytes)},${bytes.length},${actorId})`;
}
async function documentRow(tx:any,id:string){
 const [row]=await tx`select r.data,d.* from cms_sponsor_records r join cms_donor_invoice_documents d on d.invoice_id=r.id where r.id=${id} and r.kind='donorInvoices'`;
 if(!row)throw new CmsError('missing','Factuur niet gevonden.',404);
 const parsed=donorInvoiceSchema.safeParse(row.data);let snapshot:unknown;try{snapshot=JSON.parse(row.snapshot_bytes);}catch{throw new CmsError('invoice-integrity','Het factuurarchief kon niet worden gecontroleerd.',409);}
 if(!parsed.success||digestText(row.snapshot_bytes)!==row.document_hash||JSON.stringify(sorted(snapshot))!==JSON.stringify(sorted(donorInvoiceSnapshot(parsed.data))))throw new CmsError('invoice-integrity','De vastgelegde factuur is gewijzigd.',409);
 return {...row,invoice:parsed.data};
}
async function authorizedDocument(actor:WorkspaceActor,id:string){return sqlClient().begin(async tx=>{const p=await freshActor(tx,actor);requireDonorRight(p);return {...await documentRow(tx,id),paymentAllowed:donorRight(p,'invoice')};});}
export async function donorInvoiceDownload(request:Request,id:string){
 const actor=await workspaceActor(request.headers),file=await authorizedDocument(actor,id),archived=await getObject(file.storage_key);
 if(hash(archived)!==file.file_hash||archived.length!==Number(file.bytes))throw new CmsError('file-integrity','De gearchiveerde PDF kon niet worden gecontroleerd.',409);
 const paymentUrl=file.paymentAllowed?await invoicePaymentUrl(sqlClient(),{sourceKind:'donors',sourceId:id},file.invoice):undefined;
 const bytes=paymentUrl?await buildDonorInvoicePdf(file.invoice,{paymentUrl,paymentBaseUrl:process.env.APP_BASE_URL}):archived;
 const current=await workspaceActor(request.headers);if(current.p.id!==actor.p.id)throw new CmsError('forbidden','Je toegang is gewijzigd.',403);const checked=await authorizedDocument(current,id);if(paymentUrl&&!checked.paymentAllowed)throw new CmsError('forbidden','Je betaalrechten zijn gewijzigd. Open de factuur opnieuw.',403);
 const inline=new URL(request.url).searchParams.get('inline')==='1',name='Duindorp-SV-Donateursfactuur-'+file.invoice.number.replace(/[^a-zA-Z0-9._-]/g,'-')+'.pdf';
 return new Response(bytes as BodyInit,{headers:{'Content-Type':'application/pdf','Content-Disposition':`${inline?'inline':'attachment'}; filename="${name}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}});
}
const legacyMailNotice='Open de factuur en gebruik Factuur versturen voor een Mollie-betaallink.';
async function markLegacyMailStopped(tx:any,invoiceId:string){
 const changed=await tx`update cms_sponsor_records set data=(data-'mailAcceptedAt')||${tx.json({mailStatus:'failed',mailError:legacyMailNotice})}::jsonb,version=version+1,updated_at=now() where id=${invoiceId} and kind='donorInvoices' and data->>'status'<>'cancelled' and coalesce(data->>'mailStatus','')<>'accepted' and coalesce(data->>'mailError','')<>${legacyMailNotice} returning id`;
 if(changed.length)await tx`update cms_domain_revision set version=version+1 where id=true`;
 return changed.length>0;
}
/** Legacy tasks stop before contacting any provider; a human opens the new flow. */
export async function deliverDonorInvoice(invoiceId:string,actorId:string,messageId:string){
 const sql=sqlClient();
 let stopped=false;
 try{stopped=await sql.begin(async tx=>{
  await workspaceLocks(tx);const p=await actorPrincipal(actorId,tx);requireDonorRight(p,'invoice');
  const file=await documentRow(tx,invoiceId),invoice=file.invoice;
  if(invoice.status==='cancelled'||invoice.mailStatus==='accepted')return false;
  if(await markLegacyMailStopped(tx,invoiceId))await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${randomUUID()},${actorId},'donor-invoice-mail-legacy-stopped',null,${messageId},${tx.json({invoiceId,providerContacted:false})})`;
  return true;
 });}catch(error){
  await sql.begin(async tx=>{await workspaceLocks(tx);await markLegacyMailStopped(tx,invoiceId);});
  throw error;
 }
 if(stopped)throw new CmsError('invoice-mail-upgrade',legacyMailNotice,409);
}
