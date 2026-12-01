import type {Metadata} from 'next';
import {InvoicePaymentEntry} from './payment-entry';

export const metadata:Metadata={title:'Factuur betalen | Duindorp SV',robots:{index:false,follow:false,noarchive:true},referrer:'no-referrer'};

export default function InvoicePaymentPage(){return <InvoicePaymentEntry/>;}
