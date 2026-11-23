#!/usr/bin/env node
/**
 * Fills a database with 15 realistic demo gyms through the real API, so every membership, payment,
 * balance, receipt and report follows the app's own rules.
 *
 *   API=http://localhost:4055/api SEED_DATABASE_URL=postgresql://…/that-db node scripts/seed-demo-gyms.mjs
 *
 * Run it against a server started with REMINDERS_ENABLED=false, DISABLE_RATE_LIMIT=true, no Twilio
 * credentials and no Mailjet key, so no messages or emails go out. Logins are simple to type:
 * owner@iron.test, admin@iron.test, desk@iron.test, coach@iron.test (one domain per gym: see
 * GYMS[].key); every password is ruta1001. Gyms whose owner email already exists are skipped, so
 * it is safe to re-run. SEED_DATABASE_URL (the API's own database) is written directly for three
 * things the API can't do here: the emailed staff-invitation codes, check-in history for past
 * days (the API only checks people in "now"), and approving the gyms for the public directory. Gyms and branches get approximate map
 * coordinates (neighbourhood centres) to adjust in the app.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const API = process.env.API ?? 'http://localhost:4055/api';
const PASSWORD = 'ruta1001';
const TZ = 'Africa/Kigali';

// ---------- small helpers ----------
let seed = 20261113;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const chance = (p) => rnd() < p;
const shuffle = (xs) =>
  xs
    .map((x) => [rnd(), x])
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1]);

const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (date, n) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86_400_000);
/** A time on that Kigali day, never in the future. */
const at = (date, hour = int(6, 20), min = int(0, 59)) => {
  const iso = `${date}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00+02:00`;
  const t = new Date(iso);
  return t.getTime() > Date.now() - 60_000 ? new Date(Date.now() - int(2, 90) * 60_000).toISOString() : iso;
};

const stats = { calls: 0, failed: 0, errors: new Map() };
async function api(token, method, path, body, extraHeaders = {}) {
  stats.calls++;
  const res = await fetch(API + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Requested-With': 'seed',
      'X-Client': 'api',
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(
      `${method} ${path} → ${res.status} ${data?.code ?? ''} ${data?.message ?? ''} ${data?.fieldErrors ? JSON.stringify(data.fieldErrors) : ''}`,
    );
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}
/** Same, but a failure is counted and skipped (seed data is best effort). */
async function soft(...args) {
  try {
    return await api(...args);
  } catch (e) {
    stats.failed++;
    const key = e.message.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 160);
    stats.errors.set(key, (stats.errors.get(key) ?? 0) + 1);
    return null;
  }
}
const items = (r) => (Array.isArray(r) ? r : (r?.items ?? []));

// ---------- names ----------
const FIRST_F = [
  'Aline',
  'Claudine',
  'Diane',
  'Grace',
  'Sandrine',
  'Josiane',
  'Esther',
  'Ange',
  'Vanessa',
  'Christine',
  'Nadine',
  'Clarisse',
  'Brenda',
  'Liliane',
  'Ornella',
  'Divine',
  'Solange',
  'Yvette',
  'Carine',
  'Gisele',
  'Alice',
  'Chantal',
  'Florence',
  'Jeanne',
  'Laetitia',
  'Belyse',
  'Ariane',
  'Sonia',
  'Raissa',
  'Keza',
];
const FIRST_M = [
  'Jean',
  'Eric',
  'Patrick',
  'Olivier',
  'Emmanuel',
  'Kevin',
  'Fabrice',
  'Thierry',
  'Yves',
  'Didier',
  'Samuel',
  'Innocent',
  'Gilbert',
  'Moise',
  'Pacifique',
  'Aimable',
  'Claude',
  'Frank',
  'Herve',
  'Jules',
  'Alain',
  'Bosco',
  'Cedric',
  'Dieudonne',
  'Gad',
  'Ivan',
  'Joel',
  'Lambert',
  'Prince',
  'Regis',
];
const LAST = [
  'Uwase',
  'Mugisha',
  'Ingabire',
  'Niyonzima',
  'Mukamana',
  'Habimana',
  'Uwimana',
  'Nkurunziza',
  'Umutoni',
  'Hakizimana',
  'Iradukunda',
  'Ndayisaba',
  'Mutesi',
  'Bizimana',
  'Kayitesi',
  'Nshimiyimana',
  'Mukeshimana',
  'Tuyishime',
  'Ishimwe',
  'Manzi',
  'Gasana',
  'Rwigema',
  'Kamanzi',
  'Mutabazi',
  'Nsengimana',
  'Uwera',
  'Byiringiro',
  'Munyaneza',
  'Nyirahabimana',
  'Kalisa',
];
let phoneSerial = 0;
/** Unique per run; 0790 / 0791 prefixes (MTN) and 0730 (Airtel). */
const phone = () => {
  phoneSerial++;
  const prefix = pick(['0790', '0791', '0730', '0792']);
  return `${prefix}${String(100000 + ((phoneSerial * 7919 + int(0, 50)) % 900000)).padStart(6, '0')}`;
};
const person = () => {
  const female = chance(0.5);
  return { fullName: `${pick(female ? FIRST_F : FIRST_M)} ${pick(LAST)}`, gender: female ? 'FEMALE' : 'MALE' };
};

