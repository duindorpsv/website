import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {inflateSync} from 'node:zlib';
import {buildSponsorInvoicePdf} from '../../lib/cms/sponsor-pdf';
import {buildDonorInvoicePdf,donorInvoiceSnapshot} from '../../lib/server/donor-invoice-pdf';
import {validatedInvoicePaymentUrl} from '../../lib/cms/invoice-payment-link';
import {calculateSponsorTotals} from '../../lib/cms/sponsorship';
import type {DonorInvoice,SponsorInvoice} from '../../lib/cms/sponsorship-types';
import {sponsorPdfFixture} from '../helpers/sponsor-pdf-fixture';
import {randomUUID,randomBytes} from 'node:crypto';

const paymentUrl='https://www.mollie.com/checkout/select-method/tr_FictitiousInvoice';
const paymentLabel='Betaal deze factuur via Mollie';
async function assets(){
 const [logoPng,bodyFont,boldFont,headingFont,brushFont]=await Promise.all(['assets/logo.png','fonts/club-font-4.ttf','fonts/club-font-7.ttf','fonts/club-font-3.ttf','fonts/club-font-9.ttf'].map(path=>readFile('public/'+path)));
 return {logoPng,bodyFont,boldFont,headingFont,brushFont};
}
function fixture(){
 const agreement=sponsorPdfFixture().sponsorship!.agreements[0],lines=[{id:'fictitious-line',itemId:'fictitious-item',name:'Vaste bijdrage',description:'Ongewijzigde afspraken',quantity:1,unitPriceCents:12345,taxRate:'21' as const,startDate:'2026-11-01',endDate:'2027-10-31'}],totals=calculateSponsorTotals(lines),createdAt='2026-11-27T10:00:00Z';
 const sponsor:SponsorInvoice={id:'fictitious-sponsor-invoice',sponsorId:agreement.sponsorId,agreementId:agreement.id,number:'F-2026-UNIT-SPONSOR',issueDate:'2026-11-27',dueDate:'2026-12-27',status:'open',lines,discountCents:0,totalCents:totals.totalCents,paidAt:'',paymentMethod:'none',createdAt,totals};
 const donor:DonorInvoice={id:'fictitious-donor-invoice',donorId:'fictitious-donor',contributionId:'fictitious-contribution',number:'F-2026-UNIT-DONOR',issueDate:sponsor.issueDate,dueDate:sponsor.dueDate,status:'open',recipient:{id:'fictitious-donor',name:'Fictieve Donateur',kind:'person',email:'donateur@example.invalid',phone:'',address:'Voorbeeldstraat 1',postalCode:'1234 AB',city:'Den Haag',notes:'',active:true,createdAt,updatedAt:createdAt},issuer:{legalName:'Duindorp SV',address:'Fictief clubadres',companyNumber:'12345678',email:'club@example.invalid'},lines,totals,totalCents:totals.totalCents,paidAt:'',createdAt};
 return {agreement,sponsor,donor};
}
/** Decode the embedded font's Unicode map to inspect the actual printed PDF text. */
function pdfText(bytes:Uint8Array){
 const source=Buffer.from(bytes).toString('latin1'),streams=[...source.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(match=>{try{return inflateSync(Buffer.from(match[1],'latin1')).toString('latin1');}catch{return match[1];}}),unicode=new Map<string,string>();
 for(const stream of streams)for(const group of stream.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))for(const match of group[1].matchAll(/<([a-f\d]+)>\s*<([a-f\d]+)>/gi))unicode.set(match[1].toLowerCase().padStart(4,'0'),String.fromCodePoint(parseInt(match[2],16)));
 return streams.flatMap(stream=>[...stream.matchAll(/<([a-f\d]+)>\s*Tj/gi)].map(match=>(match[1].match(/.{4}/g)||[]).map(code=>unicode.get(code.toLowerCase())||'').join(''))).join('\n');
}
function hasPaymentAnnotation(bytes:Uint8Array,url=paymentUrl){
 const source=Buffer.from(bytes).toString('latin1');assert.match(source,/\/Subtype \/Link/);assert.ok(source.includes('/URI ('+url+')'));assert.ok(pdfText(bytes).includes(paymentLabel));
}

