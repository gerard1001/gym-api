import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { addStaff, expectError, expectStatus, platformAdmin, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';
import { MailService, type MailMessage } from '../src/mail/mail.service';

describe('directory listing: GymPin approves a gym before it is public', () => {
  let t: TestApp;
  let admin: Api;
  let gym: Gym;
  let slug: string;
  const city = `Reviewcity ${unique()}`;
  const mails: MailMessage[] = [];
  const mailFor = (category: string) => mails.filter((m) => m.to.email === gym.ownerEmail && m.category === category);
  const fetchStatus = async (url: string) => (await fetch(t.api.base.replace(/\/api$/, '') + url)).status;
  const listing = async () => expectStatus(await gym.owner.get('/page'), 200).listing;
  /** Is the gym visible on each public read? */
  const publicly = async () => {
    const [detail, list, cities, search] = await Promise.all([
      t.api.get(`/public/gyms/${slug}`),
      t.api.get(`/public/gyms?city=${encodeURIComponent(city)}`),
      t.api.get('/public/cities'),
      // Activities are matched in raw SQL: it must apply the same rule.
      t.api.get(`/public/gyms?q=${encodeURIComponent('reviewyoga')}`),
    ]);
    const shown = {
      detail: detail.status === 200,
      list: expectStatus(list, 200).items.some((g: { slug: string }) => g.slug === slug),
      cities: expectStatus(cities, 200).some((c: { city: string }) => c.city === city),
      search: expectStatus(search, 200).items.some((g: { slug: string }) => g.slug === slug),
    };
    const all = Object.values(shown);
    assert.ok(
      all.every((x) => x === all[0]),
      `public reads disagree: ${JSON.stringify(shown)}`,
    );
    return all[0];
  };
  const pendingIds = async () =>
    (expectStatus(await admin.get('/admin/listings?status=PENDING&pageSize=100'), 200).items as { tenantId: string }[]).map((r) => r.tenantId);

  before(async () => {
    t = await startApp();
    const mail = t.app.get(MailService);
    const send = mail.send.bind(mail);
    mail.send = (m: MailMessage) => {
      mails.push(m);
      return send(m);
    };
    admin = await platformAdmin(t);
    gym = await registerGym(t.api, `Review Gym ${unique()}`);
    slug = expectStatus(await gym.owner.get('/page'), 200).slug;
    expectStatus(await gym.owner.patch('/page', { activities: ['ReviewYoga'] }), 200);
    const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#1d4fb5' } })
      .jpeg()
      .toBuffer();
    expectStatus(await gym.owner.upload('/page/gallery', photo, 'room.jpg'), 201);
  });
  beforeEach(() => {
    mails.length = 0;
  });
  after(() => t.close());

  it('turning listing on asks for a review: not public yet; turning it off while waiting withdraws the request', async () => {
    assert.deepEqual(await listing(), { review: null, reason: null, submittedAt: null, reviewedAt: null, hidden: false, hiddenReason: null, live: false });
    const settings = expectStatus(await gym.owner.patch('/tenant', { isListed: true, city, latitude: -1.95, longitude: 30.06 }), 200);
    assert.equal(settings.listing.review, 'PENDING');
    const l = await listing();
    assert.equal(l.review, 'PENDING');
    assert.ok(l.submittedAt);
    assert.equal(l.live, false);
    assert.equal(await publicly(), false);
    assert.ok((await pendingIds()).includes(gym.tenantId));

    expectStatus(await gym.owner.patch('/tenant', { isListed: false }), 200);
    assert.equal((await listing()).review, null);
    assert.ok(!(await pendingIds()).includes(gym.tenantId));
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
    assert.equal((await listing()).review, 'PENDING');
    const audit = await t.prisma.system.auditLog.findMany({
      where: { tenantId: gym.tenantId, action: { startsWith: 'listing.' } },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      audit.map((a) => a.action),
      ['listing.submitted', 'listing.withdrawn', 'listing.submitted'],
    );
  });

  it('the admin sees the request with what to check, and a preview of the real page with working photos', async () => {
    const row = expectStatus(await admin.get(`/admin/listings/${gym.tenantId}`), 200);
    assert.equal(row.review, 'PENDING');
    assert.equal(row.owner.email, gym.ownerEmail);
    assert.equal(row.owner.emailVerified, false);
    assert.equal(row.hasLocation, true);
    assert.equal(row.hasLogo, false);
    assert.equal(row.photos, 1);
    assert.equal(row.plans, 0);
    assert.equal(row.openReports, 0);
    assert.equal(row.live, false);
    const summary = expectStatus(await admin.get('/admin/listings/summary'), 200);
    assert.ok(summary.pending >= 1);

    const preview = expectStatus(await admin.get(`/admin/listings/${gym.tenantId}/preview`), 200);
    assert.equal(preview.slug, slug);
    assert.deepEqual(preview.activities, ['ReviewYoga']);
    assert.equal(preview.gallery.length, 1);
    assert.match(preview.gallery[0].url, /^\/api\/public\/media\//);
    assert.equal(await fetchStatus(preview.gallery[0].url), 200);
    expectStatus(await gym.owner.get(`/admin/listings/${gym.tenantId}/preview`), 403);
    expectStatus(await gym.owner.post(`/admin/listings/${gym.tenantId}/approve`), 403);
    expectStatus(await gym.owner.get('/admin/listings'), 403);
  });

  it('rejected: the owner sees and gets the reason, then asks again', async () => {
    expectError(await admin.post(`/admin/listings/${gym.tenantId}/hide`, { reason: 'Nope' }), 409, 'NOT_APPROVED');
    const row = expectStatus(await admin.post(`/admin/listings/${gym.tenantId}/reject`, { reason: 'Add real photos of the gym' }), 200);
    assert.equal(row.review, 'REJECTED');
    assert.equal(row.reviewReason, 'Add real photos of the gym');
    assert.ok(row.reviewedBy);
    expectError(await admin.post(`/admin/listings/${gym.tenantId}/reject`, { reason: 'Again' }), 409, 'ALREADY_REJECTED');
    const l = await listing();
    assert.equal(l.review, 'REJECTED');
    assert.equal(l.reason, 'Add real photos of the gym');
    assert.equal(await publicly(), false);
    const [mail] = mailFor('listing-rejected');
    assert.match(mail.subject, /not in the GymPin directory yet/);
    assert.match(mail.text, /Add real photos of the gym/);
    assert.match(mail.text, /\/page/);

    // A receptionist cannot ask; the owner can (listing is still on).
    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    expectError(await desk.api.post('/page/listing/resubmit'), 403, 'FORBIDDEN');
    const page = expectStatus(await gym.owner.post('/page/listing/resubmit'), 200);
    assert.equal(page.listing.review, 'PENDING');
    assert.equal(page.listing.reason, null);
    expectError(await gym.owner.post('/page/listing/resubmit'), 409, 'ALREADY_PENDING');
  });

  it('approved: public everywhere at once; the owner can switch listing off and on without a new review', async () => {
    const row = expectStatus(await admin.post(`/admin/listings/${gym.tenantId}/approve`), 200);
    assert.equal(row.review, 'APPROVED');
    assert.equal(row.live, true);
    expectError(await admin.post(`/admin/listings/${gym.tenantId}/approve`), 409, 'ALREADY_APPROVED');
    expectError(await admin.post(`/admin/listings/${gym.tenantId}/reject`, { reason: 'Changed my mind' }), 409, 'ALREADY_APPROVED');
    assert.equal((await listing()).live, true);
    assert.equal(await publicly(), true);
    const [mail] = mailFor('listing-approved');
    assert.match(mail.subject, /is now in the GymPin directory/);
    assert.match(mail.text, new RegExp(`/gyms/${slug}`));

    // Gym cards: the first gallery photo when there is no cover, then the cover.
    const card = async () =>
      expectStatus(await t.api.get(`/public/gyms?city=${encodeURIComponent(city)}`), 200).items.find((g: { slug: string }) => g.slug === slug);
    const first = (await card()).coverUrl as string;
    assert.match(first, new RegExp(`^/api/public/gyms/${slug}/images/`));
    assert.equal(await fetchStatus(first), 200);
    const cover = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#f08a4b' } })
      .jpeg()
      .toBuffer();
    expectStatus(await gym.owner.upload('/tenant/cover', cover, 'cover.jpg'), 201);
    const withCover = (await card()).coverUrl as string;
    assert.notEqual(withCover, first);
    assert.equal(withCover, expectStatus(await t.api.get(`/public/gyms/${slug}`), 200).coverUrl);

    expectStatus(await gym.owner.patch('/tenant', { isListed: false }), 200);
    assert.equal(await publicly(), false);
    assert.equal((await listing()).review, 'APPROVED');
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
    assert.equal(await publicly(), true);
    expectError(await gym.owner.post('/page/listing/resubmit'), 409, 'ALREADY_APPROVED');
  });

  it('visitors report a gym; hiding it takes it off the directory (the gym keeps working) until GymPin puts it back', async () => {
    expectError(await t.api.post(`/public/gyms/${slug}/report`, { reason: 'OTHER' }), 400, 'VALIDATION_FAILED');
    expectError(await t.api.post(`/public/gyms/no-such-gym-${unique()}/report`, { reason: 'FAKE' }), 404, 'NOT_FOUND');
    expectStatus(await t.api.post(`/public/gyms/${slug}/report`, { reason: 'FAKE', details: 'No gym at this address', contact: '0788000000' }), 200);
    // The same visitor again the same day: accepted, not counted twice.
    expectStatus(await t.api.post(`/public/gyms/${slug}/report`, { reason: 'CLOSED' }), 200);
    const open = expectStatus(await admin.get(`/admin/listing-reports?tenantId=${gym.tenantId}`), 200);
    assert.equal(open.total, 1);
    const [report] = open.items;
    assert.equal(report.reason, 'FAKE');
    assert.equal(report.details, 'No gym at this address');
    assert.equal(report.gym.openReports, 1);
    assert.equal(expectStatus(await admin.get(`/admin/listings/${gym.tenantId}`), 200).openReports, 1);
    assert.ok(expectStatus(await admin.get('/admin/listings/summary'), 200).openReports >= 1);

    const resolved = expectStatus(
      await admin.post(`/admin/listing-reports/${report.id}/resolve`, {
        action: 'HIDE',
        reason: 'Several visitors say it is fake',
        note: 'Called them, no answer',
      }),
      200,
    );
    assert.equal(resolved.resolution, 'HIDE');
    assert.equal(resolved.gym.hidden, true);
    assert.equal(resolved.gym.openReports, 0);
    expectError(await admin.post(`/admin/listing-reports/${report.id}/resolve`, { action: 'DISMISS' }), 409, 'ALREADY_RESOLVED');
    assert.equal(await publicly(), false);
    const l = await listing();
    assert.equal(l.hidden, true);
    assert.equal(l.hiddenReason, 'Several visitors say it is fake');
    assert.match(mailFor('listing-hidden')[0].text, /Several visitors say it is fake/);
    // Staff keep working; switching listing off and on does not bring it back.
    expectStatus(await gym.owner.get('/members'), 200);
    expectStatus(await gym.owner.patch('/tenant', { isListed: false }), 200);
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
    assert.equal(await publicly(), false);
    const hiddenTab = expectStatus(await admin.get('/admin/listings?status=HIDDEN&pageSize=100'), 200);
    assert.ok(hiddenTab.items.some((r: { tenantId: string }) => r.tenantId === gym.tenantId));
    expectError(await admin.post(`/admin/listings/${gym.tenantId}/hide`, { reason: 'Again' }), 409, 'ALREADY_HIDDEN');

    expectStatus(await admin.post(`/admin/listings/${gym.tenantId}/unhide`), 200);
    assert.equal(await publicly(), true);
    assert.equal(mailFor('listing-restored').length, 1);
    expectError(await admin.post(`/admin/listings/${gym.tenantId}/unhide`), 409, 'NOT_HIDDEN');

    // A new report after the earlier one was handled counts again; dismissing it changes nothing.
    expectStatus(await t.api.post(`/public/gyms/${slug}/report`, { reason: 'WRONG_INFO', details: 'Prices are old' }), 200);
    const [second] = expectStatus(await admin.get(`/admin/listing-reports?tenantId=${gym.tenantId}`), 200).items;
    const dismissed = expectStatus(await admin.post(`/admin/listing-reports/${second.id}/resolve`, { action: 'DISMISS' }), 200);
    assert.equal(dismissed.resolution, 'DISMISS');
    assert.equal(dismissed.gym.live, true);
    assert.equal(expectStatus(await admin.get(`/admin/listing-reports?status=RESOLVED&tenantId=${gym.tenantId}`), 200).total, 2);
  });

  it('every decision is in the gym’s audit log, by the admin', async () => {
    const rows = await t.prisma.system.auditLog.findMany({
      where: { tenantId: gym.tenantId, action: { startsWith: 'listing' } },
      orderBy: { createdAt: 'asc' },
    });
    const actions = rows.map((a) => a.action);
    for (const a of ['listing.rejected', 'listing.approved', 'listing.hidden', 'listing.unhidden', 'listing_report.dismissed'])
      assert.ok(actions.includes(a), `missing ${a}`);
    assert.ok(rows.filter((r) => r.action !== 'listing.submitted' && r.action !== 'listing.withdrawn').every((r) => r.actorUserId));
  });
});
