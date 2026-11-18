import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { addStaff, expectError, expectStatus, memberWithMembership, phone, platformAdmin, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';
import { MailService, type MailMessage } from '../src/mail/mail.service';
import { GymLifecycleService } from '../src/admin/gym-lifecycle.service';

const days = (n: number) => new Date(Date.now() + n * 86_400_000);

describe('platform admin: stop, archive, restore and delete gyms', () => {
  let t: TestApp;
  let admin: Api;
  let lifecycle: GymLifecycleService;
  const mails: MailMessage[] = [];
  const mailFor = (gym: Gym, category: string) => mails.filter((m) => m.to.email === gym.ownerEmail && m.category === category);

  before(async () => {
    t = await startApp();
    const mail = t.app.get(MailService);
    const send = mail.send.bind(mail);
    mail.send = (m: MailMessage) => {
      mails.push(m);
      return send(m);
    };
    lifecycle = t.app.get(GymLifecycleService);
    admin = await platformAdmin(t);
  });
  beforeEach(() => {
    mails.length = 0;
  });
  after(() => t.close());

  it('stop now: staff are locked out at once, the owner is told why; restoring brings everything back', async () => {
    const gym = await registerGym(t.api, `Stop Gym ${unique()}`);
    const r = expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'SUSPENDED', reason: 'Reported for fake payments' }), 200);
    assert.equal(r.status, 'SUSPENDED');
    assert.ok(r.statusChangedAt);
    expectError(await gym.owner.get('/members'), 403, 'GYM_UNAVAILABLE');
    // Signed in, they learn why instead of seeing "no gyms".
    const me = expectStatus(await gym.owner.get('/auth/me'), 200);
    assert.equal(me.tenant, null);
    assert.deepEqual(
      me.unavailableGyms.map((g: { id: string; status: string; reason: string }) => [g.id, g.status, g.reason]),
      [[gym.tenantId, 'SUSPENDED', 'Reported for fake payments']],
    );
    assert.ok(me.unavailableGyms[0].since);
    const [stopped] = mailFor(gym, 'gym-stopped');
    assert.match(stopped.subject, /has been suspended/);
    assert.match(stopped.text, /Reason: Reported for fake payments/);
    expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'ACTIVE', reason: 'Sorted out with the owner' }), 200);
    expectStatus(await gym.owner.get('/members'), 200);
    assert.equal(mailFor(gym, 'gym-active').length, 1);
    assert.deepEqual(expectStatus(await gym.owner.get('/auth/me'), 200).unavailableGyms, []);
  });

  it('a planned stop warns the owner now, shows staff a banner, and happens on the day; it can be cancelled', async () => {
    const gym = await registerGym(t.api, `Planned Gym ${unique()}`);
    const at = days(3).toISOString();
    const r = expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'DEACTIVATED', reason: 'Gym closing', at }), 200);
    assert.equal(r.status, 'ACTIVE');
    assert.equal(r.pendingStatus, 'DEACTIVATED');
    const [warn] = mailFor(gym, 'gym-stop-warning');
    assert.match(warn.subject, /will be closed on GymPin on \d{1,2} \w+ \d{4}/);
    // Staff keep working until then, with a banner.
    const settings = expectStatus(await gym.owner.get('/tenant'), 200);
    assert.equal(settings.plannedStop.status, 'DEACTIVATED');
    assert.equal(new Date(settings.plannedStop.at).toISOString(), at);
    // Not due yet: nothing happens.
    await lifecycle.runDue(days(1));
    expectStatus(await gym.owner.get('/members'), 200);
    await lifecycle.runDue(days(4));
    expectError(await gym.owner.get('/members'), 403, 'GYM_UNAVAILABLE');
    assert.equal(mailFor(gym, 'gym-stopped').length, 1);

    // Cancelling a plan before it happens.
    const other = await registerGym(t.api, `Cancel Gym ${unique()}`);
    expectStatus(await admin.patch(`/admin/tenants/${other.tenantId}`, { status: 'SUSPENDED', reason: 'Late paperwork', at: days(2).toISOString() }), 200);
    const listed = expectStatus(await admin.get('/admin/tenants?status=planned'), 200);
    assert.ok(listed.some((x: { id: string }) => x.id === other.tenantId));
    expectStatus(await admin.del(`/admin/tenants/${other.tenantId}/planned-status`), 200);
    await lifecycle.runDue(days(3));
    expectStatus(await other.owner.get('/members'), 200);
    assert.equal(expectStatus(await other.owner.get('/tenant'), 200).plannedStop, null);
    expectError(await admin.patch(`/admin/tenants/${other.tenantId}`, { status: 'SUSPENDED', reason: 'Too far', at: days(120).toISOString() }), 400, 'VALIDATION_FAILED');
  });

  it('deleting: archived gyms only, the name typed, 30 days later; restoring cancels it', async () => {
    const gym = await registerGym(t.api, `Keep Me Gym ${unique()}`);
    expectError(await admin.post(`/admin/tenants/${gym.tenantId}/deletion`, { confirmName: gym.name, reason: 'Owner asked' }), 409, 'NOT_ARCHIVED');
    expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'DEACTIVATED', reason: 'Owner closed the gym' }), 200);
    expectError(await admin.post(`/admin/tenants/${gym.tenantId}/deletion`, { confirmName: 'Wrong Gym', reason: 'Owner asked' }), 400, 'VALIDATION_FAILED');
    const s = expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/deletion`, { confirmName: gym.name.toUpperCase(), reason: 'Owner asked' }), 200);
    const inDays = (new Date(s.deleteAt).getTime() - Date.now()) / 86_400_000;
    assert.ok(inDays > 29.9 && inDays <= 30, `${inDays}`);
    assert.match(mailFor(gym, 'gym-deletion-scheduled')[0].subject, /will be permanently deleted/);
    // Restoring the gym cancels the deletion; nothing is erased.
    expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'ACTIVE', reason: 'Owner changed their mind' }), 200);
    await lifecycle.runDue(days(31));
    expectStatus(await gym.owner.get('/members'), 200);
    // Cancelling the deletion alone keeps it archived.
    expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'DEACTIVATED', reason: 'Closed again' }), 200);
    expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/deletion`, { confirmName: gym.name, reason: 'Owner asked' }), 200);
    const c = expectStatus(await admin.del(`/admin/tenants/${gym.tenantId}/deletion`), 200);
    assert.equal(c.deleteAt, null);
    assert.equal(c.status, 'DEACTIVATED');
  });

  it('the deletion erases every row and file of the gym, keeps GymPin’s billing and the name, and nothing of other gyms', async () => {
    const gym = await registerGym(t.api, `Erase Me Gym ${unique()}`);
    const neighbour = await registerGym(t.api, `Neighbour Gym ${unique()}`);
    const n = await memberWithMembership(neighbour, { price: 10000 });
    // Data in many corners: members, memberships, payments, check-ins, notes, staff, posts with photos, events.
    const { member } = await memberWithMembership(gym, { price: 30000 });
    await memberWithMembership(gym, { price: 20000, paid: 5000 });
    expectStatus(await gym.owner.post('/attendance/check-in', { memberId: member.id }), 200);
    expectStatus(await gym.owner.post(`/members/${member.id}/notes`, { note: 'Knee injury, go easy' }), 201);
    await addStaff(t, gym, 'RECEPTIONIST');
    const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#123456' } }).jpeg().toBuffer();
    expectStatus(await gym.owner.upload('/tenant/logo', photo), 201);
    const post = expectStatus(await gym.owner.post('/page/posts', { title: 'Hello', content: '<p>Hi</p>', publishAt: new Date().toISOString() }), 201);
    expectStatus(await gym.owner.upload(`/page/posts/${post.id}/cover`, photo), 201);
    expectStatus(await gym.owner.post('/page/events', { title: 'Hike', description: 'Up the hill', startsAt: days(2).toISOString(), endsAt: days(2.1).toISOString(), status: 'PUBLISHED' }), 201);
    expectStatus(await gym.owner.post('/members', { fullName: 'Second Person', phone: phone() }), 201);
    const slug = expectStatus(await gym.owner.get('/page'), 200).slug;
    assert.ok(existsSync(join(process.env.UPLOAD_DIR!, gym.tenantId)));

    expectStatus(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'DEACTIVATED', reason: 'Closed' }), 200);
    expectStatus(await admin.post(`/admin/tenants/${gym.tenantId}/deletion`, { confirmName: gym.name, reason: 'Owner asked to be removed' }), 200);
    await lifecycle.runDue(days(31));

    const tables = await t.prisma.system.$queryRaw<{ t: string }[]>`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId'`;
    const left: Record<string, number> = {};
    for (const { t: table } of tables) {
      const [{ n: count }] = await t.prisma.system.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}" WHERE "tenantId" = $1::uuid`, gym.tenantId);
      if (count > 0n) left[table] = Number(count);
    }
    // Only GymPin's own records about the gym remain (its trial subscription here).
    assert.deepEqual(Object.keys(left).sort(), ['tenant_saas_subscriptions']);
    const row = await t.prisma.system.tenant.findUniqueOrThrow({ where: { id: gym.tenantId } });
    assert.equal(row.name, gym.name);
    assert.ok(row.deletedAt);
    assert.equal(row.email, '');
    assert.equal(row.logoPath, null);
    assert.notEqual(row.slug, slug);
    assert.ok(!existsSync(join(process.env.UPLOAD_DIR!, gym.tenantId)), 'files removed');
    // The owner's account is kept (they may work elsewhere) but the gym is gone for them.
    assert.ok(await t.prisma.system.user.findUnique({ where: { email: gym.ownerEmail } }));
    const deletedLog = await t.prisma.system.auditLog.findFirst({ where: { tenantId: null, action: 'tenant.deleted', entityId: gym.tenantId } });
    assert.ok(deletedLog);
    // Deleted is final.
    expectError(await admin.patch(`/admin/tenants/${gym.tenantId}`, { status: 'ACTIVE', reason: 'Bring it back' }), 409, 'GYM_DELETED');
    assert.ok(expectStatus(await admin.get('/admin/tenants?status=deleted'), 200).some((x: { id: string }) => x.id === gym.tenantId));
    // The neighbour is untouched.
    expectStatus(await neighbour.owner.get(`/members/${n.member.id}`), 200);
    assert.equal((await t.prisma.system.payment.count({ where: { tenantId: neighbour.tenantId } })) > 0, true);
  });
});
