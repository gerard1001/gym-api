import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Server } from 'node:http';

/** Requests still running get this long to finish when the server stops. */
const FORCE_AFTER_MS = 5_000;

/**
 * Stopping the server waits for every open connection to finish. Long-lived ones (live-update
 * streams, idle keep-alive connections from the Next.js proxy) never do, so the old process
 * would hang and `nest start --watch` would never start the new one. Close idle connections at
 * once, and anything still open after a few seconds.
 */
@Injectable()
export class GracefulShutdown implements BeforeApplicationShutdown {
  private readonly log = new Logger('Shutdown');

  constructor(private readonly host: HttpAdapterHost) {}

  beforeApplicationShutdown() {
    const server = this.host.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server) return;
    server.closeIdleConnections?.();
    setTimeout(() => {
      this.log.warn('Closing connections still open after 5 s');
      server.closeAllConnections?.();
    }, FORCE_AFTER_MS).unref();
  }
}
