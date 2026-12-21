import type {VacancyApplication,VacancySettings} from './vacancies';

/** Plain text templates keep form input literal, including in the provider's HTML view. */
export function vacancyReceiptTemplate(application:Pick<VacancyApplication,'name'|'reference'|'vacancyTitle'|'vacancySnapshot'>,settings:VacancySettings){
 const contact=application.vacancySnapshot?.contactEmail;
 return {subject:'Duindorp SV · je reactie is ontvangen',body:[`Beste ${application.name},`,'',`Bedankt voor je reactie op “${application.vacancyTitle}”. Je reactie is opgeslagen onder ${application.reference}.`,settings.replyDays?`We streven ernaar binnen ${settings.replyDays} dagen contact met je op te nemen.`:'De club neemt contact met je op.', '',contact?`Wil je iets wijzigen of je reactie intrekken? Mail naar ${contact} en vermeld ${application.reference}.`:`Wil je iets wijzigen of je reactie intrekken? Neem contact op met de club en vermeld ${application.reference}.`,'','Met sportieve groet,','Duindorp SV'].join('\n')};
}
export function vacancyStaffTemplate(reference:string,baseUrl:string,reminder=false){
 return {subject:reminder?'Duindorp SV · openstaande vrijwilligersactie':'Duindorp SV · nieuwe vrijwilligersreactie',body:[reminder?'Er staat een vrijwilligersactie voor je open.':'Er is een nieuwe vrijwilligersreactie ontvangen.',`Referentie: ${reference}`,'','Bekijk de actuele reactie in de beveiligde backoffice:',new URL('/beheer#vacatures',baseUrl).href,'','Duindorp SV'].join('\n')};
}
