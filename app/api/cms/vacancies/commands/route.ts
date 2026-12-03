import {writeVacancyCommand} from '@/lib/server/vacancy-commands';
import {writeVacancyIntegration} from '@/lib/server/vacancy-integrations';
import {bodyJson,errorResponse} from '@/lib/server/errors';
export const dynamic='force-dynamic';
export async function POST(request:Request){try{const value=await bodyJson(request,100000);const command=value&&typeof value==='object'&&'command' in value?value.command:null;const integration=typeof command==='string'&&['meeting','placement','save-message','send-message'].includes(command);return Response.json(await(integration?writeVacancyIntegration(request,value):writeVacancyCommand(request,value)),{headers:{'Cache-Control':'private, no-store'}});}catch(error){return errorResponse(error);}}
