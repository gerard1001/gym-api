/** Built-in messages a gym can edit; CUSTOM templates are the gym's own. */
export const TEMPLATE_KEYS = ['EXPIRING_SOON', 'EXPIRED', 'RECEIPT', 'BALANCE_DUE', 'WELCOME', 'INACTIVE', 'BIRTHDAY', 'QR_CODE', 'MEMBER_PAGE', 'CLAIM_CONFIRMED', 'CLAIM_REJECTED', 'CUSTOM'] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
export type BuiltinTemplateKey = Exclude<TemplateKey, 'CUSTOM'>;

/** What each {{placeholder}} means. Values are filled from the member (and the payment for receipts). */
export const TEMPLATE_PLACEHOLDERS = {
  firstName: 'First name',
  fullName: 'Full name',
  memberNumber: 'Member ID, e.g. M00012',
  gymName: 'Gym name',
  gymPhone: 'Gym phone',
  planName: 'Current plan',
  validUntil: 'Membership valid until (e.g. 30 Nov 2026)',
  daysLeft: 'Days left (e.g. 3)',
  balance: 'Amount owed, e.g. RWF 10,000',
  amount: 'Payment amount (receipts)',
  receiptNumber: 'Receipt number (receipts)',
  daysSinceVisit: 'Days since last visit',
  memberPageLink: "Link to the member's own page (renew, pay, see their membership); valid 30 days",
  reason: 'Why a payment was not confirmed',
} as const;
export type TemplatePlaceholder = keyof typeof TEMPLATE_PLACEHOLDERS;

export type BuiltinTemplate = { name: string; body: string; purpose: 'UTILITY' | 'MARKETING'; description: string };

export const DEFAULT_TEMPLATES: Record<BuiltinTemplateKey, BuiltinTemplate> = {
  EXPIRING_SOON: {
    name: 'Membership ending soon',
    description: 'Before the membership ends (reminders).',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, your {{planName}} membership at {{gymName}} ends on {{validUntil}} ({{daysLeft}} days left). Renew at the desk to keep training without a break.',
  },
  EXPIRED: {
    name: 'Membership ended',
    description: 'After the membership has ended (reminders).',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, your membership at {{gymName}} ended on {{validUntil}}. We miss you — come back and renew any time. Questions? Call {{gymPhone}}.',
  },
  RECEIPT: {
    name: 'Payment receipt',
    description: 'Sent after a payment is recorded.',
    purpose: 'UTILITY',
    body: 'Thank you {{firstName}}! {{gymName}} received {{amount}} (receipt {{receiptNumber}}). Your membership is valid until {{validUntil}}.',
  },
  BALANCE_DUE: {
    name: 'Balance owed',
    description: 'When the member owes money.',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, a balance of {{balance}} is still due on your {{gymName}} membership. Please pay at the desk. Thank you!',
  },
  WELCOME: {
    name: 'Welcome',
    description: 'After a new member registers.',
    purpose: 'UTILITY',
    body: 'Welcome to {{gymName}}, {{firstName}}! Your member ID is {{memberNumber}}. See you at the gym.',
  },
  INACTIVE: {
    name: "We haven't seen you",
    description: 'When an active member has not visited for a while.',
    purpose: 'UTILITY',
    body: "Hi {{firstName}}, we haven't seen you at {{gymName}} for {{daysSinceVisit}} days. Your membership is valid until {{validUntil}} — come train with us this week!",
  },
  BIRTHDAY: {
    name: 'Happy birthday',
    description: "On the member's birthday.",
    purpose: 'UTILITY',
    body: 'Happy birthday {{firstName}}! 🎉 Everyone at {{gymName}} wishes you a great year.',
  },
  MEMBER_PAGE: {
    name: 'Link to their page',
    description: 'Sent when staff share the member page (renew and pay online).',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, see your {{gymName}} membership and renew here: {{memberPageLink}}',
  },
  CLAIM_CONFIRMED: {
    name: 'Payment confirmed',
    description: 'After staff confirm a payment the member sent from their page.',
    purpose: 'UTILITY',
    body: 'Thank you {{firstName}}! {{gymName}} confirmed your payment of {{amount}}. Your membership is valid until {{validUntil}}.',
  },
  CLAIM_REJECTED: {
    name: 'Payment not confirmed',
    description: 'When staff cannot confirm a payment the member sent from their page.',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, {{gymName}} could not confirm your payment: {{reason}}. Please contact us on {{gymPhone}}.',
  },
  QR_CODE: {
    name: 'Check-in QR code',
    description: 'Sent with the QR code image on WhatsApp.',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, here is your check-in code for {{gymName}} ({{memberNumber}}). Show it at the door. It replaces any older card.',
  },
};

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Placeholder names used in a text (unknown ones included, so they can be reported). */
export function templatePlaceholders(body: string): string[] {
  return [...new Set([...body.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))];
}

export function unknownPlaceholders(body: string): string[] {
  return templatePlaceholders(body).filter((p) => !(p in TEMPLATE_PLACEHOLDERS));
}

/** Fills {{placeholders}}; ones without a value are left empty. */
export function renderTemplate(body: string, values: Partial<Record<TemplatePlaceholder, string>>): string {
  return body
    .replace(PLACEHOLDER_RE, (_, name: string) => values[name as TemplatePlaceholder] ?? '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** The built-in message each reminder trigger uses unless a rule picks another template. */
export const TRIGGER_TEMPLATE: Record<'EXPIRING' | 'EXPIRED' | 'BALANCE_DUE' | 'INACTIVE' | 'BIRTHDAY' | 'RECEIPT' | 'WELCOME', BuiltinTemplateKey> = {
  EXPIRING: 'EXPIRING_SOON',
  EXPIRED: 'EXPIRED',
  BALANCE_DUE: 'BALANCE_DUE',
  INACTIVE: 'INACTIVE',
  BIRTHDAY: 'BIRTHDAY',
  RECEIPT: 'RECEIPT',
  WELCOME: 'WELCOME',
};
