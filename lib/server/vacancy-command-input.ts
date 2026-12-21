import {z} from 'zod';
import {vacancyCategories} from '../cms/vacancies';
const line=z.string().trim().min(1).max(2000);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v+'T12:00:00Z'))&&new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v);
export const vacancyContentInput=z.object({title:z.string().trim().min(1).max(200),slug:z.string().max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),category:z.enum(vacancyCategories as ['Bestuur','Jeugd','Voetbal','Clubhuis','Evenementen','Communicatie']),kind:z.enum(['structureel','tijdelijk','incidenteel']),hoursLabel:z.string().max(200),hoursMax:z.number().min(0).max(80),intro:z.string().max(10000),tasks:z.array(line).max(50),offer:z.array(line).max(50),profile:z.array(line).max(50),location:z.string().max(300),scheduleLabel:z.string().max(500),image:z.string().max(1000).refine(v=>!v||/^\/(?!\/)/.test(v)||/^https:\/\//.test(v)),positions:z.number().int().min(1).max(100),duo:z.boolean(),featured:z.boolean(),closesAt:z.union([day,z.literal('')]),contactName:z.string().max(200),contactRole:z.string().max(200),contactEmail:z.union([z.string().email().max(254),z.literal('')]),committeeLabel:z.string().max(200),requiresAppointment:z.boolean()}).strict();
const nullableTerm=z.number().int().min(1).max(3650).nullable();
export const vacancySettingsInput=z.object({replyDays:nullableTerm,retentionDays:nullableTerm,poolDays:nullableTerm,defaultOwnerId:z.string().max(150),notificationEmail:z.union([z.string().email().max(254),z.literal('')]),remindersEnabled:z.boolean()}).strict();
export const vacancyOperationInput=z.object({operationId:z.string().uuid(),expectedVersion:z.number().int().min(0)});
const base=vacancyOperationInput.extend({id:z.string().min(1).max(150)});
const empty=z.object({}).strict();
const patch=z.object({status:z.enum(['new','contacted','meeting','agreed','closed','withdrawn','no-match']).optional(),assigneeId:z.string().max(150).optional(),nextAction:z.string().max(1000).optional(),nextActionAt:z.union([day,z.string().datetime({offset:true}),z.literal('')]).optional(),phone:z.string().max(40).optional(),availability:z.string().max(1500).optional(),vacancyId:z.string().max(150).optional(),poolConsent:z.literal(false).optional()}).strict();
export const vacancyCommandInput=z.discriminatedUnion('command',[
 vacancyOperationInput.extend({command:z.literal('save-vacancy'),id:z.string().max(150).optional(),input:z.object({content:vacancyContentInput,ownerId:z.string().max(150),backupId:z.string().max(150),committeeId:z.string().max(150),teamId:z.string().max(150).optional(),action:z.enum(['save','review','publish','schedule']).optional(),publishAt:z.string().max(40).optional()}).strict()}).strict(),
 base.extend({command:z.literal('review-vacancy'),input:empty}).strict(),
 base.extend({command:z.literal('publish-vacancy'),input:z.object({publishAt:z.string().max(40)}).strict()}).strict(),
 base.extend({command:z.literal('recruitment-vacancy'),input:z.object({recruitment:z.enum(['open','paused','filled','closed'])}).strict()}).strict(),
 base.extend({command:z.literal('archive-vacancy'),input:empty}).strict(),
 base.extend({command:z.literal('update-application'),input:z.object({patch}).strict()}).strict(),
 base.extend({command:z.literal('add-note'),input:z.object({text:z.string().trim().min(1).max(5000)}).strict()}).strict(),
 vacancyOperationInput.extend({command:z.literal('save-settings'),input:z.object({settings:vacancySettingsInput}).strict()}).strict(),
 base.extend({command:z.literal('toggle-onboarding'),input:z.object({itemId:z.string().max(150),done:z.boolean()}).strict()}).strict(),
 base.extend({command:z.literal('withdraw-application'),input:empty}).strict(),
 base.extend({command:z.literal('anonymize-application'),input:empty}).strict(),
]);
export type VacancyCommand=z.infer<typeof vacancyCommandInput>;
export const publicVacancyApplicationInput=z.object({operationId:z.string().uuid(),vacancyId:z.string().max(150).optional(),vacancyVersion:z.number().int().positive().optional(),kind:z.enum(['application','question','interest']),name:z.string().trim().min(2).max(150),email:z.string().trim().email().max(254).transform(v=>v.toLowerCase()),phone:z.string().trim().max(40).optional(),motivation:z.string().trim().max(5000).optional(),availability:z.string().trim().max(1500).optional(),poolConsent:z.boolean().default(false),privacyAccepted:z.literal(true),website:z.string().max(100).optional()}).strict().superRefine((v,ctx)=>{if(v.kind==='question'&&!v.motivation?.trim())ctx.addIssue({code:z.ZodIssueCode.custom,path:['motivation'],message:'Schrijf je vraag.'});if(v.website)ctx.addIssue({code:z.ZodIssueCode.custom,path:['website'],message:'Deze inzending kan niet worden verwerkt.'});if(v.kind!=='interest'&&!v.vacancyId)ctx.addIssue({code:z.ZodIssueCode.custom,path:['vacancyId'],message:'Kies een vacature.'});});
