import type { GymBrand } from './brand';
/**
 * The emails GymPin sends. Plain, branded, readable without images; every one has a text version.
 */
const BRAND = '#F08A4B';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Layout {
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
  const footer = l.brand ? `Sent by ${esc(l.brand.name)} with GymPin` : 'GymPin · gym management for Rwanda';
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:#1f2937">${esc(t)}</p>`;
  const small = (t: string) => `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:#6b7280">${esc(t)}</p>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(l.heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(l.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px 28px">
<tr><td style="padding-bottom:24px;font-size:20px;font-weight:700;color:${BRAND}">${header}</td></tr>
<tr><td><h1 style="margin:0 0 16px;font-size:22px;line-height:30px;color:#111827">${esc(l.heading)}</h1>
${l.lines.map(p).join('\n')}
${l.button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:${ACCENT};border-radius:10px"><a href="${esc(l.button.url)}" style="display:inline-block;padding:12px 22px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none">${esc(l.button.label)}</a></td></tr></table>
${small('If the button does not work, copy this link into your browser:')}<p style="margin:0 0 16px;font-size:13px;line-height:20px;word-break:break-all"><a href="${esc(l.button.url)}" style="color:${ACCENT}">${esc(l.button.url)}</a></p>` : ''}
${(l.after ?? []).map(small).join('\n')}
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#9ca3af">${footer}</p>
</td></tr></table></body></html>`;
  const text = [l.heading, '', ...l.lines.flatMap((x) => [x, '']), ...(l.button ? [`${l.button.label}: ${l.button.url}`, ''] : []), ...(l.after ?? []), '', `— ${l.brand?.name ?? 'GymPin'}`].join('\n');
  return { html, text };
}

const first = (name?: string | null) => (name?.trim().split(/\s+/)[0] ?? '') || 'there';

export function verifyEmail(name: string | null, url: string, isNewGym: boolean) {
  return {
    subject: isNewGym ? 'Welcome to GymPin — confirm your email' : 'Confirm your email for GymPin',
    ...render({
      preheader: 'One click to confirm your email address.',
      heading: isNewGym ? `Welcome to GymPin, ${first(name)}!` : `Hi ${first(name)}, confirm your email`,
      lines: [isNewGym ? 'Your gym is set up. Please confirm this is your email address, so you can always get back into your account.' : 'Please confirm this is your email address, so you can always get back into your account.'],
      button: { label: 'Confirm my email', url },
      after: ['This link works for 24 hours.', 'If you did not create a GymPin account, you can ignore this email.'],
    }),
  };
}

export function passwordReset(name: string | null, url: string) {
  return {
    subject: 'Reset your GymPin password',
    ...render({
      preheader: 'Choose a new password (link valid for 1 hour).',
      heading: `Hi ${first(name)}, reset your password`,
      lines: ['Someone (hopefully you) asked to reset the password for your GymPin account. Choose a new one here:'],
      button: { label: 'Choose a new password', url },
      after: ['This link works for 1 hour and only once.', 'If you did not ask for this, ignore this email — your password stays the same.'],
    }),
  };
}

export function passwordChanged(name: string | null, how: 'changed' | 'reset') {
  return {
    subject: 'Your GymPin password was changed',
    ...render({
      preheader: 'Your password was just changed.',
      heading: `Hi ${first(name)}, your password was changed`,
      lines: [
        how === 'reset' ? 'Your GymPin password was reset with an emailed link, and all your devices were signed out.' : 'Your GymPin password was changed, and your other devices were signed out.',
        'If this was you, there is nothing to do.',
        'If it was not you, reset your password right away from the sign-in page and tell your gym owner.',
      ],
    }),
  };
}

const ROLE_LABEL: Record<string, string> = { OWNER: 'owner', ADMIN: 'admin', RECEPTIONIST: 'receptionist', TRAINER: 'trainer' };

export function staffInvitation(p: { brand?: GymBrand; gymName: string; inviterName: string | null; role: string; branchName: string | null; url: string; expiresAt: Date; hasAccount: boolean }) {
  const role = ROLE_LABEL[p.role] ?? p.role.toLowerCase();
  const where = p.branchName ? `${p.gymName} (${p.branchName})` : p.gymName;
  return {
    subject: `${p.inviterName ?? p.gymName} invited you to ${p.gymName} on GymPin`,
    ...render({
      brand: p.brand,
      preheader: `Join ${p.gymName} as ${role}.`,
      heading: `Join ${p.gymName} on GymPin`,
      lines: [
        `${p.inviterName ?? 'The gym'} invited you to work at ${where} as ${role}.`,
        p.hasAccount ? 'You already have a GymPin account: open the link and sign in with your password to join.' : 'Open the link to set your name and password.',
      ],
      button: { label: 'Accept the invitation', url: p.url },
      after: [`The invitation expires on ${p.expiresAt.toISOString().slice(0, 10)}.`, 'If you were not expecting this, you can ignore this email.'],
    }),
  };
}

export function inviteCode(gymName: string, code: string, minutes: number) {
  return {
    subject: `${code} is your GymPin code`,
    ...render({
      preheader: `Your code to join ${gymName}.`,
      heading: `Your code: ${code}`,
      lines: [`Enter this code to finish joining ${gymName} on GymPin.`],
      after: [`It works for ${minutes} minutes.`, 'If you did not try to join a gym, ignore this email — nobody can join without this code.'],
    }),
  };
}

export function staffJoined(p: { recipientName: string | null; gymName: string; name: string; email: string; role: string; branchName: string | null; staffUrl: string }) {
  const role = ROLE_LABEL[p.role] ?? p.role.toLowerCase();
  return {
    subject: `${p.name} joined ${p.gymName} as ${role}`,
    ...render({
      preheader: `${p.name} (${p.email}) now has ${role} access.`,
      heading: `${p.name} joined ${p.gymName}`,
      lines: [
        `Hi ${first(p.recipientName)}, ${p.name} (${p.email}) accepted the invitation and now works at ${p.gymName}${p.branchName ? ` (${p.branchName})` : ''} as ${role}.`,
        'If you did not expect this, remove their access from the staff page right away.',
      ],
      button: { label: 'Open staff', url: p.staffUrl },
    }),
  };
}

// ---------- GymPin billing (to gym owners) ----------
const rwf = (n: number) => `RWF ${n.toLocaleString('en-US')}`;

export function saasTrialEnding(p: { name: string | null; gymName: string; planName: string; daysLeft: number; endsOn: string; billingUrl: string }) {
  return {
    subject: p.daysLeft <= 1 ? `Your GymPin trial for ${p.gymName} ends today` : `Your GymPin trial for ${p.gymName} ends in ${p.daysLeft} days`,
    ...render({
      preheader: `Trial ends on ${p.endsOn}.`,
      heading: `Hi ${first(p.name)}, your trial ends on ${p.endsOn}`,
      lines: [`${p.gymName} is trying GymPin ${p.planName}. To keep working without a break, choose a plan and pay the first invoice before the trial ends.`, 'Your members, payments and history stay exactly as they are.'],
      button: { label: 'Choose a plan', url: p.billingUrl },
    }),
  };
}

export function saasInvoiceIssued(p: { name: string | null; gymName: string; number: string; description: string; total: number; dueOn: string; payToLines: string[]; billingUrl: string }) {
  return {
    subject: `GymPin invoice ${p.number}: ${rwf(p.total)} due ${p.dueOn}`,
    ...render({
      preheader: `${rwf(p.total)} due on ${p.dueOn}.`,
      heading: `Invoice ${p.number} for ${p.gymName}`,
      lines: [`${p.description}: ${rwf(p.total)}, due on ${p.dueOn}.`, ...(p.payToLines.length ? ['How to pay:', ...p.payToLines] : []), 'After paying, tap "We paid" on the invoice and enter the transaction ID so we can confirm it.'],
      button: { label: 'View the invoice', url: p.billingUrl },
    }),
  };
}

export function saasPastDue(p: { name: string | null; gymName: string; number: string; total: number; pauseOn: string; pausedNow: string[]; pauseLater: string[]; billingUrl: string }) {
  return {
    subject: `Payment overdue for ${p.gymName} — GymPin invoice ${p.number}`,
    ...render({
      preheader: p.pauseLater.length ? `Pay before ${p.pauseOn} to avoid interruption.` : 'Please pay the open invoice.',
      heading: `Invoice ${p.number} is overdue`,
      lines: [
        `${rwf(p.total)} for ${p.gymName} is still unpaid.`,
        ...(p.pausedNow.length ? [`Paused until it is paid: ${p.pausedNow.join(', ')}.`] : []),
        ...(p.pauseLater.length ? [`From ${p.pauseOn}, these will also be paused: ${p.pauseLater.join(', ')}. Your data stays safe.`] : []),
        'Already paid? Tap "We paid" on the invoice so we can confirm it.',
      ],
      button: { label: 'Pay now', url: p.billingUrl },
    }),
  };
}

export function saasSuspended(p: { name: string | null; gymName: string; total: number; paused: string[]; billingUrl: string }) {
  return {
    subject: p.paused.length ? `Some GymPin features are paused for ${p.gymName}` : `GymPin invoice for ${p.gymName} is still unpaid`,
    ...render({
      preheader: 'Your data is safe. Pay to continue.',
      heading: p.paused.length ? `Paused until the invoice is paid` : 'Your invoice is still unpaid',
      lines: [
        `The GymPin invoice of ${rwf(p.total)} for ${p.gymName} was not paid in time.`,
        ...(p.paused.length ? [`Paused for now: ${p.paused.join(', ')}. Everything else keeps working, and your staff can still see all your data.`] : []),
        'No data is deleted. As soon as the payment is confirmed, everything works again.',
      ],
      button: { label: 'Pay now', url: p.billingUrl },
    }),
  };
}

export function saasPaymentConfirmed(p: { name: string | null; gymName: string; amount: number; number: string; paidInFull: boolean; billingUrl: string }) {
  return {
    subject: `Payment received — thank you (${rwf(p.amount)})`,
    ...render({
      preheader: `${rwf(p.amount)} for invoice ${p.number}.`,
      heading: 'Payment received',
      lines: [`We received ${rwf(p.amount)} from ${p.gymName} for invoice ${p.number}.`, p.paidInFull ? 'The invoice is paid. Thank you!' : 'Part of the invoice is still open — see the details on the billing page.'],
      button: { label: 'Billing', url: p.billingUrl },
    }),
  };
}

export function saasPaymentRejected(p: { name: string | null; gymName: string; amount: number; reason: string; billingUrl: string }) {
  return {
    subject: 'We could not confirm your GymPin payment',
    ...render({
      preheader: p.reason,
      heading: 'Payment not confirmed',
      lines: [`We could not confirm the payment of ${rwf(p.amount)} reported by ${p.gymName}: ${p.reason}`, 'Please check the transaction ID and report it again, or contact us.'],
      button: { label: 'Billing', url: p.billingUrl },
    }),
  };
}

export function saasPaymentReported(p: { gymName: string; amount: number; method: string; reference: string | null; payerPhone: string | null; number: string; adminUrl: string }) {
  return {
    subject: `[GymPin admin] ${p.gymName} reports a payment of ${rwf(p.amount)}`,
    ...render({
      preheader: `Invoice ${p.number}.`,
      heading: 'Payment to confirm',
      lines: [`${p.gymName} says they paid ${rwf(p.amount)} by ${p.method} for invoice ${p.number}.`, p.reference ? `Transaction ID: ${p.reference}` : `Sent from: ${p.payerPhone ?? 'unknown'}`],
      button: { label: 'Open billing admin', url: p.adminUrl },
    }),
  };
}

export function saasBillingStarting(p: { name: string | null; gymName: string; trialEndsOn: string; days: number; billingUrl: string }) {
  return {
    subject: `GymPin plans are starting — ${p.gymName} has ${p.days} free days`,
    ...render({
      preheader: `Free until ${p.trialEndsOn}, then choose a plan.`,
      heading: `Thank you for using GymPin, ${first(p.name)}!`,
      lines: [
        `GymPin has been free during early access. We are now starting paid plans, so we can keep improving it and support your gym.`,
        `${p.gymName} keeps everything free for ${p.days} more days, until ${p.trialEndsOn}. Before then, choose the plan that fits you — nothing changes for your members, payments or history.`,
      ],
      button: { label: 'See the plans', url: p.billingUrl },
      after: ['Questions? Just reply to this email.'],
    }),
  };
}

export function saasEnded(p: { name: string | null; gymName: string; billingUrl: string }) {
  return {
    subject: `Your GymPin subscription for ${p.gymName} has ended`,
    ...render({
      preheader: 'Your data is kept. Pick a plan any time to continue.',
      heading: 'Your GymPin subscription has ended',
      lines: [
        `The GymPin invoice for ${p.gymName} stayed unpaid, so we ended the subscription and cancelled the unpaid invoice — you owe nothing for it.`,
        'Your members, payments and history are kept, and your staff can still sign in to see them. Pick a plan any time to continue where you left off.',
      ],
      button: { label: 'Pick a plan', url: p.billingUrl },
      after: ['If this is a mistake, just reply to this email.'],
    }),
  };
}

// ---------- Events ----------
export function eventSignup(p: { brand?: GymBrand; name: string; gymName: string; title: string; when: string; where: string | null; waitlisted: boolean; guests: number; cancelUrl: string | null }) {
  const who = p.guests ? ` (you + ${p.guests} guest${p.guests === 1 ? '' : 's'})` : '';
  return {
    subject: p.waitlisted ? `You're on the waitlist: ${p.title}` : `You're in: ${p.title}`,
    ...render({
      brand: p.brand,
      preheader: `${p.gymName} · ${p.when}`,
      heading: p.waitlisted ? `On the waitlist for ${p.title}` : `See you at ${p.title}!`,
      lines: [
        p.waitlisted
          ? `Hi ${first(p.name)}, the event is full for now, so you're on the waitlist${who}. If a place opens up, we'll email you right away.`
          : `Hi ${first(p.name)}, your place is booked${who}.`,
        `When: ${p.when}`,
        ...(p.where ? [`Where: ${p.where}`] : []),
        `Organised by ${p.gymName}.`,
      ],
      ...(p.cancelUrl ? { button: { label: "I can't come — cancel", url: p.cancelUrl } } : {}),
      after: ['Please cancel if you cannot make it, so someone else can take your place.'],
    }),
  };
}

export function eventPromoted(p: { brand?: GymBrand; name: string; gymName: string; title: string; when: string; where: string | null; cancelUrl: string | null }) {
  return {
    subject: `A place opened up: ${p.title}`,
    ...render({
      brand: p.brand,
      preheader: `You're in! ${p.when}`,
      heading: `Good news, ${first(p.name)} — you're in!`,
      lines: [`A place opened up for ${p.title}, and it's yours.`, `When: ${p.when}`, ...(p.where ? [`Where: ${p.where}`] : []), `Organised by ${p.gymName}.`],
      ...(p.cancelUrl ? { button: { label: "I can't come — cancel", url: p.cancelUrl } } : {}),
    }),
  };
}

export function eventCancelled(p: { brand?: GymBrand; name: string; gymName: string; title: string; when: string; reason: string }) {
  return {
    subject: `Cancelled: ${p.title}`,
    ...render({
      brand: p.brand,
      preheader: p.reason,
      heading: `${p.title} is cancelled`,
      lines: [`Hi ${first(p.name)}, ${p.gymName} had to cancel ${p.title} (${p.when}).`, `Reason: ${p.reason}`, 'We are sorry for the change of plans.'],
    }),
  };
}
