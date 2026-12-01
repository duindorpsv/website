import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {invoicePaymentEntryPath,invoicePaymentTokenPattern,validatedInvoicePaymentUrl} from '../cms/invoice-payment-link';
import {CmsError} from './errors';
import {env} from './env';

export const invalidInvoicePaymentLink=()=>new CmsError('invoice-payment-link-invalid','Deze betaallink is niet meer beschikbaar. Vraag de club om een nieuwe factuurmail.',410);
export function invoicePaymentLinkUrl(row:{id:string;capability:string}){
 const url=new URL(invoicePaymentEntryPath,env().APP_BASE_URL);url.hash='code='+row.id+'.'+row.capability;
 return validatedInvoicePaymentUrl(url.href,env().APP_BASE_URL)!;
}
/** Only called after the full invoice archive and the issuing principal were checked. */
export async function prepareInvoicePaymentLink(tx:any,input:{sourceKind:'sponsors'|'donors';sourceId:string;financialHash:string;createdBy:string}){
 const [old]=await tx`select * from cms_invoice_payment_links where source_kind=${input.sourceKind} and source_id=${input.sourceId} and financial_hash=${input.financialHash} and created_by=${input.createdBy} and revoked_at is null`;
 if(old)return old;
 const [row]=await tx`insert into cms_invoice_payment_links(id,source_kind,source_id,financial_hash,created_by,capability) values (${randomUUID()}::uuid,${input.sourceKind},${input.sourceId},${input.financialHash},${input.createdBy},${randomBytes(32).toString('base64url')}) on conflict(source_kind,source_id,financial_hash,created_by) where revoked_at is null do nothing returning *`;
 if(row)return row;
 return (await tx`select * from cms_invoice_payment_links where source_kind=${input.sourceKind} and source_id=${input.sourceId} and financial_hash=${input.financialHash} and created_by=${input.createdBy} and revoked_at is null`)[0];
}
/** Never query by raw token, or include it in errors, audit metadata or rate keys. */
export async function readInvoicePaymentLink(tx:any,token:string){
 if(!invoicePaymentTokenPattern.test(token))throw invalidInvoicePaymentLink();
 const [id,capability]=token.split('.'),[row]=await tx`select * from cms_invoice_payment_links where id=${id}::uuid`;
 if(!row||row.revoked_at||typeof row.capability!=='string'||row.capability.length!==43||!timingSafeEqual(Buffer.from(capability),Buffer.from(row.capability)))throw invalidInvoicePaymentLink();
 return row;
}
