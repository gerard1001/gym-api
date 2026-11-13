import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { addDays, todayInTimezone } from '../src/shared';

describe('classes: sessions, archiving, "Came"', () => {
  let t: TestApp;
  let gym: Gym;
  let planId: string;
  const today = todayInTimezone('Africa/Kigali');
  const lateTime = '23:30'; // later today, so today's sessions are not over yet

  async function newClass() {
    return expectStatus(await gym.owner.post('/classes', { name: `Class ${unique()}`, defaultCapacity: 10 }), 201).id as string;
  }
  async function member(opts: { frozenToday?: boolean } = {}) {
    const m = expectStatus(await gym.owner.post('/members', { fullName: `Cls ${unique()}`, phone: phone() }), 201);
    const sub = expectStatus(
      await gym.owner.post(`/members/${m.id}/subscriptions`, {
        planId,
        startMode: 'CUSTOM',
        startDate: addDays(today, -3),
        payment: { amount: 20000, method: 'CASH' },
      }),
      201,
    );
    if (opts.frozenToday) expectStatus(await gym.owner.post(`/subscriptions/${sub.id}/freezes`, { startDate: today, endDate: today, reason: 'Sick' }), 201);
    return { id: m.id as string, subId: sub.id as string };
  }
  async function bookedToday(memberId: string) {
    const classId = await newClass();
    const s = expectStatus(await gym.owner.post(`/classes/${classId}/sessions`, { date: today, startTime: lateTime }), 201).sessions[0];
    const b = expectStatus(await gym.owner.post(`/class-sessions/${s.id}/bookings`, { memberId }), 201);
    return { classId, sessionId: s.id as string, bookingId: (b.booking ?? b).id as string };
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    planId = expectStatus(await gym.owner.post('/plans', { name: 'Monthly', price: 20000, durationValue: 1, durationUnit: 'MONTH' }), 201).id;
    expectStatus(await gym.owner.patch('/tenant', { checkInWhenExpired: 'BLOCK' }), 200);
  });
  after(() => t.close());

  it('hand-picked dates × several times; repeats are skipped', async () => {
    const classId = await newClass();
    const dates = [addDays(today, 2), addDays(today, 5), addDays(today, 9)];
    const r = expectStatus(await gym.owner.post(`/classes/${classId}/sessions`, { dates, startTimes: ['06:00', '18:00'] }), 201);
    assert.equal(r.created, 6);
    const again = expectStatus(await gym.owner.post(`/classes/${classId}/sessions`, { dates: [...dates, addDays(today, 12)], startTimes: ['18:00'] }), 201);
    assert.equal(again.created, 1);
    assert.equal(again.skipped, 3);
    expectError(await gym.owner.post(`/classes/${classId}/sessions`, { dates, startTime: '06:00' }), 409, 'SESSIONS_EXIST');
    expectError(await gym.owner.post(`/classes/${classId}/sessions`, { startTime: '06:00' }), 400, 'VALIDATION_FAILED');
    expectError(await gym.owner.post(`/classes/${classId}/sessions`, { dates, date: today, startTime: '06:00' }), 400, 'VALIDATION_FAILED');
  });

  it('archiving a class cancels its upcoming sessions and bookings, and hides them', async () => {
    const m = await member();
    const classId = await newClass();
    const r = expectStatus(
      await gym.owner.post(`/classes/${classId}/sessions`, {
        date: addDays(today, 1),
        startTime: '18:00',
        repeat: { weekdays: [1, 2, 3, 4, 5, 6, 7], until: addDays(today, 4) },
      }),
      201,
    );
    expectStatus(await gym.owner.post(`/class-sessions/${r.sessions[0].id}/bookings`, { memberId: m.id }), 201);
    expectStatus(await gym.owner.patch(`/classes/${classId}`, { status: 'ARCHIVED' }), 200);
    const tt = expectStatus(await gym.owner.get(`/class-sessions?from=${today}&to=${addDays(today, 6)}&classId=${classId}`), 200);
    assert.equal(tt.items.length, 0);
    const all = expectStatus(await gym.owner.get(`/class-sessions?from=${today}&to=${addDays(today, 6)}&classId=${classId}&includeCancelled=true`), 200);
    assert.ok(all.items.length === 4 && all.items.every((s: { status: string }) => s.status === 'CANCELLED'));
    const bookings = expectStatus(await gym.owner.get(`/members/${m.id}/class-bookings`), 200);
    assert.equal(bookings[0].status, 'CANCELLED');
  });

  it('a session of an archived class cannot be booked (even if left scheduled)', async () => {
    const m = await member();
    const classId = await newClass();
    const s = expectStatus(await gym.owner.post(`/classes/${classId}/sessions`, { date: addDays(today, 1), startTime: '18:00' }), 201).sessions[0];
    await t.prisma.system.gymClass.update({ where: { id: classId }, data: { status: 'ARCHIVED' } });
    expectError(await gym.owner.post(`/class-sessions/${s.id}/bookings`, { memberId: m.id }), 409, 'CLASS_ARCHIVED');
  });

  it('"Came" uses a later allowed check-in even after being turned away', async () => {
    const m = await member({ frozenToday: true });
    const b = await bookedToday(m.id);
    assert.equal(expectStatus(await gym.owner.post('/attendance/check-in', { memberId: m.id }), 200).outcome, 'REFUSED');
    const allowed = expectStatus(await gym.owner.post('/attendance/check-in', { memberId: m.id, override: { reason: 'Freeze was a mistake' } }), 200);
    assert.equal(allowed.outcome, 'CHECKED_IN');
    const r = expectStatus(await gym.owner.post(`/class-sessions/${b.sessionId}/bookings/${b.bookingId}/attend`, {}), 200);
    assert.equal(r.booking.status, 'ATTENDED');
    assert.equal(r.booking.attendanceId, allowed.record.id);
    assert.equal(r.checkIn, null);
  });

  it('"Came" when the door refuses: unchanged + door answer; with an override it goes through', async () => {
    const m = await member({ frozenToday: true });
    const b = await bookedToday(m.id);
    const refused = expectStatus(await gym.owner.post(`/class-sessions/${b.sessionId}/bookings/${b.bookingId}/attend`, {}), 200);
    assert.equal(refused.booking.status, 'BOOKED');
    assert.equal(refused.checkIn.outcome, 'REFUSED');
    const ok = expectStatus(
      await gym.owner.post(`/class-sessions/${b.sessionId}/bookings/${b.bookingId}/attend`, { override: { reason: 'Doctor said fine' } }),
      200,
    );
    assert.equal(ok.booking.status, 'ATTENDED');
    assert.equal(ok.checkIn.outcome, 'CHECKED_IN');
  });

  it('calendar class entries carry the session id, and their actions work', async () => {
    const m = await member();
    const b = await bookedToday(m.id);
    const cal = expectStatus(await gym.owner.get(`/members/${m.id}/calendar?from=${today}&to=${today}`), 200);
    const entry = cal.classes[0];
    assert.equal(entry.id, b.bookingId);
    assert.equal(entry.sessionId, b.sessionId);
    expectStatus(await gym.owner.post(`/class-sessions/${entry.sessionId}/bookings/${entry.id}/no-show`, {}), 200);
    const again = await bookedToday(m.id);
    expectStatus(await gym.owner.del(`/class-sessions/${again.sessionId}/bookings/${again.bookingId}`), 200);
    const after = expectStatus(await gym.owner.get(`/members/${m.id}/calendar?from=${today}&to=${today}`), 200);
    assert.deepEqual(after.classes.map((c: { status: string }) => c.status).sort(), ['NO_SHOW']);
  });
});
