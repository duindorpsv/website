import type {ResendDeliveryStatus} from './resend-status';

export type MailSendStatus='queued'|'accepted'|'failed'|'cancelled';
/** Sending, delivery and engagement describe separate facts. */
export const mailSendStatusLabels:Record<MailSendStatus,string>={queued:'E-mail in wachtrij',accepted:'E-mail verzonden',failed:'E-mail mislukt',cancelled:'E-mail geannuleerd'};
export const mailDeliveryLabels:Record<ResendDeliveryStatus['status'],string>={sent:'E-mail verzonden',delivered:'E-mail afgeleverd',opened:'E-mail geopend',clicked:'Link aangeklikt',delayed:'E-mail vertraagd',bounced:'E-mail niet afgeleverd',complained:'Als spam gemeld',failed:'E-mail mislukt',suppressed:'E-mail geblokkeerd'};
export const mailEngagementExplanation='Open- en klikmeldingen kunnen ook door privacybescherming of automatische controles ontstaan. Ze bewijzen niet dat de ontvanger de e-mail heeft gelezen.';
export function mailDeliveryLabel(status:MailSendStatus,webhook?:Pick<ResendDeliveryStatus,'status'>){return webhook?mailDeliveryLabels[webhook.status]:mailSendStatusLabels[status];}
