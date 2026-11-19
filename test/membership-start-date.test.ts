import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, memberWithMembership, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';
import { addDays, todayInTimezone } from '../src/shared';

describe('choosing when a paid membership starts (member app / page, and staff)', () => {
  let t: TestApp;
  let gym: Gym;
  let memberId: string;
  let planId: string;
  let page: Api;
  let currentEnd: string;
  const today = todayInTimezone('Africa/Kigali');

  const ref = () => `31${unique()}`.replace(/\D/g, '').slice(0, 11).padEnd(11, '7');
  const claim = (body: object) =>
    page.post('/portal/claims', { kind: 'RENEW', planId, amount: 30000, method: 'MTN_MOMO', reference: ref(), paidAt: new Date().toISOString(), ...body });

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    const m = await memberWithMembership(gym, { price: 30000 });
    memberId = m.member.id;
    planId = m.plan.id;
    currentEnd = m.sub.endDate;
    expectStatus(await gym.owner.patch('/tenant', { paymentDetails: { enabled: true, momoPayCode: '123456' } }), 200);
    const link = expectStatus(await gym.owner.post(`/members/${memberId}/page-link`, {}), 201);
    page = t.api.with({ 'X-Member-Link': link.url.split('/').pop()! });
  });
  after(() => t.close());

  it('the preview starts after the current membership and shows the days already taken', async () => {
    const p = expectStatus(await page.post('/portal/preview', { planId }), 200);
    assert.equal(p.startDate, addDays(currentEnd, 1));
    assert.equal(p.firstFreeDate, addDays(currentEnd, 1));
    assert.equal(p.latestStartDate, addDays(today, 90));
    assert.deepEqual(
      p.takenRanges.map((r: { startDate: string; endDate: string }) => [r.startDate, r.endDate]),
      [[today, currentEnd]],
    );
  });

  it('a chosen day must be free for the whole range, from today up to 90 days ahead', async () => {
    const clash = await page.post('/portal/preview', { planId, startDate: addDays(today, 3) });
    expectError(clash, 409, 'OVERLAP');
    assert.equal(clash.body.firstFreeDate, addDays(currentEnd, 1));
    assert.equal(clash.body.overlapsWith.length, 1);
    expectError(await page.post('/portal/preview', { planId, startDate: addDays(today, -1) }), 400, 'VALIDATION_FAILED');
    expectError(await page.post('/portal/preview', { planId, startDate: addDays(today, 91) }), 400, 'VALIDATION_FAILED');
    // A later day (a break between memberships) is fine.
    const later = addDays(currentEnd, 10);
    const p = expectStatus(await page.post('/portal/preview', { planId, startDate: later }), 200);
    assert.equal(p.startDate, later);
    // "I paid" with a clashing day is refused before staff ever see it.
    expectError(await claim({ startDate: addDays(today, 3) }), 409, 'OVERLAP');
  });

  it('the chosen day travels with "I paid" and staff confirm on that day', async () => {
    const start = addDays(currentEnd, 10);
    const c = expectStatus(await claim({ startDate: start }), 201);
    assert.equal(c.startDate, start);
    const listed = expectStatus(await gym.owner.get(`/payment-claims?memberId=${memberId}`), 200);
    const row = (listed.items ?? listed).find((x: { id: string }) => x.id === c.id);
    assert.equal(row.startDate, start);
    const done = expectStatus(await gym.owner.post(`/payment-claims/${c.id}/confirm`, {}), 200);
    const sub = await t.prisma.system.subscription.findUniqueOrThrow({ where: { id: done.subscriptionId } });
    assert.equal(sub.startDate.toISOString().slice(0, 10), start);
    // Now taken: the preview shows it, and the gap before it is still usable if the plan fits.
    const p = expectStatus(await page.post('/portal/preview', { planId }), 200);
    assert.equal(p.takenRanges.length, 2);
    assert.ok(p.firstFreeDate > start);
  });

  it('a day taken since (sold at the desk) stops the confirm; staff pick another day', async () => {
    const start = addDays(today, 80);
    const c = expectStatus(await claim({ startDate: start }), 201);
    // The desk sells a membership over that day meanwhile.
    expectStatus(await gym.owner.post(`/members/${memberId}/subscriptions`, { planId, startMode: 'CUSTOM', startDate: addDays(start, -5), onOverlap: 'STACK', overlapReason: 'test' }), 201);
    expectError(await gym.owner.post(`/payment-claims/${c.id}/confirm`, {}), 409, 'OVERLAP');
    assert.equal(expectStatus(await page.get('/portal/me'), 200).claims.find((x: { id: string }) => x.id === c.id).status, 'PENDING');
    const free = expectStatus(await gym.owner.post(`/members/${memberId}/subscriptions/preview`, { planId }), 200).firstFreeDate;
    const ok = expectStatus(await gym.owner.post(`/payment-claims/${c.id}/confirm`, { startDate: free }), 200);
    const sub = await t.prisma.system.subscription.findUniqueOrThrow({ where: { id: ok.subscriptionId } });
    assert.equal(sub.startDate.toISOString().slice(0, 10), free);
  });

  it('staff previews show the taken days and the first free day too', async () => {
    const p = expectStatus(await gym.owner.post(`/members/${memberId}/subscriptions/preview`, { planId, startMode: 'CUSTOM', startDate: addDays(today, 2) }), 200);
    assert.ok(p.takenRanges.length >= 3);
    assert.ok(p.overlapsWith.length >= 1);
    assert.ok(p.firstFreeDate > addDays(today, 80));
  });
});
