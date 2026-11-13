import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addStaff, expectError, expectStatus, memberWithMembership, registerGym, startApp, type Gym, type TestApp } from './harness';

describe('selling memberships, payments, balances and refunds', () => {
  let t: TestApp;
  let gym: Gym;

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
  });
  after(() => t.close());

  it('a sale paid in part leaves a balance; paying the rest clears it', async () => {
    const { member, sub } = await memberWithMembership(gym, { price: 30000, paid: 10000 });
    let m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.balance, 20000);
    assert.equal(m.subscriptions[0].amountPaid, 10000);

    expectStatus(
      await gym.owner.post('/payments', { memberId: member.id, amount: 20000, method: 'MTN_MOMO', reference: '31800000001', subscriptionId: sub.id }),
      201,
    );
    m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.balance, 0);
    assert.equal(m.subscriptions[0].balance, 0);
  });

  it('paying more than owed keeps the rest as credit', async () => {
    const { member } = await memberWithMembership(gym, { price: 20000, paid: 0 });
    expectStatus(await gym.owner.post('/payments', { memberId: member.id, amount: 25000, method: 'CASH' }), 201);
    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.balance, -5000, 'negative balance = in credit');
    assert.equal(m.credit, 5000);
  });

  it('the same Idempotency-Key records a payment once (double click)', async () => {
    const { member } = await memberWithMembership(gym, { price: 20000, paid: 0 });
    const key = `pay-${member.id}`;
    const api = gym.owner.with({ 'Idempotency-Key': key });
    const first = expectStatus(await api.post('/payments', { memberId: member.id, amount: 5000, method: 'CASH' }), 201);
    const again = await api.post('/payments', { memberId: member.id, amount: 5000, method: 'CASH' });
    assert.ok([200, 201].includes(again.status));
    assert.equal(again.body.id, first.id);
    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.payments.length, 1);
    assert.equal(m.balance, 15000);
  });

  it('a payment date in the future is refused', async () => {
    const { member } = await memberWithMembership(gym, { paid: 0 });
    expectError(
      await gym.owner.post('/payments', { memberId: member.id, amount: 1000, method: 'CASH', paidAt: '2099-01-01T10:00:00+02:00' }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('owner refunds directly; the balance comes back', async () => {
    const { member } = await memberWithMembership(gym, { price: 30000 });
    const pay = expectStatus(await gym.owner.get(`/members/${member.id}`), 200).payments[0];
    const r = expectStatus(await gym.owner.post(`/payments/${pay.id}/refunds`, { amount: 10000, method: 'CASH', reason: 'Charged twice by mistake' }), 201);
    assert.equal(r.status, 'COMPLETED');
    const m = expectStatus(await gym.owner.get(`/members/${member.id}`), 200);
    assert.equal(m.balance, 10000);
  });

  it('a receptionist’s refund waits for approval, and cannot exceed the payment', async () => {
    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    const { member } = await memberWithMembership(gym, { price: 30000 });
    const pay = expectStatus(await gym.owner.get(`/members/${member.id}`), 200).payments[0];
    expectError(await desk.api.post(`/payments/${pay.id}/refunds`, { amount: 40000, method: 'CASH', reason: 'Too much' }), 400, 'REFUND_TOO_LARGE');
    const req = expectStatus(await desk.api.post(`/payments/${pay.id}/refunds`, { amount: 5000, method: 'CASH', reason: 'Unused week' }), 201);
    assert.equal(req.status, 'REQUESTED');
    assert.equal(expectStatus(await gym.owner.get(`/members/${member.id}`), 200).balance, 0, 'nothing changes until approved');
    // The receptionist cannot approve their own request.
    assert.equal((await desk.api.post(`/refunds/${req.id}/approve`, {})).status, 403);
    expectStatus(await gym.owner.post(`/refunds/${req.id}/approve`, {}), 200);
    assert.equal(expectStatus(await gym.owner.get(`/members/${member.id}`), 200).balance, 5000);
    expectError(await gym.owner.post(`/refunds/${req.id}/approve`, {}), 409, 'REFUND_DECIDED');
  });

  it('a trainer cannot record payments', async () => {
    const trainer = await addStaff(t, gym, 'TRAINER');
    const { member } = await memberWithMembership(gym, { paid: 0 });
    assert.equal((await trainer.api.post('/payments', { memberId: member.id, amount: 1000, method: 'CASH' })).status, 403);
  });
});
