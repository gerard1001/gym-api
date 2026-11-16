import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { MailService, type MailMessage } from '../src/mail/mail.service';
import { LogPushProvider } from '../src/push/push.provider';
import { PushService } from '../src/push/push.service';
import * as emails from '../src/mail/emails';
import { LANGUAGES } from '../src/shared';

describe('languages part 2: emails, staff notifications, the member list PDF', () => {
  let t: TestApp;
  let gym: Gym;
  const mails: MailMessage[] = [];
  /** The emails sent to an address (sending is fire-and-forget in places: wait a little). */
  async function mailTo(email: string, category: string) {
    for (let i = 0; i < 50; i++) {
      const m = mails.find((x) => x.to.email === email && x.category === category);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`no ${category} email to ${email}`);
  }

  before(async () => {
    t = await startApp();
    const mail = t.app.get(MailService);
    const send = mail.send.bind(mail);
    mail.send = (m: MailMessage) => {
      mails.push(m);
      return send(m);
    };
    gym = await registerGym(t.api, `Lang Mail Gym ${unique()}`);
  });
  beforeEach(() => {
    mails.length = 0;
  });
  after(() => t.close());

  it('every email renders in every language (no gaps, html lang set)', () => {
    for (const language of LANGUAGES) {
      const all = [
        emails.verifyEmail('Aline Uwase', 'https://x.test/v', true, language),
        emails.passwordReset(null, 'https://x.test/r', language),
        emails.passwordChanged('Aline', 'reset', language),
        emails.staffInvitation({ language, gymName: 'Power Gym', inviterName: null, role: 'RECEPTIONIST', branchName: 'Main', url: 'https://x.test/i', expiresAt: new Date(), hasAccount: false }),
        emails.inviteCode('Power Gym', '123456', 10, language),
        emails.saasPastDue({ language, name: 'Aline', gymName: 'Power Gym', billingUrl: 'https://x.test/b', number: 'GP-1', total: 30000, pauseOn: '2026-12-15', pausedNow: ['sales'], pauseLater: ['checkin'] }),
        emails.eventSignup({ language, name: 'Eric', gymName: 'Power Gym', title: 'Hike', when: 'Sat', where: 'Gate', waitlisted: true, guests: 2, cancelUrl: 'https://x.test/c' }),
      ];
      for (const e of all) {
        assert.doesNotMatch(`${e.subject}\n${e.text}`, /undefined|null|\[object/, `${language}: ${e.subject}`);
        assert.match(e.html, new RegExp(`<html lang="${language}">`));
      }
    }
    assert.match(emails.saasPastDue({ language: 'fr', name: null, gymName: 'G', billingUrl: 'u', number: 'GP-1', total: 1, pauseOn: '2026-12-15', pausedNow: [], pauseLater: ['checkin'] }).text, /À partir du 15 déc\. 2026.*l’entrée à la porte/);
  });

  it('a gym signed up in French: its default language, the owner’s, and the welcome email', async () => {
    const id = unique();
    const ownerEmail = `fr-owner-${id}@example.test`;
    const reg = expectStatus(
      await t.api.post('/auth/register-gym', {
        gymName: `Salle ${id}`,
        gymPhone: '0788123456',
        gymEmail: `fr-gym-${id}@example.test`,
        ownerName: 'Claire Owner',
        ownerEmail,
        password: 'password123',
        language: 'fr',
      }),
      201,
    );
    const owner = t.api.as(reg.token);
    assert.equal(expectStatus(await owner.get('/tenant'), 200).defaultLanguage, 'fr');
    assert.equal(expectStatus(await owner.get('/auth/me'), 200).user.language, 'fr');
    const welcome = await mailTo(ownerEmail, 'verify-email');
    assert.match(welcome.subject, /^Bienvenue sur GymPin/);
    assert.match(welcome.text, /Bienvenue sur GymPin, Claire !/);
  });

  it('password emails: the account’s language, else the page’s, else the gym’s', async () => {
    // No language of their own, gym in English, page in Swahili.
    expectStatus(await t.api.post('/auth/forgot-password', { email: gym.ownerEmail, language: 'sw' }), 200);
    assert.match((await mailTo(gym.ownerEmail, 'password-reset')).subject, /^Badilisha nenosiri/);
    // Gym switched to Kinyarwanda, no page language.
    expectStatus(await gym.owner.patch('/tenant', { defaultLanguage: 'rw' }), 200);
    mails.length = 0;
    expectStatus(await t.api.post('/auth/forgot-password', { email: gym.ownerEmail }), 200);
    assert.match((await mailTo(gym.ownerEmail, 'password-reset')).subject, /^Hindura ijambo/);
    // Their own choice wins over both.
    mails.length = 0;
    expectStatus(await gym.owner.patch('/auth/me', { language: 'fr' }), 200);
    expectStatus(await t.api.post('/auth/forgot-password', { email: gym.ownerEmail, language: 'sw' }), 200);
    assert.match((await mailTo(gym.ownerEmail, 'password-reset')).subject, /^Réinitialisez/);
    expectStatus(await gym.owner.patch('/auth/me', { language: null }), 200);
    expectStatus(await gym.owner.patch('/tenant', { defaultLanguage: 'en' }), 200);
  });

  it('a new staff member is invited in the gym’s language', async () => {
    expectStatus(await gym.owner.patch('/tenant', { defaultLanguage: 'fr' }), 200);
    const email = `new-${unique()}@example.test`;
    expectStatus(await gym.owner.post('/staff/invitations', { email, role: 'RECEPTIONIST' }), 201);
    const inv = await mailTo(email, 'staff-invitation');
    assert.match(inv.subject, /vous invite à rejoindre/);
    assert.match(inv.text, /en tant que réceptionniste/);
    expectStatus(await gym.owner.patch('/tenant', { defaultLanguage: 'en' }), 200);
  });

  it('event emails follow the page language the visitor signed up in, also for later news', async () => {
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
    const slug = expectStatus(await gym.owner.get('/page'), 200).slug;
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const e = expectStatus(await gym.owner.post('/page/events', { title: 'Hike', description: 'Mount Kigali', location: 'Gate', startsAt: at(48), endsAt: at(51), status: 'PUBLISHED' }), 201);
    const email = `visitor-${unique()}@example.test`;
    expectStatus(await t.api.post(`/public/gyms/${slug}/events/${e.id}/signups`, { name: 'Neema Visitor', phone: phone(), email, language: 'sw' }), 201);
    const signup = await mailTo(email, 'event-signup');
    assert.match(signup.subject, /^Umesajiliwa: Hike/);
    assert.match(signup.text, /Lini: \S+, \d{1,2} \S+ \d{4}, \d{2}:\d{2}/);
    expectStatus(await gym.owner.post(`/page/events/${e.id}/cancel`, { reason: 'Heavy rain' }), 200);
    assert.match((await mailTo(email, 'event-cancelled')).text, /Habari Neema, .* imelazimika kughairi Hike/);
  });

  it('staff app notifications come in each staff member’s language', async () => {
    const tok = `ExponentPushToken[rw-${unique()}-xxxxxxxxxxxx]`;
    expectStatus(await gym.owner.patch('/auth/me', { language: 'rw' }), 200);
    expectStatus(await gym.owner.post('/auth/push-device', { token: tok, platform: 'android' }), 200);
    const push = t.app.get(PushService);
    await push.notifyStaff(gym.tenantId, 'payments.record', (l) => ({ title: l, body: l === 'rw' ? 'Muraho' : 'Hello', data: { kind: 'claim.new', tenantId: gym.tenantId } as never }));
    const sent = LogPushProvider.sent.find((m) => m.to === tok);
    assert.equal(sent?.title, 'rw');
    expectStatus(await gym.owner.del('/auth/push-device'), 200);
    expectStatus(await gym.owner.patch('/auth/me', { language: null }), 200);
  });

  it('the member list PDF is printed in the staff member’s language, or the one asked for', async () => {
    expectStatus(await gym.owner.post('/members', { fullName: 'Aline Uwase', phone: phone() }), 201);
    /** The PDF's title (its Info dictionary, UTF-16 for non-ASCII) contains this text. */
    const titled = async (query: string, text: string) => {
      const res = await fetch(`${t.api.base}/members/print.pdf${query}`, { headers: { Authorization: `Bearer ${gym.owner.token}` } });
      assert.equal(res.status, 200);
      const buf = Buffer.from(await res.arrayBuffer());
      const utf16 = Buffer.from(text, 'utf16le').swap16();
      return buf.includes(utf16) || buf.toString('latin1').toUpperCase().includes(utf16.toString('hex').toUpperCase()) || buf.includes(Buffer.from(text));
    };
    expectStatus(await gym.owner.patch('/auth/me', { language: 'fr' }), 200);
    assert.ok(await titled('?which=all', 'liste des membres'));
    assert.ok(!(await titled('?which=all', 'member list')));
    assert.ok(await titled('?which=all&language=sw', 'orodha ya wanachama'));
    expectStatus(await gym.owner.patch('/auth/me', { language: null }), 200);
    assert.ok(await titled('?which=all', 'member list'));
  });
});
