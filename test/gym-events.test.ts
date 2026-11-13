import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';

describe('events with sign-up', () => {
  let t: TestApp;
  let gym: Gym;
  let slug: string;
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  async function event(extra: Record<string, unknown> = {}) {
    return expectStatus(
      await gym.owner.post('/page/events', {
        title: `Hike ${unique()}`,
        description: 'Mount Kigali\nMeet at the gate',
        location: 'Mount Kigali gate',
        startsAt: at(48),
        endsAt: at(51),
        status: 'PUBLISHED',
        ...extra,
      }),
      201,
    );
  }
  const signUp = (id: string, body: Record<string, unknown>) =>
    t.api.post(`/public/gyms/${slug}/events/${id}/signups`, { name: 'Visitor One', phone: phone(), ...body });

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Events Gym ${unique()}`);
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
    slug = expectStatus(await gym.owner.get('/page'), 200).slug;
  });
  after(() => t.close());

  it('drafts stay hidden; published events show on the gym page', async () => {
    const draft = await event({ status: 'DRAFT' });
    assert.equal((await t.api.get(`/public/gyms/${slug}/events/${draft.id}`)).status, 404);
    assert.equal((await signUp(draft.id, {})).status, 404);
    const live = await event();
    const page = expectStatus(await t.api.get(`/public/gyms/${slug}`), 200);
    assert.ok(page.events.some((e: { id: string }) => e.id === live.id));
    assert.ok(!page.events.some((e: { id: string }) => e.id === draft.id));
  });

  it('capacity counts guests; full → waitlist; a cancellation moves the next person up', async () => {
    const e = await event({ capacity: 3, maxGuests: 1 });
    const a = expectStatus(await signUp(e.id, { name: 'Alice', guests: 1 }), 201);
    assert.equal(a.status, 'CONFIRMED');
    assert.match(a.cancelUrl, /\/events\/cancel\?token=/);
    const bPhone = phone();
    assert.equal(expectStatus(await signUp(e.id, { name: 'Bob', phone: bPhone }), 201).status, 'CONFIRMED');
    const c = expectStatus(await signUp(e.id, { name: 'Carine' }), 201);
    assert.equal(c.status, 'WAITLISTED');
    assert.equal(c.event.full, true);
    expectError(await signUp(e.id, { name: 'Bob again', phone: bPhone }), 409, 'ALREADY_SIGNED_UP');
    expectError(await signUp(e.id, { name: 'Big group', guests: 2 }), 400, 'TOO_MANY_GUESTS');
    // Alice can't come: her 2 places free up, Carine moves up.
    const token = new URL(a.cancelUrl).searchParams.get('token');
    expectStatus(await t.api.post('/public/events/cancel', { token }), 200);
    expectError(await t.api.post('/public/events/cancel', { token }), 404, 'LINK_INVALID');
    const d = expectStatus(await gym.owner.get(`/page/events/${e.id}`), 200);
    assert.equal(d.signupList.find((s: { name: string }) => s.name === 'Carine').status, 'CONFIRMED');
    assert.equal(d.people, 2);
  });

  it('five people at once for the last place: exactly one gets it', async () => {
    const e = await event({ capacity: 1 });
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => signUp(e.id, { name: `Racer ${i}` })));
    const statuses = results.map((r) => expectStatus(r, 201).status).sort();
    assert.deepEqual(statuses, ['CONFIRMED', 'WAITLISTED', 'WAITLISTED', 'WAITLISTED', 'WAITLISTED']);
  });

  it('more places → the waitlist moves up', async () => {
    const e = await event({ capacity: 1 });
    await signUp(e.id, { name: 'First' });
    assert.equal(expectStatus(await signUp(e.id, { name: 'Second' }), 201).status, 'WAITLISTED');
    const d = expectStatus(await gym.owner.patch(`/page/events/${e.id}`, { capacity: 2 }), 200);
    assert.equal(d.signupList.filter((s: { status: string }) => s.status === 'CONFIRMED').length, 2);
  });

  it('members-only events are on the member page only; members sign up and cancel there', async () => {
    const e = await event({ visibility: 'MEMBERS' });
    assert.equal((await t.api.get(`/public/gyms/${slug}/events/${e.id}`)).status, 404);
    assert.equal((await signUp(e.id, {})).status, 404);
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Member Hiker', phone: phone() }), 201);
    const link = expectStatus(await gym.owner.post(`/members/${m.id}/page-link`, {}), 201)
      .url.split('/')
      .pop();
    const page = t.api.with({ 'X-Member-Link': link });
    assert.equal(expectStatus(await page.post(`/portal/events/${e.id}/signup`, {}), 201).status, 'CONFIRMED');
    const mine = expectStatus(await page.get('/portal/events'), 200).find((x: { id: string }) => x.id === e.id);
    assert.equal(mine.mySignup.status, 'CONFIRMED');
    expectError(await page.post(`/portal/events/${e.id}/signup`, {}), 409, 'ALREADY_SIGNED_UP');
    expectStatus(await page.post(`/portal/events/${e.id}/cancel`, {}), 200);
    assert.equal(expectStatus(await page.get('/portal/events'), 200).find((x: { id: string }) => x.id === e.id).mySignup, null);
  });

  it('a visitor with a member’s phone is linked to that member', async () => {
    const p = phone();
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Known Person', phone: p }), 201);
    const e = await event();
    expectStatus(await signUp(e.id, { name: 'K. Person', phone: p }), 201);
    const d = expectStatus(await gym.owner.get(`/page/events/${e.id}`), 200);
    assert.equal(d.signupList[0].member.id, m.id);
    assert.equal(d.signupList[0].source, 'PUBLIC');
  });

  it('after the deadline sign-up closes (staff can still add someone)', async () => {
    const e = await event({ signupDeadline: at(-1) });
    expectError(await signUp(e.id, {}), 409, 'SIGNUP_CLOSED');
    assert.equal(expectStatus(await t.api.get(`/public/gyms/${slug}/events/${e.id}`), 200).signupOpen, false);
    const d = expectStatus(await gym.owner.post(`/page/events/${e.id}/signups`, { name: 'Late Friend', phone: phone(), force: true }), 201);
    assert.equal(d.signupList[0].source, 'STAFF');
    expectStatus(await gym.owner.post(`/page/events/${e.id}/signups/${d.signupList[0].id}/attended`, {}), 200);
  });

  it('cancelling an event cancels every sign-up; only drafts can be deleted', async () => {
    const e = await event();
    await signUp(e.id, { name: 'Will Be Told', email: 'told@example.test' });
    expectError(await gym.owner.del(`/page/events/${e.id}`), 409, 'NOT_DRAFT');
    const d = expectStatus(await gym.owner.post(`/page/events/${e.id}/cancel`, { reason: 'Heavy rain expected' }), 200);
    assert.equal(d.status, 'CANCELLED');
    assert.ok(d.signupList.every((s: { status: string }) => s.status === 'CANCELLED'));
    assert.equal(expectStatus(await t.api.get(`/public/gyms/${slug}/events/${e.id}`), 200).cancelled, true);
    expectError(await signUp(e.id, {}), 409, 'EVENT_CANCELLED');
    const draft = await event({ status: 'DRAFT' });
    expectStatus(await gym.owner.del(`/page/events/${draft.id}`), 200);
  });

  it('bots that fill the hidden field are ignored; other gyms cannot touch events', async () => {
    const e = await event();
    expectStatus(await signUp(e.id, { name: 'Spam Bot', website: 'http://spam.example' }), 201);
    assert.equal(expectStatus(await gym.owner.get(`/page/events/${e.id}`), 200).signupList.length, 0);
    const other = await registerGym(t.api);
    assert.equal((await other.owner.get(`/page/events/${e.id}`)).status, 404);
    assert.equal((await other.owner.post(`/page/events/${e.id}/cancel`, { reason: 'Hijack' })).status, 404);
  });
});
