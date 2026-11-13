import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addStaff, expectError, expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('check-in at the door', () => {
  let t: TestApp;
  let gym: Gym;
  let planId: string;

  /** A member whose 1-month membership started `startedDaysAgo` days ago; paid in full unless `paid` is set. */
  async function member(startedDaysAgo = 0, paid?: number) {
    const m = expectStatus(await gym.owner.post('/members', { fullName: `Door ${unique()}`, phone: phone() }), 201);
    const pay = paid === undefined ? 20000 : paid;
    expectStatus(
      await gym.owner.post(`/members/${m.id}/subscriptions`, {
        planId,
        startMode: 'CUSTOM',
        startDate: daysAgo(startedDaysAgo),
        ...(pay > 0 ? { payment: { amount: pay, method: 'CASH' } } : {}),
      }),
      201,
    );
    return m.id as string;
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    planId = expectStatus(await gym.owner.post('/plans', { name: 'Monthly', price: 20000, durationValue: 1, durationUnit: 'MONTH' }), 201).id;
  });
  after(() => t.close());

  it('an active member gets in; a second scan within 10 minutes is not counted twice', async () => {
    const id = await member();
    assert.equal(expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200).outcome, 'CHECKED_IN');
    assert.equal(expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200).outcome, 'ALREADY_IN');
    const visits = await t.prisma.system.attendanceRecord.count({ where: { memberId: id } });
    assert.equal(visits, 1);
  });

  it('expired + BLOCK: refused; only staff with override can let them in, with a reason', async () => {
    expectStatus(await gym.owner.patch('/tenant', { checkInWhenExpired: 'BLOCK' }), 200);
    const id = await member(45);
    const refused = expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200);
    assert.equal(refused.outcome, 'REFUSED');
    assert.equal(refused.status, 'EXPIRED');

    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    const r = await desk.api.post('/attendance/check-in', { memberId: id, override: { reason: 'Promised to pay today' } });
    assert.equal(r.status, 403, JSON.stringify(r.body));

    const ok = expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id, override: { reason: 'Promised to pay today' } }), 200);
    assert.equal(ok.outcome, 'CHECKED_IN');
    const rec = await t.prisma.system.attendanceRecord.findFirstOrThrow({ where: { memberId: id, allowed: true } });
    assert.equal(rec.overrideReason, 'Promised to pay today');
  });

  it('expired + WARN: let in, with the problem shown', async () => {
    expectStatus(await gym.owner.patch('/tenant', { checkInWhenExpired: 'WARN' }), 200);
    const id = await member(45);
    const r = expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200);
    assert.equal(r.outcome, 'CHECKED_IN');
    assert.equal(r.status, 'EXPIRED');
  });

  it('owing + BLOCK: refused until paid', async () => {
    expectStatus(await gym.owner.patch('/tenant', { checkInWhenOwing: 'BLOCK' }), 200);
    const id = await member(0, 5000);
    assert.equal(expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200).outcome, 'REFUSED');
    expectStatus(await gym.owner.post('/payments', { memberId: id, amount: 15000, method: 'CASH' }), 201);
    assert.equal(expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200).outcome, 'CHECKED_IN');
    expectStatus(await gym.owner.patch('/tenant', { checkInWhenOwing: 'ALLOW' }), 200);
  });

  it('closed hours + BLOCK: refused', async () => {
    const branch = expectStatus(await gym.owner.get('/branches'), 200);
    const id0 = (Array.isArray(branch) ? branch : branch.items)[0].id;
    expectStatus(await gym.owner.put(`/branches/${id0}/hours`, { days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, isClosed: true })) }), 200);
    expectStatus(await gym.owner.patch('/tenant', { checkInOutsideHours: 'BLOCK' }), 200);
    const id = await member();
    const r = expectStatus(await gym.owner.post('/attendance/check-in', { memberId: id }), 200);
    assert.equal(r.outcome, 'REFUSED');
    // Open again for the other tests.
    expectStatus(await gym.owner.put(`/branches/${id0}/hours`, { days: [] }), 200);
    expectStatus(await gym.owner.patch('/tenant', { checkInOutsideHours: 'WARN' }), 200);
  });

  it('a receptionist checks in only at their own branch', async () => {
    const list = expectStatus(await gym.owner.get('/branches'), 200);
    const main = (Array.isArray(list) ? list : list.items)[0].id;
    const second = expectStatus(await gym.owner.post('/branches', { name: `Second ${unique()}` }), 201).id;
    const desk = await addStaff(t, gym, 'RECEPTIONIST', main);
    const id = await member();
    expectError(await desk.api.post('/attendance/check-in', { memberId: id, branchId: second }), 403, 'WRONG_BRANCH');
    assert.equal(expectStatus(await desk.api.post('/attendance/check-in', { memberId: id }), 200).outcome, 'CHECKED_IN');
  });
});
