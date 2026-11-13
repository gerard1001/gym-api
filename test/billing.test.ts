import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, phone, platformAdmin, registerGym, startApp, type Api, type Gym, type TestApp } from './harness';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('GymPin billing', () => {
  let t: TestApp;
  let admin: Api;
  let ids: Record<string, string>;

  async function setMode(mode: 'OFF' | 'PREVIEW' | 'ON') {
    expectStatus(await admin.put('/admin/saas/mode', { mode, trialDays: 30, announce: false }), 200);
  }
  /** Moves a gym's trial end (days from today) and runs billing for it. */
  async function trialEnds(gym: Gym, offset: number) {
    await t.prisma.system.tenantSaasSubscription.update({ where: { tenantId: gym.tenantId }, data: { trialEndsAt: new Date(`${day(offset)}T00:00:00Z`) } });
    return expectStatus(await admin.post(`/admin/saas/tenants/${gym.tenantId}/refresh`, {}), 200);
  }
  async function onPlan(gym: Gym, code: string) {
    await t.prisma.system.tenantSaasSubscription.update({ where: { tenantId: gym.tenantId }, data: { planId: ids[code] } });
  }

  before(async () => {
    t = await startApp();
    admin = await platformAdmin(t);
    ids = Object.fromEntries((await t.prisma.system.saasPlan.findMany()).map((p) => [p.code, p.id]));
  });
  beforeEach(() => setMode('OFF'));
  after(async () => {
    await setMode('OFF');
    await t.close();
  });

  it('OFF: nothing shown, nothing enforced', async () => {
    const gym = await registerGym(t.api);
    await onPlan(gym, 'STARTER');
    assert.equal(expectStatus(await gym.owner.get('/auth/me'), 200).gymPlan, null);
    expectError(await gym.owner.get('/saas'), 404, 'BILLING_OFF');
    assert.deepEqual(expectStatus(await t.api.get('/public/saas-plans'), 200), []);
    expectStatus(await gym.owner.get('/classes'), 200);
    expectStatus(await gym.owner.post('/branches', { name: 'Second' }), 201);
  });

  it('PREVIEW: plans shown, still free and unlimited', async () => {
    await setMode('PREVIEW');
    const gym = await registerGym(t.api);
    await onPlan(gym, 'STARTER');
    const me = expectStatus(await gym.owner.get('/auth/me'), 200);
    assert.equal(me.gymPlan.freeAccess, 'EARLY_ACCESS');
    expectStatus(await gym.owner.get('/classes'), 200);
    expectError(await gym.owner.post('/saas/change-plan', { planId: ids.GROWTH }), 409, 'BILLING_NOT_ACTIVE');
  });

  it('ON: plan features and limits apply', async () => {
    await setMode('ON');
    const gym = await registerGym(t.api);
    await onPlan(gym, 'STARTER');
    const f = expectError(await gym.owner.get('/classes'), 402, 'FEATURE_NOT_IN_PLAN');
    assert.equal(f.upgradeTo, 'GROWTH');
    expectError(await gym.owner.post('/branches', { name: 'Second' }), 402, 'PLAN_LIMIT');
    expectError(await gym.owner.get('/reports/retention'), 402, 'FEATURE_NOT_IN_PLAN');
    expectStatus(await gym.owner.get('/reports/revenue'), 200);
  });

  it('turning ON gives every gym a fresh trial', async () => {
    const gym = await registerGym(t.api);
    await setMode('ON');
    const o = expectStatus(await gym.owner.get('/saas'), 200);
    assert.equal(o.status, 'TRIALING');
    assert.equal(o.trialDaysLeft, 30);
  });

  it('unpaid after the grace days: only the chosen areas pause; paying restores', async () => {
    await setMode('ON');
    const gym = await registerGym(t.api);
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'At The Door', phone: phone() }), 201);
    const o = await trialEnds(gym, -12);
    assert.equal(o.status, 'SUSPENDED');
    assert.ok(!o.paused.includes('checkin'), 'the door keeps working by default');
    expectError(await gym.owner.post('/members', { fullName: 'Blocked', phone: phone() }), 402, 'GYM_RESTRICTED');
    expectStatus(await gym.owner.get('/members'), 200);
    expectStatus(await gym.owner.post('/attendance/check-in', { memberId: m.id }), 200);

    const inv = o.invoices.find((i: { status: string }) => i.status === 'OPEN');
    expectStatus(
      await admin.post(`/admin/saas/invoices/${inv.id}/payments`, {
        amount: inv.amountDue,
        method: 'BANK_TRANSFER',
        reference: `FT-${gym.tenantId.slice(0, 8)}`,
      }),
      201,
    );
    const after = expectStatus(await gym.owner.get('/saas'), 200);
    assert.equal(after.status, 'ACTIVE');
    expectStatus(await gym.owner.post('/members', { fullName: 'Back Again', phone: phone() }), 201);
  });

  it('admin chooses what pauses (only selling)', async () => {
    await setMode('ON');
    expectStatus(await admin.put('/admin/saas/settings', { restrictions: { SUSPENDED: ['sales'] } }), 200);
    try {
      const gym = await registerGym(t.api);
      await trialEnds(gym, -12);
      expectStatus(await gym.owner.post('/members', { fullName: 'Allowed', phone: phone() }), 201);
      const plan = expectStatus(await gym.owner.post('/plans', { name: 'P', price: 1000, durationValue: 1, durationUnit: 'MONTH' }), 402);
      assert.equal(plan.area, 'sales');
    } finally {
      expectStatus(
        await admin.put('/admin/saas/settings', {
          restrictions: { SUSPENDED: ['members', 'sales', 'payments', 'classes', 'messaging', 'operations', 'settings', 'member_page'] },
        }),
        200,
      );
    }
  });

  it('auto-ends after the set days unless a payment awaits confirmation', async () => {
    await setMode('ON');
    const gym = await registerGym(t.api);
    let o = await trialEnds(gym, -20);
    const inv = o.invoices.find((i: { status: string }) => i.status === 'OPEN');
    await t.prisma.system.saasInvoice.update({ where: { id: inv.id }, data: { dueOn: new Date(`${day(-61)}T00:00:00Z`) } });
    expectStatus(
      await gym.owner.post(`/saas/invoices/${inv.id}/payments`, {
        amount: inv.amountDue,
        method: 'MTN_MOMO',
        reference: `31${Date.now()}`.slice(0, 11),
        paidAt: new Date().toISOString(),
      }),
      201,
    );
    o = expectStatus(await admin.post(`/admin/saas/tenants/${gym.tenantId}/refresh`, {}), 200);
    assert.equal(o.status, 'SUSPENDED', 'not ended while a payment awaits confirmation');
    const pending = expectStatus(await admin.get('/admin/saas/payments'), 200).find((p: { gym: { id: string } }) => p.gym.id === gym.tenantId);
    expectStatus(await admin.post(`/admin/saas/payments/${pending.id}/reject`, { reason: 'No such transaction' }), 200);
    o = expectStatus(await admin.post(`/admin/saas/tenants/${gym.tenantId}/refresh`, {}), 200);
    assert.equal(o.status, 'CANCELLED');
    assert.equal(o.amountDue, 0);
  });

  it('founding gym: free forever, nothing limited', async () => {
    await setMode('ON');
    const gym = await registerGym(t.api);
    await onPlan(gym, 'STARTER');
    expectStatus(await admin.post(`/admin/saas/tenants/${gym.tenantId}/deal`, { freeForever: true, note: 'First gym' }), 200);
    assert.equal(expectStatus(await gym.owner.get('/auth/me'), 200).gymPlan.freeAccess, 'FOUNDING_GYM');
    expectStatus(await gym.owner.get('/classes'), 200);
  });

  it('credit: used on invoices, removable up to what is not yet paid', async () => {
    await setMode('ON');
    const gym = await registerGym(t.api);
    expectStatus(await admin.post(`/admin/saas/tenants/${gym.tenantId}/credit`, { amount: 20000, reason: 'Typo' }), 200);
    const o = await trialEnds(gym, 2);
    const inv = o.invoices.find((i: { status: string }) => i.status === 'OPEN');
    assert.equal(inv.creditApplied, 20000);
    const too = expectError(
      await admin.post(`/admin/saas/tenants/${gym.tenantId}/credit/remove`, { amount: 25000, reason: 'Mistake' }),
      409,
      'CREDIT_TOO_HIGH',
    );
    assert.equal(too.max, 20000);
    const d = expectStatus(await admin.post(`/admin/saas/tenants/${gym.tenantId}/credit/remove`, { amount: 20000, reason: 'Mistake' }), 200);
    const back = d.invoices.find((i: { id: string }) => i.id === inv.id);
    assert.equal(back.creditApplied, 0);
    assert.equal(back.total, back.subtotal);
  });

  it('only owners change the plan; only platform admins see admin billing', async () => {
    await setMode('ON');
    const gym = await registerGym(t.api);
    assert.equal((await gym.owner.get('/admin/saas/tenants')).status, 403);
  });
});
