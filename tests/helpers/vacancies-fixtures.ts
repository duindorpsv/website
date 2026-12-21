import {randomUUID} from 'node:crypto';
import type {ApplicationInput,VacancyContent} from '../../lib/cms/vacancies';

/** Synthetic content only. Never import fixture data from production code. */
export const vacancyFixtureTime='2026-12-03T11:00:00.000Z';
export function vacancyContentFixture(patch:Partial<VacancyContent>={}):VacancyContent{
 return {title:'Fictieve ontvangstvrijwilliger',slug:'fictieve-ontvangst-'+randomUUID(),category:'Clubhuis',kind:'incidenteel',hoursLabel:'Twee uur in overleg',hoursMax:2,intro:'Een fictieve rol om de productieprocessen geïsoleerd te controleren.',tasks:['Verwelkom bezoekers.'],offer:['Persoonlijke introductie.'],profile:['Je helpt graag mensen.'],location:'Fictief sportpark',scheduleLabel:'In overleg',image:'/assets/team.png',positions:1,duo:false,featured:false,closesAt:'2099-12-31',contactName:'Fictieve coördinator',contactRole:'Vrijwilligerscoördinatie',contactEmail:'coordinator@example.invalid',committeeLabel:'Fictieve ontvangstcommissie',requiresAppointment:false,...patch};
}
export function vacancyApplicationFixture(patch:Partial<ApplicationInput>={}):ApplicationInput{
 return {kind:'application',name:'Robin Voorbeeld',email:'robin@example.invalid',phone:'',motivation:'Ik wil graag kennismaken.',availability:'Dinsdagavond',poolConsent:false,privacyAccepted:true,operationId:randomUUID(),...patch};
}
