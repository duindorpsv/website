import {z} from 'zod';

export const MAX_SPONSOR_MAIL_ATTACHMENTS=5;
export const MAX_SPONSOR_MAIL_ATTACHMENT_BYTES=5*1024*1024;
export const MAX_SPONSOR_MAIL_ATTACHMENTS_BYTES=10*1024*1024;
export const SPONSOR_MAIL_ATTACHMENT_MIMES=['application/pdf','image/png','image/jpeg','image/webp'] as const;
export const sponsorMailAttachmentSchema=z.object({id:z.string().uuid(),name:z.string().min(1).max(180).regex(/^[a-zA-Z0-9._-]+$/),mime:z.enum(SPONSOR_MAIL_ATTACHMENT_MIMES),bytes:z.number().int().positive().max(MAX_SPONSOR_MAIL_ATTACHMENT_BYTES)}).strict();
export type SponsorMailAttachment=z.infer<typeof sponsorMailAttachmentSchema>;
export const sponsorMailAttachmentsSchema=z.array(sponsorMailAttachmentSchema).max(MAX_SPONSOR_MAIL_ATTACHMENTS).refine(rows=>new Set(rows.map(row=>row.id)).size===rows.length,'Kies elke bijlage maar één keer.').refine(rows=>rows.reduce((sum,row)=>sum+row.bytes,0)<=MAX_SPONSOR_MAIL_ATTACHMENTS_BYTES,'Kies samen maximaal 10 MB aan extra bijlagen.');
export const sponsorMailAttachmentIdsSchema=z.array(z.string().uuid()).max(MAX_SPONSOR_MAIL_ATTACHMENTS).refine(ids=>new Set(ids).size===ids.length,'Kies elke bijlage maar één keer.');
