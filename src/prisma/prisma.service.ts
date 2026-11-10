import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from './client-factory';
import { tenantIsolation } from './tenant-extension';

function createScopedClient(base: PrismaClient) {
  return base.$extends(tenantIsolation);
}
export type ScopedPrisma = ReturnType<typeof createScopedClient>;
export type ScopedTx = Parameters<Parameters<ScopedPrisma['$transaction']>[0]>[0];

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  /** Unscoped client: only for auth, platform administration and cross-tenant system tasks. */
  readonly system: PrismaClient = createPrismaClient();
  /** Tenant-scoped client: use for everything gym-owned. */
  readonly db: ScopedPrisma = createScopedClient(this.system);

  async onModuleInit() {
    await this.system.$connect();
  }

  async onModuleDestroy() {
    await this.system.$disconnect();
  }
}
