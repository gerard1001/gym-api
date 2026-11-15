import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectError, expectStatus, memberWithMembership, phone, registerGym, startApp, type Gym, type TestApp } from './harness';
import { TENANT_MODELS } from '../src/prisma/tenant-extension';

/** Gym-owned tables read across gyms on purpose (platform data, sessions, audit). */
const CROSS_GYM_BY_DESIGN = new Set(['Session', 'AuditLog', 'GymPostReport', 'TenantSlugAlias', 'TenantSaasSubscription', 'SaasInvoice', 'SaasPayment', 'SaasNotice']);

describe('every gym-owned table is isolated', () => {
  it('each model with a tenantId is in TENANT_MODELS (or explicitly cross-gym)', () => {
    const schema = readFileSync(join(__dirname, '..', '..', 'prisma', 'schema.prisma'), 'utf8');
    const models = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].filter((m) => /^\s+tenantId\s/m.test(m[2])).map((m) => m[1]);
    assert.ok(models.length > 20, 'schema parsed');
    const missing = models.filter((m) => !TENANT_MODELS.has(m) && !CROSS_GYM_BY_DESIGN.has(m));
    assert.deepEqual(missing, [], `Add these to TENANT_MODELS (src/prisma/tenant-extension.ts) or to CROSS_GYM_BY_DESIGN here: ${missing.join(', ')}`);
  });
});

describe('one gym cannot see or change another gym', () => {
  let t: TestApp;
  let a: Gym;
  let b: Gym;
  let aMember: { id: string };
  let aPayment: string;
  let aTemplate: string;

  before(async () => {
    t = await startApp();
    a = await registerGym(t.api, 'Gym A');
    b = await registerGym(t.api, 'Gym B');
    const { member } = await memberWithMembership(a);
    aMember = member;
    aPayment = expectStatus(await a.owner.get(`/members/${member.id}`), 200).payments[0].id;
    aTemplate = expectStatus(await a.owner.post('/message-templates', { name: 'A secret template', purpose: 'UTILITY', body: 'Hi {{firstName}}' }), 201).id;
  });
  after(() => t.close());

  it('lists only its own members', async () => {
    const list = expectStatus(await b.owner.get('/members'), 200);
    assert.equal(list.total, 0);
  });

  it('cannot open, edit or archive another gym’s member', async () => {
    expectError(await b.owner.get(`/members/${aMember.id}`), 404, 'NOT_FOUND');
    assert.equal((await b.owner.patch(`/members/${aMember.id}`, { fullName: 'Hacked' })).status, 404);
    assert.equal((await b.owner.post(`/members/${aMember.id}/archive`, {})).status, 404);
    const still = expectStatus(await a.owner.get(`/members/${aMember.id}`), 200);
    assert.notEqual(still.fullName, 'Hacked');
  });

  it('cannot see or refund another gym’s payment', async () => {
    assert.equal((await b.owner.get(`/payments/${aPayment}`)).status, 404);
    assert.equal((await b.owner.post(`/payments/${aPayment}/refunds`, { amount: 1000, method: 'CASH', reason: 'steal it' })).status, 404);
    assert.equal(expectStatus(await b.owner.get('/payments'), 200).total, 0);
  });

  it('message templates are per gym (regression: MessageTemplate was unscoped)', async () => {
    const own = expectStatus(await b.owner.get('/message-templates'), 200);
    assert.deepEqual(
      own.custom.map((x: { name: string }) => x.name),
      [],
    );
    expectStatus(await b.owner.post('/message-templates', { name: 'A secret template', purpose: 'UTILITY', body: 'Hello' }), 201);
    assert.notEqual((await b.owner.del(`/message-templates/custom/${aTemplate}`)).status, 200);
    const aStill = expectStatus(await a.owner.get('/message-templates'), 200);
    assert.equal(aStill.custom.length, 1);
  });

  it('cannot check in another gym’s member', async () => {
    const r = await b.owner.post('/attendance/check-in', { memberId: aMember.id });
    assert.ok([400, 404].includes(r.status), JSON.stringify(r.body));
  });

  it('same phone number can exist in both gyms', async () => {
    const p = phone();
    expectStatus(await a.owner.post('/members', { fullName: 'Shared One', phone: p }), 201);
    expectStatus(await b.owner.post('/members', { fullName: 'Shared One', phone: p }), 201);
  });
});