test('PDF payment URLs accept direct HTTPS Mollie checkout and reject arbitrary or misleading URLs',()=>{
 assert.equal(validatedInvoicePaymentUrl(),undefined);
 for(const value of [paymentUrl,'https://mollie.com/checkout/select-method/tr_FictitiousInvoice'])assert.equal(validatedInvoicePaymentUrl(value),value);
 for(const value of ['', 'http://www.mollie.com/checkout/tr_x','https://mollie.com.evil.invalid/checkout/tr_x','https://mollie.com@evil.invalid/checkout/tr_x','https://evil.invalid/','javascript:alert(1)','//www.mollie.com/checkout/tr_x','https://www.mollie.com:8443/checkout/tr_x','https://www.mollie.com/other','https://mollie.com/checkout/\ntr_x','https://mollie.com/\\evil.invalid'])assert.throws(()=>validatedInvoicePaymentUrl(value),/Mollie-betaallink/);
});

test('sponsor PDF prints a clickable direct payment link without changing financial content or source',async()=>{
 const {agreement,sponsor}=fixture(),pdfAssets=await assets(),before=JSON.stringify({agreement,sponsor});
 const original=await buildSponsorInvoicePdf(sponsor,agreement,{assets:pdfAssets}),derived=await buildSponsorInvoicePdf(sponsor,agreement,{assets:pdfAssets,paymentUrl});
 hasPaymentAnnotation(derived);assert.doesNotMatch(Buffer.from(original).toString('latin1'),/\/URI\b/);
 assert.equal(pdfText(derived).replace(paymentLabel+'\n',''),pdfText(original));assert.equal(JSON.stringify({agreement,sponsor}),before);
});

test('donor delivery PDF adds a clickable link while its issued snapshot and archived render remain unchanged',async()=>{
 const {donor}=fixture(),snapshot=JSON.stringify(donorInvoiceSnapshot(donor)),before=JSON.stringify(donor),original=await buildDonorInvoicePdf(donor),derived=await buildDonorInvoicePdf(donor,{paymentUrl});
 hasPaymentAnnotation(derived);assert.doesNotMatch(Buffer.from(original).toString('latin1'),/\/URI\b/);
 assert.equal(pdfText(derived).replace(paymentLabel+'\n',''),pdfText(original));assert.equal(JSON.stringify(donorInvoiceSnapshot(donor)),snapshot);assert.equal(JSON.stringify(donor),before);
});
test('new sponsor and donor PDFs preserve a durable first-party fragment link and reject an untrusted origin',async()=>{
 const {agreement,sponsor,donor}=fixture(),pdfAssets=await assets(),paymentBaseUrl='https://club.example.invalid',url=paymentBaseUrl+'/betaling/factuur#code='+randomUUID()+'.'+randomBytes(32).toString('base64url'),before=JSON.stringify({agreement,sponsor,donor});
 for(const bytes of [await buildSponsorInvoicePdf(sponsor,agreement,{assets:pdfAssets,paymentUrl:url,paymentBaseUrl}),await buildDonorInvoicePdf(donor,{paymentUrl:url,paymentBaseUrl})])hasPaymentAnnotation(bytes,url);
 assert.equal(JSON.stringify({agreement,sponsor,donor}),before);
 await assert.rejects(buildDonorInvoicePdf(donor,{paymentUrl:url,paymentBaseUrl:'https://other.example.invalid'}),/Mollie-betaallink/);
});

test('paid and cancelled invoices never contain payment links even when one is provided',async()=>{
 const {agreement,sponsor,donor}=fixture(),pdfAssets=await assets();
 for(const status of ['paid','cancelled'] as const)for(const bytes of [await buildSponsorInvoicePdf({...sponsor,status},agreement,{assets:pdfAssets,paymentUrl}),await buildDonorInvoicePdf({...donor,status},{paymentUrl})]){assert.doesNotMatch(Buffer.from(bytes).toString('latin1'),/\/URI\b/);assert.ok(!pdfText(bytes).includes(paymentLabel));}
});

test('open PDFs reject an unsafe link and retain existing financial integrity checks',async()=>{
 const {agreement,sponsor,donor}=fixture(),pdfAssets=await assets();
 await assert.rejects(buildSponsorInvoicePdf(sponsor,agreement,{assets:pdfAssets,paymentUrl:'https://evil.invalid/'}),/Mollie-betaallink/);
 await assert.rejects(buildDonorInvoicePdf(donor,{paymentUrl:'https://evil.invalid/'}),/Mollie-betaallink/);
 await assert.rejects(buildSponsorInvoicePdf({...sponsor,totalCents:1},agreement,{assets:pdfAssets,paymentUrl}),/factuurbedragen/);
 await assert.rejects(buildDonorInvoicePdf({...donor,totalCents:1},{paymentUrl}),/factuurbedragen/);
});
