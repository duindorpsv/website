/** A UI recipe records intent; only the server can authorize and persist it. */
export type DomainCommand={name:string;args:unknown[];offset:number};
let recorder:DomainCommand[]|undefined;
let depth=0,sequence=0,operation='';

export function domainUid(prefix:string){
 return operation?`${prefix}-${operation}-${sequence++}`:`${prefix}-${crypto.randomUUID()}`;
}
export function withDomainIds<T>(id:string,offset:number,run:()=>T):T{
 const previous={operation,sequence};operation=id;sequence=offset;
 try{return run();}finally{operation=previous.operation;sequence=previous.sequence;}
}
export function captureDomainCommands<T>(id:string,run:()=>T){
 if(recorder)throw new Error('Een wijziging is al in behandeling.');
 const commands:DomainCommand[]=[];recorder=commands;
 try{return withDomainIds(id,0,()=>({commands,value:run()}));}finally{recorder=undefined;}
}
export function domainMutation<T>(name:string,args:unknown[],run:()=>T):T{
 if(!depth&&recorder)recorder.push({name,args:structuredClone(args.slice(2)),offset:sequence});
 // The portal omits catalog/reservation data and OTP evidence. These UI
 // recipes record intent; update() succeeds only after server authorization.
 if(recorder&&!depth&&['bindDirectoryAccount','saveDirectoryGuardian'].includes(name))return structuredClone(args[2]) as T;
 if(recorder&&!depth&&name==='acceptSponsorProposal'){
  const state=args[0] as {sponsorship?:{proposals:{id:string}[]}};
  return structuredClone(state.sponsorship?.proposals.find(proposal=>proposal.id===args[2])) as T;
 }
 if(recorder&&!depth&&['trySignSponsorAgreement','tryCountersignSponsorAgreement'].includes(name)){
  const state=args[0] as {sponsorship?:{agreements:{id:string}[]}};
  return {ok:true,agreement:state.sponsorship?.agreements.find(a=>a.id===args[2])} as T;
 }
 depth++;try{return run();}finally{depth--;}
}

export function domainCommandVersionKey(name:string,args:any[]){
 if(['saveDonor','saveDonorContribution'].includes(name))return 'record:'+args[0].id;
 if(['markDonorInvoicePaid','cancelDonorInvoice','sendDonorInvoice'].includes(name))return 'record:'+args[0];
 if(name==='issueDonorInvoice')return 'record:'+args[0];
 if(name==='saveInvoiceNumberingSettings')return 'record:sponsor-settings';
 if(name==='saveDirectoryPerson')return 'person:'+args[0].person.id;
 if(['saveSponsor','saveSponsorBusinessDetails','deleteSponsor'].includes(name))return 'company:'+(typeof args[0]==='string'?args[0]:args[0].id);
 if(name==='saveDirectoryAssignment')return 'assignment:'+args[0].id;
 if(name==='removeDirectoryAssignment')return 'assignment:'+args[0];
 if(name==='saveDirectoryGuardian')return 'guardian:'+args[0].id;
 if(name==='approveDirectoryGuardian')return 'guardian:'+args[0];
 if(name==='saveMembership')return 'membership:'+args[0].id;
 if(name==='removeSponsorMembership')return 'membership:'+args[0];
 if(name.startsWith('saveSponsor')||['reviewSponsorBusinessChange','approveSponsorProfile','sendSponsorProposal','sendSponsorDocumentEmail','createSponsorAgreement','updateSponsorTask','recordSponsorManualPayment','removeSponsorContractTemplate','deleteSponsorDraft','reviseSponsorProposal','reviseSponsorAgreement','withdrawSponsorProposal','cancelSponsorAgreement'].includes(name))return 'record:'+(typeof args[0]==='string'?args[0]:args[0]?.id||'sponsor-settings');
 return '';
}