// ---------- the 15 gyms ----------
// key = the email domain (owner@<key>.test). Coordinates are approximate: neighbourhood centres.
const GYMS = [
  {
    key: 'iron',
    slug: 'nyarutarama-iron',
    name: 'Nyarutarama Iron Club',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 9 Ave, Nyarutarama',
    lat: -1.9395,
    lng: 30.102,
    tier: 1.6,
    members: 85,
    branches: [
      { name: 'Nyarutarama', district: 'Gasabo', lat: -1.9395, lng: 30.102 },
      { name: 'Kibagabaga', district: 'Gasabo', lat: -1.9305, lng: 30.113 },
    ],
    tagline: 'Premium strength & conditioning',
    claims: true,
  },
  {
    key: 'studio',
    slug: 'kimihurura-studio',
    name: 'Kimihurura Fitness Studio',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 7 Ave, Kimihurura',
    lat: -1.9525,
    lng: 30.0905,
    tier: 1.3,
    members: 55,
    branches: [
      { name: 'Kimihurura', district: 'Gasabo', lat: -1.9525, lng: 30.0905 },
    ],
    tagline: 'Classes, coaching and a calm studio',
    claims: true,
  },
  {
    key: 'strong',
    slug: 'remera-strong',
    name: 'Remera Strong House',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 11 Ave, Remera',
    lat: -1.959,
    lng: 30.113,
    tier: 1.0,
    members: 80,
    branches: [
      { name: 'Remera', district: 'Gasabo', lat: -1.959, lng: 30.113 },
      { name: 'Kisimenti', district: 'Gasabo', lat: -1.9545, lng: 30.106 },
    ],
    tagline: 'Free weights, racks and powerlifting',
    claims: false,
  },
  {
    key: 'wellness',
    slug: 'kacyiru-wellness',
    name: 'Kacyiru Wellness Centre',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 3 Ave, Kacyiru',
    lat: -1.9435,
    lng: 30.0845,
    tier: 1.2,
    members: 50,
    branches: [
      { name: 'Kacyiru', district: 'Gasabo', lat: -1.9435, lng: 30.0845 },
    ],
    tagline: 'Fitness, sauna and wellbeing',
    claims: true,
  },
  {
    key: 'muscle',
    slug: 'gisozi-muscle',
    name: 'Gisozi Muscle Yard',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 14 Ave, Gisozi',
    lat: -1.9235,
    lng: 30.064,
    tier: 0.7,
    members: 60,
    branches: [
      { name: 'Gisozi', district: 'Gasabo', lat: -1.9235, lng: 30.064 },
    ],
    tagline: 'Affordable training for everyone',
    claims: false,
  },
  {
    key: 'highland',
    slug: 'musanze-highland',
    name: 'Musanze Highland Gym',
    city: 'Musanze',
    district: 'Musanze',
    address: 'Main road, Musanze town',
    lat: -1.4995,
    lng: 29.6345,
    tier: 0.8,
    members: 45,
    branches: [
      { name: 'Musanze town', district: 'Musanze', lat: -1.4995, lng: 29.6345 },
    ],
    tagline: 'Altitude training near the volcanoes',
    claims: true,
  },
  {
    key: 'campus',
    slug: 'huye-campus',
    name: 'Huye Campus Fitness',
    city: 'Huye',
    district: 'Huye',
    address: 'Near the university, Huye',
    lat: -2.612,
    lng: 29.7395,
    tier: 0.6,
    members: 70,
    branches: [
      { name: 'Huye', district: 'Huye', lat: -2.612, lng: 29.7395 },
    ],
    tagline: 'Student-friendly gym and classes',
    claims: false,
  },
  {
    key: 'lakeside',
    slug: 'rubavu-lakeside',
    name: 'Rubavu Lakeside Gym',
    city: 'Rubavu',
    district: 'Rubavu',
    address: 'Lake Kivu shore road, Gisenyi',
    lat: -1.701,
    lng: 29.256,
    tier: 0.9,
    members: 40,
    branches: [
      { name: 'Gisenyi', district: 'Rubavu', lat: -1.701, lng: 29.256 },
    ],
    tagline: 'Train by the lake',
    claims: true,
  },
  {
    key: 'family',
    slug: 'kicukiro-family',
    name: 'Kicukiro Family Fitness',
    city: 'Kigali',
    district: 'Kicukiro',
    address: 'KK 15 Rd, Kicukiro centre',
    lat: -1.976,
    lng: 30.1045,
    tier: 0.9,
    members: 90,
    branches: [
      { name: 'Kicukiro centre', district: 'Kicukiro', lat: -1.976, lng: 30.1045 },
      { name: 'Kanombe', district: 'Kicukiro', lat: -1.969, lng: 30.15 },
      { name: 'Gikondo', district: 'Kicukiro', lat: -1.976, lng: 30.074 },
    ],
    tagline: 'Fitness for the whole family',
    claims: true,
  },
  {
    key: 'boxing',
    slug: 'nyamirambo-boxing',
    name: 'Nyamirambo Boxing & Fitness',
    city: 'Kigali',
    district: 'Nyarugenge',
    address: 'KN 2 Ave, Nyamirambo',
    lat: -1.981,
    lng: 30.044,
    tier: 0.75,
    members: 55,
    branches: [
      { name: 'Nyamirambo', district: 'Nyarugenge', lat: -1.981, lng: 30.044 },
    ],
    tagline: 'Boxing, conditioning and community',
    claims: false,
  },
  {
    key: 'power',
    slug: 'kimironko-power',
    name: 'Kimironko Power Gym',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 136 St, near Kimironko market',
    lat: -1.9365,
    lng: 30.1265,
    tier: 0.85,
    members: 65,
    branches: [
      { name: 'Kimironko', district: 'Gasabo', lat: -1.9365, lng: 30.1265 },
    ],
    tagline: 'Strength and cardio by the market',
    claims: true,
  },
  {
    key: 'downtown',
    slug: 'downtown-kigali-fit',
    name: 'Downtown Kigali Fitness',
    city: 'Kigali',
    district: 'Nyarugenge',
    address: 'KN 4 Ave, city centre',
    lat: -1.9475,
    lng: 30.059,
    tier: 1.4,
    members: 60,
    branches: [
      { name: 'City centre', district: 'Nyarugenge', lat: -1.9475, lng: 30.059 },
      { name: 'Kiyovu', district: 'Nyarugenge', lat: -1.9535, lng: 30.064 },
    ],
    tagline: 'Lunch-break workouts in the city centre',
    claims: true,
  },
  {
    key: 'heights',
    slug: 'gacuriro-heights',
    name: 'Gacuriro Heights Club',
    city: 'Kigali',
    district: 'Gasabo',
    address: 'KG 380 St, Gacuriro',
    lat: -1.917,
    lng: 30.095,
    tier: 1.5,
    members: 45,
    branches: [
      { name: 'Gacuriro', district: 'Gasabo', lat: -1.917, lng: 30.095 },
    ],
    tagline: 'Pool, gym and personal training',
    claims: false,
  },
  {
    key: 'rwamagana',
    slug: 'rwamagana-fit-hub',
    name: 'Rwamagana Fit Hub',
    city: 'Rwamagana',
    district: 'Rwamagana',
    address: 'Main road, Rwamagana town',
    lat: -1.9485,
    lng: 30.4345,
    tier: 0.6,
    members: 35,
    branches: [
      { name: 'Rwamagana', district: 'Rwamagana', lat: -1.9485, lng: 30.4345 },
    ],
    tagline: 'The friendly gym of the East',
    claims: true,
  },
  {
    key: 'muhanga',
    slug: 'muhanga-active',
    name: 'Muhanga Active Gym',
    city: 'Muhanga',
    district: 'Muhanga',
    address: 'Near Gitarama market, Muhanga',
    lat: -2.0845,
    lng: 29.7555,
    tier: 0.65,
    members: 40,
    branches: [
      { name: 'Muhanga', district: 'Muhanga', lat: -2.0845, lng: 29.7555 },
    ],
    tagline: 'Get active, stay strong',
    claims: false,
  },
];

