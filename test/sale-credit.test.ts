import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';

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
