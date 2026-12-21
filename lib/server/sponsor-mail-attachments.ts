import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import sharp from 'sharp';
import {sqlClient} from '../../db';
import {MAX_SPONSOR_MAIL_ATTACHMENT_BYTES,sponsorMailAttachmentSchema,sponsorMailAttachmentsSchema,sponsorMailAttachmentIdsSchema,type SponsorMailAttachment} from '../cms/sponsor-mail-attachments';
import {createDefaultSponsorContractTemplate} from '../cms/sponsor-contracts';
import {CmsError,bodyBytes} from './errors';
import {workspaceActor,freshActor,requireWrite,requireActiveSponsor,workspaceLocks,workspaceRate} from './sponsor-access';
import {sponsorStaff} from './sponsor-store';
import {verifyOrigin,type Principal} from './permissions';
import {getObject,putObject,deleteObject} from './storage';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const keyId=z.string().min(1).max(191).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const scopeSchema=z.object({sponsorId:keyId.optional(),templateId:keyId.optional()}).strict().refine(value=>Number(!!value.sponsorId)+Number(!!value.templateId)===1,'Kies één sponsor of template.');
const frozenSchema=sponsorMailAttachmentSchema.extend({fileHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type FrozenSponsorMailAttachment=z.infer<typeof frozenSchema>;
export function sponsorMailAttachmentProjection(row:any):SponsorMailAttachment{return sponsorMailAttachmentSchema.parse({id:row.id,name:row.name,mime:row.mime,bytes:Number(row.bytes)});}
export function frozenSponsorMailAttachmentProjection(value:unknown):SponsorMailAttachment[]{return z.array(frozenSchema).parse(value||[]).map(({fileHash:_hash,...metadata})=>metadata);}

/** Supported formats retain their exact bytes; no client-supplied path or URL is stored. */
export function prepareSponsorMailAttachment(bytes:Uint8Array,mime:string,name:string){
 if(!bytes.length)throw new CmsError('upload-empty','Kies een bestand.',422);
 if(bytes.length>MAX_SPONSOR_MAIL_ATTACHMENT_BYTES)throw new CmsError('too-large','Kies een bijlage van maximaal 5 MB.',413);
 const input=Buffer.from(bytes),tail=input.subarray(Math.max(0,input.length-1024)).toString('latin1');
 const detected=input.subarray(0,5).toString()==='%PDF-'&&/%%EOF\s*$/.test(tail)?'application/pdf':
  input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':
  input[0]===0xff&&input[1]===0xd8&&input[2]===0xff?'image/jpeg':
  input.subarray(0,4).toString()==='RIFF'&&input.subarray(8,12).toString()==='WEBP'?'image/webp':'';
 if(!detected||mime!==detected)throw new CmsError('upload-type','Kies een geldig PDF-, PNG-, JPG- of WebP-bestand.',422);
 const extension=detected==='application/pdf'?'pdf':detected==='image/jpeg'?'jpg':detected==='image/png'?'png':'webp';
 const basename=name.split(/[\\/]/).pop()||'bijlage',stem=basename.replace(/\.[^.]*$/,'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^[._-]+|[._-]+$/g,'').slice(0,170)||'bijlage';
 return {bytes:input,name:stem+'.'+extension,mime:detected,fileHash:hash(input)};
}
/** Decode image uploads within a fixed pixel bound, without changing their archived bytes. */
export async function validateSponsorMailAttachmentContent(file:ReturnType<typeof prepareSponsorMailAttachment>){
 if(file.mime==='application/pdf')return file;
 try{
  const image=sharp(file.bytes,{limitInputPixels:16_000_000,failOn:'warning'}),metadata=await image.metadata();
  const expected=file.mime==='image/jpeg'?'jpeg':file.mime==='image/png'?'png':'webp';
  if(metadata.format!==expected||!metadata.width||!metadata.height||(metadata.pages||1)>1)throw new Error('Invalid image');
  await image.stats();return file;
 }catch{throw new CmsError('upload-image','Deze afbeelding kan niet veilig worden geopend. Kies een geldige afbeelding van maximaal 16 miljoen pixels.',422);}
}
function requireRead(p:Principal){if(!sponsorStaff(p))throw new CmsError('forbidden','Bijlagen zijn alleen beschikbaar voor sponsorbeheer.',403);}
async function scopeAccess(tx:any,p:Principal,scope:{sponsorId?:string;templateId?:string},write=false){
 if(write)requireWrite(p,'sponsors','update');else requireRead(p);
 if(scope.sponsorId)await requireActiveSponsor(tx,scope.sponsorId);
}
export async function uploadSponsorMailAttachment(request:Request){
 verifyOrigin(request);const scope=scopeSchema.parse(Object.fromEntries(new URL(request.url).searchParams)),actor=await workspaceActor(request.headers);
 await sqlClient().begin(async tx=>{const p=await freshActor(tx,actor);await scopeAccess(tx,p,scope,true);await workspaceRate('sponsor:mail-attachment:'+p.id,30,3600,tx);});
 let name:string;try{name=decodeURIComponent(request.headers.get('x-file-name')||'bijlage');}catch{throw new CmsError('upload-name','De bestandsnaam is ongeldig.',422);}
 const prepared=await validateSponsorMailAttachmentContent(prepareSponsorMailAttachment(await bodyBytes(request,MAX_SPONSOR_MAIL_ATTACHMENT_BYTES),request.headers.get('content-type')?.split(';')[0].toLowerCase()||'',name)),id=randomUUID(),key='sponsorship/mail-attachments/'+id;
 await putObject(key,prepared.bytes,prepared.mime);
 try{return await sqlClient().begin(async tx=>{
  await workspaceLocks(tx);const p=await freshActor(tx,actor);await scopeAccess(tx,p,scope,true);
  if(request.signal.aborted)throw new CmsError('upload-cancelled','De bijlageselectie is geannuleerd.',409);
  await tx`insert into cms_sponsor_mail_attachments(id,sponsor_id,template_id,storage_key,file_hash,bytes,mime,name,created_by) values (${id},${scope.sponsorId||null},${scope.templateId||null},${key},${prepared.fileHash},${prepared.bytes.length},${prepared.mime},${prepared.name},${p.id})`;
  return {attachment:{id,name:prepared.name,mime:prepared.mime,bytes:prepared.bytes.length}};
 });}catch(error){try{const [registered]=await sqlClient()`select id from cms_sponsor_mail_attachments where id=${id}`;if(!registered)await deleteObject(key);}catch{/* Preserve an uncertain committed private upload. */}throw error;}
}
async function attachmentAccess(tx:any,actor:Awaited<ReturnType<typeof workspaceActor>>,id:string,write=false){
 const p=await freshActor(tx,actor);if(write)requireWrite(p,'sponsors','update');else requireRead(p);
 const [row]=await tx`select * from cms_sponsor_mail_attachments where id=${id}::uuid`;
 if(!row)throw new CmsError('missing','Deze bijlage bestaat niet.',404);
 if(row.sponsor_id)await requireActiveSponsor(tx,row.sponsor_id);return row;
}
export async function downloadSponsorMailAttachment(request:Request,id:string){
 z.string().uuid().parse(id);const actor=await workspaceActor(request.headers),row=await sqlClient().begin(tx=>attachmentAccess(tx,actor,id));
 const bytes=await getObject(row.storage_key);if(bytes.length!==Number(row.bytes)||hash(bytes)!==row.file_hash)throw new CmsError('file-integrity','De bijlage kon niet worden gecontroleerd.',409);
 await sqlClient().begin(tx=>attachmentAccess(tx,actor,id));
 return new Response(bytes as BodyInit,{headers:{'Content-Type':row.mime,'Content-Disposition':'attachment; filename="'+row.name+'"','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}});
}
/** Removing availability never destroys bytes referenced by an archived send. */
export async function removeSponsorMailAttachment(request:Request,id:string){
 verifyOrigin(request);z.string().uuid().parse(id);const actor=await workspaceActor(request.headers);
 await sqlClient().begin(async tx=>{await workspaceLocks(tx);await attachmentAccess(tx,actor,id,true);await tx`update cms_sponsor_mail_attachments set removed_at=coalesce(removed_at,now()) where id=${id}::uuid`;});return {ok:true};
}
/** Called under command locks; every stored template reference is resolved from the private registry. */
export async function validateSponsorTemplateAttachments(tx:any,attachments:unknown):Promise<SponsorMailAttachment[]>{
 const metadata=sponsorMailAttachmentsSchema.parse(attachments||[]),result:SponsorMailAttachment[]=[];
 for(const item of metadata){const [row]=await tx`select * from cms_sponsor_mail_attachments where id=${item.id}::uuid and template_id is not null and removed_at is null`;if(!row)throw new CmsError('attachment-scope','Deze templatebijlage is verwijderd of niet beschikbaar als templatebijlage.',422);const actual=sponsorMailAttachmentProjection(row);if(!isDeepStrictEqual(item,actual))throw new CmsError('attachment-metadata','De bijlagegegevens zijn gewijzigd. Upload het bestand opnieuw.',422);result.push(actual);}return result;
}
async function selectedTemplate(tx:any,sponsorId:string,target:{proposalId?:string;agreementId?:string}){
 const [record]=await tx`select data,sponsor_id from cms_sponsor_records where id=${target.agreementId||target.proposalId||''} and kind=${target.agreementId?'agreements':'proposals'}`;
 if(!record||record.sponsor_id!==sponsorId)throw new CmsError('attachment-scope','Het document hoort niet bij deze sponsor.',403);
 const captured=!!target.agreementId||record.data.status!=='draft',templateId=captured?record.data.snapshot?.contract?.templateId:record.data.templateId;
 // Historical documents use their captured template. Drafts without an explicit
 // choice follow the same first-active/default template order as contract rendering.
 if(captured&&!templateId)return [] as SponsorMailAttachment[];
 const rows=await tx`select id,data from cms_sponsor_records where kind='contractTemplates' order by created_at desc,id`,builtin=createDefaultSponsorContractTemplate();
 const templates=rows.map((row:any)=>({...row.data,id:row.id}));if(!templates.some((row:any)=>row.id===builtin.id))templates.unshift(builtin);
 const template=templates.find((row:any)=>(captured||row.active)&&(!templateId||row.id===templateId));
 return sponsorMailAttachmentsSchema.parse(template?.attachments||[]);
}
export async function defaultSponsorMailAttachments(tx:any,sponsorId:string,target:{proposalId?:string;agreementId?:string}){
 const defaults=await selectedTemplate(tx,sponsorId,target),result:SponsorMailAttachment[]=[];
 for(const item of defaults){const [row]=await tx`select * from cms_sponsor_mail_attachments where id=${item.id}::uuid and template_id is not null and removed_at is null`;if(row)result.push(sponsorMailAttachmentProjection(row));}return result;
}
/** Freeze IDs, names, exact byte counts and hashes before queuing. Later template edits cannot change mail. */
export async function freezeSponsorMailAttachments(tx:any,sponsorId:string,target:{proposalId?:string;agreementId?:string},attachmentIds?:string[]):Promise<FrozenSponsorMailAttachment[]>{
 const defaults=await selectedTemplate(tx,sponsorId,target),allowed=new Set(defaults.map(row=>row.id)),ids=sponsorMailAttachmentIdsSchema.parse(attachmentIds===undefined?defaults.map(row=>row.id):attachmentIds),frozen:FrozenSponsorMailAttachment[]=[];
 for(const id of ids){const [row]=await tx`select * from cms_sponsor_mail_attachments where id=${id}::uuid and removed_at is null`;
  if(!row||row.sponsor_id!==sponsorId&&!(row.template_id&&allowed.has(id)))throw new CmsError('attachment-scope','Kies bijlagen van deze sponsor of uit de geselecteerde template.',422);
  frozen.push({...sponsorMailAttachmentProjection(row),fileHash:row.file_hash});
 }
 sponsorMailAttachmentsSchema.parse(frozen.map(({fileHash:_hash,...metadata})=>metadata));return frozen;
}
export async function frozenSponsorMailAttachmentSources(tx:any,sponsorId:string,value:unknown){
 const entries=z.array(frozenSchema).max(5).parse(value||[]);sponsorMailAttachmentsSchema.parse(entries.map(({fileHash:_hash,...metadata})=>metadata));
 const result:{entry:FrozenSponsorMailAttachment;storageKey:string}[]=[];
 for(const entry of entries){const [row]=await tx`select * from cms_sponsor_mail_attachments where id=${entry.id}::uuid`;
  if(!row||row.sponsor_id!==null&&row.sponsor_id!==sponsorId||!isDeepStrictEqual({...sponsorMailAttachmentProjection(row),fileHash:row.file_hash},entry))throw new CmsError('attachment-integrity','De vaste bijlageregistratie kon niet worden gecontroleerd.',409);
  result.push({entry,storageKey:row.storage_key});
 }return result;
}
/** Fetch sealed bytes independently of a write transaction; validate registrations again before sending. */
export async function fetchFrozenSponsorMailAttachments(sources:Awaited<ReturnType<typeof frozenSponsorMailAttachmentSources>>){
 const result:{filename:string;content:string}[]=[];
 for(const {entry,storageKey} of sources){
  const bytes=await getObject(storageKey);if(bytes.length!==entry.bytes||hash(bytes)!==entry.fileHash)throw new CmsError('attachment-integrity','Een vaste bijlage kon niet worden gecontroleerd.',409);
  result.push({filename:entry.name,content:Buffer.from(bytes).toString('base64')});
 }return result;
}
export async function frozenSponsorMailAttachments(tx:any,sponsorId:string,value:unknown){return fetchFrozenSponsorMailAttachments(await frozenSponsorMailAttachmentSources(tx,sponsorId,value));}
