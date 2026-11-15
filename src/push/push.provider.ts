import { Logger } from '@nestjs/common';
import { config } from '../common/config';
import type { PushData } from '../shared';

export type PushMessage = { to: string; title: string; body: string; data: PushData };
/** One answer per message, in the same order. `unregistered` = the app is gone from that phone. */
export type PushTicket = { ok: true; id: string | null } | { ok: false; unregistered: boolean; error: string };

export interface PushProvider {
  readonly name: 'expo' | 'log';
  send(messages: PushMessage[]): Promise<PushTicket[]>;
}

const EXPO_URL = 'https://exp.host/--/api/v2/push/send';
/** Expo takes at most 100 messages per request. */
const CHUNK = 100;

/** Expo push service (works for both Android/FCM and iOS/APNs tokens of an Expo app). */
export class ExpoPushProvider implements PushProvider {
  readonly name = 'expo' as const;
  private readonly log = new Logger('Push');

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    const out: PushTicket[] = [];
    for (let i = 0; i < messages.length; i += CHUNK) out.push(...(await this.chunk(messages.slice(i, i + CHUNK))));
    return out;
  }

  private async chunk(messages: PushMessage[]): Promise<PushTicket[]> {
    const failAll = (error: string): PushTicket[] => messages.map(() => ({ ok: false, unregistered: false, error }));
    try {
      const res = await fetch(EXPO_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(config.push.expoAccessToken ? { Authorization: `Bearer ${config.push.expoAccessToken}` } : {}),
        },
        body: JSON.stringify(
          messages.map((m) => ({ to: m.to, title: m.title, body: m.body, data: m.data, sound: 'default', priority: 'high', channelId: 'default' })),
        ),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { status: string; id?: string; message?: string; details?: { error?: string } }[];
        errors?: { message: string }[];
      } | null;
      if (!res.ok || !Array.isArray(json?.data)) {
        const error = json?.errors?.[0]?.message ?? `Expo answered ${res.status}`;
        this.log.warn(`Push failed: ${error}`);
        return failAll(error.slice(0, 200));
      }
      return json.data.map((t) =>
        t.status === 'ok'
          ? { ok: true as const, id: t.id ?? null }
          : {
              ok: false as const,
              unregistered: t.details?.error === 'DeviceNotRegistered',
              error: (t.details?.error ?? t.message ?? 'Push failed').slice(0, 200),
            },
      );
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.log.warn(`Push failed: ${error}`);
      return failAll(error.slice(0, 200));
    }
  }
}

/**
 * No push service: notifications are written to the server log. Tests read `sent`; a token
 * containing "Unregistered" answers like an uninstalled app.
 */
export class LogPushProvider implements PushProvider {
  readonly name = 'log' as const;
  static readonly sent: PushMessage[] = [];
  private readonly log = new Logger('Push');

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    return messages.map((m) => {
      if (m.to.includes('Unregistered')) return { ok: false, unregistered: true, error: 'DeviceNotRegistered' };
      LogPushProvider.sent.push(m);
      if (process.env.NODE_ENV !== 'test') this.log.log(`[push → ${m.to.slice(0, 30)}…] ${m.title}: ${m.body}`);
      return { ok: true, id: null };
    });
  }
}

export function makePushProvider(): PushProvider {
  return config.push.provider === 'log' ? new LogPushProvider() : new ExpoPushProvider();
}
