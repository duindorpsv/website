import {readPublicInvoicePayment,startPublicInvoicePayment} from '@/lib/server/mollie-invoice-entry';
import {bodyJson,errorResponse} from '@/lib/server/errors';
import {verifyOrigin} from '@/lib/server/permissions';
export const runtime='nodejs';export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
function failure(error:unknown){const response=errorResponse(error);for(const [key,value] of Object.entries(headers))response.headers.set(key,value);return response;}
export async function GET(request:Request){try{return Response.json(await readPublicInvoicePayment(request),{headers});}catch(error){return failure(error);}}
export async function POST(request:Request){try{verifyOrigin(request);return Response.json(await startPublicInvoicePayment(request,await bodyJson(request,1024)),{headers});}catch(error){return failure(error);}}
