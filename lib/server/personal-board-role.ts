import type {BoardRole} from '../cms/board';

export const personalBoardRoles=['chair','secretary','member','committee'] as const;
type Grant={module:string;action:string};

export function isPersonalBoardRole(value:unknown):value is BoardRole{
 return typeof value==='string'&&personalBoardRoles.includes(value as BoardRole);
}

export function explicitPersonalBoardRoles(grants:readonly Grant[]):BoardRole[]{
 return [...new Set(grants.filter(grant=>grant.module==='board'&&isPersonalBoardRole(grant.action)).map(grant=>grant.action as BoardRole))];
}

/** A personal board assignment supplements a clubwide access role; it never replaces it. */
export function grantsWithPersonalBoardRole(grants:readonly Grant[],boardRole:unknown,teamScoped:boolean):Grant[]{
 const result=grants.map(grant=>({...grant}));
 if(teamScoped!==false||!isPersonalBoardRole(boardRole))return result;
 for(const action of ['read',boardRole])if(!result.some(grant=>grant.module==='board'&&grant.action===action))result.push({module:'board',action});
 return result;
}
