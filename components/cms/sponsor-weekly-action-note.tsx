'use client';

import {ArrowRight,ClipboardList} from 'lucide-react';
import type {SponsorWeeklyActionNote as NoteData} from '@/lib/cms/sponsor-weekly-note';
import {MailDeliveryStatus} from './provider-delivery-status';
import './sponsor-weekly-action-note.css';

const dayFormat=new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric'});
const timeFormat=new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
function day(value:string){const date=new Date(value+'T12:00:00Z');return Number.isFinite(date.getTime())?dayFormat.format(date):'';}
function acceptedAt(value:string){const date=new Date(value);return Number.isFinite(date.getTime())?timeFormat.format(date):'';}

/** This personal projection contains only currently assigned, unfinished actions. */
export function SponsorWeeklyActionNote({reminder,onOpenTasks}:{reminder?:NoteData;onOpenTasks:()=>void}){
 if(!reminder?.actions.length)return null;
 const week=day(reminder.weekStart),sent=reminder.acceptedAt?acceptedAt(reminder.acceptedAt):'';
 return <section className="sb-panel sb-weekly-note" aria-label="Jouw wekelijkse sponsoracties">
  <header className="sb-weekly-note-head">
   <div className="sb-weekly-note-heading"><ClipboardList size={19} aria-hidden="true"/><div><h3>Jouw wekelijkse sponsoracties</h3>{week&&<p>Week van <time dateTime={reminder.weekStart}>{week}</time></p>}</div></div>
   <MailDeliveryStatus status={reminder.mailStatus} compact contextLabel={'Wekelijkse herinnering'+(sent?' · Verzonden op '+sent:'')}/>
  </header>
  <div className="sb-weekly-note-body">
   <p>Deze bevestigde sponsorafspraken staan nog voor je open.</p>
   <ul>{reminder.actions.map(action=><li key={action.taskId}><span><strong>{action.sponsorName}</strong> · {action.title}</span>{action.dueDate&&day(action.dueDate)&&<small>Uiterlijk <time dateTime={action.dueDate}>{day(action.dueDate)}</time></small>}</li>)}</ul>
   <button type="button" className="sb-text-button" onClick={onOpenTasks}>Bekijk uitvoering <ArrowRight size={13} aria-hidden="true"/></button>
  </div>
 </section>;
}
