/**
 * The emails GymPin sends. Plain, branded, readable without images; every one has a text version.
 */
const BRAND = '#F08A4B';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Layout {
  preheader: string;
  heading: string;
  /** Paragraphs (plain text, escaped here). */
  lines: string[];
  button?: { label: string; url: string };
  /** Small print under the button. */
  after?: string[];
}

function render(l: Layout) {
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:#1f2937">${esc(t)}</p>`;
  const small = (t: string) => `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:#6b7280">${esc(t)}</p>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(l.heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(l.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px 28px">
<tr><td style="padding-bottom:24px;font-size:20px;font-weight:700;color:${BRAND}">GymPin</td></tr>
<tr><td><h1 style="margin:0 0 16px;font-size:22px;line-height:30px;color:#111827">${esc(l.heading)}</h1>
${l.lines.map(p).join('\n')}
${l.button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:${BRAND};border-radius:10px"><a href="${esc(l.button.url)}" style="display:inline-block;padding:12px 22px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none">${esc(l.button.label)}</a></td></tr></table>
${small('If the button does not work, copy this link into your browser:')}<p style="margin:0 0 16px;font-size:13px;line-height:20px;word-break:break-all"><a href="${esc(l.button.url)}" style="color:${BRAND}">${esc(l.button.url)}</a></p>` : ''}
${(l.after ?? []).map(small).join('\n')}
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#9ca3af">GymPin · gym management for Rwanda</p>
</td></tr></table></body></html>`;
  const text = [l.heading, '', ...l.lines.flatMap((x) => [x, '']), ...(l.button ? [`${l.button.label}: ${l.button.url}`, ''] : []), ...(l.after ?? []), '', '— GymPin'].join('\n');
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

export function staffInvitation(p: { gymName: string; inviterName: string | null; role: string; branchName: string | null; url: string; expiresAt: Date; hasAccount: boolean }) {
  const role = ROLE_LABEL[p.role] ?? p.role.toLowerCase();
  const where = p.branchName ? `${p.gymName} (${p.branchName})` : p.gymName;
  return {
    subject: `${p.inviterName ?? p.gymName} invited you to ${p.gymName} on GymPin`,
    ...render({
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
