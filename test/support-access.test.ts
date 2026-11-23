import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { addStaff, expectError, expectStatus, platformAdmin, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';
import { MailService, type MailMessage } from '../src/mail/mail.service';
import { SUPPORT_EXCLUDED_PERMISSIONS, SUPPORT_HOURS, SUPPORT_PERMISSIONS } from '../src/shared';

describe('GymPin support: a platform admin opens any gym without becoming staff', () => {
  let t: TestApp;
  let admin: Api;
  let gym: Gym;
  const adminName = `Sam Support ${unique()}`;
  const mails: MailMessage[] = [];
  const session = () => t.prisma.system.session.findUniqueOrThrow({ where: { tokenHash: sha256(admin.token!) } });
  const activity = async (g: Gym = gym) => expectStatus(await g.owner.get('/audit?pageSize=100'), 200).items as any[];
  const supportRows = async (g: Gym = gym) => (await activity(g)).filter((r) => r.action.startsWith('support.')).map((r) => r.action);

  before(async () => {
    t = await startApp();
    const mail = t.app.get(MailService);
    const send = mail.send.bind(mail);
    mail.send = (m: MailMessage) => {
      mails.push(m);
      return send(m);
    };
    admin = await platformAdmin(t);
    const me = expectStatus(await admin.get('/auth/me'), 200);
    await t.prisma.system.user.update({ where: { id: me.user.id }, data: { fullName: adminName } });
  });
  beforeEach(async () => {
    mails.length = 0;
    gym = await registerGym(t.api, `Support Gym ${unique()}`);
  });
  after(() => t.close());

  it('only platform admins can enter, and not a deleted gym', async () => {
    expectStatus(await gym.owner.post(`/admin/tenants/${gym.tenantId}/enter`), 403);
    const other = await registerGym(t.api);
    await t.prisma.system.tenant.update({ where: { id: other.tenantId }, data: { deletedAt: new Date() } });
    expectError(await admin.post(`/admin/tenants/${other.tenantId}/enter`), 404, 'NOT_FOUND');
    expectError(await admin.post(`/admin/tenants/${randomUUID()}/enter`), 404, 'NOT_FOUND');
    expectError(await admin.post(`/admin/tenants/${gym.tenantId}/enter`, { reason: 'x'.repeat(201) }), 400, 'VALIDATION_FAILED');
  });

  it('enter: the gym with the owner’s permissions (minus a member export), no role, no staff membership; exit goes back to the admin', async () => {
    const me = expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/enter`, { reason: 'Onboarding call' }), 200);
    assert.equal(me.tenant.id, gym.tenantId);
    assert.equal(me.role, null);
    assert.equal(me.branch, null);
    assert.equal(me.branchLocked, false);
    assert.deepEqual(me.permissions, [...SUPPORT_PERMISSIONS]);
    for (const p of SUPPORT_EXCLUDED_PERMISSIONS) assert.ok(!me.permissions.includes(p));
    assert.equal(me.support.readOnly, false);
    assert.equal(new Date(me.support.endsAt).getTime() - new Date(me.support.since).getTime(), SUPPORT_HOURS * 3_600_000);
    assert.deepEqual(expectStatus(await admin.get('/auth/me'), 200).support, me.support);

    // Day-to-day work, and screens that look up "my" staff record.
    const member = expectStatus(await admin.post('/members', { fullName: 'Supported Member', phone: '0788555111' }), 201);
    expectStatus(await admin.get('/members'), 200);
    expectStatus(await admin.get('/dashboard'), 200);
    expectStatus(await admin.get('/attention'), 200);
    expectStatus(await admin.get('/tasks'), 200);
    // Not theirs to do: a member list leaving the gym, the GymPin plan.
    expectError(await admin.get('/members/export.csv'), 403, 'FORBIDDEN');
    expectError(await admin.post('/saas/change-plan', { planId: randomUUID() }), 403, 'OWNER_ONLY');
    // Platform admin pages keep working while inside a gym.
    expectStatus(await admin.get('/admin/stats'), 200);

    // Not on the gym's staff list.
    const staff = expectStatus(await gym.owner.get('/staff'), 200);
    assert.ok(!JSON.stringify(staff).includes(adminName));

    // The gym's activity log says GymPin did it.
    const rows = await activity();
    const entered = rows.find((r) => r.action === 'support.entered');
    assert.equal(entered.actorName, `${adminName} (GymPin support)`);
    assert.equal(entered.viaSupport, true);
    assert.equal(entered.reason, 'Onboarding call');
    const created = rows.find((r) => r.entityId === member.id);
    assert.equal(created.actorName, `${adminName} (GymPin support)`);
    assert.equal(created.viaSupport, true);
    assert.ok(rows.filter((r) => r.actorName === 'Olive Owner').every((r) => r.viaSupport === false));

    const out = expectStatus(await admin.post('/admin/support/exit'), 200);
    assert.equal(out.tenant, null);
    assert.equal(out.support, null);
    assert.deepEqual(out.permissions, []);
    expectError(await admin.get('/members'), 403, 'NO_GYM');
    assert.deepEqual(await supportRows(), ['support.exited', 'support.entered']);
    // Exit outside a visit changes nothing.
    assert.equal(expectStatus(await admin.post('/admin/support/exit'), 200).tenant, null);
    assert.deepEqual(await supportRows(), ['support.exited', 'support.entered']);
  });

  it('staff invited by support hear who invited them', async () => {
    expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/enter`), 200);
    const email = `desk-${unique()}@example.test`;
    expectStatus(await admin.post('/staff/invitations', { email, role: 'RECEPTIONIST' }), 201);
    const invite = mails.find((m) => m.to.email === email);
    assert.ok(invite?.subject.includes(`${adminName} (GymPin support)`), invite?.subject);
    expectStatus(await admin.post('/admin/support/exit'), 200);
  });

  it('a suspended or archived gym opens read only', async () => {
    await t.prisma.system.tenant.update({ where: { id: gym.tenantId }, data: { status: 'SUSPENDED' } });
    const me = expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/enter`), 200);
    assert.equal(me.support.readOnly, true);
    expectStatus(await admin.get('/members'), 200);
    expectError(await admin.post('/members', { fullName: 'Nope', phone: '0788555222' }), 403, 'SUPPORT_READ_ONLY');
    // Their own account and the admin console are not the gym.
    expectStatus(await admin.patch('/auth/me', { fullName: adminName }), 200);
    expectStatus(await admin.get('/admin/stats'), 200);
    expectStatus(await admin.post('/admin/support/exit'), 200);
    // (The owner reads the log once the gym is back.)
    await t.prisma.system.tenant.update({ where: { id: gym.tenantId }, data: { status: 'ACTIVE' } });
    assert.match((await activity()).find((r) => r.action === 'support.entered').summary, /read only: it is suspended/);
  });

  it('a visit ends by itself after SUPPORT_HOURS, or when they are no longer a platform admin', async () => {
    expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/enter`), 200);
    await t.prisma.system.session.update({
      where: { id: (await session()).id },
      data: { supportSince: new Date(Date.now() - (SUPPORT_HOURS * 3_600_000 + 60_000)) },
    });
    expectError(await admin.get('/members'), 403, 'SUPPORT_ENDED');
    const s = await session();
    assert.equal(s.tenantId, null);
    assert.equal(s.supportSince, null);
    const me = expectStatus(await admin.get('/auth/me'), 200);
    assert.equal(me.tenant, null);
    assert.equal(me.support, null);
    assert.deepEqual(await supportRows(), ['support.ended', 'support.entered']);

    // Demoted mid-visit: they are out at the next request.
    const other = await platformAdmin(t);
    expectStatus(await other.post(`/admin/tenants/${gym.tenantId}/enter`), 200);
    const otherMe = expectStatus(await other.get('/auth/me'), 200);
    await t.prisma.system.user.update({ where: { id: otherMe.user.id }, data: { isPlatformAdmin: false } });
    expectError(await other.get('/members'), 403, 'SUPPORT_ENDED');
    const ended = (await activity()).find((r) => r.action === 'support.ended' && r.actorUserId === otherMe.user.id);
    assert.match(ended.summary, /no longer a GymPin administrator/);
  });

  it('switching to their own gym, another gym, or signing out ends the visit in the log', async () => {
    const second = await registerGym(t.api);
    const own = expectStatus(await admin.get('/auth/me'), 200).gyms[0];

    expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/enter`), 200);
    expectStatus(await admin.post(`/admin/tenants/${second.tenantId}/enter`), 200);
    assert.deepEqual(await supportRows(), ['support.exited', 'support.entered']);

    expectStatus(await admin.post('/auth/switch-tenant', { tenantId: own.id }), 200);
    const me = expectStatus(await admin.get('/auth/me'), 200);
    assert.equal(me.tenant.id, own.id);
    assert.equal(me.role, 'OWNER');
    assert.equal(me.support, null);
    assert.equal((await session()).supportSince, null);
    assert.deepEqual(await supportRows(second), ['support.exited', 'support.entered']);

    // Signing out during a visit (its own session, so the shared admin stays signed in).
    const login = expectStatus(await t.api.post('/auth/login', { email: me.user.email, password: 'password123' }), 200);
    const device = t.api.as(login.token);
    expectStatus(await device.post(`/admin/tenants/${second.tenantId}/enter`), 200);
    expectStatus(await device.post('/auth/logout'), 200);
    assert.deepEqual(await supportRows(second), ['support.exited', 'support.entered', 'support.exited', 'support.entered']);
  });

  it('a gym’s own staff never see support access on their side', async () => {
    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    expectStatus(await desk.api.post(`/admin/tenants/${gym.tenantId}/enter`), 403);
    expectStatus(await gym.owner.post('/admin/support/exit'), 403);
    assert.equal(expectStatus(await gym.owner.get('/auth/me'), 200).support, null);
  });
});
