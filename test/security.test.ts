import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addStaff, expectError, expectStatus, registerGym, startApp, type Gym, type TestApp } from './harness';

describe('sign-in and request safety', () => {
  let t: TestApp;
  let gym: Gym;

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
  });
  after(() => t.close());

  it('no session: 401', async () => {
    expectError(await t.api.get('/members'), 401, 'UNAUTHENTICATED');
  });

  it('wrong password: one generic answer', async () => {
    expectError(await t.api.post('/auth/login', { email: gym.ownerEmail, password: 'nope-nope' }), 401, 'INVALID_CREDENTIALS');
    expectError(await t.api.post('/auth/login', { email: 'nobody@example.test', password: 'nope-nope' }), 401, 'INVALID_CREDENTIALS');
  });

  it('cookie requests that change data need the X-Requested-With header (CSRF)', async () => {
    const login = await fetch(`${t.api.base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'test' },
      body: JSON.stringify({ email: gym.ownerEmail, password: 'password123' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const noHeader = await fetch(`${t.api.base}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ fullName: 'X', phone: '0788000000' }),
    });
    assert.equal(noHeader.status, 403);
    assert.equal(((await noHeader.json()) as { code: string }).code, 'CSRF');
    const read = await fetch(`${t.api.base}/members`, { headers: { Cookie: cookie } });
    assert.equal(read.status, 200);
  });

  it('logging out ends the session', async () => {
    const r = expectStatus(await t.api.post('/auth/login', { email: gym.ownerEmail, password: 'password123' }), 200);
    const s = t.api.as(r.token);
    expectStatus(await s.get('/auth/me'), 200);
    await s.post('/auth/logout', {});
    expectError(await s.get('/auth/me'), 401, 'UNAUTHENTICATED');
  });

  it('roles: a trainer cannot see payments or change settings', async () => {
    const trainer = await addStaff(t, gym, 'TRAINER');
    assert.equal((await trainer.api.get('/payments')).status, 403);
    assert.equal((await trainer.api.patch('/tenant', { tagline: 'x' })).status, 403);
    expectStatus(await trainer.api.get('/members'), 200);
  });

  it('platform admin pages are for platform admins only', async () => {
    assert.equal((await gym.owner.get('/admin/stats')).status, 403);
  });

  it('a removed staff member loses access at once', async () => {
    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    expectStatus(await desk.api.get('/members'), 200);
    const staff = expectStatus(await gym.owner.get('/staff'), 200);
    const row = (Array.isArray(staff) ? staff : (staff.staff ?? staff.items)).find((s: { email: string }) => s.email === desk.email);
    expectStatus(await gym.owner.patch(`/staff/${row.id}`, { status: 'DISABLED' }), 200);
    // Disabling signs them out (401) — at the least they are refused (403).
    const r = await desk.api.get('/members');
    assert.ok([401, 403].includes(r.status), JSON.stringify(r.body));
  });
});
