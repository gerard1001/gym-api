import { Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../common/config';

export type Channel = 'WHATSAPP' | 'SMS';

/** Reminder rules and consents are WhatsApp / SMS only (a DB check refuses PUSH there). */
export function ruleChannel(c: Channel | 'PUSH'): Channel {
  return c === 'PUSH' ? 'WHATSAPP' : c;
}
export type OutgoingMessage = {
  channel: Channel;
  /** E.164. */
  to: string;
  body?: string | null;
  /** WhatsApp template (Twilio Content SID) + variables {"1": "…"}. */
  contentSid?: string | null;
  variables?: Record<string, string> | null;
  /** Public URL of an image to attach (WhatsApp). */
  mediaUrl?: string | null;
};
export type SendResult =
  | { ok: true; provider: string; providerId: string; status: 'QUEUED' | 'SENT'; body: string | null }
  | { ok: false; provider: string; errorCode: string; errorMessage: string };

export interface MessageProvider {
  readonly name: string;
  channels(): Channel[];
  send(msg: OutgoingMessage, statusCallback: string | null): Promise<SendResult>;
}

/** No provider configured: write the message to the server log. */
export class LogProvider implements MessageProvider {
  readonly name = 'log';
  private readonly log = new Logger('Messages');
  channels(): Channel[] {
    return ['WHATSAPP', 'SMS'];
  }
  async send(msg: OutgoingMessage): Promise<SendResult> {
    const text = msg.body ?? `[template ${msg.contentSid}] ${JSON.stringify(msg.variables ?? {})}`;
    this.log.log(`[dev only, not sent] ${msg.channel} to ${msg.to}: ${text}${msg.mediaUrl ? ` [image ${msg.mediaUrl}]` : ''}`);
    return { ok: true, provider: this.name, providerId: `log-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, status: 'SENT', body: msg.body ?? null };
  }
}

/** Twilio Messages API (WhatsApp and SMS) over plain HTTPS. */
export class TwilioProvider implements MessageProvider {
  readonly name = 'twilio';
  private readonly tw = config.twilio;
  channels(): Channel[] {
    return [...(this.tw.whatsappFrom ? (['WHATSAPP'] as const) : []), ...(this.tw.smsFrom ? (['SMS'] as const) : [])];
  }
  async send(msg: OutgoingMessage, statusCallback: string | null): Promise<SendResult> {
    const wa = msg.channel === 'WHATSAPP';
    const from = wa ? this.tw.whatsappFrom : this.tw.smsFrom;
    if (!from) return { ok: false, provider: this.name, errorCode: 'CHANNEL_OFF', errorMessage: `${msg.channel} is not set up` };
    const form = new URLSearchParams();
    form.set('To', wa ? `whatsapp:${msg.to}` : msg.to);
    form.set('From', wa && !from.startsWith('whatsapp:') ? `whatsapp:${from}` : from);
    if (msg.contentSid) {
      form.set('ContentSid', msg.contentSid);
      if (msg.variables) form.set('ContentVariables', JSON.stringify(msg.variables));
    } else form.set('Body', msg.body ?? '');
    if (msg.mediaUrl) form.set('MediaUrl', msg.mediaUrl);
    if (statusCallback) form.set('StatusCallback', statusCallback);
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.tw.accountSid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.tw.accountSid}:${this.tw.authToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await res.json().catch(() => ({}))) as { sid?: string; status?: string; body?: string; code?: number; message?: string };
      if (!res.ok || !data.sid) {
        const code = String(data.code ?? res.status);
        return { ok: false, provider: this.name, errorCode: code, errorMessage: twilioErrorText(code, data.message ?? `Twilio answered ${res.status}`) };
      }
      return { ok: true, provider: this.name, providerId: data.sid, status: data.status === 'sent' ? 'SENT' : 'QUEUED', body: data.body ?? msg.body ?? null };
    } catch (e) {
      return { ok: false, provider: this.name, errorCode: 'NETWORK', errorMessage: e instanceof Error ? e.message : 'Could not reach Twilio' };
    }
  }
}

export function makeProvider(): MessageProvider {
  return config.twilio.accountSid && config.twilio.authToken ? new TwilioProvider() : new LogProvider();
}

/**
 * Twilio webhook signature: base64(HMAC-SHA1(authToken, fullUrl + each POST param name+value,
 * sorted by name)). See Twilio "Validating requests".
 */
export function validTwilioSignature(signature: string | undefined, url: string, params: Record<string, string>): boolean {
  if (!signature || !config.twilio.authToken) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = createHmac('sha1', config.twilio.authToken).update(data, 'utf8').digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Twilio's message status → ours. */
export function mapTwilioStatus(s: string): 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'UNDELIVERED' | null {
  switch (s) {
    case 'accepted':
    case 'scheduled':
    case 'queued':
    case 'sending':
      return 'QUEUED';
    case 'sent':
      return 'SENT';
    case 'delivered':
      return 'DELIVERED';
    case 'read':
      return 'READ';
    case 'failed':
      return 'FAILED';
    case 'undelivered':
      return 'UNDELIVERED';
    default:
      return null;
  }
}

/** Plain words for the Twilio errors staff will meet; otherwise Twilio's own message. */
export function twilioErrorText(code: string | null | undefined, fallback: string): string {
  switch (code) {
    case '63003':
      return 'This number is not on WhatsApp (or, in the sandbox, has not joined it)';
    case '63016':
      return 'WhatsApp only allows free text within 24 hours of the member writing to you — use a template';
    case '63015':
      return 'This number has not joined the WhatsApp sandbox';
    case '21608':
      return 'Trial account: verify this number in Twilio before sending to it';
    case '21211':
    case '21614':
      return 'This is not a valid mobile number';
    case '21610':
      return 'The member replied STOP to this number';
    default:
      return fallback;
  }
}
