import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Api, expectError, expectStatus, memberWithMembership, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';

describe('member login (phone + code) for the app and the web', () => {
  let t: TestApp;
  let gymA: Gym;
  let gymB: Gym;
  const tel = phone();
  const e164 = `+250${tel.slice(1)}`;
  let memberA: string;
  let memberB: string;

  /** Asks for a code, then sets it to 123456 (as if read from the SMS). */
  async function codeFor(p: string) {
    expectStatus(await t.api.post('/member-auth/code', { phone: p }), 200);
    const row = await t.prisma.system.memberLoginCode.findFirstOrThrow({ where: { phone: p }, orderBy: { createdAt: 'desc' } });
    await t.prisma.system.memberLoginCode.update({ where: { id: row.id }, data: { codeHash: sha256(`${p}:123456`) } });
  }
  async function login(p = e164): Promise<Api> {
    await t.prisma.system.memberLoginCode.updateMany({ where: { phone: p }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    await codeFor(p);
    const r = expectStatus(await t.api.post('/member-auth/verify', { phone: p, code: '123456', deviceName: 'Test phone', platform: 'android' }), 200);
    assert.match(r.token, /^gpm_/);
    return new Api(t.api.base, r.token);
  }

  before(async () => {
    t = await startApp();
    gymA = await registerGym(t.api, `Gym A ${unique()}`);
    gymB = await registerGym(t.api, `Gym B ${unique()}`);
    memberA = expectStatus(await gymA.owner.post('/members', { fullName: 'Aline Uwase', phone: tel }), 201).id;
    memberB = expectStatus(await gymB.owner.post('/members', { fullName: 'Aline U.', phone: tel }), 201).id;
  });
  after(() => t.close());

  it('same answer for any number; codes only really go to members', async () => {
    const stranger = `+250${phone().slice(1)}`;
    const r = expectStatus(await t.api.post('/member-auth/code', { phone: stranger }), 200);
    assert.match(r.sentTo, /^\+250 7\*\* \*\*\* \d{3}$/);
    assert.equal(r.resendAfterSeconds, 60);
    expectError(await t.api.post('/member-auth/code', { phone: stranger }), 429, 'CODE_RECENTLY_SENT');
    // A stranger can never log in, whatever they type.
    expectError(await t.api.post('/member-auth/verify', { phone: stranger, code: '000000' }), 400, 'CODE_WRONG');
  });

  it('wrong codes count down; expired codes are refused', async () => {
    await codeFor(e164);
    const w = expectError(await t.api.post('/member-auth/verify', { phone: e164, code: '000001' }), 400, 'CODE_WRONG');
    assert.equal(w.attemptsLeft, 4);
    await t.prisma.system.memberLoginCode.updateMany({ where: { phone: e164 }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expectError(await t.api.post('/member-auth/verify', { phone: e164, code: '123456' }), 400, 'CODE_EXPIRED');
  });

  it('one login covers every gym; the member picks one', async () => {
    const app = await login();
    const me = expectStatus(await app.get('/member-auth/me'), 200);
    assert.equal(me.phone, e164);
    assert.deepEqual(me.memberships.map((m: { memberId: string }) => m.memberId).sort(), [memberA, memberB].sort());
    // Default gym, then switching by header or by choice.
    const a = expectStatus(await app.with({ 'X-Member-Id': memberA }).get('/portal/me'), 200);
    assert.equal(a.gym.name.startsWith('Gym A'), true);
    expectStatus(await app.post('/member-auth/select', { memberId: memberB }), 200);
    assert.equal(expectStatus(await app.get('/portal/me'), 200).gym.name.startsWith('Gym B'), true);
  });

  it('the app can do what the member page does (calendar, I paid)', async () => {
    const { member, plan } = await memberWithMembership(gymA, { price: 20000 });
    const m = await t.prisma.system.member.findUniqueOrThrow({ where: { id: member.id } });
    const app = await login(m.phone);
    expectStatus(await app.get('/portal/calendar'), 200);
    expectStatus(await gymA.owner.patch('/tenant', { paymentDetails: { enabled: true, momoPayCode: '123456' } }), 200);
    expectStatus(
      await app.post('/portal/claims', {
        kind: 'RENEW',
        planId: plan.id,
        amount: 20000,
        method: 'MTN_MOMO',
        reference: `31${Date.now()}`.slice(0, 11),
        paidAt: new Date().toISOString(),
      }),
      201,
    );
  });

  it('another person’s membership is refused; staff routes refuse member tokens', async () => {
    const app = await login();
    const other = expectStatus(await gymA.owner.post('/members', { fullName: 'Someone Else', phone: phone() }), 201);
    expectError(await app.with({ 'X-Member-Id': other.id }).get('/portal/me'), 403, 'NOT_YOUR_MEMBERSHIP');
    assert.equal((await app.get('/members')).status, 401);
    expectError(await t.api.get('/member-auth/me'), 401, 'MEMBER_UNAUTHENTICATED');
  });

  it('devices: list, sign one out, log out', async () => {
    const phoneOne = await login();
    const phoneTwo = await login();
    const devices = expectStatus(await phoneOne.get('/member-auth/sessions'), 200);
    assert.ok(devices.length >= 2);
    const two = expectStatus(await phoneTwo.get('/member-auth/me'), 200).sessionId;
    expectStatus(await phoneOne.del(`/member-auth/sessions/${two}`), 200);
    expectError(await phoneTwo.get('/member-auth/me'), 401, 'MEMBER_UNAUTHENTICATED');
    expectStatus(await phoneOne.post('/member-auth/logout', {}), 200);
    expectError(await phoneOne.get('/portal/me'), 401, 'MEMBER_UNAUTHENTICATED');
  });

  it('browsers get a cookie, not a token', async () => {
    await t.prisma.system.memberLoginCode.updateMany({ where: { phone: e164 }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    await codeFor(e164);
    const res = await fetch(`${t.api.base}/member-auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'web' },
      body: JSON.stringify({ phone: e164, code: '123456' }),
    });
    const body = (await res.json()) as { token?: string };
    assert.equal(res.status, 200);
    assert.equal(body.token, undefined);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    assert.match(cookie, /^gym_member=gpm_/);
    const me = await fetch(`${t.api.base}/member-auth/me`, { headers: { Cookie: cookie } });
    assert.equal(me.status, 200);
  });

  it('an archived member loses that gym', async () => {
    const app = await login();
    expectStatus(await gymB.owner.post(`/members/${memberB}/archive`, {}), 200);
    const me = expectStatus(await app.get('/member-auth/me'), 200);
    assert.deepEqual(
      me.memberships.map((m: { memberId: string }) => m.memberId),
      [memberA],
    );
  });

  it('at most 5 codes an hour per number', async () => {
    const p = `+250${phone().slice(1)}`;
    for (let i = 0; i < 5; i++) {
      expectStatus(await t.api.post('/member-auth/code', { phone: p }), 200);
      await t.prisma.system.memberLoginCode.updateMany({ where: { phone: p }, data: { createdAt: new Date(Date.now() - 120_000) } });
    }
    expectError(await t.api.post('/member-auth/code', { phone: p }), 429, 'TOO_MANY_CODES');
  });
});
