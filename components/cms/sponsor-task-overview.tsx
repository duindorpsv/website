'use client';

import {useMemo} from 'react';
import {Building2,ChevronRight,ClipboardCheck} from 'lucide-react';
import {getSponsorTaskExecutionStatus} from '@/lib/cms/sponsor-action-overview';
import type {SponsorTask,SponsorshipState} from '@/lib/cms/sponsorship-types';
import {Pagination,usePagination} from './pagination';
import {RecordAction} from './record-action';
import './sponsor-task-overview.css';

export type SponsorTaskFilter='open'|'done'|'all';
type SponsorTaskGroup={sponsorId:string;name:string;tasks:SponsorTask[]};
const dateLabel=(value:string)=>value?new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric'}).format(new Date(value)):'Geen uiterste datum';

export function SponsorTaskOverview({data,filter,onFilterChange,accountName,onToggle,onDetails,disabled=false}:{
 data:SponsorshipState;
 filter:SponsorTaskFilter;
 onFilterChange:(filter:SponsorTaskFilter)=>void;
 accountName:(id:string)=>string|undefined;
 onToggle:(task:SponsorTask)=>void|Promise<void>;
 onDetails:(task:SponsorTask)=>void;
 disabled?:boolean;
}){
 const executionStatuses=useMemo(()=>new Map(data.tasks.map(task=>[task.id,getSponsorTaskExecutionStatus(data,task)])),[data]);
 const readyOpen=data.tasks.filter(task=>task.status!=='done'&&executionStatuses.get(task.id)==='ready');
 const done=data.tasks.filter(task=>task.status==='done');
 const visible=filter==='open'?readyOpen:filter==='done'?done:data.tasks;
 const groups=useMemo(()=>{
  const grouped=new Map<string,SponsorTaskGroup>();
  for(const task of visible){
   let group=grouped.get(task.sponsorId);
   if(!group){group={sponsorId:task.sponsorId,name:data.sponsors.find(sponsor=>sponsor.id===task.sponsorId)?.name||'Onbekende sponsor',tasks:[]};grouped.set(task.sponsorId,group);}
   group.tasks.push(task);
  }
  return [...grouped.values()].sort((a,b)=>a.name.localeCompare(b.name,'nl')||a.sponsorId.localeCompare(b.sponsorId));
 },[visible,data.sponsors]);
 const pagination=usePagination(groups,filter);
 return <>
  <div className="sb-subnav sb-task-filters" aria-label="Afspraken filteren">
   <button type="button" aria-pressed={filter==='open'} onClick={()=>onFilterChange('open')}>Nog te doen ({readyOpen.length})</button>
   <button type="button" aria-pressed={filter==='done'} onClick={()=>onFilterChange('done')}>Uitgevoerd ({done.length})</button>
   <button type="button" aria-pressed={filter==='all'} onClick={()=>onFilterChange('all')}>Alle afspraken ({data.tasks.length})</button>
  </div>
  <p className="sb-task-selection">{visible.length} {visible.length===1?'afspraak':'afspraken'} bij {groups.length} {groups.length===1?'sponsor':'sponsors'}{filter==='open'&&' · Ondertekend en betaald'}</p>
  <section className="sb-panel sb-task-groups" aria-label="Uitvoeringsafspraken per sponsor">
   {pagination.items.map(group=>{
    const open=group.tasks.filter(task=>task.status!=='done'&&executionStatuses.get(task.id)==='ready').length;
    const completed=group.tasks.filter(task=>task.status==='done').length;
    const payments=group.tasks.filter(task=>task.status!=='done'&&executionStatuses.get(task.id)==='awaiting-payment').length;
    const concepts=group.tasks.filter(task=>task.status!=='done'&&executionStatuses.get(task.id)==='concept').length;
    const summary=[open&&`${open} nog te doen`,payments&&`${payments} ${payments===1?'wacht':'wachten'} op betaling`,completed&&`${completed} uitgevoerd`,concepts&&`${concepts} ${concepts===1?'concept':'concepten'}`].filter(Boolean).join(' · ');
    return <details className="sb-task-group" key={group.sponsorId}>
     <summary className="sb-task-group-heading"><span className="sb-task-group-icon"><Building2 size={18} aria-hidden="true"/></span><span className="sb-task-group-name"><strong>{group.name}</strong><small>{summary}</small></span><span className="sb-task-group-count">{group.tasks.length} {group.tasks.length===1?'afspraak':'afspraken'}</span><ChevronRight className="sb-task-group-chevron" size={17} aria-hidden="true"/></summary>
     <ul className="sb-task-items" aria-label={`Afspraken ${group.name}`}>
      {group.tasks.map(task=>{
       const executionStatus=executionStatuses.get(task.id);
       const agreement=data.agreements.find(row=>row.id===task.agreementId&&row.sponsorId===task.sponsorId);
       return <li className="sb-task-item" key={task.id}>
        <RecordAction action={task.status==='done'?'reopen':'complete'} disabled={disabled} className={`sb-fulfilment-check ${task.status==='done'?'done':''}`} label={`${task.title} ${task.status==='done'?'heropenen':'afronden'}`} onClick={async()=>{await onToggle(task);}}/>
        <div className="sb-task-item-main"><strong>{task.title}</strong><small>{accountName(task.ownerId)||'Nog niet toegewezen'} · {dateLabel(task.dueDate)}{agreement&&` · ${agreement.number}`}</small>{task.note&&<p>{task.note}</p>}<span className="sb-task-statuses"><span className={`sb-badge ${task.status==='done'?'green':executionStatus==='awaiting-payment'?'amber':executionStatus==='ready'&&task.status==='in-progress'?'blue':''}`}>{task.status==='done'?'Uitgevoerd':executionStatus==='concept'?'Concept':executionStatus==='awaiting-payment'?'Wacht op betaling':task.status==='in-progress'?'In uitvoering':'Te doen'}</span></span></div>
        <RecordAction action="details" disabled={disabled} label={`Details ${task.title}`} onClick={()=>onDetails(task)}/>
       </li>;
      })}
     </ul>
    </details>;
   })}
   {!groups.length&&<div className="sb-empty"><ClipboardCheck size={29} aria-hidden="true"/><h3>Geen afspraken in deze selectie</h3><p>{filter==='open'?'Hier staan openstaande afspraken waarvan de overeenkomst is ondertekend en alle facturen zijn betaald. Afspraken die wachten op betaling of ondertekening vind je bij Alle afspraken.':filter==='done'?'Afgeronde afspraken verschijnen hier.':'Na ondertekening worden de uitvoeringsafspraken klaargezet.'}</p></div>}
  </section>
  <Pagination label="Sponsors met afspraken" {...pagination}/>
 </>;
}
