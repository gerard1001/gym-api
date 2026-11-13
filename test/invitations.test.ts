import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';

describe('staff invitations', () => {
  let t: TestApp;
  let gym: Gym;

  async function invite(email: string) {
    const inv = expectStatus(await gym.owner.post('/staff/invitations', { email, role: 'RECEPTIONIST' }), 201);
    return inv.inviteUrl.split('/').pop() as string;
  }
  async function setCode(email: string, code: string) {
    const row = await t.prisma.system.invitation.findFirstOrThrow({ where: { email, acceptedAt: null, revokedAt: null } });
    await t.prisma.system.invitation.update({
      where: { id: row.id },
      data: { codeHash: sha256(`invite:${row.id}:${code}`), codeExpiresAt: new Date(Date.now() + 600_000), codeAttempts: 0 },
    });
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
  });
  after(() => t.close());

  it('expires after 3 days', async () => {
    const email = `exp-${unique()}@example.test`;
    const inv = expectStatus(await gym.owner.post('/staff/invitations', { email, role: 'TRAINER' }), 201);
    const days = (new Date(inv.expiresAt).getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 2.9 && days <= 3.01, String(days));
  });

  it('the link alone is not enough for a new account', async () => {
    const email = `new-${unique()}@example.test`;
    const token = await invite(email);
    assert.equal(expectStatus(await t.api.get(`/invitations/${token}`), 200).needsCode, true);
    expectError(await t.api.post(`/invitations/${token}/accept`, { fullName: 'New Person', password: 'password123' }), 400, 'CODE_REQUIRED');
    expectStatus(await t.api.post(`/invitations/${token}/send-code`), 200);
    expectError(await t.api.post(`/invitations/${token}/send-code`), 429, 'CODE_RECENTLY_SENT');
  });

  it('wrong codes count; after 5 the code stops working', async () => {
    const email = `brute-${unique()}@example.test`;
    const token = await invite(email);
    await setCode(email, '111111');
    let last: Record<string, any> = {};
    for (let i = 0; i < 5; i++)
      last = expectError(await t.api.post(`/invitations/${token}/accept`, { fullName: 'Bad Guy', password: 'password123', code: '000000' }), 400, 'CODE_WRONG');
    assert.equal(last.attemptsLeft, 0);
    expectError(await t.api.post(`/invitations/${token}/accept`, { fullName: 'Bad Guy', password: 'password123', code: '111111' }), 400, 'CODE_EXPIRED');
  });

  it('the right code joins once, and verifies the email', async () => {
    const email = `ok-${unique()}@example.test`;
    const token = await invite(email);
    await setCode(email, '222222');
    const r = expectStatus(await t.api.post(`/invitations/${token}/accept`, { fullName: 'Rita Desk', password: 'password123', code: '222222' }), 200);
    const me = expectStatus(await t.api.as(r.token).get('/auth/me'), 200);
    assert.equal(me.role, 'RECEPTIONIST');
    assert.ok(me.user.emailVerifiedAt);
    expectError(await t.api.post(`/invitations/${token}/accept`, { fullName: 'Rita Desk', password: 'password123', code: '222222' }), 404, 'INVITE_INVALID');
  });

  it('an existing account joins with its password, no code', async () => {
    const otherGym = await registerGym(t.api);
    const token = await invite(otherGym.ownerEmail);
    assert.equal(expectStatus(await t.api.get(`/invitations/${token}`), 200).needsCode, false);
    expectError(await t.api.post(`/invitations/${token}/accept`, { password: 'wrong-password' }), 401, 'INVALID_CREDENTIALS');
    expectStatus(await t.api.post(`/invitations/${token}/accept`, { password: 'password123' }), 200);
  });

  it('a receptionist cannot invite staff', async () => {
    const email = `r-${unique()}@example.test`;
    const token = await invite(email);
    await setCode(email, '333333');
    const desk = t.api.as(
      expectStatus(await t.api.post(`/invitations/${token}/accept`, { fullName: 'Desk', password: 'password123', code: '333333' }), 200).token,
    );
    assert.equal((await desk.post('/staff/invitations', { email: `x-${unique()}@example.test`, role: 'ADMIN' })).status, 403);
  });
});
