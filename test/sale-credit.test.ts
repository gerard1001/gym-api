import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, phone, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';

describe('selling a membership paid from the member’s credit', () => {
  let t: TestApp;
  let gym: Gym;
  const plan = async (price: number) => expectStatus(await gym.owner.post('/plans', { name: `Plan ${unique()}`, price, durationValue: 1, durationUnit: 'MONTH' }), 201);

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Credit Gym ${unique()}`);
  });
  after(() => t.close());

  it('credit settles what is already owed first, then the new membership; the desk pays the rest', async () => {
    const member = expectStatus(await gym.owner.post('/members', { fullName: `Member ${unique()}`, phone: phone() }), 201);
    const [a, b, c] = [await plan(20000), await plan(15000), await plan(30000)];
    // Paid 45 000 for a 20 000 membership: 25 000 credit.
    expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: a.id, payment: { amount: 45000, method: 'CASH' } }), 201);
    // A later membership, not paid: owes 15 000.
    const owing = expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: b.id, startMode: 'AFTER_CURRENT' }), 201);

    const sale = { planId: c.id, startMode: 'AFTER_CURRENT', useCredit: true };
    const preview = expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions/preview`, sale), 200);
    assert.deepEqual(preview.credit, { available: 25000, alreadyOwed: 15000, toAlreadyOwed: 15000, toThis: 10000, left: 0 });

    const made = expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { ...sale, payment: { amount: 30000, method: 'MTN_MOMO', reference: 'MM1' } }), 201);
    assert.equal(made.creditUsed.amount, 25000);
    assert.equal(made.creditUsed.onAlreadyOwed, 15000);
    assert.equal(made.creditUsed.onThisMembership, 10000);
    // The desk payment only paid what was left (20 000); the other 10 000 is credit again.
    assert.equal(made.amountPaid, 30000);
    assert.equal(made.balance, 0);
    assert.equal(made.payment.amount, 30000);

    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.subscriptions.find((s: { id: string }) => s.id === owing.id).balance, 0);
    assert.equal(m.credit, 10000);
    assert.equal(m.balance, -10000);
    const log = await t.prisma.system.auditLog.findFirst({ where: { tenantId: gym.tenantId, action: 'payment.credit_applied', entityId: member.id } });
    assert.match(log!.summary, /to what was already owed/);
  });

  it('without credit, or without useCredit, nothing is taken from credit', async () => {
    const member = expectStatus(await gym.owner.post('/members', { fullName: `Member ${unique()}`, phone: phone() }), 201);
    const p = await plan(10000);
    const preview = expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions/preview`, { planId: p.id, useCredit: true }), 200);
    assert.equal(preview.credit.available, 0);
    const made = expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: p.id, useCredit: true }), 201);
    assert.equal(made.creditUsed.amount, 0);
    assert.equal(made.balance, 10000);

    // Credit exists but the sale does not ask for it.
    expectStatus(await gym.owner.post('/payments', { memberId: member.id, amount: 25000, method: 'CASH' }), 201);
    const before = expectStatus(await gym.owner.get(`/members/${member.id}`), 200).credit;
    const plain = expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: p.id, startMode: 'AFTER_CURRENT' }), 201);
    assert.equal(plain.creditUsed, null);
    assert.equal(plain.balance, 10000);
    assert.equal(expectStatus(await gym.owner.get(`/members/${member.id}`), 200).credit, before);
  });
});

describe('members using their credit in the app', () => {
  let t: TestApp;
  let gym: Gym;
  const plan = async (price: number) => expectStatus(await gym.owner.post('/plans', { name: `Plan ${unique()}`, price, durationValue: 1, durationUnit: 'MONTH' }), 201);
  const ref = () => `31${unique()}`.replace(/\D/g, '').slice(0, 11).padEnd(11, '7');
  /** A member with `credit` held by the gym, and their page. */
  const memberWithCredit = async (credit: number, owing = 0) => {
    const member = expectStatus(await gym.owner.post('/members', { fullName: `Member ${unique()}`, phone: phone() }), 201);
    const first = await plan(10000);
    expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: first.id, payment: { amount: 10000 + credit, method: 'CASH' } }), 201);
    if (owing) expectStatus(await gym.owner.post(`/members/${member.id}/subscriptions`, { planId: (await plan(owing)).id, startMode: 'AFTER_CURRENT' }), 201);
    const link = expectStatus(await gym.owner.post(`/members/${member.id}/page-link`, {}), 201);
    return { member, page: t.api.with({ 'X-Member-Link': link.url.split('/').pop()! }) as Api };
  };

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Member Credit Gym ${unique()}`);
    expectStatus(await gym.owner.patch('/tenant', { paymentDetails: { enabled: true, momoPayCode: '123456' } }), 200);
  });
  after(() => t.close());

  it('credit covering the whole price renews at once, after what they already owe', async () => {
    const { member, page } = await memberWithCredit(30000, 5000);
    assert.deepEqual(expectStatus(await page.get('/portal/me'), 200).credit, { available: 30000 });
    const monthly = await plan(20000);
    const p = expectStatus(await page.post('/portal/preview', { planId: monthly.id }), 200);
    assert.deepEqual(p.credit, { available: 30000, alreadyOwed: 5000, toAlreadyOwed: 5000, toThis: 20000, left: 5000 });

    expectError(await page.post('/portal/renew-with-credit', { planId: monthly.id, expectedPrice: 15000 }), 409, 'PRICE_CHANGED');
    const r = expectStatus(await page.post('/portal/renew-with-credit', { planId: monthly.id, expectedPrice: 20000 }), 201);
    assert.equal(r.membership.balance, 0);
    assert.equal(r.creditUsed.onAlreadyOwed, 5000);
    assert.equal(r.creditUsed.onThisMembership, 20000);
    assert.equal(r.creditLeft, 5000);
    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.balance, -5000);

    // 5 000 left does not cover another one: nothing is made.
    const before = (await t.prisma.system.subscription.count({ where: { memberId: member.id } }));
    const e = expectError(await page.post('/portal/renew-with-credit', { planId: monthly.id, expectedPrice: 20000 }), 409, 'CREDIT_NOT_ENOUGH');
    assert.equal(e.credit.toThis, 5000);
    assert.equal(await t.prisma.system.subscription.count({ where: { memberId: member.id } }), before);
  });

  it('credit covering part: the claim is for the rest, staff see it, and confirming applies the credit', async () => {
    const { member, page } = await memberWithCredit(8000);
    const monthly = await plan(20000);
    const send = (body: object) => page.post('/portal/claims', { kind: 'RENEW', planId: monthly.id, method: 'MTN_MOMO', reference: ref(), paidAt: new Date().toISOString(), ...body });
    const c = expectStatus(await send({ amount: 12000, useCredit: true }), 201);
    assert.equal(c.creditToUse, 8000);
    assert.equal(c.expectedAmount, 12000);
    const staff = expectStatus(await gym.owner.get(`/payment-claims/${c.id}`), 200);
    assert.equal(staff.creditToUse, 8000);
    assert.equal(staff.mismatch, false);

    const done = expectStatus(await gym.owner.post(`/payment-claims/${c.id}/confirm`, {}), 200);
    const sub = expectStatus(await gym.owner.get(`/subscriptions/${done.subscriptionId}`), 200);
    assert.equal(sub.amountPaid, 20000);
    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.credit, 0);
    assert.equal(m.balance, 0);

    // Credit is for memberships only, and not when there is none / when it covers everything.
    expectError(await page.post('/portal/claims', { kind: 'BALANCE', amount: 1000, method: 'MTN_MOMO', reference: ref(), paidAt: new Date().toISOString(), useCredit: true }), 400, 'VALIDATION_FAILED');
    expectError(await send({ amount: 20000, useCredit: true }), 409, 'NO_CREDIT');
    const rich = await memberWithCredit(50000);
    expectError(await rich.page.post('/portal/claims', { kind: 'RENEW', planId: monthly.id, amount: 1, method: 'MTN_MOMO', reference: ref(), paidAt: new Date().toISOString(), useCredit: true }), 409, 'CREDIT_COVERS_ALL');
  });
});
