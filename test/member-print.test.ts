import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addStaff, expectStatus, phone, registerGym, startApp, type Gym, type TestApp } from './harness';
import { addDays, todayInTimezone } from '../src/shared';

const NAMES = [
  'Aline Uwase',
  'Eric Mugisha',
  'Diane Ingabire',
  'Patrick Niyonzima',
  'Grace Mukamana',
  'Olivier Habimana',
  'Sandrine Uwimana',
  'Emmanuel Nkurunziza',
  'Josiane Umutoni',
  'Kevin Hakizimana',
  'Esther Iradukunda',
  'Fabrice Ndayisaba',
  'Ange Mutesi',
  'Thierry Bizimana',
];

describe('printable member list (PDF)', () => {
  let t: TestApp;
  let gym: Gym;
  const today = todayInTimezone('Africa/Kigali');

  async function pdf(token: string, query = '') {
    const res = await fetch(`${t.api.base}/members/print.pdf${query}`, { headers: { Authorization: `Bearer ${token}` } });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, type: res.headers.get('content-type'), count: Number(res.headers.get('x-member-count')), buf };
  }

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, 'Kacyiru Print Test Gym');
    const plan = expectStatus(await gym.owner.post('/plans', { name: 'Monthly', price: 25000, durationValue: 1, durationUnit: 'MONTH' }), 201).id;
    for (const [i, name] of NAMES.entries()) {
      const m = expectStatus(await gym.owner.post('/members', { fullName: name, phone: phone() }), 201);
      // 0–9: covered (some owing); 10–11: expired; 12–13: no membership.
      if (i < 12) {
        const start = i < 10 ? addDays(today, -(i * 3)) : addDays(today, -60);
        const sub = expectStatus(
          await gym.owner.post(`/members/${m.id}/subscriptions`, {
            planId: plan,
            startMode: 'CUSTOM',
            startDate: start,
            payment: { amount: i % 3 === 0 ? 10000 : 25000, method: 'CASH' },
          }),
          201,
        );
        // One frozen today.
        if (i === 4)
          expectStatus(await gym.owner.post(`/subscriptions/${sub.id}/freezes`, { startDate: today, endDate: addDays(today, 6), reason: 'Travel' }), 201);
      }
    }
    // One starting next week.
    const up = expectStatus(await gym.owner.post('/members', { fullName: 'Yvette Kalisa', phone: phone() }), 201);
    expectStatus(
      await gym.owner.post(`/members/${up.id}/subscriptions`, {
        planId: plan,
        startMode: 'CUSTOM',
        startDate: addDays(today, 7),
        payment: { amount: 25000, method: 'CASH' },
      }),
      201,
    );
    // A second branch: the list then shows a Branch column.
    expectStatus(await gym.owner.post('/branches', { name: 'Kimihurura' }), 201);
  });
  after(() => t.close());

  it('covered members by default, as a real PDF', async () => {
    const r = await pdf(gym.owner.token!);
    assert.equal(r.status, 200);
    assert.equal(r.type, 'application/pdf');
    assert.equal(r.buf.subarray(0, 5).toString(), '%PDF-');
    writeFileSync(join(tmpdir(), 'gympin-member-list.pdf'), r.buf);
    assert.equal(r.count, 11);
    // One page of members = one page of PDF (footers must not spill onto extra pages).
    assert.equal((r.buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  });

  it('filters: expired, all; paper tick boxes', async () => {
    const token = gym.owner.token!;
    assert.equal((await pdf(token, '?which=expired')).count, 4);
    assert.equal((await pdf(token, '?which=all')).count, 15);
    const ticks = await pdf(token, '?ticks=7&sort=validUntil');
    assert.equal(ticks.status, 200);
    writeFileSync(join(tmpdir(), 'gympin-member-list-ticks.pdf'), ticks.buf);
  });

  it('A4 portrait or landscape on request; auto picks portrait when it fits', async () => {
    const token = gym.owner.token!;
    const size = (buf: Buffer) => (buf.toString('latin1').match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/) ?? []).slice(1, 3).map(Number);
    // Widest list (phones, branch column, 7 tick boxes) forced into portrait: still one page, portrait.
    const portrait = await pdf(token, '?ticks=7&orientation=portrait');
    assert.equal(portrait.status, 200);
    assert.deepEqual(size(portrait.buf), [595.28, 841.89]);
    writeFileSync(join(tmpdir(), 'gympin-member-list-portrait.pdf'), portrait.buf);
    // The same list on auto goes landscape (it does not fit portrait at full size).
    assert.deepEqual(size((await pdf(token, '?ticks=7')).buf), [841.89, 595.28]);
    // A narrow list (a trainer: no phones) fits portrait on auto; landscape when asked.
    const trainer = await addStaff(t, gym, 'TRAINER');
    const narrow = await pdf(trainer.api.token!, '?branchId=' + (await t.prisma.system.branch.findFirstOrThrow({ where: { tenantId: gym.tenantId } })).id);
    assert.deepEqual(size(narrow.buf), [595.28, 841.89]);
    assert.deepEqual(size((await pdf(trainer.api.token!, '?orientation=landscape')).buf), [841.89, 595.28]);
  });

  it('a long list spans pages with the header and page numbers on each', async () => {
    const big = await registerGym(t.api, 'Long List Gym');
    for (let i = 0; i < 70; i++)
      expectStatus(await big.owner.post('/members', { fullName: `${String.fromCharCode(65 + (i % 26))}ember Number ${i}`, phone: phone() }), 201);
    const r = await pdf(big.owner.token!, '?which=all');
    assert.equal(r.count, 70);
    const pages = (r.buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    assert.ok(pages >= 2 && pages <= 6, `pages: ${pages}`);
    writeFileSync(join(tmpdir(), 'gympin-member-list-long.pdf'), r.buf);
  });

  it('phones only for staff who may export; every print is logged', async () => {
    const trainer = await addStaff(t, gym, 'TRAINER');
    const r = await pdf(trainer.api.token!);
    assert.equal(r.status, 200);
    const logs = await t.prisma.system.auditLog.findMany({ where: { tenantId: gym.tenantId, action: 'member.list_printed' }, orderBy: { createdAt: 'asc' } });
    assert.ok(logs.length >= 4);
    assert.match(logs[0].summary, /with phone numbers/);
    assert.doesNotMatch(logs.at(-1)!.summary, /with phone numbers/);
  });
});
