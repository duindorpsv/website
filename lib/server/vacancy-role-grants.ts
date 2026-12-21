type Grant = {module:string;action:string};

/** Current, explicit chair/secretary authority includes their volunteer work queue.
 * This augments one authenticated principal; shared role grants are never rewritten.
 */
export function withVacancyBoardGrants(grants:readonly Grant[],teamScoped:boolean):Grant[]{
 const result=grants.map(grant=>({...grant}));
 if(teamScoped||!grants.some(grant=>grant.module==='board'&&['chair','secretary'].includes(grant.action)))return result;
 const rights:Record<string,string[]>={vacancies:['read','create','update','manage','publish'], 'vacancy-applications':['read','update','manage','mail','privacy']};
 for(const [module,actions] of Object.entries(rights))for(const action of actions)if(!result.some(grant=>(grant.module==='*'||grant.module===module)&&(grant.action==='*'||grant.action===action)))result.push({module,action});
 return result;
}
