import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Api, expectError, expectStatus, memberWithMembership, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';
import { cardCode } from '../src/member-auth/member-card';

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

describe('door offline: door list and uploading queued scans', () => {
  let t: TestApp;
  let gym: Gym;
  let active: { id: string; phone: string };

  async function login(p: string): Promise<{ app: Api; sessionId: string }> {
    await t.prisma.system.memberLoginCode.updateMany({ where: { phone: p }, data: { createdAt: new Date(Date.now() - 3_700_000) } });
    expectStatus(await t.api.post('/member-auth/code', { phone: p }), 200);
    const row = await t.prisma.system.memberLoginCode.findFirstOrThrow({ where: { phone: p }, orderBy: { createdAt: 'desc' } });
    await t.prisma.system.memberLoginCode.update({ where: { id: row.id }, data: { codeHash: sha256(`${p}:123456`) } });
    const r = expectStatus(await t.api.post('/member-auth/verify', { phone: p, code: '123456', platform: 'android' }), 200);
    return { app: new Api(t.api.base, r.token), sessionId: r.sessionId };
  }
  /** A signed-in phone whose session started 10 hours ago (so earlier scans can be checked). */
  async function phoneFor(memberPhone: string) {
    const s = await login(memberPhone);
    await t.prisma.system.memberSession.update({ where: { id: s.sessionId }, data: { createdAt: hoursAgo(10) } });
    return s;
  }
  const sync = (scans: object[]) => gym.owner.post('/attendance/offline-sync', { scans });

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Offline Gym ${unique()}`);
    const m = await memberWithMembership(gym, { price: 20000 });
    active = await t.prisma.system.member.findUniqueOrThrow({ where: { id: m.member.id }, select: { id: true, phone: true } });
  });
  after(() => t.close());

  it('the door list has every member with today’s door status and the printed cards', async () => {
    const none = expectStatus(await gym.owner.post('/members', { fullName: `No Plan ${unique()}`, phone: phone() }), 201);
    const printed = expectStatus(await gym.owner.post(`/members/${none.id}/qr-code`, {}), 201);
    const list = expectStatus(await gym.owner.get('/attendance/door-list'), 200);
    const a = list.members.find((m: { id: string }) => m.id === active.id);
    assert.equal(a.status, 'ACTIVE');
    assert.equal(a.allowed, true);
    const b = list.members.find((m: { id: string }) => m.id === none.id);
    assert.equal(b.status, 'NO_MEMBERSHIP');
    assert.ok(list.printedCards.some((c: { codeHash: string; memberId: string }) => c.codeHash === sha256(printed.qr) && c.memberId === none.id));
    assert.equal(list.policies.expired, 'WARN');
  });

  it('app card scans are recorded at the time they were scanned; resending is safe', async () => {
    const { sessionId } = await phoneFor(active.phone);
    const at = hoursAgo(3);
    const scan = { id: randomUUID(), qr: cardCode(sessionId, active.id, at.getTime()), scannedAt: at.toISOString() };
    const r = expectStatus(await sync([scan]), 200);
    assert.equal(r.recorded, 1);
    assert.equal(r.results[0].result, 'RECORDED');
    const rec = await t.prisma.system.attendanceRecord.findUniqueOrThrow({ where: { id: r.results[0].attendanceId } });
    assert.equal(rec.checkedInAt.getTime(), at.getTime());
    assert.equal(rec.method, 'QR');
    assert.ok(rec.syncedAt);
    assert.equal(expectStatus(await sync([scan]), 200).results[0].result, 'ALREADY_SYNCED');
    // Checked in online around the same time too: not counted twice.
    const twin = { id: randomUUID(), memberId: active.id, scannedAt: new Date(at.getTime() + 60_000).toISOString() };
    assert.equal(expectStatus(await sync([twin]), 200).results[0].result, 'DUPLICATE_VISIT');
  });

  it('codes are checked for the scan time: a replayed screenshot, a later sign-out, printed cards', async () => {
    const { app, sessionId } = await phoneFor(active.phone);
    const shot = hoursAgo(5);
    // Code made 5 h ago, shown again 4 h ago (a screenshot): refused, and counted as a problem.
    const replay = { id: randomUUID(), qr: cardCode(sessionId, active.id, shot.getTime()), scannedAt: hoursAgo(4).toISOString() };
    // Phone signed out after the scan: the scan still counts.
    const at = hoursAgo(6);
    const before = { id: randomUUID(), qr: cardCode(sessionId, active.id, at.getTime()), scannedAt: at.toISOString() };
    expectStatus(await app.post('/member-auth/logout', {}), 200);
    const r = expectStatus(await sync([replay, before]), 200);
    assert.deepEqual(
      r.results.map((x: { result: string }) => x.result),
      ['INVALID_CODE', 'RECORDED'],
    );
    assert.equal(r.problems, 1);
    // …but a scan after the sign-out is refused.
    const late = { id: randomUUID(), qr: cardCode(sessionId, active.id), scannedAt: new Date().toISOString() };
    assert.equal(expectStatus(await sync([late]), 200).results[0].result, 'INVALID_CODE');

    // Printed card: valid when scanned even if replaced since; not before it was made.
    const m = expectStatus(await gym.owner.post('/members', { fullName: `Printed ${unique()}`, phone: phone() }), 201);
    const card = expectStatus(await gym.owner.post(`/members/${m.id}/qr-code`, {}), 201);
    await t.prisma.system.memberQrCode.updateMany({ where: { memberId: m.id }, data: { createdAt: hoursAgo(8) } });
    expectStatus(await gym.owner.post(`/members/${m.id}/qr-code`, {}), 201); // replaced now
    const ok = { id: randomUUID(), qr: card.qr, scannedAt: hoursAgo(2).toISOString() };
    const tooEarly = { id: randomUUID(), qr: card.qr, scannedAt: hoursAgo(9).toISOString() };
    assert.deepEqual(
      expectStatus(await sync([ok, tooEarly]), 200).results.map((x: { result: string }) => x.result),
      ['RECORDED', 'INVALID_CODE'],
    );
  });

  it('turned away is recorded as not allowed; too old / future and bad input are refused', async () => {
    const m = expectStatus(await gym.owner.post('/members', { fullName: `Away ${unique()}`, phone: phone() }), 201);
    const r = expectStatus(await sync([{ id: randomUUID(), memberId: m.id, scannedAt: hoursAgo(1).toISOString(), letIn: false }]), 200);
    assert.equal(r.results[0].result, 'RECORDED');
    const rec = await t.prisma.system.attendanceRecord.findUniqueOrThrow({ where: { id: r.results[0].attendanceId } });
    assert.equal(rec.allowed, false);
    const old = expectStatus(await sync([{ id: randomUUID(), memberId: m.id, scannedAt: hoursAgo(80).toISOString() }]), 200);
    assert.equal(old.results[0].result, 'TOO_OLD');
    const future = expectStatus(await sync([{ id: randomUUID(), memberId: m.id, scannedAt: new Date(Date.now() + 3_600_000).toISOString() }]), 200);
    assert.equal(future.results[0].result, 'TOO_OLD');
    expectError(await sync([{ id: randomUUID(), memberId: m.id, qr: 'GP1-xxxxxxxx', scannedAt: new Date().toISOString() }]), 400, 'VALIDATION_FAILED');
    expectError(await sync([]), 400, 'VALIDATION_FAILED');
  });
});
