import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectError, expectStatus, listPublicly, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { eventSignup } from '../src/mail/emails';
import { readableAccent } from '../src/mail/brand';

const logoPng = () =>
  sharp({ create: { width: 400, height: 200, channels: 4, background: '#0e7c66' } })
    .png()
    .toBuffer();

describe('page address, QR code and gym branding', () => {
  let t: TestApp;
  let gym: Gym;
  let other: Gym;
  const id = unique();
  const raw = async (path: string, token?: string) => {
    const res = await fetch(`${t.api.base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: res.status, type: res.headers.get('content-type'), buf: Buffer.from(await res.arrayBuffer()) };
  };

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Kacyiru Wellness ${id}`);
    other = await registerGym(t.api, `Other Gym ${id}`);
    for (const g of [gym, other]) await listPublicly(t, g);
  });
  after(() => t.close());

  it('checks addresses: format, reserved words, taken, already yours', async () => {
    const mine = expectStatus(await gym.owner.get('/page'), 200).slug;
    const theirs = expectStatus(await other.owner.get('/page'), 200).slug;
    const check = async (slug: string) => expectStatus(await gym.owner.get(`/page/slug/check?slug=${encodeURIComponent(slug)}`), 200);
    assert.equal((await check('ab')).available, false);
    assert.equal((await check('Has Spaces')).available, false);
    assert.equal((await check('double--hyphen')).available, false);
    assert.equal((await check('admin')).reason, 'This address is reserved');
    assert.equal((await check(theirs)).reason, 'Another gym uses this address');
    assert.equal((await check(mine)).reason, 'This is already your address');
    assert.equal((await check(`kacyiru-${id}`)).available, true);
    expectError(await gym.owner.put('/page/slug', { slug: theirs }), 409, 'SLUG_TAKEN');
  });

  it('a new address; the old one keeps working and nobody else can take it', async () => {
    const old = expectStatus(await gym.owner.get('/page'), 200).slug;
    const next = `kacyiru-${id}`;
    const r = expectStatus(await gym.owner.put('/page/slug', { slug: next }), 200);
    assert.equal(r.slug, next);
    assert.deepEqual(r.oldAddresses, [old]);
    // The old address answers with the gym and its new slug (the page switches URL).
    const viaOld = expectStatus(await t.api.get(`/public/gyms/${old}`), 200);
    assert.equal(viaOld.slug, next);
    expectStatus(await t.api.get(`/public/gyms/${old}/events`), 200);
    expectStatus(await t.api.get(`/public/gyms/${next}`), 200);
    // Another gym cannot take the old address while it points to this gym.
    assert.equal(expectStatus(await other.owner.get(`/page/slug/check?slug=${old}`), 200).available, false);
    // The gym can take its old address back.
    const back = expectStatus(await gym.owner.put('/page/slug', { slug: old }), 200);
    assert.equal(back.slug, old);
    assert.deepEqual(back.oldAddresses, [next]);
  });

  it('QR code for posters', async () => {
    const qr = await raw('/page/qr.png', gym.owner.token);
    assert.equal(qr.status, 200);
    assert.equal(qr.type, 'image/png');
    const meta = await sharp(qr.buf).metadata();
    assert.ok(meta.width! >= 1000);
  });

  it('logo as PNG for emails, also for gyms not listed publicly', async () => {
    expectStatus(await gym.owner.upload('/tenant/logo', await logoPng(), 'logo.png'), 201);
    expectStatus(await gym.owner.patch('/tenant', { isListed: false }), 200);
    const logo = await raw(`/public/brand/${gym.tenantId}/logo.png`);
    assert.equal(logo.status, 200);
    assert.equal(logo.type, 'image/png');
    assert.equal((await raw(`/public/brand/${other.tenantId}/logo.png`)).status, 404, 'no logo uploaded');
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
  });

  it('a replaced logo gets a new public link; the current link is cached for good', async () => {
    await listPublicly(t, gym);
    const { slug } = expectStatus(await gym.owner.get('/tenant'), 200);
    const stem = async () => (await t.prisma.system.tenant.findUniqueOrThrow({ where: { id: gym.tenantId } })).logoPath!.split('/')[1].split('.')[0];
    const links = async () => {
      const detail = expectStatus(await t.api.get(`/public/gyms/${slug}`), 200);
      const card = expectStatus(await t.api.get(`/public/gyms?q=${encodeURIComponent(gym.name)}`), 200).items.find((x: any) => x.slug === slug);
      return [detail.logoUrl, card.logoUrl];
    };
    const cache = async (link: string) => {
      const res = await fetch(new URL(link, t.api.base));
      assert.equal(res.status, 200);
      return res.headers.get('cache-control');
    };

    expectStatus(await gym.owner.upload('/tenant/logo', await logoPng(), 'logo.png'), 201);
    const first = await stem();
    assert.deepEqual(await links(), Array(2).fill(`/api/public/gyms/${slug}/logo?v=${first}`), 'gym page and directory card');

    const blue = await sharp({ create: { width: 300, height: 300, channels: 4, background: '#1d4ed8' } }).png().toBuffer();
    expectStatus(await gym.owner.upload('/tenant/logo', blue, 'logo.png'), 201);
    const second = await stem();
    assert.notEqual(second, first);
    const [now] = await links();
    assert.equal(now, `/api/public/gyms/${slug}/logo?v=${second}`);

    assert.equal(await cache(now), 'public, max-age=31536000, immutable');
    // Old links still work (the current logo), but only for an hour.
    assert.equal(await cache(`/api/public/gyms/${slug}/logo?v=${first}`), 'public, max-age=3600');
    assert.equal(await cache(`/api/public/gyms/${slug}/logo`), 'public, max-age=3600');
  });

  it('gym emails carry the gym’s logo, name and (readable) colour', () => {
    const brand = { name: 'Kacyiru Wellness', logoUrl: 'https://api.example.test/api/public/brand/x/logo.png?v=1', color: '#0e7c66' };
    const mail = eventSignup({
      brand,
      name: 'Aline',
      gymName: brand.name,
      title: 'Hike',
      when: 'Sun 22 Nov',
      where: null,
      waitlisted: false,
      guests: 0,
      cancelUrl: 'https://x.test/c',
    });
    assert.ok(mail.html.includes(brand.logoUrl));
    assert.ok(mail.html.includes('background:#0e7c66'));
    assert.ok(mail.html.includes('Sent by Kacyiru Wellness with GymPin'));
    assert.ok(mail.text.endsWith('— Kacyiru Wellness'));
    assert.equal(readableAccent('#0e7c66'), '#0e7c66');
    assert.equal(readableAccent('#ffe066'), null, 'too light for white text');
    assert.equal(readableAccent('orange'), null);
  });

  it('the printed member list shows the logo', async () => {
    const pdf = await raw('/members/print.pdf?which=all', gym.owner.token);
    assert.equal(pdf.status, 200);
    assert.ok(pdf.buf.toString('latin1').includes('/Subtype /Image'), 'logo image embedded');
    if (process.env.KEEP_TEST_FILES) writeFileSync(join(process.env.KEEP_TEST_FILES, 'member-list-logo.pdf'), pdf.buf);
  });
});
