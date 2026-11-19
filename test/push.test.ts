import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Api, expectError, expectStatus, memberWithMembership, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';
import { LogPushProvider } from '../src/push/push.provider';

const token = (name = unique()) => `ExponentPushToken[${name}-xxxxxxxxxxxx]`;

describe('app notifications (push)', () => {
  let t: TestApp;
  let gym: Gym;
  let planId: string;
  let member: { id: string; phone: string };

  async function login(p: string): Promise<Api> {
    await t.prisma.system.memberLoginCode.updateMany({ where: { phone: p }, data: { createdAt: new Date(Date.now() - 3_700_000) } });
    expectStatus(await t.api.post('/member-auth/code', { phone: p }), 200);
    const row = await t.prisma.system.memberLoginCode.findFirstOrThrow({ where: { phone: p }, orderBy: { createdAt: 'desc' } });
    await t.prisma.system.memberLoginCode.update({ where: { id: row.id }, data: { codeHash: sha256(`${p}:123456`) } });
    const r = expectStatus(await t.api.post('/member-auth/verify', { phone: p, code: '123456', platform: 'android' }), 200);
    return new Api(t.api.base, r.token);
  }

  /** Member says they paid; the owner rejects it, which tells the member (claim.rejected). */
  async function rejectedClaim(app: Api) {
    const c = expectStatus(
      await app.post('/portal/claims', {
        kind: 'RENEW',
        planId,
        amount: 20000,
        method: 'MTN_MOMO',
        reference: `31${unique()}`.slice(0, 11),
        paidAt: new Date().toISOString(),
      }),
      201,
    );
    expectStatus(await gym.owner.post(`/payment-claims/${c.id}/reject`, { reason: 'Not on our statement' }), 200);
    return c.id as string;
  }

  async function messagesFor(claimId: string) {
    for (let i = 0; i < 50; i++) {
      const rows = await t.prisma.system.outboundMessage.findMany({
        where: { idempotencyKey: { startsWith: `claim:${claimId}:` } },
        orderBy: { createdAt: 'asc' },
      });
      if (rows.some((r) => r.status !== 'QUEUED' && r.channel !== 'PUSH') || rows.some((r) => r.channel === 'PUSH' && r.status === 'SENT')) return rows;
      await new Promise((r) => setTimeout(r, 20));
    }
    return t.prisma.system.outboundMessage.findMany({ where: { idempotencyKey: { startsWith: `claim:${claimId}:` } } });
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Push Gym ${unique()}`);
    const m = await memberWithMembership(gym, { price: 20000 });
    planId = m.plan.id;
    member = await t.prisma.system.member.findUniqueOrThrow({ where: { id: m.member.id }, select: { id: true, phone: true } });
    expectStatus(await gym.owner.patch('/tenant', { paymentDetails: { enabled: true, momoPayCode: '123456' } }), 200);
  });
  beforeEach(() => {
    LogPushProvider.sent.length = 0;
  });
  after(() => t.close());

  it('a member device registers its Expo token (only real-looking tokens)', async () => {
    const app = await login(member.phone);
    expectError(await app.post('/member-auth/push-device', { token: 'abc', platform: 'android' }), 400, 'VALIDATION_FAILED');
    expectError(await t.api.post('/member-auth/push-device', { token: token(), platform: 'android' }), 401, 'MEMBER_UNAUTHENTICATED');
    const r = expectStatus(await app.post('/member-auth/push-device', { token: token(), platform: 'android' }), 200);
    assert.equal(r.platform, 'android');
    const status = expectStatus(await gym.owner.get('/messaging/status'), 200);
    assert.equal(status.push.provider, 'log');
    assert.equal(status.push.pushFirst, true);
    assert.ok(status.push.membersWithApp >= 1);
    expectStatus(await app.del('/member-auth/push-device'), 200);
  });

  it('members with the app get automatic messages as a notification, not WhatsApp/SMS', async () => {
    const app = await login(member.phone);
    const tok = token();
    expectStatus(await app.post('/member-auth/push-device', { token: tok, platform: 'android' }), 200);
    const claimId = await rejectedClaim(app);
    const rows = await messagesFor(claimId);
    assert.deepEqual(
      rows.map((r) => [r.channel, r.status]),
      [['PUSH', 'SENT']],
    );
    const sent = LogPushProvider.sent.find((m) => m.to === tok && m.data.kind === 'claim.rejected');
    assert.ok(sent, 'push sent to the device');
    assert.equal(sent.data.memberId, member.id);
    assert.equal(sent.title.startsWith('Push Gym'), true);
    // The app's inbox shows it; push doesn't count towards the WhatsApp/SMS daily limit.
    const inbox = expectStatus(await app.get('/portal/messages'), 200);
    assert.equal(inbox[0].channel, 'PUSH');
    assert.equal(expectStatus(await gym.owner.get('/messaging/status'), 200).sentToday, 0);
    // A WhatsApp Twilio took but never reported back on (no PUBLIC_API_URL) still shows; one not handed over yet doesn't.
    const base = { tenantId: gym.tenantId, memberId: member.id, channel: 'WHATSAPP' as const, to: member.phone, provider: 'twilio', status: 'QUEUED' as const };
    const taken = await t.prisma.system.outboundMessage.create({ data: { ...base, body: 'Accepted by Twilio', providerId: `SM${unique()}`, sentAt: new Date() } });
    const waiting = await t.prisma.system.outboundMessage.create({ data: { ...base, body: 'Not sent yet' } });
    const ids = (expectStatus(await app.get('/portal/messages'), 200) as { id: string }[]).map((m) => m.id);
    assert.ok(ids.includes(taken.id));
    assert.ok(!ids.includes(waiting.id));
    expectStatus(await app.post('/member-auth/logout', {}), 200);
  });

  it('when the app is gone from the phone, the device is switched off and WhatsApp/SMS is used', async () => {
    const app = await login(member.phone);
    const tok = `ExponentPushToken[Unregistered-${unique()}]`;
    expectStatus(await app.post('/member-auth/push-device', { token: tok, platform: 'ios' }), 200);
    const claimId = await rejectedClaim(app);
    const rows = await messagesFor(claimId);
    assert.equal(rows[0].channel, 'PUSH');
    assert.equal(rows[0].status, 'FAILED');
    assert.equal(rows[1].channel, 'WHATSAPP');
    assert.equal(rows[1].idempotencyKey, `${rows[0].idempotencyKey}:fallback`);
    const d = await t.prisma.system.pushDevice.findUniqueOrThrow({ where: { token: tok } });
    assert.ok(d.disabledAt);
    expectStatus(await app.post('/member-auth/logout', {}), 200);
  });

  it('signing out stops notifications; the gym can turn push-first off', async () => {
    const app = await login(member.phone);
    const tok = token();
    expectStatus(await app.post('/member-auth/push-device', { token: tok, platform: 'android' }), 200);
    expectStatus(await gym.owner.patch('/tenant', { pushFirst: false }), 200);
    let rows = await messagesFor(await rejectedClaim(app));
    assert.deepEqual(
      rows.map((r) => r.channel),
      ['WHATSAPP'],
    );
    expectStatus(await gym.owner.patch('/tenant', { pushFirst: true }), 200);
    expectStatus(await app.post('/member-auth/logout', {}), 200);
    const again = await login(member.phone);
    rows = await messagesFor(await rejectedClaim(again));
    assert.deepEqual(
      rows.map((r) => r.channel),
      ['WHATSAPP'],
    );
    assert.equal(LogPushProvider.sent.filter((m) => m.to === tok).length, 0);
  });

  it('staff who confirm payments get "says they paid" on their phone', async () => {
    const staffTok = token('staff');
    expectStatus(await gym.owner.post('/auth/push-device', { token: staffTok, platform: 'android' }), 200);
    const app = await login(member.phone);
    const c = expectStatus(
      await app.post('/portal/claims', {
        kind: 'RENEW',
        planId,
        amount: 20000,
        method: 'MTN_MOMO',
        reference: `31${unique()}`.slice(0, 11),
        paidAt: new Date().toISOString(),
      }),
      201,
    );
    for (let i = 0; i < 50 && !LogPushProvider.sent.some((m) => m.to === staffTok); i++) await new Promise((r) => setTimeout(r, 20));
    const sent = LogPushProvider.sent.find((m) => m.to === staffTok);
    assert.ok(sent, 'staff notified');
    assert.equal(sent.data.kind, 'claim.new');
    assert.equal(sent.data.claimId, c.id);
    assert.match(sent.body, /RWF\s20,000 by/);
    expectStatus(await gym.owner.del('/auth/push-device'), 200);
  });
});
