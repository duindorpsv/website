import type {Principal} from './permissions';
import {CmsError} from './errors';

/** Technical mail-provider configuration belongs to the actual administrator role. */
export function isProviderAdmin(p:Pick<Principal,'roleId'|'teamScoped'>){return p.roleId==='admin'&&!p.teamScoped;}
export function requireProviderAdmin(p:Pick<Principal,'roleId'|'teamScoped'>){if(!isProviderAdmin(p))throw new CmsError('forbidden','Technische e-mailinstellingen zijn alleen beschikbaar voor beheerders.',403);}
