import './env';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/bootstrap';
import { PrismaService } from '../src/prisma/prisma.service';
import { sha256 } from '../src/common/crypto';

export interface Res<T = any> {
  status: number;
  body: T;
}

/** A tiny API client: Bearer token sessions, JSON in and out. */
export class Api {
  constructor(
    readonly base: string,
    readonly token?: string,
    private readonly headers: Record<string, string> = {},
  ) {}

  as(token: string) {
    return new Api(this.base, token);
  }

  with(headers: Record<string, string>) {
    return new Api(this.base, this.token, { ...this.headers, ...headers });
  }

  async req<T = any>(method: string, path: string, body?: unknown): Promise<Res<T>> {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        'X-Requested-With': 'test',
        'X-Client': 'api',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...this.headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* CSV, text */
    }
    return { status: res.status, body: parsed as T };
  }
  get<T = any>(path: string) {
    return this.req<T>('GET', path);
  }
  post<T = any>(path: string, body: unknown = {}) {
    return this.req<T>('POST', path, body);
  }
  patch<T = any>(path: string, body: unknown) {
    return this.req<T>('PATCH', path, body);
  }
  put<T = any>(path: string, body: unknown) {
    return this.req<T>('PUT', path, body);
  }
  del<T = any>(path: string) {
    return this.req<T>('DELETE', path);
  }
  /** multipart/form-data upload (field "file" + extra text fields). */
  async upload<T = any>(path: string, file: Buffer, filename = 'photo.jpg', fields: Record<string, string> = {}): Promise<Res<T>> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file)]), filename);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const res = await fetch(this.base + path, {
      method: 'POST',
      headers: { 'X-Requested-With': 'test', 'X-Client': 'api', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...this.headers },
      body: form,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed as T };
  }
}

/** Asserts the status and returns the body (shows the error body when it differs). */
export function expectStatus<T = any>(res: Res<T>, status: number): T {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

/** Asserts an error response: status and code. */
export function expectError(res: Res, status: number, code: string) {
  assert.equal(res.status, status, `expected ${status} ${code}, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.equal((res.body as { code?: string }).code, code, JSON.stringify(res.body));
  return res.body as Record<string, any>;
}

export const unique = () => randomBytes(4).toString('hex');

export interface TestApp {
  app: INestApplication;
  api: Api;
  prisma: PrismaService;
  close(): Promise<void>;
}

/** The real app on a random port, against the test database. */
export async function startApp(): Promise<TestApp> {
  const app = await createApp();
  await app.listen(0);
  const address = app.getHttpServer().address() as { port: number };
  const api = new Api(`http://127.0.0.1:${address.port}/api`);
  return { app, api, prisma: app.get(PrismaService), close: () => app.close() };
}

export interface Gym {
  tenantId: string;
  owner: Api;
  ownerEmail: string;
  name: string;
}

/** Registers a new gym; returns the owner's client. */
export async function registerGym(api: Api, name = `Gym ${unique()}`): Promise<Gym> {
  const id = unique();
  const ownerEmail = `owner-${id}@example.test`;
  const reg = expectStatus(
    await api.post('/auth/register-gym', {
      gymName: name,
      gymPhone: '0788123456',
      gymEmail: `gym-${id}@example.test`,
      ownerName: 'Olive Owner',
      ownerEmail,
      password: 'password123',
    }),
    201,
  );
  const owner = api.as(reg.token);
  return { tenantId: reg.tenantId, owner, ownerEmail, name };
}

let phoneCounter = 0;
/** A unique Rwandan mobile number per call (per process). */
export function phone() {
  phoneCounter++;
  return `0788${String(100000 + (((Date.now() % 800000) + phoneCounter * 7) % 900000)).padStart(6, '0')}`;
}

/** Invites and joins a staff member (sets the email code directly, as the email would). */
export async function addStaff(t: TestApp, gym: Gym, role: 'ADMIN' | 'RECEPTIONIST' | 'TRAINER', branchId?: string) {
  const email = `${role.toLowerCase()}-${unique()}@example.test`;
  const inv = expectStatus(await gym.owner.post('/staff/invitations', { email, role, ...(branchId ? { branchId } : {}) }), 201);
  const token = inv.inviteUrl.split('/').pop()!;
  const row = await t.prisma.system.invitation.findFirstOrThrow({ where: { email } });
  await t.prisma.system.invitation.update({
    where: { id: row.id },
    data: { codeHash: sha256(`invite:${row.id}:123456`), codeExpiresAt: new Date(Date.now() + 600_000) },
  });
  const joined = expectStatus(await t.api.post(`/invitations/${token}/accept`, { fullName: `${role} Person`, password: 'password123', code: '123456' }), 200);
  return { api: t.api.as(joined.token), email };
}

/**
 * Turns the gym's directory listing on (with any profile fields) and approves it, as GymPin's review
 * would: for tests about the public pages, not about the review itself (test/listing-review.test.ts).
 */
export async function listPublicly(t: TestApp, gym: Gym, profile: Record<string, unknown> = {}) {
  expectStatus(await gym.owner.patch('/tenant', { isListed: true, ...profile }), 200);
  await t.prisma.system.tenant.update({ where: { id: gym.tenantId }, data: { listingReview: 'APPROVED', listingReviewedAt: new Date() } });
}

/** Makes a fresh user a platform admin (via a throwaway gym of their own). */
export async function platformAdmin(t: TestApp) {
  const g = await registerGym(t.api, `Admin ${unique()}`);
  await t.prisma.system.user.update({ where: { email: g.ownerEmail }, data: { isPlatformAdmin: true } });
  return g.owner;
}

/** A plan + a member with a membership. `paid` is what was paid at the sale (default: all). */
export async function memberWithMembership(gym: Gym, opts: { price?: number; paid?: number } = {}) {
  const price = opts.price ?? 30000;
  const plan = expectStatus(await gym.owner.post('/plans', { name: `Monthly ${unique()}`, price, durationValue: 1, durationUnit: 'MONTH' }), 201);
  const member = expectStatus(await gym.owner.post('/members', { fullName: `Member ${unique()}`, phone: phone() }), 201);
  const paid = opts.paid ?? price;
  const sub = expectStatus(
    await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: plan.id, ...(paid > 0 ? { payment: { amount: paid, method: 'CASH' } } : {}) }),
    201,
  );
  return { plan, member, sub };
}
