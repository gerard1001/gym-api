import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectStatus, listPublicly, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { openStatus } from '../src/public/open-status';
import { priceBands } from '../src/public/directory.service';
import type { DayHours } from '../src/attendance/opening-hours';

const TZ = 'Africa/Kigali'; // UTC+2, no daylight saving
/** A Kigali wall-clock moment: 2026-11-23 is a Monday. */
const kigali = (date: string, time: string) => new Date(`${date}T${time}:00+02:00`);
const everyDay = (opensAt: string | null, closesAt: string | null): DayHours[] =>
  [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, opensAt, closesAt, isClosed: false }));

describe('open now (visitors)', () => {
  it('no hours set → unknown; open → closes at; before opening → opens today', () => {
    assert.deepEqual(openStatus(kigali('2026-11-23', '10:00'), TZ, [], []), { openNow: null, closesAt: null, opensAt: null, opensOn: null });
    const week = everyDay('06:00', '22:00');
    assert.deepEqual(openStatus(kigali('2026-11-23', '10:00'), TZ, week, []), { openNow: true, closesAt: '22:00', opensAt: null, opensOn: null });
    assert.deepEqual(openStatus(kigali('2026-11-23', '05:00'), TZ, week, []), { openNow: false, closesAt: null, opensAt: '06:00', opensOn: 'today' });
    assert.deepEqual(openStatus(kigali('2026-11-23', '23:00'), TZ, week, []), { openNow: false, closesAt: null, opensAt: '06:00', opensOn: 'tomorrow' });
  });

  it('days left out are closed; overnight hours; closures; round the clock', () => {
    // Open Monday–Friday only: Saturday night → opens Monday (weekday 1).
    const weekdays = everyDay('06:00', '22:00').filter((d) => d.dayOfWeek >= 1 && d.dayOfWeek <= 5);
    assert.deepEqual(openStatus(kigali('2026-11-28', '20:00'), TZ, weekdays, []), { openNow: false, closesAt: null, opensAt: '06:00', opensOn: 1 });
    // 18:00–02:00: still open at 01:00 the next day.
    assert.equal(openStatus(kigali('2026-11-24', '01:00'), TZ, everyDay('18:00', '02:00'), []).closesAt, '02:00');
    // A closure today until 14:00 → closed now, opens at 14:00.
    const closure = { name: 'Cleaning', startsAt: kigali('2026-11-23', '08:00'), endsAt: kigali('2026-11-23', '14:00') };
    assert.deepEqual(openStatus(kigali('2026-11-23', '10:00'), TZ, everyDay('06:00', '22:00'), [closure]), {
      openNow: false,
      closesAt: null,
      opensAt: '14:00',
      opensOn: 'today',
    });
    // A day set without times is open all day; every day like that → no closing time.
    assert.deepEqual(openStatus(kigali('2026-11-23', '03:00'), TZ, everyDay(null, null), []), { openNow: true, closesAt: null, opensAt: null, opensOn: null });
  });

  it('price bands have round edges and cover every price', () => {
    const bands = priceBands([15000, 20000, 25000, 30000, 60000]);
    assert.equal(
      bands.reduce((n, b) => n + b.count, 0),
      5,
    );
    assert.equal(bands[0].from, 10000);
    assert.equal(bands[bands.length - 1].to, null);
    assert.ok(bands.every((b) => b.from % 1000 === 0));
    assert.deepEqual(priceBands([2000]), [{ from: 2000, to: null, count: 1 }]);
  });
});

