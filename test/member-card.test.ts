import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Api, expectError, expectStatus, memberWithMembership, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';

type Card = { memberId: string; prefix: string; secret: string };

/** What the app does offline: no server call, only the stored card. */
function codeFor(card: Card, info: { stepSeconds: number; macLength: number }, nowMs = Date.now()) {
  const step = Math.floor(nowMs / 1000 / info.stepSeconds);
  const mac = createHmac('sha256', Buffer.from(card.secret, 'base64url')).update(`${card.prefix}.${step}`).digest('base64url').slice(0, info.macLength);
  return `${card.prefix}.${step}.${mac}`;
}

describe('membership card in the app (rotating QR, offline)', () => {
  let t: TestApp;
  let gym: Gym;
  let other: Gym;
  let memberId: string;
  let tel: string;

  async function login(p: string): Promise<Api> {
    await t.prisma.system.memberLoginCode.updateMany({ where: { phone: p }, data: { createdAt: new Date(Date.now() - 3_700_000) } });
    expectStatus(await t.api.post('/member-auth/code', { phone: p }), 200);
    const row = await t.prisma.system.memberLoginCode.findFirstOrThrow({ where: { phone: p }, orderBy: { createdAt: 'desc' } });
    await t.prisma.system.memberLoginCode.update({ where: { id: row.id }, data: { codeHash: sha256(`${p}:123456`) } });
    return new Api(t.api.base, expectStatus(await t.api.post('/member-auth/verify', { phone: p, code: '123456', platform: 'ios' }), 200).token);
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Card Gym ${unique()}`);
    other = await registerGym(t.api);
    const m = await memberWithMembership(gym, { price: 20000 });
    memberId = m.member.id;
    tel = (await t.prisma.system.member.findUniqueOrThrow({ where: { id: memberId } })).phone;
  });
  after(() => t.close());

  it('the app gets one card per gym and its code gets the member in', async () => {
    const app = await login(tel);
    const cards = expectStatus(await app.get('/member-auth/cards'), 200);
    assert.equal(cards.format, 'GPA1');
    assert.equal(cards.stepSeconds, 30);
    assert.equal(cards.cards.length, 1);
    const card: Card = cards.cards[0];
    assert.equal(card.memberId, memberId);
    assert.ok(card.prefix.startsWith('GPA1.'));
    const r = expectStatus(await gym.owner.post('/attendance/check-in', { qr: codeFor(card, cards) }), 200);
    assert.equal(r.outcome, 'CHECKED_IN');
    assert.equal(r.member.id, memberId);
    // The status check at the door reads the same code.
    expectStatus(await gym.owner.get(`/attendance/status?qr=${encodeURIComponent(codeFor(card, cards))}`), 200);
  });

  it('an old code (screenshot) is refused; a tampered one too; another gym refuses it', async () => {
    const app = await login(tel);
    const cards = expectStatus(await app.get('/member-auth/cards'), 200);
    const card: Card = cards.cards[0];
    expectError(await gym.owner.post('/attendance/check-in', { qr: codeFor(card, cards, Date.now() - 5 * 60_000) }), 404, 'QR_EXPIRED');
    const good = codeFor(card, cards);
    const bad = `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`;
    expectError(await gym.owner.post('/attendance/check-in', { qr: bad }), 404, 'QR_INVALID');
    expectError(await gym.owner.post('/attendance/check-in', { qr: 'GPA1.nonsense.code.1.x' }), 404, 'QR_INVALID');
    const elsewhere = await other.owner.post('/attendance/check-in', { qr: good });
    expectError(elsewhere, 404, 'QR_INVALID');
    assert.match(elsewhere.body.message, /another gym/);
    // A slightly slow phone clock (one step behind) still works.
    expectStatus(await gym.owner.post('/attendance/check-in', { qr: codeFor(card, cards, Date.now() - 30_000) }), 200);
  });

  it('signing the phone out (or the number changing) kills its card', async () => {
    const lost = await login(tel);
    const cards = expectStatus(await lost.get('/member-auth/cards'), 200);
    const card: Card = cards.cards[0];
    const mine = await login(tel);
    const sessionId = expectStatus(await lost.get('/member-auth/me'), 200).sessionId;
    expectStatus(await mine.del(`/member-auth/sessions/${sessionId}`), 200);
    const r = await gym.owner.post('/attendance/check-in', { qr: codeFor(card, cards) });
    expectError(r, 404, 'QR_INVALID');
    assert.match(r.body.message, /signed out/);

    const fresh = expectStatus(await mine.get('/member-auth/cards'), 200);
    await t.prisma.system.member.update({ where: { id: memberId }, data: { phone: `+2507${String(Date.now()).slice(-8)}` } });
    try {
      expectError(await gym.owner.post('/attendance/check-in', { qr: codeFor(fresh.cards[0], fresh) }), 404, 'QR_INVALID');
    } finally {
      await t.prisma.system.member.update({ where: { id: memberId }, data: { phone: tel } });
    }
  });
});
