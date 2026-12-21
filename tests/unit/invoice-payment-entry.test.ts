import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {validatedInvoicePaymentUrl,isInvoicePaymentEntryUrl} from '../../lib/cms/invoice-payment-link';
import {invoicePaymentOperationId} from '../../lib/server/mollie-invoice-entry';

test('invoice payment capabilities accept only the exact trusted origin, path and fragment',()=>{
 const base='https://club.example.invalid',token=randomUUID()+'.'+randomBytes(32).toString('base64url'),url=base+'/betaling/factuur#code='+token;
 assert.equal(validatedInvoicePaymentUrl(url,base),url);
 assert.equal(isInvoicePaymentEntryUrl(url,base),true);
 for(const candidate of [url.replace('club.example.invalid','evil.example.invalid'),url.replace('/betaling/factuur','/evil'),url.replace('#code=','?code='),url+'&evil=1',url.replace('#code=','#code=%'),url.replace('https://','http://'),url.replace('club.example.invalid','user:pass@club.example.invalid'),url.replace('/betaling/factuur','/betaling/factuur/')])assert.throws(()=>validatedInvoicePaymentUrl(candidate,base));
 assert.throws(()=>validatedInvoicePaymentUrl(url));
 assert.equal(validatedInvoicePaymentUrl('https://www.mollie.com/checkout/select-method/tr_fixture'),'https://www.mollie.com/checkout/select-method/tr_fixture','Legacy frozen checkout links stay valid');
 assert.throws(()=>validatedInvoicePaymentUrl('https://www.mollie.com.evil.invalid/checkout/tr_fixture',base));
});
test('concurrent renewal intents use one deterministic UUID for one capability and predecessor',()=>{
 const link=randomUUID(),previous=randomUUID(),operation=invoicePaymentOperationId(link,previous);
 assert.equal(invoicePaymentOperationId(link,previous),operation);
 assert.match(operation,/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/);
 assert.notEqual(invoicePaymentOperationId(link,randomUUID()),operation);
 assert.notEqual(invoicePaymentOperationId(randomUUID(),previous),operation);
});
