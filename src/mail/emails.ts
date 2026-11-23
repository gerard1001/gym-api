import type { GymBrand } from './brand';
import { longDateIn, type Language, type SaasArea } from '../shared';
import { EMAIL_TEXT, type EmailText } from './email-text';
/**
 * The emails GymPin sends. Plain, branded, readable without images; every one has a text version.
 */
const BRAND = '#F08A4B';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Layout {
  language: Language;
  /** Sent on behalf of a gym: its logo, name and colour instead of GymPin's. */
  brand?: GymBrand;
  preheader: string;
  heading: string;
  /** Paragraphs (plain text, escaped here). */
  lines: string[];
  button?: { label: string; url: string };
  /** Small print under the button. */
  after?: string[];
}

function render(l: Layout) {
  const ACCENT = l.brand?.color ?? BRAND;
  const header = l.brand
    ? l.brand.logoUrl
      ? `<img src="${esc(l.brand.logoUrl)}" alt="${esc(l.brand.name)}" height="48" style="display:block;height:48px;max-width:220px;border:0;outline:none"><div style="margin-top:8px;font-size:15px;font-weight:600;color:#111827">${esc(l.brand.name)}</div>`
      : `<span style="color:${ACCENT}">${esc(l.brand.name)}</span>`
    : 'GymPin';
  const T = EMAIL_TEXT[l.language];
  const footer = esc(l.brand ? T.sentBy(l.brand.name) : T.footer);
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:#1f2937">${esc(t)}</p>`;
  const small = (t: string) => `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:#6b7280">${esc(t)}</p>`;
  const html = `<!doctype html><html lang="${l.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(l.heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(l.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px 28px">
<tr><td style="padding-bottom:24px;font-size:20px;font-weight:700;color:${BRAND}">${header}</td></tr>
<tr><td><h1 style="margin:0 0 16px;font-size:22px;line-height:30px;color:#111827">${esc(l.heading)}</h1>
${l.lines.map(p).join('\n')}
${l.button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:${ACCENT};border-radius:10px"><a href="${esc(l.button.url)}" style="display:inline-block;padding:12px 22px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none">${esc(l.button.label)}</a></td></tr></table>
${small(T.buttonFallback)}<p style="margin:0 0 16px;font-size:13px;line-height:20px;word-break:break-all"><a href="${esc(l.button.url)}" style="color:${ACCENT}">${esc(l.button.url)}</a></p>` : ''}
${(l.after ?? []).map(small).join('\n')}
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#9ca3af">${footer}</p>
</td></tr></table></body></html>`;
  const text = [l.heading, '', ...l.lines.flatMap((x) => [x, '']), ...(l.button ? [`${l.button.label}: ${l.button.url}`, ''] : []), ...(l.after ?? []), '', `— ${l.brand?.name ?? 'GymPin'}`].join('\n');
  return { html, text };
}

/** First name, or the language's "there" (English: "Hi there"; others leave it out). */
const firstName = (T: EmailText, name?: string | null) => (name?.trim().split(/\s+/)[0] ?? '') || T.there;
const roleIn = (T: EmailText, role: string) => T.roles[role as keyof EmailText['roles']] ?? role.toLowerCase();
const rwf = (n: number) => `RWF ${n.toLocaleString('en-US')}`;
/** "2026-12-15" → "15 Dec 2026" / "15 déc. 2026" / "15 Ukuboza 2026". */
const day = (d: string, l: Language) => longDateIn(d, l) || d;
const listIn = (T: EmailText, areas: SaasArea[]) => areas.map((a) => T.areas[a]).join(', ');

export function verifyEmail(name: string | null, url: string, isNewGym: boolean, language: Language = 'en') {
  const T = EMAIL_TEXT[language].verify;
  const n = firstName(EMAIL_TEXT[language], name);
  return {
    subject: isNewGym ? T.subjectNew : T.subject,
    ...render({ language, preheader: T.preheader, heading: isNewGym ? T.headingNew(n) : T.heading(n), lines: [isNewGym ? T.lineNew : T.line], button: { label: T.button, url }, after: [T.valid, T.notYou] }),
  };
}

export function passwordReset(name: string | null, url: string, language: Language = 'en') {
  const T = EMAIL_TEXT[language].reset;
  return {
    subject: T.subject,
    ...render({ language, preheader: T.preheader, heading: T.heading(firstName(EMAIL_TEXT[language], name)), lines: [T.line], button: { label: T.button, url }, after: [T.valid, T.notYou] }),
  };
}

export function passwordChanged(name: string | null, how: 'changed' | 'reset', language: Language = 'en') {
  const T = EMAIL_TEXT[language].changed;
  return {
    subject: T.subject,
    ...render({ language, preheader: T.preheader, heading: T.heading(firstName(EMAIL_TEXT[language], name)), lines: [how === 'reset' ? T.reset : T.changed, T.ifYou, T.ifNot] }),
  };
}

export function staffInvitation(p: {
  language?: Language;
  brand?: GymBrand;
  gymName: string;
  inviterName: string | null;
  role: string;
  branchName: string | null;
  url: string;
  expiresAt: Date;
  hasAccount: boolean;
}) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.invite;
  const role = roleIn(L, p.role);
  const where = p.branchName ? `${p.gymName} (${p.branchName})` : p.gymName;
  return {
    subject: T.subject(p.inviterName ?? p.gymName, p.gymName),
    ...render({
      language,
      brand: p.brand,
      preheader: T.preheader(p.gymName, role),
      heading: T.heading(p.gymName),
      lines: [T.line(p.inviterName, where, role), p.hasAccount ? T.hasAccount : T.noAccount],
      button: { label: T.button, url: p.url },
      after: [T.expires(day(p.expiresAt.toISOString().slice(0, 10), language)), T.notExpecting],
    }),
  };
}

export function inviteCode(gymName: string, code: string, minutes: number, language: Language = 'en') {
  const T = EMAIL_TEXT[language].inviteCode;
  return {
    subject: T.subject(code),
    ...render({ language, preheader: T.preheader(gymName), heading: T.heading(code), lines: [T.line(gymName)], after: [T.valid(minutes), T.notYou] }),
  };
}

export function staffJoined(p: { language?: Language; recipientName: string | null; gymName: string; name: string; email: string; role: string; branchName: string | null; staffUrl: string }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.joined;
  const role = roleIn(L, p.role);
  const where = p.branchName ? `${p.gymName} (${p.branchName})` : p.gymName;
  return {
    subject: T.subject(p.name, p.gymName, role),
    ...render({
      language,
      preheader: T.preheader(p.name, p.email, role),
      heading: T.heading(p.name, p.gymName),
      lines: [T.line(firstName(L, p.recipientName), p.name, p.email, where, role), T.notExpected],
      button: { label: T.button, url: p.staffUrl },
    }),
  };
}

// ---------- GymPin billing (to gym owners) ----------
type Owner = { language?: Language; name: string | null; gymName: string; billingUrl: string };

export function saasTrialEnding(p: Owner & { planName: string; daysLeft: number; endsOn: string }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.trial;
  const ends = day(p.endsOn, language);
  return {
    subject: p.daysLeft <= 1 ? T.subjectToday(p.gymName) : T.subjectDays(p.gymName, p.daysLeft),
    ...render({ language, preheader: T.preheader(ends), heading: T.heading(firstName(L, p.name), ends), lines: [T.line(p.gymName, p.planName), T.dataSafe], button: { label: T.button, url: p.billingUrl } }),
  };
}

export function saasInvoiceIssued(p: Owner & { number: string; description: string; total: number; dueOn: string; payToLines: string[] }) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].invoice;
  const due = day(p.dueOn, language);
  return {
    subject: T.subject(p.number, rwf(p.total), due),
    ...render({
      language,
      preheader: T.preheader(rwf(p.total), due),
      heading: T.heading(p.number, p.gymName),
      lines: [T.line(p.description, rwf(p.total), due), ...(p.payToLines.length ? [T.howToPay, ...p.payToLines] : []), T.afterPaying],
      button: { label: T.button, url: p.billingUrl },
    }),
  };
}

export function saasPastDue(p: Owner & { number: string; total: number; pauseOn: string; pausedNow: SaasArea[]; pauseLater: SaasArea[] }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.pastDue;
  const on = day(p.pauseOn, language);
  return {
    subject: T.subject(p.gymName, p.number),
    ...render({
      language,
      preheader: p.pauseLater.length ? T.preheaderLater(on) : T.preheader,
      heading: T.heading(p.number),
      lines: [
        T.unpaid(rwf(p.total), p.gymName),
        ...(p.pausedNow.length ? [T.pausedNow(listIn(L, p.pausedNow))] : []),
        ...(p.pauseLater.length ? [T.pauseLater(on, listIn(L, p.pauseLater))] : []),
        T.alreadyPaid,
      ],
      button: { label: T.button, url: p.billingUrl },
    }),
  };
}

export function saasSuspended(p: Owner & { total: number; paused: SaasArea[] }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.suspended;
  return {
    subject: p.paused.length ? T.subjectPaused(p.gymName) : T.subject(p.gymName),
    ...render({
      language,
      preheader: T.preheader,
      heading: p.paused.length ? T.headingPaused : T.heading,
      lines: [T.line(rwf(p.total), p.gymName), ...(p.paused.length ? [T.paused(listIn(L, p.paused))] : []), T.noData],
      button: { label: T.button, url: p.billingUrl },
    }),
  };
}

export function saasPaymentConfirmed(p: Owner & { amount: number; number: string; paidInFull: boolean }) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].paid;
  return {
    subject: T.subject(rwf(p.amount)),
    ...render({
      language,
      preheader: T.preheader(rwf(p.amount), p.number),
      heading: T.heading,
      lines: [T.line(rwf(p.amount), p.gymName, p.number), p.paidInFull ? T.full : T.partial],
      button: { label: T.button, url: p.billingUrl },
    }),
  };
}

export function saasPaymentRejected(p: Owner & { amount: number; reason: string }) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].rejected;
  return {
    subject: T.subject,
    ...render({ language, preheader: p.reason, heading: T.heading, lines: [T.line(rwf(p.amount), p.gymName, p.reason), T.check], button: { label: T.button, url: p.billingUrl } }),
  };
}

/** To GymPin's own admins: always English. */
export function saasPaymentReported(p: { gymName: string; amount: number; method: string; reference: string | null; payerPhone: string | null; number: string; adminUrl: string }) {
  return {
    subject: `[GymPin admin] ${p.gymName} reports a payment of ${rwf(p.amount)}`,
    ...render({
      language: 'en',
      preheader: `Invoice ${p.number}.`,
      heading: 'Payment to confirm',
      lines: [`${p.gymName} says they paid ${rwf(p.amount)} by ${p.method} for invoice ${p.number}.`, p.reference ? `Transaction ID: ${p.reference}` : `Sent from: ${p.payerPhone ?? 'unknown'}`],
      button: { label: 'Open billing admin', url: p.adminUrl },
    }),
  };
}

export function saasBillingStarting(p: Owner & { trialEndsOn: string; days: number }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.billingStart;
  const ends = day(p.trialEndsOn, language);
  return {
    subject: T.subject(p.gymName, p.days),
    ...render({
      language,
      preheader: T.preheader(ends),
      heading: T.heading(firstName(L, p.name)),
      lines: [T.line1, T.line2(p.gymName, p.days, ends)],
      button: { label: T.button, url: p.billingUrl },
      after: [T.questions],
    }),
  };
}

export function saasEnded(p: Owner) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].ended;
  return {
    subject: T.subject(p.gymName),
    ...render({ language, preheader: T.preheader, heading: T.heading, lines: [T.line1(p.gymName), T.line2], button: { label: T.button, url: p.billingUrl }, after: [T.mistake] }),
  };
}

// ---------- Events ----------
type EventMail = { language?: Language; brand?: GymBrand; name: string; gymName: string; title: string; when: string };

export function eventSignup(p: EventMail & { where: string | null; waitlisted: boolean; guests: number; cancelUrl: string | null }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.event;
  const who = p.guests ? T.guests(p.guests) : '';
  const n = firstName(L, p.name);
  return {
    subject: p.waitlisted ? T.subjectWait(p.title) : T.subject(p.title),
    ...render({
      language,
      brand: p.brand,
      preheader: `${p.gymName} · ${p.when}`,
      heading: p.waitlisted ? T.headingWait(p.title) : T.heading(p.title),
      lines: [p.waitlisted ? T.lineWait(n, who) : T.line(n, who), T.when(p.when), ...(p.where ? [T.where(p.where)] : []), T.organised(p.gymName)],
      ...(p.cancelUrl ? { button: { label: T.cancelButton, url: p.cancelUrl } } : {}),
      after: [T.pleaseCancel],
    }),
  };
}

export function eventPromoted(p: EventMail & { where: string | null; cancelUrl: string | null }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.event;
  return {
    subject: T.promotedSubject(p.title),
    ...render({
      language,
      brand: p.brand,
      preheader: T.promotedPreheader(p.when),
      heading: T.promotedHeading(firstName(L, p.name)),
      lines: [T.promotedLine(p.title), T.when(p.when), ...(p.where ? [T.where(p.where)] : []), T.organised(p.gymName)],
      ...(p.cancelUrl ? { button: { label: T.cancelButton, url: p.cancelUrl } } : {}),
    }),
  };
}

export function eventCancelled(p: EventMail & { reason: string }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.event;
  return {
    subject: T.cancelledSubject(p.title),
    ...render({
      language,
      brand: p.brand,
      preheader: p.reason,
      heading: T.cancelledHeading(p.title),
      lines: [T.cancelledLine(firstName(L, p.name), p.gymName, p.title, p.when), T.reason(p.reason), T.sorry],
    }),
  };
}

// ---------- Gym status (platform admin) ----------
type GymStatusMail = { language?: Language; name: string | null; gymName: string; url: string };

/** A stop or closure planned for `on` (warning), or done now (on = null). */
export function gymStopping(p: GymStatusMail & { status: 'SUSPENDED' | 'DEACTIVATED'; reason: string; on: string | null }) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].gym;
  const what = T.word[p.status];
  const date = p.on ? day(p.on, language) : null;
  return {
    subject: date ? T.warnSubject(p.gymName, what, date) : T.nowSubject(p.gymName, what),
    ...render({
      language,
      preheader: T.reason(p.reason),
      heading: date ? T.warnSubject(p.gymName, what, date) : T.nowSubject(p.gymName, what),
      lines: [date ? T.warnLine(p.gymName, what, date) : T.nowLine(p.gymName, what), T.reason(p.reason), T.dataKept, T.contact],
    }),
  };
}

export function gymActiveAgain(p: GymStatusMail) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].gym;
  return {
    subject: T.activeSubject(p.gymName),
    ...render({ language, preheader: T.activeLine(p.gymName), heading: T.activeSubject(p.gymName), lines: [T.activeLine(p.gymName)], button: { label: T.button, url: p.url } }),
  };
}

export function gymDeletionScheduled(p: GymStatusMail & { on: string; reason: string }) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].gym;
  const date = day(p.on, language);
  return {
    subject: T.deleteSubject(p.gymName, date),
    ...render({ language, preheader: T.deleteWhat, heading: T.deleteSubject(p.gymName, date), lines: [T.deleteLine(p.gymName, date), T.deleteWhat, T.reason(p.reason), T.deleteContact] }),
  };
}

// ---------- Directory listing (platform admin review) ----------
type ListingMail = { language?: Language; gymName: string; url: string };

/** GymPin approved the gym for the directory; `listed` false: the owner still has listing switched off. */
export function listingApproved(p: ListingMail & { listed: boolean }) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].listing;
  return {
    subject: T.approvedSubject(p.gymName),
    ...render({
      language,
      preheader: T.approvedLine(p.gymName),
      heading: T.approvedSubject(p.gymName),
      lines: [T.approvedLine(p.gymName), ...(p.listed ? [] : [T.approvedOff])],
      button: { label: p.listed ? T.approvedButton : T.button, url: p.url },
    }),
  };
}

export function listingRejected(p: ListingMail & { reason: string }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.listing;
  return {
    subject: T.rejectedSubject(p.gymName),
    ...render({
      language,
      preheader: L.gym.reason(p.reason),
      heading: T.rejectedSubject(p.gymName),
      lines: [T.rejectedLine(p.gymName), L.gym.reason(p.reason), T.rejectedNext, L.gym.contact],
      button: { label: T.button, url: p.url },
    }),
  };
}

export function listingHidden(p: ListingMail & { reason: string }) {
  const language = p.language ?? 'en';
  const L = EMAIL_TEXT[language];
  const T = L.listing;
  return {
    subject: T.hiddenSubject(p.gymName),
    ...render({
      language,
      preheader: L.gym.reason(p.reason),
      heading: T.hiddenSubject(p.gymName),
      lines: [T.hiddenLine(p.gymName), L.gym.reason(p.reason), T.hiddenKept, L.gym.contact],
      button: { label: T.button, url: p.url },
    }),
  };
}

export function listingRestored(p: ListingMail) {
  const language = p.language ?? 'en';
  const T = EMAIL_TEXT[language].listing;
  return {
    subject: T.restoredSubject(p.gymName),
    ...render({ language, preheader: T.restoredLine(p.gymName), heading: T.restoredSubject(p.gymName), lines: [T.restoredLine(p.gymName)], button: { label: T.button, url: p.url } }),
  };
}
