import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Api, expectError, expectStatus, memberWithMembership, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { sha256 } from '../src/common/crypto';
import { DEFAULT_TEMPLATES, LANGUAGES, TEMPLATE_KEYS, TEMPLATE_TRANSLATIONS, templatePlaceholders } from '../src/shared';

describe('languages (en, rw, fr, sw)', () => {
  let t: TestApp;
  let gym: Gym;

  const preview = (memberId: string, templateKey: string, extra: object = {}) =>
    gym.owner.post('/message-templates/preview', { templateKey, memberId, ...extra }).then((r) => expectStatus(r, 200).text as string);

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Lang Gym ${unique()}`);
  });
  after(() => t.close());

  it('every built-in message exists in every language with the same placeholders', () => {
    for (const key of TEMPLATE_KEYS) {
      if (key === 'CUSTOM') continue;
      const english = templatePlaceholders(DEFAULT_TEMPLATES[key].body).sort();
      for (const l of LANGUAGES) {
        if (l === 'en') continue;
        assert.deepEqual(templatePlaceholders(TEMPLATE_TRANSLATIONS[l][key]).sort(), english, `${key} in ${l}`);
      }
    }
  });

  it('a member gets messages in their language, with dates in it; else the gym’s default', async () => {
    const { member } = await memberWithMembership(gym, { price: 20000 });
    expectStatus(await gym.owner.patch(`/members/${member.id}`, { language: 'rw' }), 200);
    assert.equal(expectStatus(await gym.owner.get(`/members/${member.id}`), 200).language, 'rw');
    const rw = await preview(member.id, 'EXPIRING_SOON');
    assert.match(rw, /^Muraho /);
    assert.match(rw, /ku wa \d{1,2} [A-Z][a-z]+ \d{4}/); // "ku wa 15 Ukuboza 2026"
    // No language of their own: the gym's default.
    expectStatus(await gym.owner.patch(`/members/${member.id}`, { language: null }), 200);
    assert.match(await preview(member.id, 'EXPIRING_SOON'), /^Hi /);
    expectStatus(await gym.owner.patch('/tenant', { defaultLanguage: 'fr' }), 200);
    assert.match(await preview(member.id, 'EXPIRING_SOON'), /^Bonjour .* le \d{1,2} [a-zé]+\.? \d{4}/);
    // An explicit language for the preview (staff checking the Swahili text).
    assert.match(await preview(member.id, 'WELCOME', { language: 'sw' }), /^Karibu /);
    expectStatus(await gym.owner.patch('/tenant', { defaultLanguage: 'en' }), 200);
  });

  it('gyms edit each language separately; on/off covers every language; reset per language', async () => {
    const list = expectStatus(await gym.owner.get('/message-templates?language=fr'), 200);
    assert.equal(list.language, 'fr');
    const exp = list.builtins.find((b: { key: string }) => b.key === 'EXPIRED');
    assert.match(exp.body, /^Bonjour/);
    assert.equal(exp.defaultBody, exp.body);
    assert.equal(exp.language, 'fr');

    const { member } = await memberWithMembership(gym, { price: 20000 });
    expectStatus(await gym.owner.patch(`/members/${member.id}`, { language: 'rw' }), 200);
    expectStatus(await gym.owner.put('/message-templates/WELCOME', { language: 'rw', body: 'Ikaze {{firstName}} muri {{gymName}}!' }), 200);
    assert.match(await preview(member.id, 'WELCOME'), /^Ikaze /);
    expectStatus(await gym.owner.patch(`/members/${member.id}`, { language: 'en' }), 200);
    assert.match(await preview(member.id, 'WELCOME'), /^Welcome to /); // English untouched

    expectStatus(await gym.owner.put('/message-templates/WELCOME', { language: 'fr', isActive: false }), 200);
    const en = expectStatus(await gym.owner.get('/message-templates?language=en'), 200);
    assert.equal(en.builtins.find((b: { key: string }) => b.key === 'WELCOME').isActive, false);
    expectError(await gym.owner.post(`/members/${member.id}/messages`, { channel: 'SMS', templateKey: 'WELCOME' }), 409, 'TEMPLATE_OFF');

    const rwList = expectStatus(await gym.owner.del('/message-templates/WELCOME?language=rw'), 200);
    assert.equal(rwList.builtins.find((b: { key: string }) => b.key === 'WELCOME').isCustomized, false);
    expectStatus(await gym.owner.del('/message-templates/WELCOME'), 200); // every language: back on
    assert.equal(expectStatus(await gym.owner.get('/message-templates'), 200).builtins.find((b: { key: string }) => b.key === 'WELCOME').isActive, true);
  });

  it('own templates can have one text per language; sending picks the member’s', async () => {
    const name = `Promo ${unique()}`;
    expectStatus(await gym.owner.post('/message-templates', { name, body: 'Hi {{firstName}}, 20% off this week!' }), 201);
    expectStatus(await gym.owner.post('/message-templates', { name, body: 'Muraho {{firstName}}, igabanuka rya 20% iki cyumweru!', language: 'rw' }), 201);
    expectError(await gym.owner.post('/message-templates', { name, body: 'Again', language: 'rw' }), 409, 'DUPLICATE_TEMPLATE');
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Eric Mugisha', phone: phone(), language: 'rw' }), 201);
    const sent = expectStatus(await gym.owner.post(`/members/${m.id}/messages`, { channel: 'SMS', templateKey: 'CUSTOM', templateName: name }), 201);
    assert.match(sent.body, /^Muraho Eric/);
    // No French text: the gym's default language (English).
    expectStatus(await gym.owner.patch(`/members/${m.id}`, { language: 'fr' }), 200);
    const fr = expectStatus(await gym.owner.post(`/members/${m.id}/messages`, { channel: 'SMS', templateKey: 'CUSTOM', templateName: name }), 201);
    assert.match(fr.body, /^Hi Eric/);
  });

  it('members choose their language in the app; staff choose theirs', async () => {
    const tel = `+250${phone().slice(1)}`;
    const a = expectStatus(await gym.owner.post('/members', { fullName: 'Grace A', phone: tel }), 201);
    const other = await registerGym(t.api);
    const b = expectStatus(await other.owner.post('/members', { fullName: 'Grace B', phone: tel, language: 'rw' }), 201);
    expectStatus(await t.api.post('/member-auth/code', { phone: tel }), 200);
    const row = await t.prisma.system.memberLoginCode.findFirstOrThrow({ where: { phone: tel }, orderBy: { createdAt: 'desc' } });
    await t.prisma.system.memberLoginCode.update({ where: { id: row.id }, data: { codeHash: sha256(`${tel}:123456`) } });
    const v = expectStatus(await t.api.post('/member-auth/verify', { phone: tel, code: '123456', language: 'sw' }), 200);
    const app = new Api(t.api.base, v.token);
    // Only the gym without a language took the app's; the one set by staff stays.
    const langs = async () =>
      (await t.prisma.system.member.findMany({ where: { id: { in: [a.id, b.id] } }, orderBy: { fullName: 'asc' } })).map((x) => x.language);
    assert.deepEqual(await langs(), ['sw', 'rw']);
    const me = expectStatus(await app.patch('/member-auth/me', { language: 'fr' }), 200);
    assert.equal(me.language, 'fr');
    assert.deepEqual(await langs(), ['fr', 'fr']);
    expectError(await app.patch('/member-auth/me', { language: 'de' }), 400, 'VALIDATION_FAILED');

    const prof = expectStatus(await gym.owner.patch('/auth/me', { language: 'rw' }), 200);
    assert.equal(prof.user.language, 'rw');
    assert.equal(expectStatus(await gym.owner.get('/tenant'), 200).defaultLanguage, 'en');
  });
});
