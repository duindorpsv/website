'use client';

import {useEffect,useRef,useState,type ButtonHTMLAttributes} from 'react';
import {Popover} from 'radix-ui';
import {Banknote,Check,Copy,CreditCard,Download,Eye,FileSignature,FolderOpen,History,List,Mail,Pencil,Trash2,X} from 'lucide-react';
import './record-action.css';

const actionIcons={edit:Pencil,delete:Trash2,email:Mail,agreement:FileSignature,view:Eye,dossier:FolderOpen,payment:CreditCard,ledger:Banknote,history:History,renew:Copy,details:List,download:Download,complete:Check,reopen:Check};
type RecordActionProps=Omit<ButtonHTMLAttributes<HTMLButtonElement>,'children'>&{action:keyof typeof actionIcons;label:string};

/** Mouse actions stay immediate; touch can inspect the label before choosing the action. */
export function RecordAction({action,label,className='',onClick,...props}:RecordActionProps){
 const Icon=actionIcons[action], [open,setOpen]=useState(false),touch=useRef(false),hover=useRef(false),timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 function clear(){if(timer.current)clearTimeout(timer.current);timer.current=null;}
 useEffect(()=>()=>clear(),[]);
 function leave(){clear();if(hover.current)timer.current=setTimeout(()=>setOpen(false),180);}
 function enter(pointerType:string){clear();if(!props.disabled&&pointerType==='mouse'&&window.matchMedia('(hover: hover) and (pointer: fine)').matches){hover.current=true;timer.current=setTimeout(()=>setOpen(true),150);}}
 return <Popover.Root open={open} onOpenChange={next=>{clear();setOpen(next);}}><Popover.Trigger asChild><button {...props} type="button" className={`cms-icon-button cms-record-action${action==='delete'?' is-destructive':''}${className?' '+className:''}`} aria-label={label} onPointerEnter={event=>{props.onPointerEnter?.(event);enter(event.pointerType);}} onPointerLeave={event=>{props.onPointerLeave?.(event);leave();}} onPointerDown={event=>{props.onPointerDown?.(event);touch.current=event.pointerType==='touch'||event.pointerType==='pen';}} onKeyDown={event=>{props.onKeyDown?.(event);touch.current=false;}} onClick={event=>{event.preventDefault();clear();if(props.disabled)return;if(touch.current){hover.current=false;setOpen(previous=>!previous);}else{setOpen(false);onClick?.(event);}}}><Icon size={15} aria-hidden="true"/></button></Popover.Trigger><Popover.Portal><Popover.Content className="cms-action-popover" aria-label={`Actie: ${label}`} sideOffset={7} collisionPadding={12} onPointerEnter={clear} onPointerLeave={leave} onOpenAutoFocus={event=>{if(hover.current)event.preventDefault();}} onCloseAutoFocus={event=>{if(hover.current)event.preventDefault();}}><span>{label}</span>{!hover.current&&<><Popover.Close type="button" className="cms-action-close" aria-label="Actie-informatie sluiten"><X size={14}/></Popover.Close><button type="button" disabled={props.disabled} className={`cms-action-confirm${action==='delete'?' is-destructive':''}`} onClick={event=>{if(props.disabled)return;setOpen(false);onClick?.(event);}}>{label}</button></>}<Popover.Arrow className="cms-action-arrow" width={10} height={5}/></Popover.Content></Popover.Portal></Popover.Root>;
}
