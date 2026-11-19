import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addStaff, expectError, expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { addDays, todayInTimezone } from '../src/shared';

describe('calendar actions: unfreeze days, add a missed visit', () => {
  let t: TestApp;
  let gym: Gym;
  let planId: string;
  const today = todayInTimezone('Africa/Kigali');

  /** A member with a 1-month membership from today and a freeze on days +5 … +14 (10 days). */
  async function frozenMember() {
    const m = expectStatus(await gym.owner.post('/members', { fullName: `Fz ${unique()}`, phone: phone() }), 201);
    const sub = expectStatus(
      await gym.owner.post(`/members/${m.id}/subscriptions`, { planId, startMode: 'CUSTOM', startDate: today, payment: { amount: 20000, method: 'CASH' } }),
      201,
    );
    const fr = expectStatus(
      await gym.owner.post(`/subscriptions/${sub.id}/freezes`, { startDate: addDays(today, 5), endDate: addDays(today, 14), reason: 'Travel' }),
      201,
    );
    return { memberId: m.id as string, subId: sub.id as string, freezeId: fr.freeze.id as string, endWithFreeze: fr.subscription.endDate as string };
  }
  const cal = async (memberId: string) => expectStatus(await gym.owner.get(`/members/${memberId}/calendar?from=${today}&to=${addDays(today, 60)}`), 200);
  const stateOn = (c: any, d: string) => c.days.find((x: { date: string }) => x.date === d).state;

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    planId = expectStatus(await gym.owner.post('/plans', { name: 'Monthly', price: 20000, durationValue: 1, durationUnit: 'MONTH' }), 201).id;
  });
  after(() => t.close());

  it('unfreezing days in the middle splits the freeze and gives the days back', async () => {
    const f = await frozenMember();
    const r = expectStatus(
      await gym.owner.post(`/subscriptions/${f.subId}/freezes/${f.freezeId}/unfreeze-days`, {
        from: addDays(today, 8),
        to: addDays(today, 9),
        reason: 'Came to train',
      }),
      200,
    );
    assert.equal(r.subscription.endDate, addDays(f.endWithFreeze, -2));
    const c = await cal(f.memberId);
    assert.equal(stateOn(c, addDays(today, 7)), 'FROZEN');
    assert.equal(stateOn(c, addDays(today, 8)), 'COVERED');
    assert.equal(stateOn(c, addDays(today, 9)), 'COVERED');
    assert.equal(stateOn(c, addDays(today, 10)), 'FROZEN');
    assert.equal(c.freezes.length, 2);
  });

  it('unfreezing the first days moves the start; the last days moves the end', async () => {
    const f = await frozenMember();
    expectStatus(
      await gym.owner.post(`/subscriptions/${f.subId}/freezes/${f.freezeId}/unfreeze-days`, {
        from: addDays(today, 5),
        to: addDays(today, 6),
        reason: 'Left later',
      }),
      200,
    );
    const r = expectStatus(
      await gym.owner.post(`/subscriptions/${f.subId}/freezes/${f.freezeId}/unfreeze-days`, { from: addDays(today, 14), reason: 'Back a day early' }),
      200,
    );
    assert.equal(r.freeze.startDate, addDays(today, 7));
    assert.equal(r.freeze.endDate, addDays(today, 13));
    assert.equal(r.subscription.endDate, addDays(f.endWithFreeze, -3));
  });

  it('unfreezing every day removes the freeze; days outside it are refused', async () => {
    const f = await frozenMember();
    expectError(
      await gym.owner.post(`/subscriptions/${f.subId}/freezes/${f.freezeId}/unfreeze-days`, { from: addDays(today, 20), reason: 'Wrong' }),
      400,
      'NOT_FROZEN',
    );
    const r = expectStatus(
      await gym.owner.post(`/subscriptions/${f.subId}/freezes/${f.freezeId}/unfreeze-days`, {
        from: addDays(today, 5),
        to: addDays(today, 14),
        reason: 'Did not travel',
      }),
      200,
    );
    assert.equal(r.freeze.status, 'CANCELLED');
    assert.equal(r.subscription.endDate, addDays(f.endWithFreeze, -10));
    assert.equal((await cal(f.memberId)).freezes.length, 0);
  });

  it('a missed visit can be added for a past day, once, by staff allowed to override', async () => {
    const f = await frozenMember();
    const when = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const r = expectStatus(
      await gym.owner.post('/attendance/manual', { memberId: f.memberId, checkedInAt: when, reason: 'Power cut, from the paper list' }),
      201,
    );
    assert.equal(r.allowed, true);
    expectError(await gym.owner.post('/attendance/manual', { memberId: f.memberId, checkedInAt: when, reason: 'Again' }), 409, 'DUPLICATE_VISIT');
    expectError(
      await gym.owner.post('/attendance/manual', { memberId: f.memberId, checkedInAt: new Date(Date.now() + 3_600_000).toISOString(), reason: 'Future' }),
      400,
      'VALIDATION_FAILED',
    );
    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    assert.equal(
      (
        await desk.api.post('/attendance/manual', {
          memberId: f.memberId,
          checkedInAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          reason: 'Paper list',
        })
      ).status,
      403,
    );
    const c = expectStatus(await gym.owner.get(`/members/${f.memberId}/calendar?from=${addDays(today, -3)}&to=${today}`), 200);
    assert.equal(c.summary.visits, 1);
  });

  it('an added visit counts against a visit pack', async () => {
    const opt = expectStatus(
      await gym.owner.post(`/plans/${planId}/options`, {
        label: `5 visits ${unique()}`,
        pricingKind: 'VISIT_PACK',
        visitLimit: 5,
        validityDays: 30,
        basePrice: 10000,
      }),
      201,
    );
    const optionId = opt.id ?? opt.options?.at(-1)?.id;
    const m = expectStatus(await gym.owner.post('/members', { fullName: `Pack ${unique()}`, phone: phone() }), 201);
    const sub = expectStatus(
      await gym.owner.post(`/members/${m.id}/subscriptions`, {
        priceOptionId: optionId,
        startMode: 'CUSTOM',
        startDate: addDays(today, -3),
        payment: { amount: 10000, method: 'CASH' },
      }),
      201,
    );
    expectStatus(
      await gym.owner.post('/attendance/manual', { memberId: m.id, checkedInAt: new Date(Date.now() - 86_400_000).toISOString(), reason: 'Forgot to scan' }),
      201,
    );
    const s = expectStatus(await gym.owner.get(`/subscriptions/${sub.id}`), 200);
    assert.equal(s.visitsUsed, 1);
  });
});
