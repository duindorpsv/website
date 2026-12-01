export const invoicePaymentEntryPath='/betaling/factuur';
export const invoicePaymentTokenPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.[A-Za-z0-9_-]{43}$/;
export function isInvoicePaymentEntryUrl(value:string,baseUrl?:string){
 if(!baseUrl)return false;
 try{const url=new URL(value),base=new URL(baseUrl);return (base.protocol==='https:'||base.protocol==='http:'&&['127.0.0.1','localhost'].includes(base.hostname))&&url.origin===base.origin&&!url.username&&!url.password&&url.pathname===invoicePaymentEntryPath&&!url.search&&url.hash.startsWith('#code=')&&invoicePaymentTokenPattern.test(url.hash.slice(6));}catch{return false;}
}
/** Only Mollie checkout or the exact trusted first-party capability route. */
export function validatedInvoicePaymentUrl(value?:string,baseUrl?:string):string|undefined{
 if(value===undefined)return;
 const invalid=()=>new Error('De factuur bevat geen geldige Mollie-betaallink.');
 if(typeof value!=='string'||/[\u0000-\u0020\u007f\\]/.test(value))throw invalid();
 if(isInvoicePaymentEntryUrl(value,baseUrl))return new URL(value).href;
 if(!/^https:\/\/(?:www\.)?mollie\.com\//.test(value))throw invalid();
 const url=new URL(value);
 if(url.username||url.password||url.port||!['https://www.mollie.com','https://mollie.com'].includes(url.origin)||url.hostname==='www.mollie.com'&&!url.pathname.startsWith('/checkout/'))throw invalid();
 return url.href;
}
