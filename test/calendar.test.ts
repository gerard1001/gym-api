import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addStaff, expectError, expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { addDays, todayInTimezone } from '../src/shared';

describe('calendars and live displays', () => {
  let t: TestApp;
  let gym: Gym;
  let planId: string;
  const today = todayInTimezone('Africa/Kigali');

  async function newMember() {
    return expectStatus(await gym.owner.post('/members', { fullName: `Cal ${unique()}`, phone: phone(), registrationDate: addDays(today, -40) }), 201)
      .id as string;
  }
  async function sell(memberId: string, startDate: string, paid = 20000, startMode = 'CUSTOM') {
    return expectStatus(
      await gym.owner.post(`/members/${memberId}/subscriptions`, {
        planId,
        startMode,
        ...(startMode === 'CUSTOM' ? { startDate } : {}),
        ...(paid ? { payment: { amount: paid, method: 'CASH' } } : {}),
      }),
      201,
    );
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    planId = expectStatus(await gym.owner.post('/plans', { name: 'Monthly', price: 20000, durationValue: 1, durationUnit: 'MONTH' }), 201).id;
  });
  after(() => t.close());

  it('member calendar: covered days, before joining, visits and the day they paid', async () => {
    const id = await newMember();
    const sub = await sell(id, addDays(today, -10));
    expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200);
    const c = expectStatus(await gym.owner.get(`/members/${id}/calendar?from=${addDays(today, -15)}&to=${addDays(today, 25)}`), 200);
    const day = (d: string) => c.days.find((x: { date: string }) => x.date === d);
    assert.equal(c.days.length, 41);
    assert.equal(day(addDays(today, -11)).state, 'NONE');
    assert.equal(day(addDays(today, -10)).state, 'COVERED');
    assert.deepEqual(day(today).membershipIds, [sub.id]);
    assert.equal(day(today).visits, 1);
    assert.equal(day(today).paid, 20000, 'paid at the desk today');
    assert.equal(day(sub.endDate).state, 'COVERED');
    assert.equal(day(addDays(sub.endDate, 1)).state, 'NONE');
    assert.equal(c.summary.coveredUntil, sub.endDate);
    assert.equal(c.memberships[0].colorIndex, 0);
    assert.equal(c.summary.visits, 1);
  });

  it('frozen days, owing flag, and a queued renewal extends "covered until"', async () => {
    const id = await newMember();
    const first = await sell(id, addDays(today, -5), 5000);
    expectStatus(
      await gym.owner.post(`/subscriptions/${first.id}/freezes`, { startDate: addDays(today, 3), endDate: addDays(today, 5), reason: 'Travelling' }),
      201,
    );
    const next = await sell(id, '', 20000, 'AFTER_CURRENT');
    const c = expectStatus(await gym.owner.get(`/members/${id}/calendar?from=${today}&to=${addDays(today, 70)}`), 200);
    const day = (d: string) => c.days.find((x: { date: string }) => x.date === d);
    assert.equal(day(today).owing, true);
    assert.equal(day(addDays(today, 4)).state, 'FROZEN');
    assert.equal(c.freezes.length, 1);
    const nextSub = c.memberships.find((m: { id: string }) => m.id === next.id);
    assert.equal(day(nextSub.startDate).owing, false);
    assert.equal(c.summary.coveredUntil, nextSub.endDate, 'no gap between the two');
    assert.ok(c.summary.daysLeft > 30);
  });

  it('defaults to this month; refuses huge ranges; other gyms get 404', async () => {
    const id = await newMember();
    const c = expectStatus(await gym.owner.get(`/members/${id}/calendar`), 200);
    assert.equal(c.from, `${today.slice(0, 8)}01`);
    assert.ok(c.days.length >= 28 && c.days.length <= 31);
    assert.equal(c.summary.coveredUntil, null);
    expectError(await gym.owner.get(`/members/${id}/calendar?from=2025-01-01&to=2026-12-31`), 400, 'RANGE_TOO_LONG');
    const other = await registerGym(t.api);
    assert.equal((await other.owner.get(`/members/${id}/calendar`)).status, 404);
  });

  it('renewals calendar: who ends when, who already renewed; amounts hidden from trainers', async () => {
    const a = await newMember();
    const b = await newMember();
    const subA = await sell(a, addDays(today, -20));
    await sell(b, addDays(today, -20));
    await sell(b, '', 20000, 'AFTER_CURRENT');
    const r = expectStatus(await gym.owner.get(`/calendar/renewals?from=${subA.endDate}&to=${subA.endDate}`), 200);
    const mine = r.items.filter((i: { member: { id: string } }) => [a, b].includes(i.member.id));
    assert.equal(mine.length, 2);
    assert.equal(mine.find((i: { member: { id: string } }) => i.member.id === a).renewed, false);
    assert.equal(mine.find((i: { member: { id: string } }) => i.member.id === b).renewed, true);
    assert.ok(r.totals.expectedAmount >= 20000);
    const trainer = await addStaff(t, gym, 'TRAINER');
    const tr = expectStatus(await trainer.api.get(`/calendar/renewals?from=${subA.endDate}&to=${subA.endDate}`), 200);
    assert.equal(tr.totals.expectedAmount, null);
    assert.equal(tr.items[0].price, null);
  });

  it('who is in now: appears on check-in, gone after check-out', async () => {
    const id = await newMember();
    await sell(id, today);
    const r = expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200);
    let now = expectStatus(await gym.owner.get('/attendance/now'), 200);
    assert.ok(now.items.some((i: { member: { id: string } }) => i.member.id === id));
    expectStatus(await gym.owner.post(`/attendance/${r.record.id}/check-out`, {}), 200);
    now = expectStatus(await gym.owner.get('/attendance/now'), 200);
    assert.ok(!now.items.some((i: { member: { id: string } }) => i.member.id === id));
  });

  it('busy times: weekday × hour heatmap in the attendance report', async () => {
    const rep = expectStatus(await gym.owner.get(`/reports/attendance?from=${addDays(today, -7)}&to=${today}`), 200);
    assert.ok(Array.isArray(rep.heatmap) && rep.heatmap.length > 0);
    const total = rep.heatmap.reduce((s: number, c: { visits: number }) => s + c.visits, 0);
    assert.equal(total, rep.totals.visits);
    for (const c of rep.heatmap) assert.ok(c.weekday >= 1 && c.weekday <= 7 && c.hour >= 0 && c.hour <= 23);
  });
});
