/**
 * Development seed: a platform admin and a demo gym with plans, members, memberships in every
 * state and payments. Safe to re-run: it removes and recreates the demo gym only.
 *
 *   pnpm --filter @gym/api seed
 */
import 'dotenv/config';
import type { DurationUnit } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { addDays, periodEndDate, todayInTimezone } from '../src/shared';
import { createPrismaClient } from '../src/prisma/client-factory';

const prisma = createPrismaClient();
const TZ = 'Africa/Kigali';
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

const FIRST = ['Aline', 'Jean', 'Claudine', 'Eric', 'Diane', 'Patrick', 'Grace', 'Olivier', 'Sandrine', 'Emmanuel', 'Josiane', 'Kevin', 'Esther', 'Fabrice', 'Ange', 'Thierry', 'Vanessa', 'Yves', 'Christine', 'Didier', 'Nadine', 'Samuel', 'Clarisse', 'Innocent', 'Brenda', 'Gilbert', 'Liliane', 'Moise', 'Ornella', 'Pacifique'];
const LAST = ['Uwase', 'Mugisha', 'Ingabire', 'Niyonzima', 'Mukamana', 'Habimana', 'Uwimana', 'Nkurunziza', 'Umutoni', 'Hakizimana', 'Iradukunda', 'Ndayisaba', 'Mutesi', 'Bizimana', 'Keza'];

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@gym.rw';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'admin12345';
  const demoPassword = 'demo12345';
  const hash = (p: string) => bcrypt.hash(p, 10);

  await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: { email: adminEmail, fullName: 'Platform Admin', passwordHash: await hash(adminPassword), isPlatformAdmin: true },
  });

  // Reset demo gyms (only the ones this seed creates).
  const DEMO_SLUGS = ['kigali-fit-demo', 'remera-iron-house-demo', 'musanze-peak-fitness-demo'];
  for (const old of await prisma.tenant.findMany({ where: { slug: { in: DEMO_SLUGS } } })) {
    await prisma.$transaction([
      prisma.auditLog.deleteMany({ where: { tenantId: old.id } }),
      prisma.payment.deleteMany({ where: { tenantId: old.id } }),
      prisma.subscription.deleteMany({ where: { tenantId: old.id } }),
      prisma.member.deleteMany({ where: { tenantId: old.id } }),
      prisma.membershipPlan.deleteMany({ where: { tenantId: old.id } }),
      prisma.invitation.deleteMany({ where: { tenantId: old.id } }),
      prisma.session.deleteMany({ where: { tenantId: old.id } }),
      prisma.staffMembership.deleteMany({ where: { tenantId: old.id } }),
      prisma.tenant.delete({ where: { id: old.id } }),
    ]);
  }

  // Two more public gyms (plans only) so the directory has something to show.
  const extraGyms = [
    {
      slug: 'remera-iron-house-demo',
      name: 'Remera Iron House (demo)',
      city: 'Kigali',
      address: 'KG 11 Ave, Remera, Kigali',
      tagline: 'Strength training and powerlifting coaching',
      description: 'A no-frills strength gym with free weights, squat racks and coached powerlifting sessions three evenings a week.',
      openingHours: 'Mon–Fri 05:30–22:00\nSat 07:00–18:00\nSun 08:00–13:00',
      plans: [
        { name: 'Day pass', price: 2500, durationValue: 1, durationUnit: 'DAY' as const, benefits: ['Full gym access'] },
        { name: 'Monthly', price: 25000, durationValue: 1, durationUnit: 'MONTH' as const, benefits: ['Full gym access', 'Program review'] },
        { name: 'Quarterly', price: 70000, durationValue: 3, durationUnit: 'MONTH' as const, benefits: ['Full gym access', 'Monthly program review'] },
      ],
    },
    {
      slug: 'musanze-peak-fitness-demo',
      name: 'Musanze Peak Fitness (demo)',
      city: 'Musanze',
      address: 'Main road, Musanze town',
      tagline: 'Cardio, classes and altitude training near the volcanoes',
      description: 'Group classes every morning, a full cardio floor and weekend hikes for members.',
      openingHours: 'Mon–Sat 06:00–21:00\nSun closed',
      plans: [
        { name: 'Weekly', price: 8000, durationValue: 1, durationUnit: 'WEEK' as const, benefits: ['Gym floor', 'Classes'] },
        { name: 'Monthly', price: 20000, durationValue: 1, durationUnit: 'MONTH' as const, benefits: ['Gym floor', 'Classes', 'Weekend hike'] },
      ],
    },
  ];

  const tenant = await prisma.tenant.create({
    data: {
      name: 'Kigali Fit (demo)',
      slug: 'kigali-fit-demo',
      address: 'KG 9 Ave, Kimihurura, Kigali',
      phone: '+250788000111',
      email: 'hello@kigalifit.rw',
      isListed: true,
      listingReview: 'APPROVED',
      city: 'Kigali',
      tagline: 'Modern gym floor, group classes and personal training',
      description:
        'Kigali Fit is a full-service gym in Kimihurura with a weights area, cardio floor, daily group classes and certified personal trainers. Pay with Mobile Money or cash at the desk.',
      openingHours: 'Mon–Fri 05:30–22:00\nSat 07:00–20:00\nSun 08:00–14:00',
    },
  });

  for (const g of extraGyms) {
    const { plans: gymPlans, ...profile } = g;
    const t = await prisma.tenant.create({
      data: { ...profile, phone: '+250788000222', email: `hello@${g.slug}.example`, isListed: true, listingReview: 'APPROVED' },
    });
    await prisma.membershipPlan.createMany({ data: gymPlans.map((p) => ({ ...p, tenantId: t.id })) });
  }

  const mkUser = async (email: string, fullName: string) =>
    prisma.user.upsert({ where: { email }, update: {}, create: { email, fullName, passwordHash: await hash(demoPassword) } });
  const owner = await mkUser('owner@demo.rw', 'Alice Mukeshimana');
  const reception = await mkUser('reception@demo.rw', 'Bosco Nshimiyimana');
  await prisma.staffMembership.createMany({
    data: [
      { tenantId: tenant.id, userId: owner.id, role: 'OWNER' },
      { tenantId: tenant.id, userId: reception.id, role: 'RECEPTIONIST' },
    ],
  });

  const planDefs: { name: string; price: number; v: number; u: DurationUnit; benefits: string[] }[] = [
    { name: 'Daily pass', price: 3000, v: 1, u: 'DAY', benefits: ['Gym floor'] },
    { name: 'Weekly', price: 12000, v: 1, u: 'WEEK', benefits: ['Gym floor'] },
    { name: 'Monthly', price: 30000, v: 1, u: 'MONTH', benefits: ['Gym floor', 'Group classes'] },
    { name: 'Quarterly', price: 80000, v: 3, u: 'MONTH', benefits: ['Gym floor', 'Group classes', 'Locker'] },
    { name: 'Annual', price: 280000, v: 1, u: 'YEAR', benefits: ['Gym floor', 'Group classes', 'Locker', '2 PT sessions'] },
  ];
  const plans = [];
  for (const p of planDefs) {
    plans.push(
      await prisma.membershipPlan.create({
        data: { tenantId: tenant.id, name: p.name, price: p.price, durationValue: p.v, durationUnit: p.u, benefits: p.benefits },
      }),
    );
  }
  const [, weekly, monthly, quarterly, annual] = plans;

  const today = todayInTimezone(TZ);
  let seq = 0;
  let receipt = 0;
  const methods = ['CASH', 'MTN_MOMO', 'MTN_MOMO', 'AIRTEL_MONEY', 'BANK_TRANSFER', 'CASH'] as const;

  // Scenarios: [plan, start offset in days from today, fraction paid]
  const scenarios: [typeof monthly, number, number][] = [
    [monthly, -10, 1], [monthly, -25, 1], [monthly, -27, 0.5], [monthly, -28, 1], [quarterly, -40, 1],
    [annual, -100, 1], [monthly, -3, 0], [weekly, -2, 1], [monthly, -45, 1], [monthly, -60, 1],
    [quarterly, -95, 1], [monthly, -15, 1], [monthly, -29, 1], [monthly, -35, 1], [annual, -200, 0.5],
    [monthly, -5, 1], [weekly, -10, 1], [monthly, -20, 1], [monthly, -26, 0], [quarterly, -10, 1],
    [monthly, -1, 1], [monthly, -70, 1], [monthly, -24, 1], [monthly, -8, 0.5],
  ];

  for (let i = 0; i < 30; i++) {
    seq++;
    const fullName = `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;
    const phone = `+25078${String(8100000 + i * 7919).slice(-7)}`;
    const scenario = scenarios[i];
    const regDate = addDays(today, scenario ? scenario[1] - 5 : -(i * 3));
    const member = await prisma.member.create({
      data: {
        tenantId: tenant.id,
        memberNumber: `M${String(seq).padStart(5, '0')}`,
        fullName,
        phone,
        gender: i % 2 ? 'MALE' : 'FEMALE',
        registrationDate: d(regDate),
        createdById: owner.id,
        email: i % 3 === 0 ? `${fullName.split(' ')[0].toLowerCase()}${i}@example.com` : null,
      },
    });
    if (!scenario) continue; // a few members never bought a membership
    const [plan, offset, fraction] = scenario;
    const start = addDays(today, offset);
    const end = periodEndDate(start, plan.durationValue, plan.durationUnit);
    const paid = Math.round(plan.price * fraction);
    const sub = await prisma.subscription.create({
      data: {
        tenantId: tenant.id,
        memberId: member.id,
        planId: plan.id,
        planName: plan.name,
        kind: 'NEW',
        startDate: d(start),
        endDate: d(end),
        listPrice: plan.price,
        price: plan.price,
        amountPaid: paid,
        createdById: reception.id,
      },
    });
    if (paid > 0) {
      receipt++;
      const payment = await prisma.payment.create({
        data: {
          tenantId: tenant.id,
          memberId: member.id,
          branchId: member.branchId,
          receiptNumber: `R${String(receipt).padStart(6, '0')}`,
          amount: paid,
          currency: 'RWF',
          method: methods[i % methods.length],
          reference: methods[i % methods.length] === 'CASH' ? null : `TX${100000 + i}`,
          paidAt: new Date(`${start}T09:30:00+02:00`),
          recordedById: reception.id,
        },
      });
      await prisma.paymentAllocation.create({
        data: { tenantId: tenant.id, paymentId: payment.id, subscriptionId: sub.id, amount: paid, createdById: reception.id },
      });
    }
  }
  await prisma.tenant.update({ where: { id: tenant.id }, data: { memberSeq: seq, receiptSeq: receipt } });

  console.log(`
Seed complete.
  Platform admin : ${adminEmail} / ${adminPassword}
  Demo gym owner : owner@demo.rw / ${demoPassword}
  Receptionist   : reception@demo.rw / ${demoPassword}
`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
