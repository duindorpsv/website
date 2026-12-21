'use client';
import {HandHeart,Mail,Clock3,Users} from 'lucide-react';
import {useVacancies} from '@/lib/vacancies-client';
import {getPublicVacancies,vacancyNeedsAttention} from '@/lib/cms/vacancies';
import './vacancies-summary.css';

export function VacanciesSummary({compact=false}:{compact?:boolean}){
 const {workspace,ready,error}=useVacancies();
 if(ready&&!workspace)return null;
 const applications=workspace?.applications||[],fresh=workspace?.summary?.newApplications??applications.filter(row=>row.status==='new').length;
 const attention=workspace?.summary?.overdueApplications??applications.filter(row=>vacancyNeedsAttention(row)).length;
 const unassigned=workspace?.summary?.unassignedInterest??applications.filter(row=>row.kind==='interest'&&!row.assigneeId&&!['started','closed','withdrawn','no-match'].includes(row.status)).length;
 const open=workspace?.summary?.openVacancies??(workspace?getPublicVacancies(workspace).filter(row=>row.canApply).length:0);
 return <section className={`vacancy-summary ${compact?'is-compact':''}`} aria-label="Vacatures en vrijwilligers opvolgen"><span className="vacancy-summary-icon"><HandHeart size={25}/></span><div className="vacancy-summary-copy"><span className="vacancy-summary-eyebrow">MENSEN MAKEN DE CLUB</span><h2>Nieuwe handen. Een warm welkom.</h2><p>{error?'De werkvoorraad kon niet worden opgehaald.':ready?`${open} open vacatures · houd iedere kennismaking in beeld.`:'De vrijwilligerswerkvoorraad wordt geladen.'}</p></div><div className="vacancy-summary-counts"><span><Mail size={17}/><b>{ready?fresh:'–'}</b> nieuw</span><span className={attention?'needs-action':''}><Clock3 size={17}/><b>{ready?attention:'–'}</b> opvolgen</span><span className={unassigned?'needs-action':''}><Users size={17}/><b>{ready?unassigned:'–'}</b> onverdeeld</span></div><a className="cms-button" href="#vacatures">Open de werkvoorraad</a></section>;
}
