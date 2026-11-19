import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, memberWithMembership, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

describe('member page and "I paid" claims', () => {
  let t: TestApp;
  let gym: Gym;
  let other: Gym;
  let member: { id: string };
  let planId: string;
  let page: Api;

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    other = await registerGym(t.api);
    const m = await memberWithMembership(gym, { price: 30000 });
    member = m.member;
    planId = m.plan.id;
    expectStatus(await gym.owner.patch('/tenant', { paymentDetails: { enabled: true, momoPayCode: '123456', momoPayCodeName: 'TEST GYM LTD' } }), 200);
    const link = expectStatus(await gym.owner.post(`/members/${member.id}/page-link`, {}), 201);
    page = t.api.with({ 'X-Member-Link': link.url.split('/').pop()! });
  });
  after(() => t.close());

  it('the link opens only this member’s page; a wrong link is refused', async () => {
    const me = expectStatus(await page.get('/portal/me'), 200);
    assert.equal(me.member.fullName.startsWith('Member'), true);
    assert.equal(me.payTo.momoPayCodeName, 'TEST GYM LTD');
    expectError(await t.api.with({ 'X-Member-Link': 'x'.repeat(43) }).get('/portal/me'), 404, 'LINK_INVALID');
  });

  it('needs a transaction ID or the sender’s number, and a time', async () => {
    expectError(
      await page.post('/portal/claims', { kind: 'RENEW', planId, amount: 30000, method: 'MTN_MOMO', paidAt: minutesAgo(5) }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await page.post('/portal/claims', { kind: 'RENEW', planId, amount: 30000, method: 'MTN_MOMO', reference: '31899999999' }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('a claim is confirmed once; it sells the membership and records the payment', async () => {
    const ref = `318${Date.now()}`.slice(0, 11);
    const c = expectStatus(
      await page.post('/portal/claims', { kind: 'RENEW', planId, amount: 30000, method: 'MTN_MOMO', reference: ref, paidAt: minutesAgo(10) }),
      201,
    );
    expectError(
      await page.post('/portal/claims', { kind: 'RENEW', planId, amount: 30000, method: 'MTN_MOMO', reference: ref, paidAt: minutesAgo(10) }),
      409,
      'DUPLICATE_REFERENCE',
    );

    const before = expectStatus(await gym.owner.get(`/members/${member.id}`), 200).subscriptions.length;
    const done = expectStatus(await gym.owner.post(`/payment-claims/${c.id}/confirm`, { notify: false }), 200);
    assert.equal(done.status, 'CONFIRMED');
    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.subscriptions.length, before + 1);
    assert.ok(m.payments.some((p: { reference: string }) => p.reference === ref));
    expectError(await gym.owner.post(`/payment-claims/${c.id}/confirm`, { notify: false }), 409, 'CLAIM_DECIDED');
  });

  it('a transfer without ID: same transfer twice is refused; staff may add the gym’s FT Id on confirm', async () => {
    const body = { kind: 'RENEW', planId, amount: 30000, method: 'MTN_MOMO', payerPhone: '0788555111', payerName: 'Jean', paidAt: minutesAgo(30) };
    const c = expectStatus(await page.post('/portal/claims', body), 201);
    assert.equal(c.reference, null);
    expectError(await page.post('/portal/claims', body), 409, 'DUPLICATE_CLAIM');
    const ft = `FT${unique()}`;
    const done = expectStatus(await gym.owner.post(`/payment-claims/${c.id}/confirm`, { reference: ft, notify: false }), 200);
    assert.equal(done.reference, ft);
  });

  it('rejecting needs a reason; the member sees it', async () => {
    const c = expectStatus(
      await page.post('/portal/claims', { kind: 'RENEW', planId, amount: 30000, method: 'AIRTEL_MONEY', reference: `AM${unique()}`, paidAt: minutesAgo(3) }),
      201,
    );
    expectError(await gym.owner.post(`/payment-claims/${c.id}/reject`, { notify: false }), 400, 'VALIDATION_FAILED');
    expectStatus(await gym.owner.post(`/payment-claims/${c.id}/reject`, { reason: 'Not on our statement', notify: false }), 200);
    const me = expectStatus(await page.get('/portal/me'), 200);
    assert.equal(me.claims.find((x: { id: string }) => x.id === c.id).rejectReason, 'Not on our statement');
  });

  it('another gym cannot see or confirm these claims', async () => {
    const c = expectStatus(
      await page.post('/portal/claims', {
        kind: 'RENEW',
        planId,
        amount: 30000,
        method: 'MTN_MOMO',
        reference: `319${Date.now()}`.slice(0, 11),
        paidAt: minutesAgo(2),
      }),
      201,
    );
    assert.equal(expectStatus(await other.owner.get('/payment-claims'), 200).total, 0);
    assert.equal((await other.owner.post(`/payment-claims/${c.id}/confirm`, {})).status, 404);
  });

  it('the member sees their own calendar', async () => {
    const c = expectStatus(await page.get('/portal/calendar'), 200);
    assert.equal(c.member.id, member.id);
    assert.ok(c.days.some((d: { state: string }) => d.state === 'COVERED'));
    expectError(await page.get('/portal/calendar?from=2020-01-01&to=2026-12-31'), 400, 'RANGE_TOO_LONG');
  });

  it('stopping links makes the old link useless', async () => {
    expectStatus(await gym.owner.del(`/members/${member.id}/page-links`), 200);
    expectError(await page.get('/portal/me'), 404, 'LINK_INVALID');
  });
});
