import {createHash,randomInt,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {sqlClient} from '../../db';
import type {SponsorAgreement} from '../cms/sponsorship-types';
import {appendVerifiedSponsorEmailLinkSignature} from '../cms/sponsorship';
import {renderSponsorAgreementDeliveryHtml,type SponsorAgreementDeliverySource} from '../cms/sponsor-agreement-delivery';
import {buildSponsorAgreementDeliveryPdf} from '../cms/sponsor-agreement-delivery-pdf';
import {buildSponsorAgreementDocumentPdf} from '../cms/sponsor-pdf';
import {actorPrincipal} from './permissions';
import {codeMatches,requireActiveSponsor,requireWrite,secureCodeHash,trustedAddress,workspaceLocks,workspaceRate} from './sponsor-access';
import {sponsorMail} from './sponsor-mail';
import {sponsorPdfAssets} from './sponsor-concepts';
import {CmsError} from './errors';
import {env} from './env';
import {getObject} from './storage';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
export const sponsorSigningCookie='duindorp-sponsor-signing';
export const sponsorSigningCookiePath='/api/sponsorship/signing';
const invalid=()=>new CmsError('signing-link-invalid','Deze ondertekenlink is verlopen of niet meer beschikbaar. Vraag de sponsorcommissie om een nieuwe verzending.',410);
const invalidCode=()=>new CmsError('otp-invalid','De ondertekeningscode is ongeldig of verlopen. Vraag zo nodig een nieuwe code aan.',422);
const tokenSchema=z.string().regex(/^[a-f0-9-]{36}\.[a-f0-9]{64}$/);
type LinkInput={agreementId:string;sponsorId:string;documentHash:string;documentVersion:number;recipient:string;userId:string|null;sourceKind:'agreement-delivery'|'document-agreement';deliveryId:string;createdBy:string};
function tokenFor(row:any){return row.id+'.'+secureCodeHash('sponsor-email-link',row.id,[row.agreement_id,row.sponsor_id,row.document_hash,row.recipient,row.source_kind,row.delivery_id].join('\0'));}
export function sponsorSigningMailLink(row:any){
 const url=new URL('/sponsorovereenkomst/ondertekenen',env().APP_BASE_URL);url.hash='code='+tokenFor(row);
 return {label:'Overeenkomst bekijken en ondertekenen',href:url.href};
}
/** Commit before contacting the provider: retries retain the same secret, URL and expiry. */
export async function prepareSponsorSigningLink(tx:any,input:LinkInput){
 const [existing]=await tx`select * from cms_sponsor_signing_links where source_kind=${input.sourceKind} and delivery_id=${input.deliveryId}`;
 if(existing){
  if(existing.agreement_id!==input.agreementId||existing.sponsor_id!==input.sponsorId||existing.document_hash!==input.documentHash||existing.document_version!==input.documentVersion||existing.recipient!==input.recipient.toLowerCase()||existing.user_id!==input.userId||existing.revoked_at||existing.consumed_at||new Date(existing.expires_at).getTime()<=Date.now())throw invalid();
  return existing;
 }
 const row={id:randomUUID(),agreement_id:input.agreementId,sponsor_id:input.sponsorId,document_hash:input.documentHash,recipient:input.recipient.toLowerCase(),source_kind:input.sourceKind,delivery_id:input.deliveryId};
 // Use the same database clock as created_at, even across a daylight saving change.
 const tokenHash=digest(tokenFor(row));
 const [created]=await tx`insert into cms_sponsor_signing_links(id,agreement_id,sponsor_id,document_hash,document_version,recipient,user_id,source_kind,delivery_id,created_by,expires_at,token_hash) values (${row.id},${input.agreementId},${input.sponsorId},${input.documentHash},${input.documentVersion},${row.recipient},${input.userId},${input.sourceKind},${input.deliveryId},${input.createdBy},now()+90*interval '24 hours',${tokenHash}) returning *`;
 return created;
}
export function sponsorSigningMailInstruction(row:any){return 'Bekijk en onderteken de overeenkomst via je persoonlijke link. Inloggen in het portaal is niet nodig. Je bevestigt je ondertekening met een e-mailcode. De link is geldig tot '+new Date(row.expires_at).toLocaleString('nl-NL',{timeZone:'Europe/Amsterdam',dateStyle:'long',timeStyle:'short'})+'.';}
export function sponsorSigningToken(request:Request){
 const pair=(request.headers.get('cookie')||'').split(';').map(value=>value.trim()).find(value=>value.startsWith(sponsorSigningCookie+'='));
 const value=pair?.slice(sponsorSigningCookie.length+1)||'';if(!tokenSchema.safeParse(value).success)throw invalid();return value;
}
async function signingContext(tx:any,token:string,requireUnsigned=false){
 if(!tokenSchema.safeParse(token).success)throw invalid();
 const [link]=await tx`select * from cms_sponsor_signing_links where id=${token.split('.')[0]}`;
 if(!link||!codeMatches(link.token_hash,digest(token))||link.revoked_at||new Date(link.expires_at).getTime()<=Date.now())throw invalid();
 const [record]=await tx`select a.data,a.snapshot_bytes,d.snapshot_bytes as document_bytes,d.document_hash,d.document_version,d.sponsor_id from cms_sponsor_records a join cms_sponsor_documents d on d.agreement_id=a.id where a.id=${link.agreement_id} and a.kind='agreements' and a.sponsor_id=${link.sponsor_id}`;
 if(!record||record.sponsor_id!==link.sponsor_id||record.document_hash!==link.document_hash||record.document_version!==link.document_version||record.data.documentHash!==link.document_hash||record.data.version!==link.document_version||record.snapshot_bytes!==record.document_bytes||digest(record.document_bytes)!==link.document_hash||!isDeepStrictEqual(JSON.parse(record.document_bytes),record.data.snapshot)||record.data.status==='cancelled')throw invalid();
 const proofs=await tx`select id,proof from cms_sponsor_signatures where agreement_id=${link.agreement_id} order by id`;
 const byId=(a:any,b:any)=>a.id.localeCompare(b.id);
 if(!isDeepStrictEqual(proofs.map((row:any)=>row.proof).sort(byId),[...record.data.signatures].sort(byId)))throw invalid();
 const company=await requireActiveSponsor(tx,link.sponsor_id);
 let issuer:string;
 if(link.source_kind==='agreement-delivery'){
  const [delivery]=await tx`select * from cms_sponsor_agreement_deliveries where id=${link.delivery_id}`;
  if(!delivery||delivery.status!=='accepted'||delivery.agreement_id!==link.agreement_id||delivery.sponsor_id!==link.sponsor_id||delivery.document_hash!==link.document_hash||delivery.document_version!==link.document_version||delivery.recipient!==link.recipient||delivery.signer_user_id!==link.user_id)throw invalid();
  issuer=delivery.requested_by;
 }else{
  const [delivery]=await tx`select * from cms_sponsor_deliveries where id=${link.delivery_id}`;
  if(!delivery||delivery.status!=='accepted'||delivery.kind!=='document-agreement'||delivery.reference_id!==link.agreement_id||delivery.sponsor_id!==link.sponsor_id||delivery.user_id!==link.user_id)throw invalid();
  const [intent]=await tx`select payload from cms_jobs where kind='sponsor-document-mail' and payload->>'deliveryId'=${link.delivery_id} order by created_at desc,id desc limit 1`;
  issuer=intent?.payload?.actorId;if(!issuer)throw invalid();
  if(!link.user_id){
   const current=String(company.data.businessDetails?.contactEmail||company.data.email||'').trim().toLowerCase();
   const [signer]=await tx`select 1 from cms_sponsor_memberships sm join cms_memberships m on m.user_id=sm.user_id join auth_user u on u.id=sm.user_id where sm.sponsor_id=${link.sponsor_id} and 'signer'=any(sm.roles) and m.active and not coalesce(u.banned,false) and u.supabase_user_id is not null limit 1`;
   if(signer||current!==link.recipient||String(record.data.snapshot.sponsorEmail).toLowerCase()!==link.recipient||intent.payload.businessRecipient?.email!==link.recipient||intent.payload.businessRecipient?.snapshotHash!==link.document_hash)throw invalid();
  }
 }
 try{requireWrite(await actorPrincipal(issuer,tx),'sponsors','update');}catch(error){if(error instanceof CmsError&&[401,403].includes(error.status))throw invalid();throw error;}
 if(link.user_id){
  const [account]=await tx`select 1 from auth_user u join cms_memberships m on m.user_id=u.id join cms_sponsor_memberships sm on sm.user_id=u.id where u.id=${link.user_id} and lower(u.email)=${link.recipient} and u.email_verified and u.supabase_user_id is not null and m.active and not coalesce(u.banned,false) and sm.sponsor_id=${link.sponsor_id} and 'signer'=any(sm.roles)`;
  if(!account)throw invalid();
 }
 if(requireUnsigned&&(link.consumed_at||record.data.status!=='awaiting-signature'||record.data.signatures.length))throw new CmsError('agreement-already-signed','Deze overeenkomst wacht niet meer op de sponsorondertekening.',409);
 const agreement: SponsorAgreement={...record.data,id:link.agreement_id,sponsorId:link.sponsor_id,snapshotBytes:record.document_bytes};
 const source:SponsorAgreementDeliverySource={agreementId:link.agreement_id,proposalId:agreement.proposalId,sponsorId:link.sponsor_id,agreementNumber:agreement.number,version:link.document_version,snapshot:agreement.snapshot,snapshotBytes:record.document_bytes,documentHash:link.document_hash};
 return {link,agreement,source};
}
export async function sponsorSigningContext(token:string){
 return sqlClient().begin(async tx=>{
  const {link,agreement,source}=await signingContext(tx,token);
  return {number:agreement.number,sponsorName:agreement.snapshot.sponsorName,status:agreement.status,documentHash:link.document_hash,emailHint:link.recipient.slice(0,2)+'***@'+link.recipient.split('@')[1],expiresAt:new Date(link.expires_at).toISOString(),canSign:!link.consumed_at&&agreement.status==='awaiting-signature'&&!agreement.signatures.length,html:renderSponsorAgreementDeliveryHtml(source,undefined,agreement.signatures)};
 });
}
export async function requestSponsorLinkCode(token:string){
 const result=await sqlClient().begin(async tx=>{
  await workspaceLocks(tx);const {link,agreement}=await signingContext(tx,token,true);
  await workspaceRate('sponsor:link-code:'+link.id,1,60,tx);
  const id=randomUUID(),code=String(randomInt(0,100000000)).padStart(8,'0'),expiresAt=new Date(Date.now()+600_000);
  await tx`update cms_sponsor_signing_challenges set status='revoked' where signing_link_id=${link.id} and status='pending'`;
  await tx`insert into cms_sponsor_signing_challenges(id,agreement_id,sponsor_id,user_id,signing_link_id,party,email,document_hash,code_hash,expires_at) values (${id},${link.agreement_id},${link.sponsor_id},null,${link.id},'sponsor',${link.recipient},${link.document_hash},${secureCodeHash('signature',id,code)},${expiresAt})`;
  return {id,code,email:link.recipient,documentHash:link.document_hash,number:agreement.number,expiresAt};
 });
 try{
  await sponsorMail(result.email,'Je ondertekeningscode voor Duindorp SV','Je code: '+result.code+'\nDeze code is tien minuten geldig en geldt alleen voor jouw ondertekening van overeenkomst '+result.number+'.\nDocumenthash: '+result.documentHash,'sponsor-'+result.id);
  const rows=await sqlClient()`update cms_sponsor_signing_challenges set mail_status='accepted',issued_at=now() where id=${result.id} and status='pending' returning id`;
  if(!rows.length)throw invalidCode();
 }catch(error){await sqlClient()`update cms_sponsor_signing_challenges set mail_status='failed',status='revoked' where id=${result.id} and mail_status<>'accepted'`;throw error;}
 return {challengeId:result.id,expiresAt:result.expiresAt.toISOString()};
}
const proofInput=z.object({challengeId:z.string().uuid(),code:z.string().regex(/^\d{8}$/),name:z.string().trim().min(2).max(200),function:z.string().trim().min(1).max(200),consent:z.literal(true),documentHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export async function signSponsorViaLink(request:Request,token:string,value:unknown){
 const input=proofInput.parse(value),context=await sqlClient().begin(tx=>signingContext(tx,token,true));
 if(input.documentHash!==context.link.document_hash)throw invalid();
 // Keep wrong attempts committed, even when later code validation rejects the request.
 const [attempt]=await sqlClient()`update cms_sponsor_signing_challenges set attempts=attempts+1 where id=${input.challengeId} and signing_link_id=${context.link.id} and user_id is null and party='sponsor' and email=${context.link.recipient} and agreement_id=${context.link.agreement_id} and document_hash=${context.link.document_hash} and status='pending' and mail_status='accepted' and issued_at is not null and expires_at>now() and attempts<5 returning *`;
 if(!attempt||!codeMatches(attempt.code_hash,secureCodeHash('signature',attempt.id,input.code)))throw invalidCode();
 return sqlClient().begin(async tx=>{
  await workspaceLocks(tx);const {link,agreement}=await signingContext(tx,token,true);
  const [consumed]=await tx`update cms_sponsor_signing_challenges set status='consumed',consumed_at=clock_timestamp() where id=${attempt.id} and signing_link_id=${link.id} and code_hash=${attempt.code_hash} and status='pending' and expires_at>clock_timestamp() and mail_status='accepted' returning *`;
  if(!consumed)throw invalidCode();
  const at=new Date().toISOString(),signature=appendVerifiedSponsorEmailLinkSignature(agreement,input,{id:randomUUID(),linkId:link.id,challengeId:consumed.id,email:link.recipient,documentHash:link.document_hash,verifiedAt:at,ipAddress:trustedAddress(request),at});
  await tx`insert into cms_sponsor_signatures(id,agreement_id,user_id,signing_link_id,party,document_hash,challenge_id,proof) values (${signature.id},${link.agreement_id},null,${link.id},'sponsor',${link.document_hash},${consumed.id},${tx.json(signature)})`;
  const {snapshotBytes:_bytes,...stored}=agreement;
  await tx`update cms_sponsor_records set data=${tx.json(stored)},version=version+1,updated_at=now() where id=${link.agreement_id} and kind='agreements'`;
  await tx`update cms_sponsor_signing_links set consumed_at=now() where id=${link.id}`;
  await tx`update cms_sponsor_signing_challenges set status='revoked' where agreement_id=${link.agreement_id} and party='sponsor' and status='pending'`;
  await tx`update cms_domain_revision set version=version+1 where id=true`;
  await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${randomUUID()},null,'sponsor-agreement-signed-via-link',null,${signature.id},${tx.json({agreementId:link.agreement_id,signingLinkId:link.id,documentHash:link.document_hash,signatureId:signature.id})})`;
  return {ok:true,status:agreement.status};
 });
}
export async function sponsorSigningPdf(token:string){
 const {source,agreement,file}=await sqlClient().begin(async tx=>{
  const context=await signingContext(tx,token);
  const [file]=context.agreement.status==='signed'?await tx`select * from cms_sponsor_files where agreement_id=${context.link.agreement_id} and sponsor_id=${context.link.sponsor_id} and kind='agreement-final' and document_hash=${context.link.document_hash}`:[];
  if(context.agreement.status==='signed'&&!file)throw new CmsError('document-pdf-pending','De definitieve PDF wordt nog gearchiveerd. Probeer het over enkele ogenblikken opnieuw.',409);
  return {...context,file};
 });
 const bytes=file?await getObject(file.storage_key):agreement.signatures.length?await buildSponsorAgreementDocumentPdf(agreement,{assets:await sponsorPdfAssets()}):await buildSponsorAgreementDeliveryPdf(source,{assets:await sponsorPdfAssets()});
 if(file&&(createHash('sha256').update(bytes).digest('hex')!==file.file_hash||bytes.length!==Number(file.bytes)))throw new CmsError('document-integrity','De definitieve PDF kon niet worden gecontroleerd.',409);
 const current=await sqlClient().begin(tx=>signingContext(tx,token));
 if(current.agreement.status!==agreement.status||!isDeepStrictEqual(current.agreement.signatures,agreement.signatures))throw new CmsError('document-changed','De ondertekening is bijgewerkt. Open de overeenkomst opnieuw.',409);
 return new Response(bytes as BodyInit,{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="Duindorp-SV-Sponsorovereenkomst-'+source.agreementNumber.replace(/[^a-zA-Z0-9._-]/g,'-')+'.pdf"','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}});
}
