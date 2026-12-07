import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {prepareSponsorMailAttachment,validateSponsorMailAttachmentContent} from '../../lib/server/sponsor-mail-attachments';
import {sponsorMailAttachmentSchema,sponsorMailAttachmentsSchema,sponsorMailAttachmentIdsSchema,MAX_SPONSOR_MAIL_ATTACHMENT_BYTES} from '../../lib/cms/sponsor-mail-attachments';

const pdf=Buffer.from('%PDF-1.4\n% Fictitious attachment with exact bytes\n%%EOF\n');
test('passive sponsor mail attachments preserve original bytes and derive a safe download filename and content hash',async()=>{
 const image=sharp({create:{width:2,height:2,channels:4,background:{r:12,g:80,b:160,alpha:.4}}});
 const cases:[Uint8Array,string,string][]=[[pdf,'application/pdf','pdf']];
 for(const [format,mime,extension] of [['png','image/png','png'],['jpeg','image/jpeg','jpg'],['webp','image/webp','webp']] as const)cases.push([await image.clone().toFormat(format).toBuffer(),mime,extension]);
 for(const [bytes,mime,extension] of cases){const result=prepareSponsorMailAttachment(bytes,mime,'C:\\private\\../Voorwaarden éérste versie."\r\nX-Header: gevaar.html');await validateSponsorMailAttachmentContent(result);assert.deepEqual(result.bytes,Buffer.from(bytes));assert.equal(result.mime,mime);assert.equal(result.fileHash,createHash('sha256').update(bytes).digest('hex'));assert.match(result.name,/^[a-zA-Z0-9._-]+$/);assert.ok(result.name.endsWith('.'+extension));assert.ok(!/[\\/"\r\n]/.test(result.name));assert.ok(result.name.length<=180);}
 assert.equal(prepareSponsorMailAttachment(pdf,'application/pdf','voorwaarden.pdf.exe').name,'voorwaarden.pdf.pdf');
});

test('image attachment validation decodes the original and rejects truncated signature-only images',async()=>{
 for(const [bytes,mime] of [[Buffer.from([137,80,78,71,13,10,26,10]),'image/png'],[Buffer.from([255,216,255,1,2,3]),'image/jpeg'],[Buffer.from('RIFF0000WEBP'),'image/webp']] as const){const prepared=prepareSponsorMailAttachment(bytes,mime,'truncated');await assert.rejects(validateSponsorMailAttachmentContent(prepared),(error:any)=>error.code==='upload-image');}
});

test('sponsor mail attachments reject empty, overlarge, active, disguised and incomplete PDF input',()=>{
 assert.throws(()=>prepareSponsorMailAttachment(new Uint8Array(),'application/pdf','empty.pdf'),(error:any)=>error.code==='upload-empty');
 assert.throws(()=>prepareSponsorMailAttachment(new Uint8Array(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES+1),'application/pdf','too-large.pdf'),(error:any)=>error.status===413);
 for(const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),Buffer.from('<html><script>alert(1)</script></html>'),Buffer.from('MZ executable'),Buffer.from('%PDF-1.7 no end marker')])assert.throws(()=>prepareSponsorMailAttachment(bytes,'application/pdf','disguised.pdf'),(error:any)=>error.code==='upload-type');
 for(const mime of ['image/png','image/jpeg','image/webp','text/html','application/octet-stream','application/zip'])assert.throws(()=>prepareSponsorMailAttachment(pdf,mime,'payload.pdf'),(error:any)=>error.code==='upload-type');
});

test('attachment metadata and ID selections enforce unique IDs, passive types, counts and aggregate size',()=>{
 const entry=(bytes=1024)=>({id:crypto.randomUUID(),name:'voorwaarden.pdf',mime:'application/pdf' as const,bytes});
 assert.equal(sponsorMailAttachmentSchema.safeParse(entry()).success,true);assert.equal(sponsorMailAttachmentsSchema.safeParse([]).success,true);assert.equal(sponsorMailAttachmentIdsSchema.safeParse([]).success,true);
 for(const extra of [{id:'https://example.invalid/a.pdf'},{name:'../secret.pdf'},{name:'bad\r\nheader.pdf'},{mime:'text/html'},{bytes:0},{bytes:MAX_SPONSOR_MAIL_ATTACHMENT_BYTES+1},{content:'JVBERi0='},{url:'https://example.invalid/private'}])assert.equal(sponsorMailAttachmentSchema.safeParse({...entry(),...extra}).success,false);
 const item=entry();assert.equal(sponsorMailAttachmentsSchema.safeParse([item,item]).success,false);assert.equal(sponsorMailAttachmentIdsSchema.safeParse([item.id,item.id]).success,false);
 assert.equal(sponsorMailAttachmentsSchema.safeParse(Array.from({length:6},()=>entry())).success,false);assert.equal(sponsorMailAttachmentIdsSchema.safeParse(Array.from({length:6},()=>crypto.randomUUID())).success,false);
 assert.equal(sponsorMailAttachmentsSchema.safeParse([entry(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES),entry(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES)]).success,true);
 assert.equal(sponsorMailAttachmentsSchema.safeParse([entry(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES),entry(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES),entry(1)]).success,false);
 assert.equal(sponsorMailAttachmentIdsSchema.safeParse(['data:application/pdf;base64,JVBERi0=']).success,false);
});
