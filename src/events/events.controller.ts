import { Controller, Get, Header, HttpStatus, type MessageEvent, Sse } from '@nestjs/common';
import { bufferTime, concat, defer, EMPTY, filter, finalize, from, interval, map, merge, mergeMap, type Observable, of, takeWhile } from 'rxjs';
import type { EventTopic, LiveEventData, LiveEventName } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { ctx, currentTenant } from '../common/request-context';
import { EventsService } from './events.service';
import { AttentionService } from './attention.service';

const PING_MS = 25_000;
/** How often an open stream re-checks that the session and the staff access are still valid. */
const RECHECK_MS = 60_000;
/** Combine bursts (an import, a bulk change) into one event. */
const COALESCE_MS = 1000;
/** Open streams per session (one per open tab); more is a runaway client. */
const MAX_STREAMS_PER_SESSION = 8;

const open = new Map<string, number>();

function event(type: LiveEventName, topics: EventTopic[] = [], retry?: number): MessageEvent {
  const data: LiveEventData = { topics };
  return { type, data, ...(retry ? { retry } : {}) };
}

@Controller()
export class EventsController {
  constructor(
    private readonly events: EventsService,
    private readonly attention: AttentionService,
    private readonly prisma: PrismaService,
  ) {}

  /** What needs someone's attention, for the sidebar badges (only what the caller may act on). */
  @Get('attention')
  get() {
    return this.attention.get();
  }

  /**
   * Live updates (Server-Sent Events, cookie auth): `new EventSource('/api/events', { withCredentials: true })`.
   * Events say which areas changed (see LiveEventName / EventTopic); refetch, nothing else is sent.
   */
  @Sse('events')
  @Header('Cache-Control', 'no-cache, no-transform')
  @Header('X-Accel-Buffering', 'no')
  stream(): Observable<MessageEvent> {
    const c = ctx();
    const tenantId = currentTenant().id;
    const sessionId = c.sessionId!;
    const staffId = c.staffMembershipId;
    const support = c.support;
    if ((open.get(sessionId) ?? 0) >= MAX_STREAMS_PER_SESSION) {
      throw new AppError('TOO_MANY_STREAMS', 'Too many open live-update connections — close some tabs', HttpStatus.TOO_MANY_REQUESTS);
    }

    const stillAllowed = async () => {
      const [s, staff] = await Promise.all([
        this.prisma.system.session.findUnique({
          where: { id: sessionId },
          select: {
            revokedAt: true,
            expiresAt: true,
            tenantId: true,
            supportSince: true,
            user: { select: { status: true, isPlatformAdmin: true } },
            tenant: { select: { status: true } },
          },
        }),
        staffId ? this.prisma.system.staffMembership.findUnique({ where: { id: staffId }, select: { status: true } }) : null,
      ]);
      const signedIn = !!s && !s.revokedAt && s.expiresAt > new Date() && s.tenantId === tenantId && s.user.status !== 'SUSPENDED';
      // GymPin support: the same visit, still a platform admin, time not up.
      if (support) return signedIn && s.supportSince?.getTime() === support.since.getTime() && s.user.isPlatformAdmin && support.endsAt > new Date();
      return signedIn && s.tenant?.status === 'ACTIVE' && staff?.status === 'ACTIVE';
    };

    const changes = this.events.forTenant(tenantId);
    const changed = changes.pipe(
      filter((e) => e.kind === 'change'),
      bufferTime(COALESCE_MS),
      filter((batch) => batch.length > 0),
      map((batch) => event('change', [...new Set(batch.flatMap((e) => (e.kind === 'change' ? e.topics : [])))])),
    );
    const resync = changes.pipe(
      filter((e) => e.kind === 'resync'),
      map(() => event('resync')),
    );
    const ping = interval(PING_MS).pipe(map(() => event('ping')));
    const ended = interval(RECHECK_MS).pipe(
      mergeMap(() => from(stillAllowed().catch(() => true))),
      filter((ok) => !ok),
    );

    // Server shutting down: end with `resync` so the browser reconnects (to the new server) and refetches.
    const closing = this.events.closing.pipe(map(() => 'closing' as const));
    const live = merge(changed, resync, ping, ended.pipe(map(() => null)), closing);
    return defer(() => {
      open.set(sessionId, (open.get(sessionId) ?? 0) + 1);
      let signedOut = false;
      return concat(
        of(event('ready', [], 5000)),
        live.pipe(
          // Server shutting down: just end; the browser reconnects to the new server.
          takeWhile((e): e is MessageEvent | null => e !== 'closing'),
          // Signed out / access removed: say `ended` (the browser stops reconnecting).
          takeWhile((e): e is MessageEvent => {
            if (e === null) signedOut = true;
            return e !== null;
          }),
        ),
        defer(() => (signedOut ? of(event('ended')) : EMPTY)),
      );
    }).pipe(
      finalize(() => {
        const n = (open.get(sessionId) ?? 1) - 1;
        if (n > 0) open.set(sessionId, n);
        else open.delete(sessionId);
      }),
    );
  }
}
