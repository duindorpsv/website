/** A PDF may link directly to Mollie checkout, never to an arbitrary supplied URL. */
export function validatedInvoicePaymentUrl(value?:string):string|undefined{
 if(value===undefined)return;
 const invalid=()=>new Error('De factuur bevat geen geldige Mollie-betaallink.');
 if(typeof value!=='string'||!/^https:\/\/(?:www\.)?mollie\.com\//.test(value)||/[\u0000-\u0020\u007f\\]/.test(value))throw invalid();
 const url=new URL(value);
 if(url.username||url.password||url.port||!['https://www.mollie.com','https://mollie.com'].includes(url.origin)||url.hostname==='www.mollie.com'&&!url.pathname.startsWith('/checkout/'))throw invalid();
 return url.href;
}
