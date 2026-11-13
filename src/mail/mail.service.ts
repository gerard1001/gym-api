import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { config } from '../common/config';

export interface MailMessage {
  to: { email: string; name?: string | null };
  subject: string;
  html: string;
  text: string;
  /** Short label for logs and the Mailjet dashboard, e.g. "password-reset". */
  category: string;
}

export interface MailResult {
  sent: boolean;
  /** Mailjet message id when sent. */
  id?: string;
  /** Why it was not sent (no provider, provider error). */
  reason?: string;
}

const MAILJET_URL = 'https://api.mailjet.com/v3.1/send';

/** "GymPin <no-reply@gympin.app>" or a bare address. */
export function parseFrom(value: string): { email: string; name?: string } | null {
  const v = value.trim().replace(/^"|"$/g, '');
  if (!v) return null;
  const m = v.match(/^(.*)<([^>]+)>$/);
  if (m) return { name: m[1].trim().replace(/^"|"$/g, '') || undefined, email: m[2].trim() };
  return v.includes('@') ? { email: v } : null;
}

/**
 * Sends email through Mailjet (https://dev.mailjet.com/email/guides/send-api-v31/). Without
 * MAILJET_API_KEY / MAILJET_API_SECRET / MAIL_FROM nothing is sent and the email is written to
 * the server log (outside production). Never throws: callers decide what to tell the user.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly from = parseFrom(config.mail.from);

  get enabled() {
    return !!(config.mail.apiKey && config.mail.apiSecret && this.from);
  }

  async send(msg: MailMessage): Promise<MailResult> {
    if (!this.enabled) {
      if (process.env.NODE_ENV !== 'production') this.log.log(`[not sent — no mail provider] ${msg.category} to ${msg.to.email}: ${msg.subject}\n${msg.text}`);
      else this.log.warn(`${msg.category} email not sent: no mail provider configured`);
      return { sent: false, reason: 'NO_PROVIDER' };
    }
    const body = {
      ...(config.mail.sandbox ? { SandboxMode: true } : {}),
      Messages: [
        {
          From: { Email: this.from!.email, Name: this.from!.name ?? 'GymPin' },
          To: [{ Email: msg.to.email, ...(msg.to.name ? { Name: msg.to.name } : {}) }],
          Subject: msg.subject,
          TextPart: msg.text,
          HTMLPart: msg.html,
          CustomCampaign: `gympin-${msg.category}`,
          // Links carry one-time tokens: never rewrite them through a click tracker.
          TrackClicks: 'disabled',
          TrackOpens: 'disabled',
        },
      ],
    };
    const auth = Buffer.from(`${config.mail.apiKey}:${config.mail.apiSecret}`).toString('base64');
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(MAILJET_URL, {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        const data = (await res.json().catch(() => null)) as {
          Messages?: { Status: string; To?: { MessageID?: number; MessageUUID?: string }[]; Errors?: { ErrorMessage?: string; ErrorIdentifier?: string }[] }[];
          ErrorMessage?: string;
        } | null;
        const m = data?.Messages?.[0];
        if (res.ok && m?.Status === 'success') {
          const id = String(m.To?.[0]?.MessageID ?? m.To?.[0]?.MessageUUID ?? '');
          this.log.log(`${config.mail.sandbox ? '[sandbox] ' : ''}${msg.category} sent to ${maskEmail(msg.to.email)}${id ? ` (${id})` : ''}`);
          return { sent: true, id };
        }
        const reason = m?.Errors?.map((e) => e.ErrorMessage).join('; ') || data?.ErrorMessage || `HTTP ${res.status}`;
        // Retry once on provider trouble; a rejected message (4xx) will not get better.
        if (res.status >= 500 && attempt === 1) continue;
        this.log.warn(`${msg.category} to ${maskEmail(msg.to.email)} not sent: ${reason}`);
        return { sent: false, reason };
      } catch (e) {
        if (attempt === 1) continue;
        const reason = e instanceof Error ? e.message : String(e);
        this.log.warn(`${msg.category} to ${maskEmail(msg.to.email)} not sent: ${reason}`);
        return { sent: false, reason };
      }
    }
    return { sent: false, reason: 'unreachable' };
  }
}

/** a***@gmail.com — logs never hold full addresses. */
export function maskEmail(email: string) {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
