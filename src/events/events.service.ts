import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { Subject, type Observable, filter, map } from 'rxjs';
import { EVENT_TOPICS, type EventTopic } from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';

const CHANNEL = 'gympin_events';
const KNOWN = new Set<string>(EVENT_TOPICS);

/** A change in a gym, or `resync` for every gym after the listener lost its connection. */
export type BusEvent = { kind: 'change'; tenantId: string; topics: EventTopic[] } | { kind: 'resync' };

/**
 * Live "something changed" signals for staff screens, through Postgres LISTEN/NOTIFY: a notify sent
 * inside a transaction is delivered only when it commits (never for a rolled-back change), and every
 * server instance hears every change, so it keeps working with more than one instance.
 */
@Injectable()
export class EventsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(EventsService.name);
  private readonly bus = new Subject<BusEvent>();
  /** Fires when the server shuts down: open streams end so the server can stop (and restart). */
  readonly closing = new Subject<void>();
  private client: Client | null = null;
  private stopped = false;
  private retryMs = 1000;
  private wasConnected = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    void this.connect();
  }

  async onModuleDestroy() {
    this.stopped = true;
    this.closing.next();
    this.closing.complete();
    this.bus.complete();
    await this.client?.end().catch(() => undefined);
  }

  private async connect() {
    if (this.stopped) return;
    // LISTEN needs a session of its own: a transaction pooler (Supabase 6543) never delivers notifications.
    const url = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL!);
    url.searchParams.delete('schema');
    const client = new Client({ connectionString: url.toString() });
    this.client = client;
    const retry = () => {
      if (this.client !== client) return;
      this.client = null;
      client.end().catch(() => undefined);
      if (this.stopped) return;
      setTimeout(() => void this.connect(), this.retryMs).unref();
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
    };
    client.on('error', (e) => {
      this.log.warn(`Live updates listener lost its connection: ${e.message}`);
      retry();
    });
    client.on('end', retry);
    client.on('notification', (n) => this.onNotify(n.payload));
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      this.retryMs = 1000;
      // Changes made while we were away were missed: screens refetch.
      if (this.wasConnected) this.bus.next({ kind: 'resync' });
      this.wasConnected = true;
    } catch (e) {
      this.log.warn(`Live updates listener could not connect: ${e instanceof Error ? e.message : String(e)}`);
      retry();
    }
  }

  private onNotify(payload: string | undefined) {
    try {
      const p = JSON.parse(payload ?? '') as { t?: unknown; k?: unknown };
      if (typeof p.t !== 'string' || !Array.isArray(p.k)) return;
      const topics = p.k.filter((x): x is EventTopic => typeof x === 'string' && KNOWN.has(x));
      if (topics.length) this.bus.next({ kind: 'change', tenantId: p.t, topics });
    } catch {
      /* not ours */
    }
  }

  /**
   * Announce that these areas of a gym changed. Pass the transaction so it is announced on commit.
   * Never throws: live updates are a convenience, the change itself matters.
   */
  async publish(tenantId: string | null | undefined, topics: EventTopic[], tx?: ScopedTx | Prisma.TransactionClient) {
    if (!tenantId || !topics.length) return;
    const payload = JSON.stringify({ t: tenantId, k: [...new Set(topics)] });
    const client = (tx ?? this.prisma.system) as Prisma.TransactionClient;
    if (tx) {
      // Inside a transaction a failed statement would abort it, so this must not fail: the payload is tiny.
      await client.$executeRaw`SELECT pg_notify(${CHANNEL}, ${payload})`;
      return;
    }
    await client.$executeRaw`SELECT pg_notify(${CHANNEL}, ${payload})`.catch((e: unknown) => this.log.warn(`Could not announce a change: ${String(e)}`));
  }

  /** Changes in one gym (plus resyncs). */
  forTenant(tenantId: string): Observable<{ kind: 'change'; topics: EventTopic[] } | { kind: 'resync' }> {
    return this.bus.pipe(
      filter((e) => e.kind === 'resync' || e.tenantId === tenantId),
      map((e) => (e.kind === 'resync' ? { kind: 'resync' as const } : { kind: 'change' as const, topics: e.topics })),
    );
  }
}
