import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addStaff, expectError, expectStatus, registerGym, startApp, type Gym, type TestApp } from './harness';

describe('search', () => {
  let t: TestApp;
  let gym: Gym;
  let other: Gym;
  const ids: Record<string, string> = {};
  const people: [string, string, string?][] = [
    ['Eric Mugisha', '0788123456', 'eric.m@example.test'],
    ['Aline Uwase', '0788222333'],
    ['Hervé Niyonzima', '0730555111'],
    ['Erica Mugenzi', '0788999000'],
    ['Diane Mugisha', '0788444555'],
  ];
  const names = async (q: string, api = gym.owner) =>
    expectStatus(await api.get(`/members/search?q=${encodeURIComponent(q)}`), 200).map((m: { fullName: string }) => m.fullName);

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api);
    other = await registerGym(t.api);
    for (const [fullName, phone, email] of people) ids[fullName] = expectStatus(await gym.owner.post('/members', { fullName, phone, email }), 201).id;
    // Same name in another gym: must never show up.
    expectStatus(await other.owner.post('/members', { fullName: 'Eric Mugisha', phone: '0788123456' }), 201);
  });
  after(() => t.close());

  it('typos, word order and accents', async () => {
    assert.ok((await names('Mugisa')).includes('Eric Mugisha'));
    assert.ok((await names('Mugsha')).includes('Eric Mugisha'));
    assert.equal((await names('Uwase Aline'))[0], 'Aline Uwase');
    assert.equal((await names('herve'))[0], 'Hervé Niyonzima');
  });

  it('the best match comes first', async () => {
    const r = await names('Eric Mugisha');
    assert.equal(r[0], 'Eric Mugisha');
    assert.ok(r.indexOf('Erica Mugenzi') === -1 || r.indexOf('Erica Mugenzi') > 0);
  });

  it('phone in any format, member number, email', async () => {
    for (const q of ['0788123456', '+250788123456', '0788 123 456', '123456', '250788123456']) assert.equal((await names(q))[0], 'Eric Mugisha', q);
    const number = expectStatus(await gym.owner.get(`/members/${ids['Aline Uwase']}`), 200).memberNumber as string;
    assert.equal((await names(number))[0], 'Aline Uwase');
    assert.equal((await names(String(Number(number.replace(/\D/g, ''))))).at(0), 'Aline Uwase', 'number without the M000 prefix');
    assert.equal((await names('eric.m@'))[0], 'Eric Mugisha');
  });

  it('% and _ are not wildcards; nonsense finds nothing', async () => {
    assert.deepEqual(await names('%%'), []);
    assert.deepEqual(await names('__'), []);
    assert.deepEqual(await names('zzxxqq'), []);
  });

  it('stays inside the gym', async () => {
    assert.equal((await names('Eric Mugisha')).filter((n: string) => n === 'Eric Mugisha').length, 1);
    assert.deepEqual(await names('Aline', other.owner), []);
  });

  it('the members list ranks by relevance and keeps its filters', async () => {
    const list = expectStatus(await gym.owner.get('/members?q=Mugisha'), 200);
    assert.ok(list.total >= 2);
    assert.ok(list.items[0].fullName.endsWith('Mugisha'));
    expectStatus(await gym.owner.post(`/members/${ids['Diane Mugisha']}/archive`, {}), 200);
    const active = expectStatus(await gym.owner.get('/members?q=Mugisha'), 200);
    assert.ok(!active.items.some((m: { fullName: string }) => m.fullName === 'Diane Mugisha'));
    const archived = expectStatus(await gym.owner.get('/members?q=Mugisha&filter=archived'), 200);
    assert.deepEqual(
      archived.items.map((m: { fullName: string }) => m.fullName),
      ['Diane Mugisha'],
    );
  });

  it('global search: members, payments by receipt or transaction ID; sections follow permissions', async () => {
    const plan = expectStatus(await gym.owner.post('/plans', { name: 'Monthly', price: 20000, durationValue: 1, durationUnit: 'MONTH' }), 201).id;
    expectStatus(await gym.owner.post(`/members/${ids['Aline Uwase']}/subscriptions`, { planId: plan }), 201);
    const pay = expectStatus(
      await gym.owner.post('/payments', { memberId: ids['Aline Uwase'], amount: 20000, method: 'MTN_MOMO', reference: '31877766655' }),
      201,
    );
    const byRef = expectStatus(await gym.owner.get('/search?q=31877766'), 200);
    assert.equal(byRef.payments[0].id, pay.id);
    assert.equal(byRef.payments[0].payer.name, 'Aline Uwase');
    const byReceipt = expectStatus(await gym.owner.get(`/search?q=${pay.receiptNumber}`), 200);
    assert.equal(byReceipt.payments[0].receiptNumber, pay.receiptNumber);
    assert.equal(expectStatus(await gym.owner.get('/search?q=Mugisa'), 200).members[0].fullName, 'Eric Mugisha');
    const trainer = await addStaff(t, gym, 'TRAINER');
    const limited = expectStatus(await trainer.api.get('/search?q=31877766'), 200);
    assert.equal(limited.payments, null);
    assert.equal(limited.invoices, null);
    assert.ok(Array.isArray(limited.members));
    expectError(await gym.owner.get('/search?q=a'), 400, 'VALIDATION_FAILED');
  });
});