const round = (n) => Math.round(n / 500) * 500;
const METHODS = [...Array(5).fill('CASH'), ...Array(5).fill('MTN_MOMO'), 'MTN_MOMO', 'AIRTEL_MONEY', 'AIRTEL_MONEY', 'BANK_TRANSFER', 'CARD'];
const ref = (method) =>
  method === 'MTN_MOMO'
    ? String(int(31000000000, 31999999999))
    : method === 'AIRTEL_MONEY'
      ? `AM${int(10000000, 99999999)}`
      : method === 'BANK_TRANSFER'
        ? `FT${int(1000000, 9999999)}`
        : method === 'CARD'
          ? `CARD-${int(100000, 999999)}`
          : undefined;

async function seedGym(g, index) {
  const email = (local) => `${local}@${g.key}.test`;
  const ownerP = person();
  const ownerEmail = email('owner');
  let reg;
  try {
    reg = await api(null, 'POST', '/auth/register-gym', {
      gymName: g.name,
      address: g.address,
      gymPhone: phone(),
      gymEmail: email('info'),
      ownerName: ownerP.fullName,
      ownerEmail,
      password: PASSWORD,
    });
  } catch (e) {
    console.log(`- ${g.name}: skipped (${e.code ?? e.message})`);
    return null;
  }
  const OWN = reg.token;
  const tenant = await api(OWN, 'GET', '/tenant');
  const summary = { name: g.name, tenantId: tenant.id, logins: [{ role: 'OWNER', name: ownerP.fullName, email: ownerEmail }] };

  // Profile, door rules, how members pay.
  await soft(OWN, 'PATCH', '/tenant', {
    isListed: true,
    tagline: g.tagline,
    description: `${g.name} in ${g.city}: ${g.tagline.toLowerCase()}. Friendly coaches, clean changing rooms and flexible memberships.`,
    city: g.city,
    district: g.district,
    countryCode: 'RW',
    latitude: g.lat,
    longitude: g.lng,
    openingHours: 'Mon–Fri 05:30–22:00\nSat 07:00–19:00\nSun 08:00–14:00',
    showPricesPublicly: true,
    checkInWhenExpired: pick(['WARN', 'BLOCK']),
    checkInWhenOwing: pick(['ALLOW', 'WARN']),
    checkInOutsideHours: 'WARN',
    ...(g.claims
      ? {
          paymentDetails: {
            enabled: true,
            momoPayCode: String(int(100000, 999999)),
            momoName: g.name.toUpperCase(),
            momoNumber: phone(),
            bankName: pick(['Bank of Kigali', 'Equity Bank', 'I&M Bank', 'BPR']),
            bankAccount: `000${int(1000000, 9999999)}`,
            bankAccountName: g.name,
            note: 'Use your member number as the reference',
          },
        }
      : {}),
  });
  // Listing asks GymPin for a review; demo gyms are approved here (as the admin's review would).
  psql(`UPDATE tenants SET "listingReview" = 'APPROVED', "listingReviewedAt" = now(), "listingSubmittedAt" = NULL WHERE id = '${tenant.id}'`);

  // Branches: "Main" is created with the gym; rename it and add the others.
  const main = items(await api(OWN, 'GET', '/branches'))[0];
  await soft(OWN, 'PATCH', `/branches/${main.id}`, { name: g.branches[0].name, district: g.branches[0].district, address: g.address, latitude: g.branches[0].lat, longitude: g.branches[0].lng });
  const branches = [main.id];
  for (const b of g.branches.slice(1)) {
    const r = await soft(OWN, 'POST', '/branches', { name: b.name, district: b.district, address: `${b.name}, ${g.city}`, phone: phone(), latitude: b.lat, longitude: b.lng });
    if (r) branches.push(r.id);
  }
  const hours = {
    days: [0, 1, 2, 3, 4, 5, 6].map((d) =>
      d === 0
        ? { dayOfWeek: 0, opensAt: '08:00', closesAt: '14:00' }
        : d === 6
          ? { dayOfWeek: 6, opensAt: '07:00', closesAt: '19:00' }
          : { dayOfWeek: d, opensAt: '05:30', closesAt: '22:00' },
    ),
  };
  for (const b of branches) await soft(OWN, 'PUT', `/branches/${b}/hours`, hours);
  if (chance(0.6)) {
    const day = addDays(today, int(8, 30));
    await soft(OWN, 'POST', `/branches/${branches[0]}/closures`, {
      name: 'Public holiday',
      startsAt: `${day}T00:00:00+02:00`,
      endsAt: `${addDays(day, 1)}T00:00:00+02:00`,
      reason: 'Closed for the public holiday',
    });
  }
  const multi = branches.length > 1;

  // Staff (all with password ruta1001).
  const roleCount = {};
  const invite = async (role, branchId) => {
    const p = person();
    // admin@, desk@, desk2@, coach@, coach2@ … (easy to type when trying the app)
    const base = { ADMIN: 'admin', RECEPTIONIST: 'desk', TRAINER: 'coach' }[role];
    const n = (roleCount[base] = (roleCount[base] ?? 0) + 1);
    const local = n === 1 ? base : `${base}${n}`;
    const inv = await soft(OWN, 'POST', '/staff/invitations', { email: email(local), role, branchId: branchId ?? null });
    if (!inv) return null;
    const token = inv.inviteUrl.split('/').pop();
    // New accounts confirm a code emailed to them: ask for one like the app does, then give that
    // invitation a known code in the database (no inbox here) and accept with it.
    if (!(await soft(null, 'POST', `/invitations/${token}/send-code`, {}))) return null;
    setInviteCode(token);
    const acc = await soft(null, 'POST', `/invitations/${token}/accept`, { fullName: p.fullName, password: PASSWORD, code: INVITE_CODE });
    if (!acc) return null;
    summary.logins.push({ role, name: p.fullName, email: email(local), branch: branchId ? g.branches[branches.indexOf(branchId)]?.name : undefined });
    return { token: acc.token, name: p.fullName, role, branchId };
  };
  const admin = await invite('ADMIN');
  const desks = [];
  for (const b of branches) {
    const r = await invite('RECEPTIONIST', multi ? b : null);
    if (r) desks.push(r);
  }
  if (!multi && chance(0.6)) {
    const r = await invite('RECEPTIONIST');
    if (r) desks.push(r);
  }
  const trainers = [];
  for (let i = 0; i < int(1, 3); i++) {
    const r = await invite('TRAINER', chance(0.5) ? pick(branches) : null);
    if (r) trainers.push(r);
  }
  const staffList = items(await api(OWN, 'GET', '/staff'));
  const staffIdByName = new Map(staffList.map((s) => [s.fullName, s.id]));
  const deskFor = (branchId) => desks.find((d) => d.branchId === branchId) ?? desks[0] ?? { token: OWN };

  // Plans and price options.
  const P = (n) => round(n * g.tier);
  const created = {};
  const plan = async (key, body, options = []) => {
    const r = await soft(OWN, 'POST', '/plans', body);
    if (!r) return;
    for (const o of options) await soft(OWN, 'POST', `/plans/${r.id}/options`, o);
    created[key] = r.id;
  };
  await plan(
    'standard',
    {
      name: 'Standard',
      description: 'Full gym floor and cardio',
      price: P(25000),
      durationValue: 1,
      durationUnit: 'MONTH',
      benefits: ['Gym floor', 'Cardio zone', 'Lockers'],
    },
    [
      { label: '3 months', pricingKind: 'PERIOD', durationValue: 3, durationUnit: 'MONTH', basePrice: P(70000) },
      { label: '6 months', pricingKind: 'PERIOD', durationValue: 6, durationUnit: 'MONTH', basePrice: P(135000) },
      { label: '12 months', pricingKind: 'PERIOD', durationValue: 12, durationUnit: 'MONTH', basePrice: P(250000), salePrice: P(230000) },
      { label: 'Weekly', pricingKind: 'PERIOD', durationValue: 1, durationUnit: 'WEEK', basePrice: P(8000) },
    ],
  );
  await plan(
    'premium',
    {
      name: 'Premium',
      description: 'Gym, all classes and sauna',
      price: P(45000),
      durationValue: 1,
      durationUnit: 'MONTH',
      benefits: ['Everything in Standard', 'All classes', 'Sauna', 'Monthly body check'],
    },
    [{ label: '3 months', pricingKind: 'PERIOD', durationValue: 3, durationUnit: 'MONTH', basePrice: P(125000) }],
  );
  await plan('student', {
    name: 'Student',
    description: 'With a valid student card',
    price: P(18000),
    durationValue: 1,
    durationUnit: 'MONTH',
    benefits: ['Gym floor', 'Cardio zone'],
    restrictions: 'Weekdays before 16:00',
  });
  await plan('passes', { name: 'Passes', description: 'Pay as you go', price: P(3000), durationValue: 1, durationUnit: 'DAY', benefits: ['One visit'] }, [
    { label: '10 visits', pricingKind: 'VISIT_PACK', visitLimit: 10, validityDays: 60, basePrice: P(25000) },
  ]);
  await plan('staffdeal', {
    name: 'Partner staff',
    description: 'Not sold online',
    price: P(15000),
    durationValue: 1,
    durationUnit: 'MONTH',
    isPublic: false,
    benefits: ['Gym floor'],
  });
  const plans = items(await api(OWN, 'GET', '/plans'));
  const options = plans.flatMap((p) => p.options.map((o) => ({ ...o, planKey: Object.keys(created).find((k) => created[k] === p.id), planId: p.id })));
  const opt = (planKey, labelPart) =>
    options.find((o) => o.planKey === planKey && (labelPart ? o.label.includes(labelPart) : o.isDefault)) ?? options.find((o) => o.planKey === planKey);
  const optionMix = [
    ...Array(10).fill(['standard']),
    ...Array(4).fill(['standard', '3 months']),
    ['standard', '6 months'],
    ['standard', '12 months'],
    ['standard', 'Weekly'],
    ...Array(3).fill(['premium']),
    ['premium', '3 months'],
    ...Array(g.slug.includes('huye') ? 8 : 2).fill(['student']),
  ]
    .map(([k, l]) => opt(k, l))
    .filter(Boolean);

  // Discounts and promotions.
  const student = await soft(OWN, 'POST', '/discounts', {
    name: 'Long-term 5%',
    valueType: 'PERCENT',
    value: 5,
    scope: 'SUBSCRIPTION',
    minimumDurationValue: 6,
    minimumDurationUnit: 'MONTH',
  });
  const corp = await soft(OWN, 'POST', '/discounts', { name: 'Company rate 15%', valueType: 'PERCENT', value: 15, scope: 'GROUP', combinable: false });
  const promoDisc = await soft(OWN, 'POST', '/discounts', { name: 'New member 3,000 off', valueType: 'FIXED', value: P(3000), scope: 'SUBSCRIPTION' });
  if (promoDisc)
    await soft(OWN, 'POST', '/promotions', {
      name: 'Welcome offer',
      code: `WELCOME${index + 1}`,
      discountId: promoDisc.id,
      validFrom: addDays(today, -30),
      validUntil: addDays(today, 45),
      audience: 'NEW_MEMBERS',
      isPublic: true,
      status: 'ACTIVE',
      perMemberLimit: 1,
    });
  void student;

  // Members, each with a membership history and payments.
  const members = [];
  const n = g.members;
  for (let i = 0; i < n; i++) {
    const p = person();
    const branchId = pick(branches);
    const desk = deskFor(multi ? branchId : null);
    const joined = addDays(today, -int(0, 350));
    const m = await soft(desk.token, 'POST', '/members', {
      fullName: p.fullName,
      phone: phone(),
      gender: p.gender,
      email: chance(0.4) ? `${p.fullName.toLowerCase().replace(/[^a-z]+/g, '.')}${i}@example.com` : undefined,
      dateOfBirth: `${int(1975, 2006)}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`,
      address: chance(0.5) ? `${pick(['Kimironko', 'Kicukiro', 'Remera', 'Gikondo', 'Kacyiru', 'Nyamirambo', 'Kanombe', 'Kibagabaga'])}, ${g.city}` : undefined,
      emergencyContactName: chance(0.5) ? person().fullName : undefined,
      emergencyContactPhone: chance(0.5) ? phone() : undefined,
      registrationDate: joined,
      branchId: multi ? branchId : null,
      confirmDuplicate: true,
    });
    if (!m) continue;
    members.push({ id: m.id, name: p.fullName, branchId: multi ? branchId : null, desk, joined });

    // History: a first membership on the day they joined, then renewals, gaps or leaving.
    const casual = chance(0.08);
    let start = joined;
    let k = 0;
    while (start <= today && k < 8) {
      const o = casual ? opt('passes', k % 2 ? '10 visits' : undefined) : k === 0 || chance(0.75) ? pick(optionMix) : pick(optionMix);
      const sub = await soft(OWN, 'POST', `/members/${m.id}/subscriptions`, { priceOptionId: o.id, startMode: 'CUSTOM', startDate: start });
      if (!sub) break;
      const price = sub.price ?? 0;
      const isLatest = !sub.endDate || sub.endDate >= today;
      // Older memberships are paid; the current one is sometimes paid in part or not yet.
      const r = rnd();
      const amount = !isLatest || r < 0.78 ? price : r < 0.9 ? round(price * pick([0.3, 0.5, 0.6])) : 0;
      if (amount > 0) {
        const method = pick(METHODS);
        const payDay = start > today ? today : start;
        await soft(desk.token, 'POST', '/payments', { memberId: m.id, amount, method, reference: ref(method), paidAt: at(payDay), subscriptionId: sub.id });
        if (amount < price && chance(0.3)) {
          // They came back and paid some more.
          const m2 = pick(METHODS);
          await soft(desk.token, 'POST', '/payments', {
            memberId: m.id,
            amount: round((price - amount) / 2) || 500,
            method: m2,
            reference: ref(m2),
            paidAt: at(addDays(payDay, int(0, Math.max(0, daysBetween(payDay, today))))),
            subscriptionId: sub.id,
          });
        }
      }
      if (!sub.endDate) break;
      k++;
      const next = rnd();
      if (next < 0.7)
        start = addDays(sub.endDate, 1); // renewed on time
      else if (next < 0.86)
        start = addDays(sub.endDate, int(3, 40)); // came back later
      else break; // left
    }
  }
  console.log(`  ${g.name}: ${members.length} members`);

  // A few archived members.
  for (const m of shuffle(members).slice(0, 2)) {
    if (await soft(OWN, 'POST', `/members/${m.id}/archive`, { reason: 'Moved away from the area' })) m.archived = true;
  }

  // Notes.
  const NOTES = [
    'Knee injury last year — avoid heavy squats',
    'Wants to lose 8 kg before December',
    'Prefers morning sessions',
    'Asthma: keep inhaler at the desk',
    'Training for the Kigali marathon',
    'Pays by MoMo every month on the 5th',
    'Brought two friends, ask about family rate',
  ];
  for (const m of shuffle(members).slice(0, 10))
    await soft(chance(0.5) ? OWN : (admin?.token ?? OWN), 'POST', `/members/${m.id}/notes`, { note: pick(NOTES), isPrivate: chance(0.6) });

  // Freezes (travelling members).
  for (const m of shuffle(members).slice(0, 3)) {
    const detail = await soft(OWN, 'GET', `/members/${m.id}`);
    const live = (detail?.subscriptions ?? []).find((s) => s.state === 'ACTIVE');
    if (live)
      await soft(OWN, 'POST', `/subscriptions/${live.id}/freezes`, {
        startDate: [live.startDate, addDays(today, -int(0, 5))].sort().pop(),
        endDate: addDays(today, int(7, 21)),
        reason: pick(['Travelling for work', 'Recovering from surgery', 'Exams']),
      });
  }

  // A family and a company that pays for its staff.
  const [famA, famB, famC, ...rest] = shuffle(members);
  const family = await soft(OWN, 'POST', '/groups', {
    name: `${famA?.name.split(' ')[1] ?? 'Mugisha'} family`,
    groupType: 'FAMILY',
    contactName: famA?.name,
    contactPhone: phone(),
  });
  if (family && famA && famB && famC) await soft(OWN, 'POST', `/groups/${family.id}/members`, { memberIds: [famA.id, famB.id, famC.id] });
  const company = pick([
    'MTN Rwanda staff club',
    'Bank of Kigali wellness',
    'Inyange Industries',
    'RwandAir crew',
    'Kigali Heights tenants',
    'Ministry of Health team',
  ]);
  const grp = await soft(OWN, 'POST', '/groups', {
    name: company,
    groupType: 'COMPANY',
    contactName: person().fullName,
    contactPhone: phone(),
    defaultDiscountId: corp?.id ?? null,
  });
  const acct = await soft(OWN, 'POST', '/billing-accounts', {
    name: company,
    payerType: 'COMPANY',
    groupId: grp?.id ?? null,
    contactName: person().fullName,
    contactPhone: phone(),
    contactEmail: `hr@${company.toLowerCase().replace(/[^a-z]+/g, '')}.test`,
    address: 'Kigali',
  });
  const employees = [];
  for (let i = 0; i < int(5, 9); i++) {
    const p = person();
    const m = await soft(OWN, 'POST', '/members', {
      fullName: p.fullName,
      phone: phone(),
      gender: p.gender,
      registrationDate: addDays(today, -int(20, 40)),
      branchId: multi ? branches[0] : null,
      confirmDuplicate: true,
    });
    if (m) employees.push(m.id);
  }
  if (grp && employees.length) {
    await soft(OWN, 'POST', `/groups/${grp.id}/members`, { memberIds: employees });
    const std = opt('standard');
    const subsIds = [];
    for (const id of employees) {
      const s = await soft(OWN, 'POST', `/members/${id}/subscriptions`, {
        priceOptionId: std.id,
        startMode: 'CUSTOM',
        startDate: addDays(today, -int(10, 18)),
        billingAccountId: acct?.id ?? null,
        memberGroupId: grp.id,
        ...(corp ? { discountIds: [corp.id] } : {}),
      });
      if (s) subsIds.push(s.id);
    }
    if (acct && subsIds.length) {
      const inv = await soft(OWN, 'POST', '/invoices', {
        billingAccountId: acct.id,
        subscriptionIds: subsIds,
        issue: true,
        dueDate: addDays(today, int(5, 20)),
        notes: 'Monthly gym membership for staff',
      });
      if (inv && chance(0.7)) {
        const total = inv.total ?? 0;
        await soft(OWN, 'POST', `/invoices/${inv.id}/payments`, {
          amount: round(total * pick([0.5, 1])) || total,
          method: 'BANK_TRANSFER',
          reference: ref('BANK_TRANSFER'),
          paidAt: at(addDays(today, -int(1, 6))),
        });
      }
    }
  }
  void rest;

  // Refunds: one done, one waiting for approval.
  const recent = items(await soft(OWN, 'GET', '/payments?pageSize=40'));
  const refundable = recent.filter((p) => p.status === 'COMPLETED' && p.amount >= 2000);
  if (refundable[0]) {
    const r = await soft(deskFor(null).token, 'POST', `/payments/${refundable[0].id}/refunds`, {
      amount: round(refundable[0].amount / 2) || 1000,
      method: 'CASH',
      reason: 'Charged twice by mistake',
    });
    if (r?.id && r.status === 'REQUESTED') await soft(OWN, 'POST', `/refunds/${r.id}/approve`, {});
  }
  if (refundable[1])
    await soft(deskFor(null).token, 'POST', `/payments/${refundable[1].id}/refunds`, {
      amount: round(refundable[1].amount / 3) || 1000,
      method: 'MTN_MOMO',
      reason: 'Member moving abroad, unused weeks',
    });

  // Expenses for the last 6 months.
  await soft(OWN, 'POST', '/expense-categories/starter-set', {});
  const cats = items(await soft(OWN, 'GET', '/expense-categories'));
  const cat = (word) => (cats.find((c) => c.name.toLowerCase().includes(word)) ?? cats[0])?.id ?? null;
  for (let mo = 5; mo >= 0; mo--) {
    const day = addDays(today, -mo * 30 - int(0, 3));
    if (day > today) continue;
    const pay = (description, amount, word, method, vendorName) =>
      soft(admin?.token ?? OWN, 'POST', '/expenses', {
        description,
        amount: round(amount),
        expenseDate: day,
        categoryId: cat(word),
        branchId: chance(0.7) ? branches[0] : null,
        vendorName,
        paid: { method, paidAt: at(day) },
      });
    await pay('Monthly rent', 220000 * g.tier, 'rent', 'BANK_TRANSFER', 'Landlord');
    await pay('Electricity (Cash Power)', int(40000, 80000) * g.tier, 'util', 'MTN_MOMO', 'REG');
    await pay('Water bill', int(15000, 40000), 'util', 'MTN_MOMO', 'WASAC');
    await pay('Cleaning supplies', int(20000, 60000), 'clean', 'CASH', 'Simba Supermarket');
    if (chance(0.5)) await pay('Internet', 45000, 'util', 'MTN_MOMO', 'MTN Rwanda');
    if (chance(0.3)) await pay('Flyers and social media ads', int(30000, 90000), 'market', 'MTN_MOMO', 'Print House');
  }
  // One bill not paid yet.
  await soft(admin?.token ?? OWN, 'POST', '/expenses', {
    description: 'Treadmill belt replacement (quote)',
    amount: round(180000 * g.tier),
    expenseDate: today,
    categoryId: cat('repair'),
    vendorName: 'FitTech Rwanda',
  });

  // Equipment, with a couple of faults and service due.
  const EQUIP = [
    ['Treadmill', 'Cardio', 'Life Fitness', 'T5'],
    ['Treadmill', 'Cardio', 'Life Fitness', 'T5'],
    ['Spin bike', 'Cardio', 'Keiser', 'M3i'],
    ['Rowing machine', 'Cardio', 'Concept2', 'Model D'],
    ['Squat rack', 'Strength', 'Rogue', 'R-3'],
    ['Bench press', 'Strength', 'Hammer Strength', 'Flat'],
    ['Cable crossover', 'Strength', 'Matrix', 'Aura'],
    ['Leg press', 'Strength', 'Technogym', 'Pure'],
    ['Dumbbell set 2–40 kg', 'Free weights', 'Eleiko', ''],
    ['Elliptical', 'Cardio', 'Precor', 'EFX 885'],
  ];
  const equipIds = [];
  for (const [name, category, brand, model] of EQUIP.slice(0, int(7, 10))) {
    const purchase = addDays(today, -int(100, 900));
    const e = await soft(OWN, 'POST', '/equipment', {
      name,
      category,
      brand,
      model: model || undefined,
      serialNumber: `SN${int(100000, 999999)}`,
      branchId: pick(branches),
      purchaseDate: purchase,
      purchaseCost: round(int(400000, 4000000) * g.tier),
      serviceIntervalDays: pick([90, 180, null]),
      nextServiceDue: chance(0.4) ? addDays(today, int(-10, 20)) : undefined,
    });
    if (e) equipIds.push(e.id);
  }
  if (equipIds[0])
    await soft(trainers[0]?.token ?? OWN, 'POST', `/equipment/${equipIds[0]}/faults`, { description: 'Belt slipping at high speed', outOfOrder: true });
  if (equipIds[2] && chance(0.6))
    await soft(deskFor(null).token, 'POST', `/equipment/${equipIds[2]}/faults`, { description: 'Pedal strap broken', outOfOrder: false });
  if (equipIds[3]) {
    const mt = await soft(OWN, 'POST', `/equipment/${equipIds[3]}/maintenance`, {
      type: 'ROUTINE',
      description: 'Quarterly service: chain and seat rail',
      scheduledFor: addDays(today, -20),
    });
    if (mt)
      await soft(OWN, 'POST', `/maintenance/${mt.id}/complete`, {
        completedOn: addDays(today, -19),
        resolution: 'Chain cleaned, monitor battery replaced',
        cost: round(35000),
        vendorName: 'FitTech Rwanda',
        backInService: true,
      });
  }

  // Tasks.
  const TASKS = [
    ['Call members whose membership ended last week', 'HIGH', -2],
    ['Restock towels and soap', 'NORMAL', 0],
    ['Clean and oil the treadmills', 'NORMAL', 3, 'WEEKLY'],
    ['Count the cash drawer', 'NORMAL', 0, 'DAILY'],
    ['Post the new class timetable on Instagram', 'LOW', 5],
    ['Follow up on the company invoice', 'HIGH', -1],
    ['Fix the changing-room light', 'URGENT', -4],
    ['Prepare month-end report', 'NORMAL', 8],
  ];
  const staffIds = [...staffIdByName.values()];
  for (const [title, priority, due, repeat] of TASKS) {
    const t = await soft(OWN, 'POST', '/tasks', {
      title,
      priority,
      dueDate: addDays(today, due),
      repeat: repeat ?? 'NONE',
      assignedToId: pick(staffIds) ?? null,
      branchId: pick(branches),
    });
    if (t && due < -2 && chance(0.4)) await soft(OWN, 'POST', `/tasks/${t.id}/complete`, { note: 'Done' });
  }

  // Classes with sessions for the coming weeks, and bookings.
  const CLASSES = [
    ['Morning HIIT', '#E11D48', 45, 20, '06:30', [1, 3, 5]],
    ['Yoga flow', '#0EA5E9', 60, 15, '18:00', [2, 4]],
    ['Spin', '#F59E0B', 45, 12, '19:00', [1, 4]],
    ['Boxing basics', '#10B981', 60, 16, '17:30', [3, 6]],
  ];
  for (const [name, color, mins, cap, time, days] of CLASSES.slice(0, int(2, 4))) {
    const c = await soft(OWN, 'POST', '/classes', { name, color, defaultDurationMinutes: mins, defaultCapacity: cap, branchId: branches[0] });
    if (!c) continue;
    const trainerId = trainers.length ? staffIdByName.get(pick(trainers).name) : null;
    await soft(OWN, 'POST', `/classes/${c.id}/sessions`, {
      date: addDays(today, 1),
      startTime: time,
      trainerId: trainerId ?? null,
      repeat: { weekdays: days, until: addDays(today, 21) },
    });
  }
  const sessions = items(await soft(OWN, 'GET', `/class-sessions?from=${today}&to=${addDays(today, 10)}`));
  const live = members.filter((m) => !m.archived).slice(0, 40);
  for (const s of sessions.slice(0, 8))
    for (const m of shuffle(live).slice(0, int(3, 10))) await soft(deskFor(null).token, 'POST', `/class-sessions/${s.id}/bookings`, { memberId: m.id });

  // Check-ins now (today), at the member's branch desk.
  for (const m of shuffle(members.filter((x) => !x.archived)).slice(0, int(8, 18)))
    await soft(m.desk.token, 'POST', '/attendance/check-in', { memberId: m.id, ...(m.branchId ? { branchId: m.branchId } : {}), override: undefined });

  // "I paid" from the member page, waiting for the desk.
  if (g.claims) {
    const std = opt('standard');
    for (const [i, m] of shuffle(members).slice(0, int(2, 4)).entries()) {
      const link = await soft(OWN, 'POST', `/members/${m.id}/page-link`, {});
      if (!link) continue;
      const tok = link.url.split('/').pop();
      const transfer = i % 2 === 1;
      await soft(
        null,
        'POST',
        '/portal/claims',
        {
          kind: 'RENEW',
          priceOptionId: std.id,
          amount: i === 2 ? std.basePrice - 1000 : (std.salePrice ?? std.basePrice),
          method: 'MTN_MOMO',
          ...(transfer ? { payerPhone: phone(), payerName: person().fullName } : { reference: String(int(31000000000, 31999999999)) }),
          paidAt: new Date(Date.now() - int(10, 600) * 60_000).toISOString(),
        },
        { 'X-Member-Link': tok },
      );
    }
  }

  // Custom message template.
  await soft(OWN, 'POST', '/message-templates', {
    name: 'Holiday hours',
    purpose: 'UTILITY',
    body: 'Hi {{firstName}}, {{gymName}} has special hours this holiday. See you soon!',
  });

  return summary;
}

