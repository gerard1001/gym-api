import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { addStaff, expectError, expectStatus, phone, platformAdmin, registerGym, startApp, unique, type Api, type Gym, type TestApp } from './harness';

/** A big JPEG carrying GPS coordinates, like a phone photo. */
async function phonePhoto() {
  return sharp({ create: { width: 3200, height: 2400, channels: 3, background: '#1d4fb5' } })
    .jpeg()
    .withExif({
      IFD0: { Make: 'Phone', Model: 'X' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '1/1 56/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '30/1 3/1 0/1' },
    })
    .toBuffer();
}

describe('gym page: photos, posts, trainers, moderation', () => {
  let t: TestApp;
  let gym: Gym;
  let slug: string;
  let admin: Api;
  const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
  const publicGym = async () => expectStatus(await t.api.get(`/public/gyms/${slug}`), 200);
  const fetchStatus = async (url: string) => (await fetch(t.api.base.replace(/\/api$/, '') + url)).status;

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Page Gym ${unique()}`);
    expectStatus(await gym.owner.patch('/tenant', { isListed: true, tagline: 'Train by the lake' }), 200);
    slug = expectStatus(await gym.owner.get('/page'), 200).slug;
    admin = await platformAdmin(t);
  });
  after(() => t.close());

  it('uploads are shrunk, saved as WebP, and lose their GPS / camera data', async () => {
    const r = expectStatus(await gym.owner.upload('/page/gallery', await phonePhoto(), 'IMG_0001.jpg', { caption: 'Weights room' }), 201);
    assert.equal(r.gallery.length, 1);
    assert.equal(r.gallery[0].caption, 'Weights room');
    const row = await t.prisma.system.gymImage.findFirstOrThrow({ where: { tenantId: gym.tenantId } });
    const stored = await readFile(join(process.env.UPLOAD_DIR!, row.path));
    const meta = await sharp(stored).metadata();
    assert.equal(meta.format, 'webp');
    assert.ok(Math.max(meta.width!, meta.height!) <= 1600);
    assert.equal(meta.exif, undefined, 'no EXIF (GPS) left');
    expectError(await gym.owner.upload('/page/gallery', Buffer.from('not an image at all'), 'x.jpg'), 400, 'BAD_FILE_TYPE');
  });

  it('amenities, activities, links and colour; invalid values refused', async () => {
    const r = expectStatus(
      await gym.owner.patch('/page', {
        amenities: ['sauna', 'showers', 'sauna'],
        activities: ['Boxing', 'boxing', 'Zumba'],
        socialLinks: { instagram: 'https://instagram.com/pagegym', whatsapp: '0788123456' },
        brandColor: '#FD6B22',
      }),
      200,
    );
    assert.deepEqual(r.amenities, ['sauna', 'showers']);
    assert.deepEqual(
      r.activities.map((a: string) => a.toLowerCase()),
      ['boxing', 'zumba'],
    );
    assert.equal(r.socialLinks.whatsapp, '+250788123456');
    assert.equal(r.brandColor, '#fd6b22');
    expectError(await gym.owner.patch('/page', { amenities: ['helipad'] }), 400, 'VALIDATION_FAILED');
    expectError(await gym.owner.patch('/page', { brandColor: 'orange' }), 400, 'VALIDATION_FAILED');
    expectError(await gym.owner.patch('/page', { socialLinks: { website: 'javascript:alert(1)' } }), 400, 'VALIDATION_FAILED');
    const p = await publicGym();
    assert.deepEqual(p.amenities, ['sauna', 'showers']);
    assert.equal(p.gallery.length, 1);
  });

  it('only published posts reach the public page; members-only stay on the member page', async () => {
    const draft = expectStatus(await gym.owner.post('/page/posts', { title: 'Draft idea', body: 'Not yet' }), 201);
    assert.equal(draft.status, 'DRAFT');
    expectStatus(await gym.owner.post('/page/posts', { title: 'Later', body: 'Scheduled', publishAt: minutes(60) }), 201);
    const old = expectStatus(await gym.owner.post('/page/posts', { title: 'Expired', body: 'Gone', publishAt: minutes(-120), expiresAt: minutes(-60) }), 201);
    assert.equal(old.status, 'EXPIRED');
    expectStatus(await gym.owner.post('/page/posts', { title: 'Members news', body: 'Only for members', visibility: 'MEMBERS', publishAt: minutes(-1) }), 201);
    const live = expectStatus(
      await gym.owner.post('/page/posts', { title: 'Closed on Umuganda', body: 'Saturday morning\nWe open at 11:00', publishAt: minutes(-5) }),
      201,
    );
    const pinned = expectStatus(
      await gym.owner.post('/page/posts', { title: 'New Zumba class', body: 'Tuesdays 18:00', pinned: true, publishAt: minutes(-30) }),
      201,
    );
    const p = await publicGym();
    assert.deepEqual(
      p.posts.map((x: { title: string }) => x.title),
      ['New Zumba class', 'Closed on Umuganda'],
    );
    assert.equal(p.postsTotal, 2);
    assert.equal((await t.api.get(`/public/gyms/${slug}/posts/${draft.id}`)).status, 404);
    expectStatus(await t.api.get(`/public/gyms/${slug}/posts/${live.id}`), 200);
    // The member page sees members-only too.
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Post Reader', phone: phone() }), 201);
    const link = expectStatus(await gym.owner.post(`/members/${m.id}/page-link`, {}), 201)
      .url.split('/')
      .pop();
    const mine = expectStatus(await t.api.with({ 'X-Member-Link': link }).get('/portal/posts'), 200);
    assert.ok(mine.some((x: { title: string }) => x.title === 'Members news'));
    assert.ok(!mine.some((x: { title: string }) => x.title === 'Draft idea'));
    void pinned;
  });

  it('only images the gym published are served publicly', async () => {
    const gallery = (await publicGym()).gallery[0].url as string;
    assert.equal(await fetchStatus(gallery), 200);
    // A photo on a draft post is not public…
    const draft = expectStatus(await gym.owner.post('/page/posts', { title: 'Secret draft', body: 'x' }), 201);
    const withImg = expectStatus(await gym.owner.upload(`/page/posts/${draft.id}/images`, await phonePhoto()), 201);
    const name = withImg.images[0].name as string;
    assert.equal(await fetchStatus(`/api/public/gyms/${slug}/images/${name}`), 404);
    // …until the post is published.
    expectStatus(await gym.owner.patch(`/page/posts/${draft.id}`, { publishAt: minutes(-1) }), 200);
    assert.equal(await fetchStatus(`/api/public/gyms/${slug}/images/${name}`), 200);
    // A member's photo (same gym) is never served on the public route.
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Private Face', phone: phone() }), 201);
    expectStatus(await gym.owner.upload(`/members/${m.id}/photo`, await phonePhoto()), 201);
    const photo = (await t.prisma.system.member.findUniqueOrThrow({ where: { id: m.id } })).photoPath!;
    assert.equal(await fetchStatus(`/api/public/gyms/${slug}/images/${photo.split('/')[1]}`), 404);
  });

  it('members-only photos use signed links that cannot be tampered with', async () => {
    const post = expectStatus(await gym.owner.post('/page/posts', { title: 'Members photo', body: 'x', visibility: 'MEMBERS', publishAt: minutes(-1) }), 201);
    expectStatus(await gym.owner.upload(`/page/posts/${post.id}/images`, await phonePhoto()), 201);
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Signed Viewer', phone: phone() }), 201);
    const link = expectStatus(await gym.owner.post(`/members/${m.id}/page-link`, {}), 201)
      .url.split('/')
      .pop();
    const url = expectStatus(await t.api.with({ 'X-Member-Link': link }).get(`/portal/posts/${post.id}`), 200).images[0].url as string;
    assert.match(url, /^\/api\/public\/media\/.+\?exp=\d+&sig=/);
    assert.equal(await fetchStatus(url), 200);
    // Change the signature's first character to a different one (a fixed 'A' is a no-op when it already starts with 'A').
    assert.equal(await fetchStatus(url.replace(/sig=(.)/, (_, c: string) => `sig=${c === 'A' ? 'B' : 'A'}`)), 404);
    assert.equal(await fetchStatus(url.replace(/exp=\d+/, 'exp=9999999999')), 404);
  });

  it('trainers appear only when they opt in', async () => {
    const trainer = await addStaff(t, gym, 'TRAINER');
    const staff = expectStatus(await gym.owner.get('/page'), 200).trainers.find((x: { role: string }) => x.role === 'TRAINER');
    assert.equal((await publicGym()).trainers.length, 0);
    expectStatus(
      await gym.owner.patch(`/page/trainers/${staff.staffId}`, { showOnPage: true, publicBio: 'Boxing coach, 10 years', specialties: ['Boxing', 'HIIT'] }),
      200,
    );
    expectStatus(await gym.owner.upload(`/page/trainers/${staff.staffId}/photo`, await phonePhoto()), 201);
    const p = await publicGym();
    assert.equal(p.trainers.length, 1);
    assert.equal(p.trainers[0].bio, 'Boxing coach, 10 years');
    assert.equal(await fetchStatus(p.trainers[0].photoUrl), 200);
    void trainer;
  });

  it('a reported post can be taken down by GymPin; the gym sees why', async () => {
    const post = expectStatus(await gym.owner.post('/page/posts', { title: 'Questionable', body: 'Spam spam', publishAt: minutes(-1) }), 201);
    expectStatus(await t.api.post(`/public/gyms/${slug}/posts/${post.id}/report`, { reason: 'This is spam' }), 200);
    const reports = expectStatus(await admin.get('/admin/post-reports'), 200);
    const mine = reports.find((r: { post: { id: string } }) => r.post.id === post.id);
    assert.equal(mine.reason, 'This is spam');
    expectStatus(await admin.post(`/admin/posts/${post.id}/hide`, { reason: 'Spam' }), 200);
    assert.ok(!(await publicGym()).posts.some((x: { id: string }) => x.id === post.id));
    const own = expectStatus(await gym.owner.get(`/page/posts/${post.id}`), 200);
    assert.equal(own.status, 'HIDDEN');
    assert.equal(own.hiddenReason, 'Spam');
    assert.ok(!expectStatus(await admin.get('/admin/post-reports'), 200).some((r: { post: { id: string } }) => r.post.id === post.id), 'report resolved');
    assert.equal((await gym.owner.get('/admin/post-reports')).status, 403);
  });

  it('the page needs the page.manage permission; other gyms cannot touch it', async () => {
    const desk = await addStaff(t, gym, 'RECEPTIONIST');
    assert.equal((await desk.api.patch('/page', { amenities: ['pool'] })).status, 403);
    const other = await registerGym(t.api);
    const post = expectStatus(await gym.owner.post('/page/posts', { title: 'Mine', body: 'x' }), 201);
    assert.equal((await other.owner.patch(`/page/posts/${post.id}`, { title: 'Hacked' })).status, 404);
    assert.equal((await other.owner.del(`/page/posts/${post.id}`)).status, 404);
  });

  it('this week’s classes show on the public page', async () => {
    const c = expectStatus(await gym.owner.post('/classes', { name: 'Morning HIIT', defaultCapacity: 12 }), 201);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expectStatus(await gym.owner.post(`/classes/${c.id}/sessions`, { date: tomorrow, startTime: '06:30' }), 201);
    const p = await publicGym();
    const s = p.timetable.find((x: { className: string }) => x.className === 'Morning HIIT');
    assert.equal(s.spotsLeft, 12);
  });
});