describe('public directory: open now, search, areas, classes, activities, prices, branch hours', () => {
  let t: TestApp;
  let a: Gym;
  let b: Gym;
  const city = `Testcity ${unique()}`;
  const here = { lat: -1.9441, lng: 30.0619 };

  /** "YYYY-MM-DD" and "HH:mm" in Kigali, `minutes` from now. */
  const kigaliIn = (minutes: number) => {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(Date.now() + minutes * 60_000));
    const g = (x: string) => p.find((y) => y.type === x)!.value;
    return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}` };
  };

  async function listGym(gym: Gym, place: { sector: string; lat: number; lng: number }, page: object) {
    await listPublicly(t, gym, { city, district: 'Gasabo', sector: place.sector, latitude: place.lat, longitude: place.lng, showPricesPublicly: true });
    expectStatus(await gym.owner.patch('/page', page), 200);
  }
  const plan = (gym: Gym, name: string, price: number, durationValue: number, durationUnit: string) =>
    gym.owner.post('/plans', { name, price, durationValue, durationUnit }).then((r) => expectStatus(r, 201));

  before(async () => {
    t = await startApp();
    a = await registerGym(t.api, `Alpha Fitness ${unique()}`);
    b = await registerGym(t.api, `Bravo Gym ${unique()}`);
    await listGym(a, { sector: 'Kimihurura', lat: here.lat + 0.005, lng: here.lng }, { activities: ['Yoga', 'CrossFit'], amenities: ['showers', 'parking'] });
    await listGym(b, { sector: 'Remera', lat: here.lat + 0.03, lng: here.lng + 0.02 }, { activities: ['yoga', 'Boxing'], amenities: ['showers'] });
    await plan(a, 'Day pass', 2000, 1, 'DAY');
    await plan(a, 'Monthly', 25000, 1, 'MONTH');
    await plan(a, 'Quarter', 65000, 3, 'MONTH');
    await plan(b, 'Monthly', 30000, 1, 'MONTH');
    await plan(b, 'Year', 300000, 1, 'YEAR');
    // Alpha: open round the clock except Sunday; Bravo: no hours set.
    const branch = expectStatus(await a.owner.get('/branches'), 200)[0];
    expectStatus(
      await a.owner.put(`/branches/${branch.id}/hours`, {
        days: [1, 2, 3, 4, 5, 6]
          .map((d) => ({ dayOfWeek: d, isClosed: false, opensAt: '05:00', closesAt: '23:00' }))
          .concat([{ dayOfWeek: 0, isClosed: true } as never]),
      }),
      200,
    );
  });
  after(() => t.close());

  it('the list has open now and the cheapest day pass / monthly price', async () => {
    const r = expectStatus(await t.api.get(`/public/gyms?city=${encodeURIComponent(city)}&near=${here.lat},${here.lng}&radiusKm=10`), 200);
    assert.deepEqual(
      r.items.map((x: { name: string }) => x.name),
      [a.name, b.name],
    );
    const [alpha, bravo] = r.items;
    assert.equal(alpha.cheapestDayPass, 2000);
    assert.equal(alpha.cheapestMonthly, 25000);
    assert.equal(bravo.cheapestDayPass, null);
    assert.equal(typeof alpha.openNow, 'boolean');
    assert.ok(alpha.openNow ? alpha.closesAt === '23:00' : alpha.opensAt === '05:00');
    assert.equal(bravo.openNow, null);
  });

  it('"any distance": gyms without a location come after the located ones, only when asked', async () => {
    const c = await registerGym(t.api, `Charlie Gym ${unique()}`);
    await listPublicly(t, c, { city });
    try {
      const names = async (extra: string) =>
        (
          expectStatus(await t.api.get(`/public/gyms?city=${encodeURIComponent(city)}&near=${here.lat},${here.lng}&radiusKm=500${extra}`), 200).items as {
            name: string;
            distanceKm: number | null;
          }[]
        ).map((x) => [x.name, x.distanceKm == null]);
      assert.deepEqual(await names(''), [
        [a.name, false],
        [b.name, false],
      ]);
      assert.deepEqual(await names('&includeUnlocated=true'), [
        [a.name, false],
        [b.name, false],
        [c.name, true],
      ]);
      const page2 = expectStatus(
        await t.api.get(`/public/gyms?city=${encodeURIComponent(city)}&near=${here.lat},${here.lng}&includeUnlocated=true&pageSize=2&page=2`),
        200,
      );
      assert.equal(page2.total, 3);
      assert.deepEqual(
        page2.items.map((x: { name: string }) => x.name),
        [c.name],
      );
    } finally {
      expectStatus(await c.owner.patch('/tenant', { isListed: false }), 200);
    }
  });

  it('search matches activities (any case) and amenity names', async () => {
    const names = async (q: string) =>
      (expectStatus(await t.api.get(`/public/gyms?city=${encodeURIComponent(city)}&q=${encodeURIComponent(q)}`), 200).items as { name: string }[])
        .map((x) => x.name)
        .sort();
    assert.deepEqual(await names('YOGA'), [a.name, b.name].sort());
    assert.deepEqual(await names('boxing'), [b.name]);
    assert.deepEqual(await names('parking'), [a.name]);
    assert.deepEqual(await names('Kimihurura'), [a.name]);
    assert.deepEqual(await names('50%_'), []);
  });

  it('areas: one per sector with its gyms, nearest first', async () => {
    const areas = expectStatus(await t.api.get(`/public/areas?city=${encodeURIComponent(city)}&near=${here.lat},${here.lng}`), 200);
    assert.deepEqual(
      areas.map((x: { name: string; gymCount: number }) => [x.name, x.gymCount]),
      [
        ['Kimihurura', 1],
        ['Remera', 1],
      ],
    );
    assert.ok(areas[0].distanceKm < areas[1].distanceKm);
    assert.equal(areas[0].lat, Math.round((here.lat + 0.005) * 1e6) / 1e6);
  });

  it('classes starting soon, with places left and distance', async () => {
    const c = expectStatus(await a.owner.post('/classes', { name: `Sunrise Yoga ${unique()}`, defaultCapacity: 8 }), 201);
    const soon = kigaliIn(90);
    const later = kigaliIn(60 * 20);
    expectStatus(await a.owner.post(`/classes/${c.id}/sessions`, { date: soon.date, startTime: soon.time }), 201);
    expectStatus(await a.owner.post(`/classes/${c.id}/sessions`, { date: later.date, startTime: later.time }), 201);
    const r = expectStatus(await t.api.get(`/public/classes/upcoming?city=${encodeURIComponent(city)}&near=${here.lat},${here.lng}&hours=6`), 200);
    const mine = r.filter((x: { name: string }) => x.name === c.name);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].placesLeft, 8);
    assert.equal(mine[0].isFull, false);
    assert.equal(mine[0].gym.slug, expectStatus(await a.owner.get('/page'), 200).slug);
    assert.ok(mine[0].distanceKm < 1);
    // Out of range: none.
    assert.equal(expectStatus(await t.api.get(`/public/classes/upcoming?city=${encodeURIComponent(city)}&near=-2.6,29.7&radiusKm=1`), 200).length, 0);
  });

  it('activities and amenities are counted per gym, tags merged across spellings', async () => {
    const r = expectStatus(await t.api.get(`/public/activities?city=${encodeURIComponent(city)}`), 200);
    assert.deepEqual(r.activities[0], { key: 'Yoga', count: 2 });
    assert.ok(r.activities.some((x: { key: string; count: number }) => x.key === 'Boxing' && x.count === 1));
    assert.deepEqual(r.amenities[0], { key: 'showers', count: 2 });
    // Within 1 km: only Alpha.
    const near = expectStatus(await t.api.get(`/public/activities?city=${encodeURIComponent(city)}&near=${here.lat},${here.lng}&radiusKm=1`), 200);
    assert.deepEqual(
      near.amenities.find((x: { key: string }) => x.key === 'showers'),
      { key: 'showers', count: 1 },
    );
  });

  it('prices: stats, bands per kind and one row per gym; hidden prices stay out', async () => {
    const r = expectStatus(await t.api.get(`/public/prices?city=${encodeURIComponent(city)}`), 200);
    assert.equal(r.currency, 'RWF');
    assert.equal(r.stats.listedGyms, 2);
    assert.equal(r.stats.gymsWithPrices, 2);
    assert.equal(r.stats.typicalMonthly, 27500);
    assert.equal(r.stats.cheapestDayPass, 2000);
    assert.equal(r.stats.openBefore6, 1);
    assert.deepEqual([r.kinds.monthly.min, r.kinds.monthly.max, r.kinds.monthly.gyms], [25000, 30000, 2]);
    assert.equal(r.kinds.threeMonths.typical, 65000);
    assert.equal(
      r.kinds.monthly.bands.reduce((n: number, x: { count: number }) => n + x.count, 0),
      2,
    );
    assert.deepEqual(
      r.rows.map((x: { name: string; monthly: number }) => [x.name, x.monthly]),
      [
        [a.name, 25000],
        [b.name, 30000],
      ],
    );
    assert.equal(r.rows[1].year, 300000);
    expectStatus(await b.owner.patch('/tenant', { showPricesPublicly: false }), 200);
    const hidden = expectStatus(await t.api.get(`/public/prices?city=${encodeURIComponent(city)}&activity=YOGA`), 200);
    assert.deepEqual(
      hidden.rows.map((x: { name: string }) => x.name),
      [a.name],
    );
    assert.equal(hidden.stats.listedGyms, 2);
    expectStatus(await b.owner.patch('/tenant', { showPricesPublicly: true }), 200);
  });

  it('the gym page shows each branch’s week, open now and coming closures', async () => {
    const branch = expectStatus(await a.owner.get('/branches'), 200)[0];
    const day = kigaliIn(60 * 24 * 3).date;
    expectStatus(
      await a.owner.post(`/branches/${branch.id}/closures`, {
        name: 'Public holiday',
        startsAt: `${day}T00:00:00+02:00`,
        endsAt: `${day}T23:59:00+02:00`,
        reason: 'Umuganura',
      }),
      201,
    );
    const slug = expectStatus(await a.owner.get('/page'), 200).slug;
    const page = expectStatus(await t.api.get(`/public/gyms/${slug}`), 200);
    const main = page.branches[0];
    assert.equal(main.hours.length, 7);
    assert.deepEqual(main.hours[0], { dayOfWeek: 0, opensAt: null, closesAt: null, isClosed: true });
    assert.deepEqual(main.hours[1], { dayOfWeek: 1, opensAt: '05:00', closesAt: '23:00', isClosed: false });
    assert.equal(typeof main.openNow, 'boolean');
    assert.equal(main.closures.length, 1);
    assert.equal(main.closures[0].reason, 'Umuganura');
    assert.match(main.closures[0].startsAt, /\+02:00$/);
  });
});
