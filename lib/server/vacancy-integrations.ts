import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {activitySchema,planningInstant,validPlanningDate} from '../cms/planning';
import {completeVacancyPlacement,getPublicVacancy,type VacancyWorkspace} from '../cms/vacancies';
import {directoryPersonTemplate,directoryProfileTemplate} from '../cms/directory';
import {directorySchema} from '../cms/directory-schema';
import {has} from './permissions';
import {CmsError} from './errors';
import {mutate,validateCandidate} from './records';
import {assertVacancyVersion,requireVacancyApplication,type VacancyContext} from './vacancy-access';
import {appendVacancyEvent} from './vacancy-store';
import {vacancyTransaction,vacancyTransactionForActor} from './vacancy-workspace';
import {saveVacancyMessage,queueStoredVacancyMessage} from './vacancy-mail';

const operation={operationId:z.string().uuid(),id:z.string().min(1).max(191),expectedVersion:z.number().int().min(1)};
const meeting=z.object({...operation,command:z.literal('meeting'),input:z.object({date:z.string().refine(validPlanningDate,'Kies een geldige datum.'),startTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),locationIds:z.array(z.string().min(1).max(191)).max(10).default([]),occurrence:z.enum(['earlier','later','reject']).default('reject'),expectedActivityVersion:z.number().int().min(0).optional()}).strict()}).strict();
const placement=z.object({...operation,command:z.literal('placement'),input:z.object({existingPersonId:z.string().min(1).max(191).optional(),startDate:z.string().refine(validPlanningDate,'Kies een geldige startdatum.'),appointmentConfirmed:z.boolean(),appointmentReference:z.string().trim().max(500).optional()}).strict()}).strict();
const saveMessage=z.object({...operation,command:z.literal('save-message'),input:z.object({deliveryId:z.string().uuid().optional(),deliveryVersion:z.number().int().min(1).optional(),kind:z.enum(['follow-up','meeting-invitation','welcome','pool-contact']).default('follow-up'),subject:z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/),body:z.string().trim().min(1).max(10000)}).strict()}).strict();
const sendMessage=z.object({...operation,command:z.literal('send-message'),input:z.object({deliveryId:z.string().uuid(),deliveryVersion:z.number().int().min(1)}).strict()}).strict();
export const vacancyIntegrationInput=z.discriminatedUnion('command',[meeting,placement,saveMessage,sendMessage]);
type Integration=z.infer<typeof vacancyIntegrationInput>;
const directoryRight=(context:VacancyContext,action:string)=>has(context.p,'directory',action)||has(context.p,'directory','manage');
function application(state:VacancyWorkspace,id:string){const row=state.applications.find(row=>row.id===id);if(!row||row.anonymizedAt)throw new CmsError('missing','Dit kandidaatdossier is niet beschikbaar.',404);return row;}
function authorizeIntegration(context:VacancyContext,state:VacancyWorkspace,input:Integration){
 const row=application(state,input.id);
 requireVacancyApplication(context,state,row,['save-message','send-message'].includes(input.command)?'mail':'update');
 if(input.command==='meeting'){
  const vacancy=state.vacancies.find(v=>v.id===row.vacancyId),scope={teamId:vacancy?.teamId||''};
  if(!has(context.p,'pages','read',scope)||!has(context.p,'pages',row.meeting?.activityId?'update':'create',scope))throw new CmsError('forbidden','Een kennismaking vereist actuele rechten voor de jaaragenda.',403);
 }
 if(input.command==='placement'&&(context.p.teamScoped||!directoryRight(context,'read')||!directoryRight(context,'create')))throw new CmsError('forbidden','Een plaatsing vereist rechten om personen en clubfuncties in het register aan te maken.',403);
}
async function stageMeeting(tx:any,context:VacancyContext,state:VacancyWorkspace,input:z.infer<typeof meeting>){
 const row=application(state,input.id);assertVacancyVersion(row,input.expectedVersion);
 if(['started','closed','withdrawn','no-match'].includes(row.status))throw new CmsError('vacancy-meeting-closed','Plan geen kennismaking bij een afgeronde reactie.',422);
 if(!row.assigneeId)throw new CmsError('vacancy-assignee','Wijs eerst een behandelaar toe.',422);
 const minutes=Number(input.input.startTime.slice(0,2))*60+Number(input.input.startTime.slice(3));
 if(minutes>=23*60+30)throw new CmsError('vacancy-meeting-time','Kies een begintijd vóór 23:30 voor een kennismaking van 30 minuten.',422);
 const end=minutes+30,endTime=String(Math.floor(end/60)).padStart(2,'0')+':'+String(end%60).padStart(2,'0');
 let instant:string;try{instant=planningInstant(input.input.date+'T'+input.input.startTime,input.input.occurrence);const finish=planningInstant(input.input.date+'T'+endTime,input.input.occurrence);if(Date.parse(finish)-Date.parse(instant)!==30*60000)throw new Error('DST transition');}catch{throw new CmsError('vacancy-meeting-time','Dit lokale tijdstip bestaat niet, is dubbelzinnig of kruist de klokverzetting. Kies een ander moment of expliciet de eerste/tweede tijd.',422);}
 const activityId=row.meeting?.activityId||row.meetingActivityId||randomUUID();
 const [old]=await tx`select * from cms_records where id=${activityId} for update`;
 if(old&&(old.module!=='activities'||old.deleted_at||old.live||!['draft','planned'].includes(old.status)||old.draft.status!=='planned'||old.draft.public||old.draft.source!=='manual'))throw new CmsError('vacancy-meeting-conflict','Het gekoppelde agenda-item is elders verwerkt. Controleer het in de jaaragenda.',409);
 if(old&&input.input.expectedActivityVersion!==old.version)throw new CmsError('vacancy-meeting-conflict','Het agenda-item is elders gewijzigd. Je invoer blijft open; laad de actuele versie om te vergelijken.',409,{activityVersion:old.version});
 const vacancy=state.vacancies.find(v=>v.id===row.vacancyId);
 const [assignee]=await tx`select a.person_id from cms_person_accounts a join cms_records r on r.id=a.person_id where a.user_id=${row.assigneeId} and r.deleted_at is null`;
 const activity=activitySchema.parse({id:activityId,title:'Kennismaking vrijwilligers · '+row.reference,type:'meeting',date:input.input.date,startTime:input.input.startTime,endTime,locationIds:input.input.locationIds,personIds:assignee?[assignee.person_id]:[],committeeIds:vacancy?.committeeId?[vacancy.committeeId]:[],teamIds:vacancy?.teamId?[vacancy.teamId]:[],public:false,description:'Privé kennismaking voor vrijwilligersreactie '+row.reference+'. Afspraak eerst afstemmen; uitnodigen is een afzonderlijke handeling.',status:'planned',source:'manual',occurrence:input.input.occurrence});
 await mutate(context.p,[{module:'activities',id:activityId,expectedVersion:old?.version||0,action:'save',data:activity}], 'vacancy-meeting:'+input.operationId,input.operationId,tx);
 row.meeting={activityId,date:activity.date,startTime:activity.startTime,endTime,instant,locationIds:activity.locationIds,activityVersion:(old?.version||0)+1,occurrence:input.input.occurrence};
 row.meetingActivityId=activityId;row.meetingAt=instant;row.status='meeting';row.nextAction='Kennismaking afstemmen en uitnodiging versturen';row.nextActionAt=instant;row.updatedAt=new Date().toISOString();row.version++;
 appendVacancyEvent(state,row.id,context.p.id,'meeting','Privé agendaconcept '+(old?'bijgewerkt':'aangemaakt')+' voor '+input.input.date+' om '+input.input.startTime+'. Er is geen uitnodiging verstuurd.');
 return {recordId:row.id};
}
async function stagePlacement(tx:any,context:VacancyContext,state:VacancyWorkspace,input:z.infer<typeof placement>){
 const row=application(state,input.id);assertVacancyVersion(row,input.expectedVersion);
 const vacancy=state.vacancies.find(v=>v.id===row.vacancyId);
 if(!vacancy)throw new CmsError('vacancy-required','Koppel de reactie eerst aan een concrete vacature.',422);
 const live=getPublicVacancy(state,vacancy.id);
 if(!live||vacancy.filled>=live.positions||vacancy.recruitment==='filled')throw new CmsError('vacancy-capacity-conflict','De vacature is inmiddels gesloten of alle plekken zijn ingevuld. Je invoer blijft behouden; laad de actuele stand.',409);
 const appointmentRequired=[vacancy.live,row.vacancySnapshot,row.sourceVacancySnapshot].some(content=>content?.category==='Bestuur'||content?.requiresAppointment);
 if(appointmentRequired&&!input.input.appointmentConfirmed)throw new CmsError('vacancy-appointment','Bevestig eerst dat de benoeming voor deze bestuursfunctie is vastgelegd.',422);
 const [prior]=await tx`select id from cms_vacancy_placements where application_id=${row.id}`;
 if(prior)throw new CmsError('vacancy-placement-exists','Deze reactie heeft al een plaatsing.',409);
 const [existing]=input.input.existingPersonId?await tx`select r.* from cms_records r left join cms_directory_profiles d on d.person_id=r.id where r.id=${input.input.existingPersonId} and r.module='people' and r.deleted_at is null and coalesce(d.data->>'status','active')<>'archived' for update of r`:[];
 if(input.input.existingPersonId&&!existing)throw new CmsError('vacancy-person','De gekozen persoon is niet beschikbaar.',422);
 const personId=existing?.id||randomUUID();
 completeVacancyPlacement(state,row.id,{personId,startDate:input.input.startDate,appointmentConfirmed:input.input.appointmentConfirmed},context.p.id);
 if(!existing){
  const person=validateCandidate('people',{...directoryPersonTemplate(personId),name:row.name,email:row.email,phone:row.phone});
  const profile={...directoryProfileTemplate(personId),labels:['volunteer']};
  const clean=directorySchema.innerType().shape.profiles.parse([profile])[0];
  await tx`insert into cms_records(id,module,title,draft,status) values (${personId},'people',${person.name},${tx.json(person)},'draft')`;
  await tx`insert into cms_directory_profiles(person_id,data) values (${personId},${tx.json(clean)})`;
  await tx`insert into cms_revisions(id,record_id,version,snapshot,label,actor_id) values (${randomUUID()},${personId},1,${tx.json(person)},'Privaat persoonsdossier vanuit vrijwilligersplaatsing',${context.p.id})`;
 }
 // An existing person's public and private contact choices are never overwritten.
 const [committee]=vacancy.committeeId?await tx`select * from cms_records where id=${vacancy.committeeId} and module='committees' and deleted_at is null and draft->>'active'='true' for update`:[];
 if(vacancy.committeeId&&!committee)throw new CmsError('vacancy-committee','De gekoppelde commissie is niet beschikbaar.',422);
 const functionId='vacancy-function-'+row.id,kind=vacancy.live?.category==='Bestuur'?'board':committee?'committee':/trainer/i.test(vacancy.live?.title||vacancy.title)?'trainer':/teamouder|teammanager/i.test(vacancy.live?.title||vacancy.title)?'manager':'volunteer';
 const assignment={id:functionId,personId,kind,name:vacancy.live?.title||vacancy.title,teamId:vacancy.teamId||'',committeeId:committee?.id||'',startsAt:input.input.startDate,endsAt:''};
 const cleanAssignment=directorySchema.innerType().shape.assignments.parse([assignment])[0];
 await tx`insert into cms_directory_assignments(id,person_id,data) values (${functionId},${personId},${tx.json(cleanAssignment)})`;
 if(committee&&!(committee.draft.members||[]).some((m:any)=>m.personId===personId)){
  const data={...committee.draft,members:[...(committee.draft.members||[]),{personId,role:assignment.name}]};
  await mutate(context.p,[{module:'committees',id:committee.id,expectedVersion:committee.version,action:'save',data}],'vacancy-placement:'+input.operationId,input.operationId,tx);
 }
 await tx`insert into cms_vacancy_placements(id,application_id,vacancy_id,person_id,function_id,start_date,appointment_confirmed,appointment_reference,actor_id) values (${randomUUID()}::uuid,${row.id},${vacancy.id},${personId},${functionId},${input.input.startDate},${input.input.appointmentConfirmed},${input.input.appointmentReference||null},${context.p.id})`;
 await tx`insert into cms_directory_events(id,person_id,actor_id,action) values (${randomUUID()},${personId},${context.p.id},'Clubfunctie vanuit vrijwilligersplaatsing vastgelegd')`;
 return {recordId:row.id};
}
function recipes(input:Integration){
 const authorize=(context:VacancyContext,state:VacancyWorkspace)=>authorizeIntegration(context,state,input);
 const recipe=async(tx:any,context:VacancyContext,state:VacancyWorkspace)=>{
  if(input.command==='meeting')return stageMeeting(tx,context,state,input);
  if(input.command==='placement')return stagePlacement(tx,context,state,input);
  const row=application(state,input.id);assertVacancyVersion(row,input.expectedVersion);
  if(input.command==='save-message')await saveVacancyMessage(tx,context,state,row,input.input);
  else await queueStoredVacancyMessage(tx,context,state,row,input.input);
  return {recordId:row.id};
 };
 return {authorize,recipe};
}
export async function writeVacancyIntegration(request:Request,value:unknown){const input=vacancyIntegrationInput.parse(value),{authorize,recipe}=recipes(input);return vacancyTransaction(request,input,authorize,recipe);}
export async function executeVacancyIntegration(userId:string,value:unknown,transaction?:any){const input=vacancyIntegrationInput.parse(value),{authorize,recipe}=recipes(input);return vacancyTransactionForActor(userId,input,authorize,recipe,transaction);}