// ---------- direct database access (SEED_DATABASE_URL) ----------
function seedDb() {
  const url = process.env.SEED_DATABASE_URL?.replace(/[?&]schema=[^&]*/, '');
  if (!url) throw new Error('Set SEED_DATABASE_URL to the database of the API at $API');
  return url;
}
const psql = (sql) => execFileSync('psql', [seedDb(), '-v', 'ON_ERROR_STOP=1', '-Atq', '-c', sql], { encoding: 'utf8' }).trim();
const INVITE_CODE = '246810';
function setInviteCode(token) {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  psql(`UPDATE invitations SET "codeHash" = encode(sha256(convert_to('invite:' || id || ':${INVITE_CODE}', 'UTF8')), 'hex') WHERE "tokenHash" = '${tokenHash}'`);
}

// ---------- check-in history (past 60 days) ----------
function backfillAttendance(tenantIds) {
  const ids = tenantIds.map((t) => `'${t}'::uuid`).join(',');
  const sql = `
    SELECT setseed(0.42);
    INSERT INTO attendance_records ("id","tenantId","branchId","memberId","subscriptionId","checkedInAt","checkedOutAt","method","allowed","status","message","visitCounted")
    SELECT gen_random_uuid(), s."tenantId", COALESCE(m."branchId", (SELECT b.id FROM branches b WHERE b."tenantId" = s."tenantId" ORDER BY b."createdAt" LIMIT 1)),
           s."memberId", s.id, v.at, v.at + make_interval(mins => 45 + floor(random() * 60)::int),
           (CASE WHEN random() < 0.35 THEN 'QR' ELSE 'MANUAL' END)::"AttendanceMethod", true, 'ACTIVE', p.name || ': welcome', false
    FROM subscriptions s
    JOIN members m ON m.id = s."memberId"
    JOIN membership_plans p ON p.id = s."planId"
    CROSS JOIN LATERAL (
      SELECT (d::date + make_interval(hours => (5 + floor(random() * 15))::int, mins => floor(random() * 60)::int)) AT TIME ZONE 'Africa/Kigali' AS at
      FROM generate_series(GREATEST(s."startDate", CURRENT_DATE - 60), LEAST(s."endDate", CURRENT_DATE - 1), interval '1 day') d
      WHERE random() < (0.15 + (abs(hashtext(m.id::text)) % 45) / 100.0)
    ) v
    WHERE s."tenantId" IN (${ids}) AND s.status = 'ACTIVE' AND s."pricingKind" = 'PERIOD';
    UPDATE members m SET "lastVisitAt" = x.last
    FROM (SELECT "memberId", max("checkedInAt") last FROM attendance_records WHERE "tenantId" IN (${ids}) GROUP BY 1) x
    WHERE m.id = x."memberId" AND (m."lastVisitAt" IS NULL OR m."lastVisitAt" < x.last);
    SELECT count(*) FROM attendance_records WHERE "tenantId" IN (${ids});`;
  return psql(sql);
}

seedDb(); // fail early without SEED_DATABASE_URL
const only = process.env.ONLY ? Number(process.env.ONLY) : null;
const out = [];
for (const [i, g] of GYMS.entries()) {
  if (only != null && only !== i) continue;
  console.log(`Seeding ${g.name}…`);
  const s = await seedGym(g, i);
  if (s) out.push(s);
}
if (out.length && process.env.SKIP_HISTORY !== '1')
  console.log(
    `Check-in history rows: ${backfillAttendance(out.map((s) => s.tenantId))
      .split('\n')
      .pop()}`,
  );
console.log(`\n${stats.calls} API calls, ${stats.failed} skipped`);
for (const [k, v] of [...stats.errors].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${v}× ${k}`);
console.log(JSON.stringify(out, null, 1));
