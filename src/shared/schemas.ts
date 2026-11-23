import { z } from 'zod';
import { SAAS_AREAS, SAAS_BILLING_MODES, SAAS_FEATURES, SAAS_INTERVALS, SAAS_PAYMENT_METHODS, SAAS_STATUSES } from './saas';
import { GYM_AMENITIES, LISTING_FILTERS, LISTING_REPORT_REASONS, POST_VISIBILITIES } from './gym-page';
import { LANGUAGES } from './languages';
import { plainToRichText, RICH_TEXT_MAX, richTextToPlain, sanitizeRichText } from './rich-text';
import { ASSIGNABLE_ROLES, PERMISSIONS } from './permissions';
import {
  CLASS_STATUSES,
  REMINDER_TRIGGERS,
  MESSAGE_CHANNELS,
  OUTBOUND_CHANNELS,
  PUSH_PLATFORMS,
  MESSAGE_PURPOSES,
  MESSAGE_STATUSES,
  TASK_PRIORITIES,
  TASK_REPEATS,
  TASK_STATUSES,
  EQUIPMENT_STATUSES,
  MAINTENANCE_STATUSES,
  MAINTENANCE_TYPES,
  EXPENSE_STATUSES,
  IMPORT_FIELDS,
  IMPORT_ROW_STATUSES,
  DOOR_POLICIES,
  BRANCH_STATUSES,
  COMMON_TIMEZONES,
  DURATION_UNITS,
  GENDERS,
  GROUP_STATUSES,
  GROUP_TYPES,
  DISCOUNT_SCOPES,
  DISCOUNT_STATUSES,
  DISCOUNT_VALUE_TYPES,
  PAYER_TYPES,
  PAYMENT_METHODS,
  PROMOTION_AUDIENCES,
  PROMOTION_STATES,
  PROMOTION_STATUSES,
  PRICING_KINDS,
  RENEWAL_MODES,
  SUPPORTED_CURRENCIES,
  TENANT_STATUSES,
} from './enums';
import { isCalendarDate } from './dates';
import { normalizePhone } from './phone';
import { TEMPLATE_KEYS, TEMPLATE_PLACEHOLDERS, unknownPlaceholders } from './message-templates';

const trimmed = (max = 200) => z.string().trim().max(max);
const optionalText = (max = 500) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

export const calendarDate = z
  .string()
  .refine(isCalendarDate, { message: 'Use a valid date (YYYY-MM-DD)' });

const optionalDate = z
  .union([calendarDate, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

export const phoneSchema = z
  .string({ required_error: 'Phone number is required' })
  .trim()
  .min(1, 'Phone number is required')
  .transform((v, ctx) => {
    const n = normalizePhone(v);
    if (!n) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid phone number, e.g. 0788 123 456' });
      return z.NEVER;
    }
    return n;
  });

const optionalPhone = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (!v) return null;
    const n = normalizePhone(v);
    if (!n) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid phone number' });
      return z.NEVER;
    }
    return n;
  });

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);
const optionalEmail = z
  .union([email, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

const password = z.string().min(8, 'Password must have at least 8 characters').max(200);
const timezone = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Unknown timezone' },
);

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);

// ---------- Auth & tenants ----------
export const registerGymSchema = z.object({
  gymName: trimmed(120).min(2, 'Gym name is required'),
  address: optionalText(300),
  gymPhone: phoneSchema,
  gymEmail: email,
  currency: z.enum(SUPPORTED_CURRENCIES).default('RWF'),
  timezone: timezone.default(COMMON_TIMEZONES[0]),
  ownerName: trimmed(120).min(2, 'Your name is required'),
  ownerEmail: email,
  password,
  /** The sign-up page's language: the gym's default language and (new account) the owner's. */
  language: z.enum(LANGUAGES).optional(),
});
export type RegisterGymInput = z.input<typeof registerGymSchema>;

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required').max(200),
  tenantId: z.string().uuid().optional(),
});

export const switchTenantSchema = z.object({ tenantId: z.string().uuid() });
/** POST /admin/tenants/:id/enter. reason: why GymPin support opens the gym (kept in the gym's activity log). */
export const enterSupportSchema = z.object({ reason: optionalText(200) }).default({});

/** `fullName` is needed only when the invited email has no account yet (see `hasAccount`). */
export const acceptInvitationSchema = z.object({
  fullName: trimmed(120).min(2, 'Your name is required').optional(),
  password: password.optional(),
  /** New accounts only: the 6-digit code emailed by POST /invitations/:token/send-code. */
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code').optional(),
});

/** How members can pay the gym directly (shown on their page). Turn `enabled` on to accept "I paid" claims. */
export const gymPaymentDetailsSchema = z.object({
  enabled: z.boolean().default(false),
  /** MTN MoMo merchant / pay code (dial *182*8*1*code#). */
  momoPayCode: optionalText(40),
  /** Merchant name shown after dialling the pay code (often not the MoMo number's name). */
  momoPayCodeName: optionalText(120),
  momoNumber: optionalPhone,
  momoName: optionalText(120),
  airtelNumber: optionalPhone,
  airtelName: optionalText(120),
  bankName: optionalText(120),
  bankAccount: optionalText(60),
  bankAccountName: optionalText(120),
  /** Extra words for members, e.g. "Use your member ID as the reference". */
  note: optionalText(500),
});

export const updateTenantSchema = z
  .object({
    name: trimmed(120).min(2),
    address: optionalText(300),
    phone: phoneSchema,
    email,
    currency: z.enum(SUPPORTED_CURRENCIES),
    timezone,
    renewalMode: z.enum(RENEWAL_MODES),
    expiringSoonDays: z.number().int().min(1).max(60),
    // Public profile
    isListed: z.boolean(),
    tagline: optionalText(120),
    description: optionalText(2000),
    city: optionalText(80),
    district: optionalText(120),
    sector: optionalText(120),
    countryCode: z.string().trim().toUpperCase().length(2, 'Use a 2-letter country code').nullable(),
    latitude: latitude.nullable(),
    longitude: longitude.nullable(),
    openingHours: optionalText(500),
    showPricesPublicly: z.boolean(),
    // Check-in at the door
    checkInWhenExpired: z.enum(DOOR_POLICIES),
    checkInWhenOwing: z.enum(DOOR_POLICIES),
    /** Outside the branch's opening hours or on a closed day. */
    checkInOutsideHours: z.enum(DOOR_POLICIES),
    /** Minutes before opening that already count as open (0–180). */
    checkInGraceMinutes: z.number().int().min(0).max(180),
    /** Members with the GymPin app get automatic messages as app notifications (free); WhatsApp/SMS when that fails. */
    pushFirst: z.boolean(),
    /** Members without their own language get messages in this one. */
    defaultLanguage: z.enum(LANGUAGES),
    /** How members pay the gym directly; shown on the member page. null removes it. */
    paymentDetails: gymPaymentDetailsSchema.nullable(),
  })
  .partial();

export const inviteStaffSchema = z.object({
  email,
  role: z.enum(ASSIGNABLE_ROLES),
  branchId: z.string().uuid().optional().nullable().transform((v) => v ?? null),
});

export const updateStaffSchema = z
  .object({
    role: z.enum(ASSIGNABLE_ROLES),
    grants: z.array(z.enum(PERMISSIONS)),
    revokes: z.array(z.enum(PERMISSIONS)),
    status: z.enum(['ACTIVE', 'DISABLED']),
    branchId: z.string().uuid().nullable(),
  })
  .partial();

/**
 * PATCH /admin/tenants/:id. ACTIVE restores the gym (cancels a planned stop or deletion).
 * SUSPENDED (stopped for now) / DEACTIVATED (archived): now, or at `at` (≤ 90 days; the owner is
 * warned at once and staff see it coming). notifyOwner: email the owners (default true).
 */
export const adminUpdateTenantSchema = z.object({
  status: z.enum(TENANT_STATUSES),
  reason: trimmed(500).min(3, 'Give a reason'),
  at: z.string().datetime({ offset: true }).nullable().optional(),
  notifyOwner: z.boolean().default(true),
});
/** POST /admin/tenants/:id/deletion: archived gyms only; deleted 30 days later unless cancelled. */
export const adminScheduleDeletionSchema = z.object({
  /** The gym's name, typed by the admin. */
  confirmName: z.string().trim().min(1, 'Type the gym’s name').max(200),
  reason: trimmed(500).min(3, 'Give a reason'),
  notifyOwner: z.boolean().default(true),
});
export const adminTenantListQuerySchema = z.object({
  status: z.enum(['all', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'planned', 'deleting', 'deleted']).default('all'),
});

// ---------- Plans ----------
export const planSchema = z.object({
  name: trimmed(100).min(2, 'Plan name is required'),
  description: optionalText(1000),
  price: z.number().int('Price must be a whole amount').min(0, 'Price cannot be negative').max(1_000_000_000_00),
  durationValue: z.number().int().min(1, 'Duration must be at least 1').max(3650),
  durationUnit: z.enum(DURATION_UNITS),
  benefits: z.array(trimmed(200).min(1)).max(30).default([]),
  restrictions: optionalText(1000),
  status: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE'),
  /** Show on the gym's public page. */
  isPublic: z.boolean().default(true),
});
/** price/duration on a plan edit the plan's default price option. */
export const updatePlanSchema = planSchema.partial();

const money = z.number().int('Use a whole amount').min(0, 'Cannot be negative').max(1_000_000_000_00);

/** Field problems for a (complete) price option; shared by create and update. */
export function priceOptionIssues(o: {
  pricingKind: (typeof PRICING_KINDS)[number];
  durationValue?: number | null;
  durationUnit?: string | null;
  visitLimit?: number | null;
  validityDays?: number | null;
  basePrice: number;
  salePrice?: number | null;
}): Record<string, string> {
  const e: Record<string, string> = {};
  if (o.pricingKind === 'PERIOD') {
    if (!o.durationValue) e.durationValue = 'Set how long this lasts';
    if (!o.durationUnit) e.durationUnit = 'Choose days, weeks, months or years';
  }
  if (o.pricingKind === 'VISIT_PACK') {
    if (!o.visitLimit) e.visitLimit = 'Set the number of visits';
    if (!o.validityDays) e.validityDays = 'Set how many days the pack is valid';
  }
  if (o.salePrice != null && o.salePrice > o.basePrice) e.salePrice = 'Sale price must not be above the normal price';
  return e;
}

const priceOptionFields = {
  label: trimmed(160).min(1, 'Give this option a name, e.g. "3 months"'),
  pricingKind: z.enum(PRICING_KINDS),
  durationValue: z.number().int().min(1).max(3650).nullable().optional(),
  durationUnit: z.enum(DURATION_UNITS).nullable().optional(),
  visitLimit: z.number().int().min(1).max(1000).nullable().optional(),
  validityDays: z.number().int().min(1).max(3650).nullable().optional(),
  basePrice: money,
  salePrice: money.nullable().optional(),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
};
export const priceOptionSchema = z.object(priceOptionFields).superRefine((v, ctx) => {
  for (const [path, message] of Object.entries(priceOptionIssues(v))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
});
export const updatePriceOptionSchema = z
  .object(priceOptionFields)
  .partial()
  .extend({ status: z.enum(['ACTIVE', 'ARCHIVED']).optional() });

// ---------- Members ----------
const memberFields = {
  fullName: trimmed(150).min(2, 'Full name is required'),
  phone: phoneSchema,
  email: optionalEmail,
  gender: z.enum(GENDERS).optional().nullable().transform((v) => v ?? null),
  dateOfBirth: optionalDate,
  address: optionalText(300),
  emergencyContactName: optionalText(150),
  emergencyContactPhone: optionalPhone,
  registrationDate: optionalDate,
  notes: optionalText(2000),
  /** Home branch. Omit on create to use the creator's branch (or the gym's only branch). */
  branchId: z.string().uuid().nullable().optional(),
  /** Language for their messages; null = the gym's default. */
  language: z.enum(LANGUAGES).nullable().optional(),
};

export const createMemberSchema = z.object({
  ...memberFields,
  /** Staff confirmed they want to register despite a member with the same phone. */
  confirmDuplicate: z.boolean().optional().default(false),
});
export type CreateMemberInput = z.input<typeof createMemberSchema>;

export const updateMemberSchema = z.object(memberFields).partial();

export const MEMBER_LIST_FILTERS = ['all', 'active', 'expiring', 'expired', 'suspended', 'upcoming', 'none', 'unpaid', 'archived'] as const;
export const memberListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(MEMBER_LIST_FILTERS).default('all'),
  planId: z.string().uuid().optional(),
  registeredFrom: calendarDate.optional(),
  registeredTo: calendarDate.optional(),
  branchId: z.string().uuid().optional(),
  /** Members currently in this group. */
  groupId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type MemberListQuery = z.infer<typeof memberListQuerySchema>;

export const checkDuplicateSchema = z.object({ phone: z.string().trim().min(1), excludeId: z.string().uuid().optional() });
export const mergeMembersSchema = z.object({
  duplicateId: z.string().uuid(),
  reason: trimmed(500).min(3, 'Give a reason'),
});
export const reasonSchema = z.object({ reason: trimmed(500).min(3, 'Give a reason') });
export const optionalReasonSchema = z.object({ reason: optionalText(500) });

// ---------- Payment fields (shared by payments and sales) ----------
const paymentMethodFields = {
  method: z.enum(PAYMENT_METHODS),
  methodOther: optionalText(60),
  /** MoMo transaction id, bank slip number… */
  reference: optionalText(120),
};
function refineMethod(v: { method: string; methodOther?: string | null }, ctx: z.RefinementCtx) {
  if (v.method === 'OTHER' && !v.methodOther) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['methodOther'], message: 'Describe the payment method' });
  }
}

/** Pay at the moment of sale (activation / renewal). */
export const salePaymentSchema = z
  .object({
    amount: z.number().int().min(1, 'Amount must be greater than zero'),
    ...paymentMethodFields,
    notes: optionalText(1000),
  })
  .superRefine(refineMethod);

// ---------- Subscriptions ----------
export const OVERLAP_RESOLUTIONS = ['START_AFTER', 'REPLACE', 'STACK'] as const;
export type OverlapResolution = (typeof OVERLAP_RESOLUTIONS)[number];

const subscriptionSaleFields = {
  /** Either a plan (its default price option is used) or a specific price option. */
  planId: z.string().uuid({ message: 'Choose a plan' }).optional(),
  priceOptionId: z.string().uuid().optional(),
  /** How to choose the start date. Defaults to the gym's renewal setting (day passes start today). */
  startMode: z.enum(['DEFAULT', 'IMMEDIATE', 'AFTER_CURRENT', 'CUSTOM']).default('DEFAULT'),
  startDate: calendarDate.optional(),
  /** Special price in minor units; requires a reason when it differs from the option price. */
  price: z.number().int().min(0).optional(),
  priceOverrideReason: optionalText(500),
  /** Who pays. Omit for the member (or, for group sales, the group's account); null forces the member. */
  billingAccountId: z.string().uuid().nullable().optional(),
  /** Discounts staff choose to apply. */
  discountIds: z
    .array(z.string().uuid())
    .max(5)
    .default([])
    .transform((ids) => [...new Set(ids)]),
  /** A promotion code given by the member. */
  promotionCode: z.string().trim().max(40).optional(),
  /** Also apply the group's default discount and code-free promotions (default true). */
  applyAutomaticDiscounts: z.boolean().default(true),
  /** Why the chosen discounts apply (kept on the discount lines). */
  discountReason: optionalText(500),
};

function refineSale(v: { planId?: string; priceOptionId?: string; startMode: string; startDate?: string }, ctx: z.RefinementCtx) {
  if (!v.planId && !v.priceOptionId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['planId'], message: 'Choose a plan' });
  if (v.startMode === 'CUSTOM' && !v.startDate) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['startDate'], message: 'Choose a start date' });
  }
}

export const createSubscriptionSchema = z
  .object({
    ...subscriptionSaleFields,
    /** Branch where it is sold; defaults to the member's branch. */
    branchId: z.string().uuid().optional(),
    /** Group the member is buying through (must be a current member of it). */
    memberGroupId: z.string().uuid().nullable().optional(),
    /** Money taken at the desk now. Paid by whoever pays for the membership; above the price is kept as credit. */
    payment: salePaymentSchema.optional(),
    /**
     * Pay from the payer's credit first. Credit settles what they already owe (oldest first),
     * then this membership; `payment` (if any) pays what is still owed on it.
     */
    useCredit: z.boolean().default(false),
    /**
     * What to do when the dates overlap another membership (a sale that overlaps fails with
     * 409 OVERLAP until one is chosen): START_AFTER moves the start to after them; REPLACE ends
     * them the day before this one starts (upgrades); STACK keeps both (needs a reason).
     * REPLACE and STACK need subscriptions.adjust.
     */
    onOverlap: z.enum(OVERLAP_RESOLUTIONS).optional(),
    /** Why this membership runs on top of another (STACK). */
    overlapReason: optionalText(500),
  })
  .superRefine(refineSale)
  .superRefine((v, ctx) => {
    if (v.onOverlap === 'STACK' && !v.overlapReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['overlapReason'], message: 'Say why both memberships should run together' });
    }
  });

/** Renew/activate a group's members in one go (e.g. the monthly list from a group organiser). */
export const groupSubscriptionsSchema = z
  .object({
    ...subscriptionSaleFields,
    /** Members to include; omit for everyone currently in the group. */
    memberIds: z
      .array(z.string().uuid())
      .min(1)
      .max(500)
      .transform((ids) => [...new Set(ids)])
      .optional(),
    /**
     * Same choice as a single sale, for members whose dates would overlap another membership:
     * START_AFTER, REPLACE or STACK (REPLACE / STACK need subscriptions.adjust). Without it those
     * members are skipped (OVERLAP). STACK also allows members who already renewed through the group.
     */
    onOverlap: z.enum(OVERLAP_RESOLUTIONS).optional(),
    /** Why these memberships run on top of others (STACK). */
    overlapReason: optionalText(500),
    /** @deprecated Use onOverlap: 'STACK'. True = STACK with a default reason. */
    allowStacking: z.boolean().default(false),
    /** Return what would happen without saving anything. */
    dryRun: z.boolean().default(false),
    /** Also bill the created memberships on one invoice to the paying account. */
    invoice: z
      .object({
        issue: z.boolean().default(true),
        dueDate: calendarDate.optional(),
        periodStart: calendarDate.optional(),
        periodEnd: calendarDate.optional(),
        notes: optionalText(2000),
      })
      .optional(),
  })
  .superRefine(refineSale)
  .superRefine((v, ctx) => {
    if (v.onOverlap === 'STACK' && !v.overlapReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['overlapReason'], message: 'Say why these memberships should run on top of others' });
    }
  });

export const createFreezeSchema = z.object({
  /** First frozen day (default today). */
  startDate: calendarDate.optional(),
  /** Last frozen day; omit for an open-ended freeze that is ended later. */
  endDate: calendarDate.nullable().optional(),
  reason: trimmed(500).min(3, 'Give a reason'),
});
/**
 * POST /subscriptions/:id/freezes/:freezeId/unfreeze-days: the member is NOT frozen on these days
 * (e.g. they came in). Shortens the freeze at either end, splits it in two when the days are in the
 * middle, or removes it when every day is unfrozen. The membership end moves back accordingly.
 */
export const unfreezeDaysSchema = z
  .object({
    from: calendarDate,
    /** Last day to unfreeze (default: just `from`). */
    to: calendarDate.optional(),
    reason: trimmed(500).min(3, 'Give a reason'),
  })
  .refine((v) => !v.to || v.to >= v.from, { path: ['to'], message: 'Must be on or after the first day' });

export const endFreezeSchema = z.object({
  /** Day the member is back (default today). The freeze covers the days before it. */
  returnDate: calendarDate.optional(),
});

export const billingAccountSchema = z.object({
  name: trimmed(180).min(2, 'Name is required'),
  payerType: z.enum(PAYER_TYPES),
  memberId: z.string().uuid().nullable().optional(),
  groupId: z.string().uuid().nullable().optional(),
  contactName: optionalText(180),
  contactPhone: optionalPhone,
  contactEmail: optionalEmail,
  address: optionalText(500),
  notes: optionalText(2000),
});
export const updateBillingAccountSchema = billingAccountSchema
  .omit({ payerType: true, memberId: true, groupId: true })
  .partial()
  .extend({ isActive: z.boolean().optional() });
export const billingAccountListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  payerType: z.enum(PAYER_TYPES).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/** GET /subscriptions/overlaps */
export const membershipOverlapQuerySchema = z.object({
  /** Also list overlaps where one side was stacked on purpose. */
  includeStacked: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Only overlaps that still run today or later. */
  currentOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const extendSubscriptionSchema = z.object({
  days: z.number().int().min(1).max(3650),
  reason: trimmed(500).min(3, 'Give a reason'),
});
export const adjustSubscriptionSchema = z.object({
  startDate: calendarDate.optional(),
  endDate: calendarDate,
  reason: trimmed(500).min(3, 'Give a reason'),
});

// ---------- Payments ----------
export const allocationInputSchema = z.object({
  subscriptionId: z.string().uuid(),
  amount: z.number().int().min(1, 'Amount must be greater than zero'),
});
const allocationList = z
  .array(allocationInputSchema)
  .min(1)
  .max(200)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((a, i) => {
      if (seen.has(a.subscriptionId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, 'subscriptionId'], message: 'Listed twice' });
      seen.add(a.subscriptionId);
    });
  });

export const createPaymentSchema = z
  .object({
    /** Payer: a member, or a billing account (company / group organiser). Exactly one. */
    memberId: z.string().uuid().optional(),
    billingAccountId: z.string().uuid().optional(),
    amount: z.number().int().min(1, 'Amount must be greater than zero'),
    ...paymentMethodFields,
    paidAt: z.string().datetime({ offset: true }).optional(),
    notes: optionalText(1000),
    /** Branch where the money was received; defaults to the member's branch. */
    branchId: z.string().uuid().optional(),
    /** Pay towards this membership (up to what it still owes; the rest is kept as credit). */
    subscriptionId: z.string().uuid().optional(),
    /** Exactly what the payment covers. Anything not allocated is kept as credit. */
    allocations: allocationList.optional(),
    /** With no subscriptionId/allocations: settle the payer's oldest unpaid memberships first (default true). */
    autoAllocate: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    refineMethod(v, ctx);
    if (!!v.memberId === !!v.billingAccountId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['memberId'], message: 'Choose who paid: a member or a billing account' });
    }
    if (v.subscriptionId && v.allocations) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allocations'], message: 'Use subscriptionId or allocations, not both' });
    }
    if (v.allocations && v.allocations.reduce((s, a) => s + a.amount, 0) > v.amount) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allocations'], message: 'Allocations add up to more than the payment' });
    }
  });

export const updatePaymentSchema = z
  .object({
    reference: optionalText(120),
    notes: optionalText(1000),
    methodOther: optionalText(60),
  })
  .partial();

/** Put unallocated money (credit) of a payment towards memberships. */
export const allocatePaymentSchema = z
  .object({
    allocations: allocationList.optional(),
    /** Settle the payer's oldest unpaid memberships with what is left. */
    auto: z.boolean().default(false),
  })
  .refine((v) => !!v.allocations !== v.auto, { message: 'Give allocations or auto: true', path: ['allocations'] });

/** Take money off a membership and keep it as the payer's credit. */
export const unallocatePaymentSchema = z.object({
  subscriptionId: z.string().uuid(),
  /** Default: everything still allocated (not refunded) to that membership. */
  amount: z.number().int().min(1).optional(),
  reason: trimmed(500).min(3, 'Give a reason'),
});

/** Settle a payer's unpaid memberships from their credit. */
export const applyCreditSchema = z
  .object({ memberId: z.string().uuid().optional(), billingAccountId: z.string().uuid().optional() })
  .refine((v) => !!v.memberId !== !!v.billingAccountId, { message: 'Choose a member or a billing account', path: ['memberId'] });

export const refundPaymentSchema = z
  .object({
    amount: z.number().int().min(1, 'Amount must be greater than zero'),
    ...paymentMethodFields,
    reason: trimmed(500).min(3, 'Give a reason'),
  })
  .superRefine(refineMethod);

export const approveRefundSchema = z
  .object({
    /** How the money was handed back, if different from the request. */
    method: z.enum(PAYMENT_METHODS).optional(),
    methodOther: optionalText(60),
    reference: optionalText(120),
    note: optionalText(500),
  })
  .partial()
  .superRefine((v, ctx) => {
    if (v.method === 'OTHER' && !v.methodOther) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['methodOther'], message: 'Describe the payment method' });
    }
  });

export const refundListQuerySchema = z.object({
  status: z.enum(['REQUESTED', 'REJECTED', 'COMPLETED']).optional(),
  paymentId: z.string().uuid().optional(),
  memberId: z.string().uuid().optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const paymentListQuerySchema = z.object({
  memberId: z.string().uuid().optional(),
  billingAccountId: z.string().uuid().optional(),
  subscriptionId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  /** Receipt number or reference. */
  q: z.string().trim().max(100).optional(),
  /** Only payments with money not yet put towards a membership. */
  hasCredit: z.enum(['true', 'false']).optional().transform((v) => (v == null ? undefined : v === 'true')),
  includeReversed: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------- Invoices ----------
const invoiceFields = {
  /** Billing period shown on the invoice (e.g. the month). Also limits which memberships are picked. */
  periodStart: calendarDate.nullable().optional(),
  periodEnd: calendarDate.nullable().optional(),
  /** Pay by. Default when issued: 7 days after issue. */
  dueDate: calendarDate.nullable().optional(),
  notes: optionalText(2000),
  branchId: z.string().uuid().nullable().optional(),
};
function refinePeriod(v: { periodStart?: string | null; periodEnd?: string | null }, ctx: z.RefinementCtx) {
  if (v.periodStart && v.periodEnd && v.periodEnd < v.periodStart) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['periodEnd'], message: 'End must be on or after the start' });
  }
}
const subscriptionIdList = z
  .array(z.string().uuid())
  .min(1)
  .max(500)
  .transform((ids) => [...new Set(ids)]);

export const createInvoiceSchema = z
  .object({
    /** Bill to: a billing account (company / group organiser) or a member. Exactly one. */
    billingAccountId: z.string().uuid().optional(),
    memberId: z.string().uuid().optional(),
    /** Memberships to bill. Default: the payer's unpaid memberships not on another invoice
     *  (starting within the period, if one is given). */
    subscriptionIds: subscriptionIdList.optional(),
    /** Issue straight away instead of saving a draft. */
    issue: z.boolean().default(false),
    ...invoiceFields,
  })
  .superRefine((v, ctx) => {
    if (!!v.billingAccountId === !!v.memberId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['billingAccountId'], message: 'Bill a billing account or a member' });
    }
    refinePeriod(v, ctx);
  });

export const updateInvoiceSchema = z.object(invoiceFields).partial().superRefine(refinePeriod);
export const addInvoiceLinesSchema = z.object({ subscriptionIds: subscriptionIdList });
export const issueInvoiceSchema = z.object({ dueDate: calendarDate.optional() });

export const payInvoiceSchema = z
  .object({
    amount: z.number().int().min(1, 'Amount must be greater than zero'),
    ...paymentMethodFields,
    paidAt: z.string().datetime({ offset: true }).optional(),
    notes: optionalText(1000),
  })
  .superRefine(refineMethod);

export const invoiceListQuerySchema = z.object({
  status: z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID']).optional(),
  /** Issued, not fully paid, past the due date. */
  overdue: z.enum(['true', 'false']).optional().transform((v) => (v == null ? undefined : v === 'true')),
  /** Issued and not fully paid. */
  open: z.enum(['true', 'false']).optional().transform((v) => (v == null ? undefined : v === 'true')),
  billingAccountId: z.string().uuid().optional(),
  memberId: z.string().uuid().optional(),
  /** Invoice number. */
  q: z.string().trim().max(50).optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------- Attendance ----------
/** POST /attendance/check-in: a member id (search) or a scanned QR code. */
export const checkInSchema = z
  .object({
    memberId: z.string().uuid().optional(),
    qr: z.string().trim().min(8).max(200).optional(),
    /** Where; defaults to the member's branch. */
    branchId: z.string().uuid().optional(),
    /** How they were found (QR is set automatically when `qr` is sent). */
    method: z.enum(['MANUAL', 'KIOSK']).default('MANUAL'),
    /** Let in although the gym's rules block (needs attendance.override). */
    override: z.object({ reason: trimmed(500).min(3, 'Give a reason') }).optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.memberId === !v.qr) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['memberId'], message: 'Send a member or a QR code' });
  });

/** GET /attendance/status: a member id or a QR code. */
export const doorStatusQuerySchema = z
  .object({
    memberId: z.string().uuid().optional(),
    qr: z.string().trim().min(8).max(200).optional(),
    /** The desk's branch (opening hours); default the member's home branch. */
    branchId: z.string().uuid().optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.memberId === !v.qr) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['memberId'], message: 'Send a member or a QR code' });
  });

/** GET /attendance. Default: today. */
export const attendanceListQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  memberId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  /** allowed (counted visits), refused, voided (undone), or all. */
  result: z.enum(['all', 'allowed', 'refused', 'voided']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------- Spreadsheet import ----------
const importMappingShape = Object.fromEntries(IMPORT_FIELDS.map((f) => [f, z.string().max(255).nullable().optional()])) as Record<
  (typeof IMPORT_FIELDS)[number],
  z.ZodOptional<z.ZodNullable<z.ZodString>>
>;

/** What to do with a plan name found in the sheet. */
export const importPlanChoiceSchema = z
  .object({
    /** The name as written in the sheet (matched ignoring case). */
    name: z.string().trim().max(160),
    /** EXISTING: use planId; CREATE: make a plan with this name; IMPORTED: the generic "Imported membership". */
    action: z.enum(['EXISTING', 'CREATE', 'IMPORTED']),
    planId: z.string().uuid().optional(),
    /** For CREATE: its price (else the sheet's price, else 0) and length (used when a row has no end date). */
    price: z.number().int().min(0).optional(),
    durationValue: z.number().int().min(1).max(3650).optional(),
    durationUnit: z.enum(DURATION_UNITS).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'EXISTING' && !v.planId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['planId'], message: 'Choose the plan' });
    if (v.action === 'CREATE' && (!v.durationValue || !v.durationUnit)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['durationValue'], message: 'Give the plan a length' });
    }
  });

/** PUT /imports/:id/mapping: which column holds which field, and how to read it. Validates every row. */
export const importMappingSchema = z.object({
  /** field → column header (null / missing = not in the file). fullName and phone are required. */
  mapping: z.object(importMappingShape).refine((m) => !!m.fullName && !!m.phone, { message: 'Choose the columns for name and phone' }),
  /** How to read dates like 05/03/2025: DMY (5 March, default), MDY (May 3) or YMD. */
  dateOrder: z.enum(['DMY', 'MDY', 'YMD']).default('DMY'),
  /** Rows whose phone already belongs to a member (or appears earlier in the file). */
  duplicates: z.enum(['SKIP', 'IMPORT']).default('SKIP'),
  /** Branch for rows without one (default: the gym's only branch). */
  branchId: z.string().uuid().nullable().optional(),
  /** Choices for plan names in the sheet. Names that match an active plan are used automatically. */
  plans: z.array(importPlanChoiceSchema).max(200).default([]),
});

export const importRowsQuerySchema = z.object({
  status: z.enum([...IMPORT_ROW_STATUSES, 'PROBLEMS']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** PATCH /imports/:id/rows/:rowNumber: fix cells (field → text, as you would type it in the sheet), skip, or include again. */
export const importRowUpdateSchema = z.object({
  values: z.record(z.enum(IMPORT_FIELDS), z.string().max(500).nullable()).optional(),
  skip: z.boolean().optional(),
});

// ---------- Expenses ----------
export const expenseCategorySchema = z.object({ name: trimmed(120).min(2, 'Category name is required') });
export const updateExpenseCategorySchema = z.object({ name: trimmed(120).min(2), isActive: z.boolean() }).partial();

const expenseFields = {
  description: trimmed(240).min(2, 'Say what it was for'),
  amount: money.refine((v) => v > 0, 'Amount must be greater than zero'),
  /** The day the cost belongs to; default today. */
  expenseDate: calendarDate.optional(),
  categoryId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  vendorName: optionalText(180),
  notes: optionalText(2000),
};

/**
 * POST /expenses. With expenses.manage it is APPROVED, or PAID when `paid` is sent. Without it
 * (desk staff, petty cash) it is DRAFT until approved — `paid` is then recorded on approval.
 */
export const createExpenseSchema = z.object({
  ...expenseFields,
  /** Already paid: how and when (default now). */
  paid: z
    .object({
      method: z.enum(PAYMENT_METHODS),
      reference: optionalText(120),
      paidAt: z.string().datetime({ offset: true }).optional(),
    })
    .optional(),
});

export const updateExpenseSchema = z
  .object({
    description: expenseFields.description,
    amount: expenseFields.amount,
    expenseDate: calendarDate,
    categoryId: z.string().uuid().nullable(),
    branchId: z.string().uuid().nullable(),
    vendorName: optionalText(180),
    notes: optionalText(2000),
  })
  .partial();

/** POST /expenses/:id/pay (expenses.manage): marks a DRAFT or APPROVED expense paid. */
export const payExpenseSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  reference: optionalText(120),
  paidAt: z.string().datetime({ offset: true }).optional(),
});

/** GET /expenses. Dates filter expenseDate; default this month so far. */
export const expenseListQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  status: z.enum([...EXPENSE_STATUSES, 'all']).default('all'),
  categoryId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** GET /reports/profit: revenue − paid expenses over a period (default this month so far). */
export const profitReportQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  groupBy: z.enum(['month', 'category', 'branch']).default('month'),
  branchId: z.string().uuid().optional(),
});

// ---------- Equipment ----------
const equipmentFields = {
  name: trimmed(180).min(2, 'Name is required'),
  /** Free text, e.g. "Cardio", "Strength", "Air conditioning". */
  category: optionalText(120),
  brand: optionalText(120),
  model: optionalText(120),
  serialNumber: optionalText(120),
  branchId: z.string().uuid().nullable().optional(),
  purchaseDate: optionalDate,
  purchaseCost: money.nullable().optional(),
  warrantyExpiresOn: optionalDate,
  /** Routine service every N days; next due is worked out from the last routine service. */
  serviceIntervalDays: z.number().int().min(1).max(3650).nullable().optional(),
  /** Set the first due date yourself (default: today + interval). */
  nextServiceDue: optionalDate,
  notes: optionalText(2000),
};
export const equipmentSchema = z.object(equipmentFields);
export const updateEquipmentSchema = z
  .object({
    ...equipmentFields,
    /** ACTIVE / OUT_OF_ORDER / RETIRED (retiring keeps the history). */
    status: z.enum(EQUIPMENT_STATUSES),
  })
  .partial();

export const equipmentListQuerySchema = z.object({
  status: z.enum([...EQUIPMENT_STATUSES, 'all', 'in_use']).default('in_use'),
  branchId: z.string().uuid().optional(),
  category: z.string().trim().max(120).optional(),
  q: z.string().trim().max(100).optional(),
  /** Only equipment whose routine service is due within 7 days or overdue. */
  serviceDue: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

/** POST /equipment/:id/faults (equipment.report): something is wrong with it. */
export const reportFaultSchema = z.object({
  description: trimmed(2000).min(3, 'Say what is wrong'),
  /** Can't be used until fixed (default true). */
  outOfOrder: z.boolean().default(true),
});

/** POST /equipment/:id/maintenance (equipment.manage): plan a service, inspection or repair. */
export const scheduleMaintenanceSchema = z.object({
  type: z.enum(MAINTENANCE_TYPES),
  description: trimmed(2000).min(3, 'Describe the work'),
  scheduledFor: calendarDate.optional(),
});

/**
 * POST /maintenance/:id/complete. With a cost, `expense` records it as an expense in the same step
 * (PAID with expenses.manage, else waiting for approval). The equipment is back in use unless
 * `backInService` is false or another repair is still open.
 */
export const completeMaintenanceSchema = z.object({
  completedOn: calendarDate.optional(),
  resolution: optionalText(2000),
  cost: money.nullable().optional(),
  vendorName: optionalText(180),
  performedBy: optionalText(180),
  backInService: z.boolean().default(true),
  expense: z
    .object({
      method: z.enum(PAYMENT_METHODS),
      reference: optionalText(120),
      /** Default: the gym's "Maintenance & repairs" category, if it has one. */
      categoryId: z.string().uuid().nullable().optional(),
    })
    .optional(),
});

export const maintenanceListQuerySchema = z.object({
  status: z.enum([...MAINTENANCE_STATUSES, 'all']).default('OPEN'),
  type: z.enum(MAINTENANCE_TYPES).optional(),
  equipmentId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------- Tasks ----------
const taskFields = {
  title: trimmed(180).min(2, 'Give the task a title'),
  description: optionalText(4000),
  /** Staff id (GET /staff). Assigning someone else needs tasks.manage; omit to take it yourself. */
  assignedToId: z.string().uuid().nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).default('NORMAL'),
  dueDate: optionalDate,
  /** Repeats need a due date; completing one creates the next. */
  repeat: z.enum(TASK_REPEATS).default('NONE'),
  branchId: z.string().uuid().nullable().optional(),
  memberId: z.string().uuid().nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
};
export const createTaskSchema = z.object(taskFields).superRefine((v, ctx) => {
  if (v.repeat !== 'NONE' && !v.dueDate) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dueDate'], message: 'A repeating task needs a due date' });
});

/** PATCH /tasks/:id. Status here moves between TODO / IN_PROGRESS / BLOCKED (and reopens a completed task). */
export const updateTaskSchema = z
  .object({
    title: taskFields.title,
    description: taskFields.description,
    assignedToId: z.string().uuid().nullable(),
    priority: z.enum(TASK_PRIORITIES),
    dueDate: optionalDate,
    repeat: z.enum(TASK_REPEATS),
    branchId: z.string().uuid().nullable(),
    memberId: z.string().uuid().nullable(),
    equipmentId: z.string().uuid().nullable(),
    status: z.enum(['TODO', 'IN_PROGRESS', 'BLOCKED']),
    /** Why it is blocked (with status BLOCKED). */
    blockedReason: optionalText(1000),
  })
  .partial();

export const completeTaskSchema = z.object({ note: optionalText(2000) });

/** GET /tasks. Without tasks.manage only your own (assigned to or created by you). */
export const taskListQuerySchema = z.object({
  /** open = TODO, IN_PROGRESS, BLOCKED. */
  status: z.enum([...TASK_STATUSES, 'open', 'all']).default('open'),
  /** "me", "unassigned" or a staff id. */
  assignedTo: z.union([z.literal('me'), z.literal('unassigned'), z.string().uuid()]).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  /** overdue, today, week (next 7 days incl. today), none (no due date). */
  due: z.enum(['overdue', 'today', 'week', 'none']).optional(),
  memberId: z.string().uuid().optional(),
  equipmentId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------- Messaging ----------
const messageContent = {
  channel: z.enum(MESSAGE_CHANNELS),
  /** Free text. WhatsApp only delivers free text within 24 h of the member writing to you — otherwise use a template. */
  body: z.string().trim().min(1).max(1600).optional(),
  /** WhatsApp template (Twilio Content SID, "HX…") with its variables {"1": "12/1", "2": "3pm"}. */
  contentSid: z.string().trim().regex(/^HX[0-9a-fA-F]{32}$/, 'Use a Twilio Content SID (HX…)').optional(),
  variables: z.record(z.string().regex(/^\d{1,2}$/), z.string().max(500)).optional(),
};
function refineMessage(v: { channel: string; body?: string; contentSid?: string }, ctx: z.RefinementCtx) {
  if (!v.body && !v.contentSid) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['body'], message: 'Write a message or choose a template' });
  if (v.body && v.contentSid) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['contentSid'], message: 'Send either text or a template' });
  if (v.contentSid && v.channel !== 'WHATSAPP') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['contentSid'], message: 'Templates are for WhatsApp' });
}

/** POST /members/:id/messages: text, a WhatsApp template, or one of the gym's templates (templateKey [+ templateName for CUSTOM]). */
export const sendMemberMessageSchema = z
  .object({
    ...messageContent,
    templateKey: z.enum(TEMPLATE_KEYS).optional(),
    templateName: z.string().trim().max(120).optional(),
    /** MARKETING needs messages.marketing and the member's marketing opt-in. Templates use their own purpose. */
    purpose: z.enum(MESSAGE_PURPOSES).default('UTILITY'),
  })
  .superRefine((v, ctx) => {
    if (v.templateKey) {
      if (v.body || v.contentSid) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['templateKey'], message: 'Send a template or text, not both' });
      if (v.templateKey === 'CUSTOM' && !v.templateName) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['templateName'], message: 'Choose the template' });
      return;
    }
    refineMessage(v, ctx);
  });

const templateBody = z
  .string()
  .trim()
  .min(2, 'Write the message')
  .max(1000)
  .superRefine((b, ctx) => {
    const bad = unknownPlaceholders(b);
    if (bad.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Unknown placeholder${bad.length > 1 ? 's' : ''}: ${bad.map((p) => `{{${p}}}`).join(', ')}` });
  });
const whatsappTemplate = {
  /** Approved WhatsApp template; null clears it. */
  whatsappContentSid: z.string().trim().regex(/^HX[0-9a-fA-F]{32}$/, 'Use a Twilio Content SID (HX…)').nullable().optional(),
  /** Placeholder for each WhatsApp variable in order: ["firstName", "validUntil"] fills {{1}}, {{2}}. */
  whatsappVariables: z
    .array(z.string().refine((p) => p in TEMPLATE_PLACEHOLDERS, 'Unknown placeholder'))
    .max(10)
    .nullable()
    .optional(),
};

/** PUT /message-templates/:key — edit a built-in message. */
/** PUT /message-templates/:key — the text for one language; isActive switches the message on/off in every language. */
export const updateBuiltinTemplateSchema = z.object({ language: z.enum(LANGUAGES).default('en'), body: templateBody.optional(), isActive: z.boolean().optional(), ...whatsappTemplate });

/** ?language= on GET /message-templates and DELETE /message-templates/:key. */
export const templateLanguageQuerySchema = z.object({ language: z.enum(LANGUAGES).optional() });

/** POST /message-templates — a gym's own template. */
export const customTemplateSchema = z.object({
  name: trimmed(120).min(2, 'Name the template'),
  body: templateBody,
  purpose: z.enum(MESSAGE_PURPOSES).default('UTILITY'),
  /** The same name in another language = that language's text of this template. */
  language: z.enum(LANGUAGES).default('en'),
  ...whatsappTemplate,
});
export const updateCustomTemplateSchema = z.object({
  name: trimmed(120).min(2),
  body: templateBody,
  purpose: z.enum(MESSAGE_PURPOSES),
  isActive: z.boolean(),
  language: z.enum(LANGUAGES),
  ...whatsappTemplate,
}).partial();

const reminderFields = {
  trigger: z.enum(REMINDER_TRIGGERS),
  /** EXPIRING: days before the end (0 = last day); EXPIRED: days after (1 = the day after); INACTIVE: days without a visit; BALANCE_DUE: repeat every N days. */
  days: z.number().int().min(0).max(365).default(0),
  channel: z.enum(MESSAGE_CHANNELS).default('WHATSAPP'),
  smsFallback: z.boolean().default(true),
  /** Another template than the trigger's built-in one (CUSTOM needs templateName). */
  templateKey: z.enum(TEMPLATE_KEYS).nullable().optional(),
  templateName: z.string().trim().max(120).nullable().optional(),
  sendHour: z.number().int().min(0).max(23).default(9),
  isActive: z.boolean().default(true),
};
function refineReminder(v: { trigger?: string; days?: number; templateKey?: string | null; templateName?: string | null }, ctx: z.RefinementCtx) {
  if ((v.trigger === 'BALANCE_DUE' || v.trigger === 'INACTIVE') && v.days !== undefined && v.days < 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['days'], message: 'At least 1 day' });
  }
  if (v.templateKey === 'CUSTOM' && !v.templateName) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['templateName'], message: 'Choose the template' });
}
/** POST /reminder-rules (settings.manage) */
export const reminderRuleSchema = z.object(reminderFields).superRefine(refineReminder);
/** PATCH /reminder-rules/:id (trigger cannot change) */
export const updateReminderRuleSchema = z
  .object({
    days: z.number().int().min(0).max(365),
    channel: z.enum(MESSAGE_CHANNELS),
    smsFallback: z.boolean(),
    templateKey: z.enum(TEMPLATE_KEYS).nullable(),
    templateName: z.string().trim().max(120).nullable(),
    sendHour: z.number().int().min(0).max(23),
    isActive: z.boolean(),
  })
  .partial()
  .superRefine(refineReminder);

/** POST /reminder-rules/starter-set */
export const reminderStarterSchema = z.object({ channel: z.enum(MESSAGE_CHANNELS).default('WHATSAPP') });

/** POST /reminders/run: send what is due now (ignores the send hour), or only list it with dryRun. */
export const runRemindersSchema = z.object({
  dryRun: z.boolean().default(false),
  ruleId: z.string().uuid().optional(),
});

/** POST /message-templates/preview: render a text (or a saved template) for a member, or with sample values. */
export const templatePreviewSchema = z.object({
  body: z.string().max(1000).optional(),
  templateKey: z.enum(TEMPLATE_KEYS).optional(),
  templateName: z.string().trim().max(120).optional(),
  memberId: z.string().uuid().optional(),
  /** Default: the member's language (with memberId), else the gym's. */
  language: z.enum(LANGUAGES).optional(),
});

/** POST /messaging/test (settings.manage): send to any number to check the setup. */
export const testMessageSchema = z.object({ ...messageContent, to: phoneSchema }).superRefine(refineMessage);

/** PUT /members/:id/consents */
export const memberConsentSchema = z.object({
  channel: z.enum(MESSAGE_CHANNELS),
  utility: z.boolean().optional(),
  marketing: z.boolean().optional(),
});

export const messageListQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  memberId: z.string().uuid().optional(),
  channel: z.enum(OUTBOUND_CHANNELS).optional(),
  status: z.enum(MESSAGE_STATUSES).optional(),
  kind: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------- Member page (pay the gym, then claim) ----------
/** Methods a member can pay the gym with remotely. */
export const CLAIM_METHODS = ['MTN_MOMO', 'AIRTEL_MONEY', 'BANK_TRANSFER'] as const;

/** POST /members/:id/page-link/send */
export const sendMemberPageLinkSchema = z.object({ channel: z.enum(MESSAGE_CHANNELS).default('WHATSAPP') });

/** POST /portal/preview — what a renewal would cost and when it would run. */
/** How far ahead a member may start a membership they pay for from the app / member page. */
export const MEMBER_START_AHEAD_DAYS = 90;

export const portalPreviewSchema = z
  .object({
    planId: z.string().uuid().optional(),
    priceOptionId: z.string().uuid().optional(),
    promotionCode: z.string().trim().max(40).optional(),
    /** Start on this day (today … +90 days, must not overlap another membership); omit = after the current one. */
    startDate: calendarDate.optional(),
  })
  .refine((v) => v.planId || v.priceOptionId, { message: 'Choose a plan', path: ['planId'] });

/**
 * POST /portal/renew-with-credit — the member's credit covers the whole price (preview
 * credit.toThis === price): the membership is made at once, no payment and no staff check.
 * `expectedPrice` is the preview's price; a different price now is 409 PRICE_CHANGED.
 */
export const portalCreditRenewSchema = z
  .object({
    planId: z.string().uuid().optional(),
    priceOptionId: z.string().uuid().optional(),
    promotionCode: z.string().trim().max(40).optional(),
    startDate: calendarDate.optional(),
    expectedPrice: z.number().int().min(0),
  })
  .refine((v) => v.planId || v.priceOptionId, { message: 'Choose a plan', path: ['planId'] });

/**
 * POST /portal/claims — "I paid": the member paid the gym directly. A MoMo Pay / bank payment has a
 * transaction ID; a plain MoMo/Airtel transfer to a number does not, so then the sender's number
 * (and the exact time) is what staff match against the gym's own "You have received…" message.
 */
export const portalClaimSchema = z
  .object({
    /** RENEW = for a membership (planId / priceOptionId); BALANCE = towards what they owe. */
    kind: z.enum(['RENEW', 'BALANCE']),
    planId: z.string().uuid().optional(),
    priceOptionId: z.string().uuid().optional(),
    promotionCode: z.string().trim().max(40).optional(),
    /** RENEW: start on this day (as in the preview); omit = after the current membership. */
    startDate: calendarDate.optional(),
    amount: z.number().int().min(1, 'Enter the amount you paid'),
    method: z.enum(CLAIM_METHODS),
    /** Transaction ID (TxId / TransactionId) from the payment message, when it has one. */
    reference: z
      .string()
      .trim()
      .max(120)
      .optional()
      .nullable()
      .transform((v) => v || null)
      .refine((v) => v == null || v.length >= 4, 'Enter the full transaction ID'),
    /** Number the money was sent from (prefill with the member's phone). Required without a reference. */
    payerPhone: optionalPhone,
    /** Name on the sending account, if not the member's (e.g. a relative paid). */
    payerName: optionalText(80),
    /** When they paid, with the time from the payment message (within the last 30 days). */
    paidAt: z.string({ required_error: 'Enter when you paid' }).datetime({ offset: true, message: 'Enter the date and time from your payment message' }),
    note: optionalText(500),
    /**
     * RENEW: part is paid from their credit (preview credit.toThis), `amount` is the rest. The
     * credit is applied when staff confirm (what they already owe is settled first).
     */
    useCredit: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.useCredit && v.kind !== 'RENEW') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['useCredit'], message: 'Credit is used on a membership' });
    if (v.kind === 'RENEW' && !v.planId && !v.priceOptionId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['planId'], message: 'Choose a plan' });
    if (v.kind === 'BALANCE' && (v.planId || v.priceOptionId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['planId'], message: 'A balance payment has no plan' });
    if (!v.reference && !v.payerPhone) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['payerPhone'], message: 'Enter the number you paid from, or the transaction ID' });
    }
  });

export const claimListQuerySchema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'all']).default('PENDING'),
  memberId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** POST /payment-claims/:id/confirm — staff may correct the amount after checking their statement. */
export const confirmClaimSchema = z.object({
  amount: z.number().int().min(1).optional(),
  /** Transaction ID from the gym's own message (e.g. "FT Id: 31894822486"); recorded on the payment. */
  reference: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
  /** Tell the member by WhatsApp / SMS (default true). */
  notify: z.boolean().default(true),
  /** RENEW: start the membership on another day than the member chose (e.g. that date is now taken). */
  startDate: calendarDate.optional(),
});

/** POST /payment-claims/:id/reject */
export const rejectClaimSchema = z.object({
  reason: trimmed(300).min(3, 'Say why, e.g. "No payment with this transaction ID"'),
  notify: z.boolean().default(true),
});

// ---------- Classes ----------
export const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour), e.g. 06:00');
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #E11D48');

export const gymClassSchema = z.object({
  name: trimmed(160).min(2, 'Class name is required'),
  description: optionalText(2000),
  branchId: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  /** Places per session; null = no limit. */
  defaultCapacity: z.number().int().min(1).max(1000).nullable().optional().transform((v) => v ?? null),
  defaultDurationMinutes: z.number().int().min(5).max(1440).default(60),
  color: hexColor.nullable().optional().transform((v) => v ?? null),
});
export const updateGymClassSchema = z
  .object({
    name: trimmed(160).min(2),
    description: optionalText(2000),
    branchId: z.string().uuid().nullable(),
    defaultCapacity: z.number().int().min(1).max(1000).nullable(),
    defaultDurationMinutes: z.number().int().min(5).max(1440),
    color: hexColor.nullable(),
    status: z.enum(CLASS_STATUSES),
  })
  .partial();

/**
 * POST /classes/:id/sessions. Which days: `date` (one day), `date` + `repeat` (these weekdays until
 * a date), or `dates` (hand-picked days). At what time: `startTime`, or several `startTimes` (e.g.
 * 06:00 and 18:00 each day). Times are gym time; capacity, length and branch default to the
 * class's. Up to 100 sessions at once; a session already at that class, day and time is skipped.
 */
export const createClassSessionsSchema = z
  .object({
    date: calendarDate.optional(),
    /** Hand-picked days (instead of date / repeat). */
    dates: z.array(calendarDate).min(1).max(100).transform((d) => [...new Set(d)].sort()).optional(),
    startTime: timeOfDay.optional(),
    /** Several times each day (instead of startTime). */
    startTimes: z.array(timeOfDay).min(1).max(6).transform((t) => [...new Set(t)].sort()).optional(),
    durationMinutes: z.number().int().min(5).max(1440).optional(),
    capacity: z.number().int().min(1).max(1000).nullable().optional(),
    /** Staff member leading it (a staff id from GET /staff). */
    trainerId: z.string().uuid().nullable().optional(),
    branchId: z.string().uuid().nullable().optional(),
    notes: optionalText(1000),
    /** Same time every week on these days (1 = Monday … 7 = Sunday) until `until`. Up to 100 sessions. */
    repeat: z
      .object({
        weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((d) => [...new Set(d)].sort()),
        until: calendarDate,
      })
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.date && !v.dates) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['date'], message: 'Choose a day' });
    if (v.dates && (v.date || v.repeat)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dates'], message: 'Use dates, or date with repeat — not both' });
    if (!v.startTime && !v.startTimes) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['startTime'], message: 'Choose a time' });
    if (v.repeat && v.date && v.repeat.until < v.date) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['repeat', 'until'], message: 'Must be on or after the first date' });
  });

/** POST /class-sessions/:id/bookings/:bookingId/attend. override: let them in although the door rules refuse (attendance.override). */
export const attendBookingSchema = z.object({ override: z.object({ reason: trimmed(500).min(3, 'Give a reason') }).optional() });

export const updateClassSessionSchema = z
  .object({
    date: calendarDate,
    startTime: timeOfDay,
    durationMinutes: z.number().int().min(5).max(1440),
    capacity: z.number().int().min(1).max(1000).nullable(),
    trainerId: z.string().uuid().nullable(),
    notes: optionalText(1000),
  })
  .partial();

/** GET /class-sessions. Default: today and the next 6 days. `trainerId=me` for the signed-in trainer. */
export const classSessionsQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  classId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  trainerId: z.union([z.literal('me'), z.string().uuid()]).optional(),
  includeCancelled: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const classBookingSchema = z.object({ memberId: z.string().uuid() });

// ---------- Reports ----------
export const REVENUE_GROUPINGS = ['day', 'month', 'branch', 'method', 'staff'] as const;
export type RevenueGrouping = (typeof REVENUE_GROUPINGS)[number];

/** GET /reports/revenue. Default period: this month so far. */
export const revenueReportQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  groupBy: z.enum(REVENUE_GROUPINGS).default('day'),
  branchId: z.string().uuid().optional(),
});

/** GET /reports/attendance. Default: this month so far (up to 366 days). */
export const attendanceReportQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  branchId: z.string().uuid().optional(),
});

/** GET /reports/inactive-members: covered today but no visit for `days` days (or never). */
export const inactiveMembersQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(14),
});

/** GET /reports/retention: memberships that ended in the period and whether the member came back. */
export const retentionReportQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  /** Days after the end that still count as renewing (default 7). */
  graceDays: z.coerce.number().int().min(0).max(90).default(7),
  planId: z.string().uuid().optional(),
});

export const statementQuerySchema = z.object({
  /** Default: first day of the current month. */
  from: calendarDate.optional(),
  /** Default: today. */
  to: calendarDate.optional(),
});

export const auditListQuerySchema = z.object({
  entityType: z.string().max(50).optional(),
  entityId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

// ---------- Public site ----------
export const CONTACT_TOPICS = ['GENERAL', 'GYM_SIGNUP', 'SUPPORT', 'PARTNERSHIP'] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];
export const CONTACT_TOPIC_LABELS: Record<(typeof CONTACT_TOPICS)[number], string> = {
  GENERAL: 'General question',
  GYM_SIGNUP: 'I want to bring my gym',
  SUPPORT: 'Help with my account',
  PARTNERSHIP: 'Partnership',
};

export const contactSchema = z.object({
  name: trimmed(120).min(2, 'Your name is required'),
  email,
  phone: optionalPhone,
  gymName: optionalText(120),
  topic: z.enum(CONTACT_TOPICS).default('GENERAL'),
  message: trimmed(3000).min(10, 'Tell us a little more (at least 10 characters)'),
});
export type ContactInput = z.input<typeof contactSchema>;

/** `lat,lng` of the visitor. */
const nearPoint = z
  .string()
  .trim()
  .regex(/^-?\d{1,2}(\.\d+)?,\s*-?\d{1,3}(\.\d+)?$/, 'Use "lat,lng"')
  .transform((v) => {
    const [lat, lng] = v.split(',').map(Number);
    return { lat, lng };
  })
  .refine((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180, 'Coordinates out of range');
const radiusKm = z.coerce.number().min(0.5).max(500).default(25);

export const publicGymsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  city: z.string().trim().max(80).optional(),
  /** `lat,lng` of the visitor: only gyms within `radiusKm`, nearest first, with `distanceKm`. */
  near: nearPoint.optional(),
  radiusKm,
  /** With `near`: also gyms without a location, after the located ones (distanceKm null). For "any distance" lists. */
  includeUnlocated: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(48).default(12),
});

/** GET /public/areas: neighbourhoods with listed gyms (nearest first with `near`). */
export const publicAreasQuerySchema = z.object({ city: z.string().trim().max(80).optional(), near: nearPoint.optional() });
/** GET /public/classes/upcoming: classes starting in the next `hours` at listed gyms. */
export const publicUpcomingClassesQuerySchema = z.object({
  near: nearPoint.optional(),
  radiusKm,
  city: z.string().trim().max(80).optional(),
  hours: z.coerce.number().int().min(1).max(48).default(6),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
/** GET /public/activities: how many listed gyms offer each activity / amenity (within `radiusKm` with `near`). */
export const publicActivitiesQuerySchema = z.object({ near: nearPoint.optional(), radiusKm, city: z.string().trim().max(80).optional() });
/** GET /public/prices: prices compared across listed gyms that show prices. */
export const publicPricesQuerySchema = z.object({
  near: nearPoint.optional(),
  radiusKm,
  city: z.string().trim().max(80).optional(),
  /** Only gyms with this activity tag (case-insensitive). */
  activity: z.string().trim().max(60).optional(),
});

// ---------- Account (self-service) ----------
export const updateProfileSchema = z
  .object({
    fullName: trimmed(120).min(2, 'Your name is required'),
    phone: optionalPhone,
    /** Language of the emails GymPin sends you; null = English. */
    language: z.enum(LANGUAGES).nullable(),
  })
  .partial();

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(200),
  newPassword: password,
});

/** language: the page's, for the email when the account has none of its own. */
export const forgotPasswordSchema = z.object({ email, language: z.enum(LANGUAGES).optional() });

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(10).max(200),
  password,
});

export const verifyEmailSchema = z.object({ token: z.string().trim().min(10).max(200) });

// ---------- Branches ----------
export const branchSchema = z.object({
  name: trimmed(160).min(2, 'Branch name is required'),
  address: optionalText(300),
  phone: optionalPhone,
  district: optionalText(120),
  latitude: latitude.optional().nullable().transform((v) => v ?? null),
  longitude: longitude.optional().nullable().transform((v) => v ?? null),
});
export const updateBranchSchema = branchSchema.partial().extend({ status: z.enum(BRANCH_STATUSES).optional() });

/** "HH:MM", 24-hour clock. */

const dayHours = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    isClosed: z.boolean().default(false),
    opensAt: timeOfDay.optional().nullable(),
    closesAt: timeOfDay.optional().nullable(),
  })
  .superRefine((d, ctx) => {
    if (d.isClosed) return;
    if (!d.opensAt) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['opensAt'], message: 'Opening time is required' });
    if (!d.closesAt) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['closesAt'], message: 'Closing time is required' });
    if (d.opensAt && d.closesAt && d.opensAt >= d.closesAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['closesAt'], message: 'Closing time must be after opening time' });
    }
  });

/** Replaces the whole week. Days left out are stored as "no hours set". */
export const operatingHoursSchema = z.object({
  days: z
    .array(dayHours)
    .max(7)
    .refine((days) => new Set(days.map((d) => d.dayOfWeek)).size === days.length, 'Each day can only appear once'),
});

const instant = z.string().datetime({ offset: true, message: 'Use an ISO date-time, e.g. 2026-12-25T00:00:00+02:00' });

export const closureSchema = z
  .object({
    name: trimmed(160).min(2, 'Name is required'),
    startsAt: instant,
    endsAt: instant,
    reason: optionalText(500),
  })
  .refine((c) => new Date(c.endsAt) > new Date(c.startsAt), { path: ['endsAt'], message: 'End must be after start' });

export const updateClosureSchema = z
  .object({
    name: trimmed(160).min(2),
    startsAt: instant,
    endsAt: instant,
    reason: optionalText(500),
  })
  .partial();

export const closuresQuerySchema = z.object({
  /** Only closures that end on/after this instant (default: now). Pass "all" for history. */
  from: z.union([instant, z.literal('all')]).optional(),
});

// ---------- Staff profiles ----------
export const staffProfileSchema = z.object({
  jobTitle: optionalText(120),
  employeeNumber: optionalText(60),
  startDate: optionalDate,
  endDate: optionalDate,
  emergencyContactName: optionalText(180),
  emergencyContactPhone: optionalPhone,
  notes: optionalText(2000),
}).refine((p) => !p.startDate || !p.endDate || p.endDate >= p.startDate, { path: ['endDate'], message: 'End date cannot be before start date' });

// ---------- Member notes ----------
export const memberNoteSchema = z.object({
  note: trimmed(5000).min(1, 'Write a note'),
  /** Private notes are visible to their author and to staff who can manage notes. */
  isPrivate: z.boolean().default(true),
});
export const updateMemberNoteSchema = z
  .object({ note: trimmed(5000).min(1, 'Write a note'), isPrivate: z.boolean() })
  .partial();
export const memberNotesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// ---------- Member groups ----------
export const groupSchema = z.object({
  name: trimmed(160).min(2, 'Group name is required'),
  groupType: z.enum(GROUP_TYPES).default('OTHER'),
  description: optionalText(1000),
  contactName: optionalText(180),
  contactPhone: optionalPhone,
  /** Discount applied automatically to sales through this group; null removes it. */
  defaultDiscountId: z.string().uuid().nullable().optional(),
});
export const updateGroupSchema = groupSchema.partial().extend({ status: z.enum(GROUP_STATUSES).optional() });

export const groupListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum([...GROUP_STATUSES, 'all']).default('ACTIVE'),
  groupType: z.enum(GROUP_TYPES).optional(),
});

export const groupDetailQuerySchema = z.object({
  /** Also list people who have left the group. */
  includeFormer: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const addGroupMembersSchema = z.object({
  memberIds: z
    .array(z.string().uuid())
    .min(1, 'Choose at least one member')
    .max(200)
    .transform((ids) => [...new Set(ids)]),
});

// ---------- Discounts & promotions ----------

/**
 * Field problems for a complete discount; shared by create and update.
 * PERCENT values are percentages (20 = 20%, up to 2 decimals); FIXED/PRICE are minor units.
 */
export function discountIssues(d: {
  scope: (typeof DISCOUNT_SCOPES)[number];
  valueType: (typeof DISCOUNT_VALUE_TYPES)[number];
  value: number;
  combinable?: boolean;
  validFrom?: string | null;
  validUntil?: string | null;
  minimumDurationValue?: number | null;
  minimumDurationUnit?: string | null;
  planIds?: string[];
  priceOptionIds?: string[];
}): Record<string, string> {
  const e: Record<string, string> = {};
  if (d.valueType === 'PERCENT') {
    if (!(d.value > 0 && d.value <= 100)) e.value = 'Percentage must be above 0 and at most 100';
    else if (Math.round(d.value * 100) !== d.value * 100) e.value = 'Use at most 2 decimals';
  } else if (!Number.isInteger(d.value)) e.value = 'Use a whole amount';
  else if (d.valueType === 'FIXED' && d.value < 1) e.value = 'Amount off must be at least 1';
  else if (d.valueType === 'PRICE' && d.value < 0) e.value = 'Price cannot be negative';
  if (d.valueType === 'PRICE' && d.combinable) e.combinable = 'A fixed price cannot be combined with other discounts';
  if (d.validFrom && d.validUntil && d.validUntil < d.validFrom) e.validUntil = 'Must be on or after the start date';
  if ((d.minimumDurationValue == null) !== (d.minimumDurationUnit == null)) e.minimumDurationUnit = 'Give both a minimum duration and its unit';
  if (d.scope === 'PLAN' && !d.planIds?.length) e.planIds = 'Choose at least one plan';
  if (d.scope === 'PRICE_OPTION' && !d.priceOptionIds?.length) e.priceOptionIds = 'Choose at least one price option';
  return e;
}

const uuidList = z
  .array(z.string().uuid())
  .max(100)
  .transform((ids) => [...new Set(ids)]);

const discountFields = {
  name: trimmed(160).min(2, 'Name is required'),
  description: optionalText(1000),
  scope: z.enum(DISCOUNT_SCOPES).default('SUBSCRIPTION'),
  valueType: z.enum(DISCOUNT_VALUE_TYPES),
  value: z.number().min(0),
  maxDiscountAmount: z.number().int().min(1).nullable().optional(),
  minimumDurationValue: z.number().int().min(1).max(3650).nullable().optional(),
  minimumDurationUnit: z.enum(DURATION_UNITS).nullable().optional(),
  minimumGroupSize: z.number().int().min(1).max(10000).nullable().optional(),
  usageLimit: z.number().int().min(1).nullable().optional(),
  validFrom: calendarDate.nullable().optional(),
  validUntil: calendarDate.nullable().optional(),
  combinable: z.boolean().default(false),
  /** Limit to these plans (empty = any plan). */
  planIds: uuidList.default([]),
  /** Limit to these price options (empty = any option of the allowed plans). */
  priceOptionIds: uuidList.default([]),
};
export const discountSchema = z.object(discountFields).superRefine((v, ctx) => {
  for (const [path, message] of Object.entries(discountIssues(v))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
});
export const updateDiscountSchema = z
  .object({
    ...discountFields,
    scope: z.enum(DISCOUNT_SCOPES),
    combinable: z.boolean(),
    planIds: uuidList,
    priceOptionIds: uuidList,
    status: z.enum(DISCOUNT_STATUSES),
  })
  .partial();
export const discountListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum([...DISCOUNT_STATUSES, 'all']).default('ACTIVE'),
  scope: z.enum(DISCOUNT_SCOPES).optional(),
  /** Only discounts usable today (state ACTIVE: started, not expired, uses left) — the sale picker. */
  forSale: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  /** Drop plan / price-option discounts that do not target this plan. */
  planId: z.string().uuid().optional(),
});

const promotionCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{2,39}$/, 'Use 3–40 letters, digits, - or _');

const promotionFields = {
  name: trimmed(160).min(2, 'Name is required'),
  description: optionalText(2000),
  /** Optional; without a code the promotion applies automatically to eligible sales. */
  code: promotionCode.nullable().optional(),
  discountId: z.string().uuid({ message: 'Choose a discount' }),
  validFrom: calendarDate.nullable().optional(),
  validUntil: calendarDate.nullable().optional(),
  usageLimit: z.number().int().min(1).nullable().optional(),
  perMemberLimit: z.number().int().min(1).nullable().optional(),
  audience: z.enum(PROMOTION_AUDIENCES).default('ALL'),
  /** Show on the gym's public page. */
  isPublic: z.boolean().default(false),
  status: z.enum(PROMOTION_STATUSES).default('DRAFT'),
};
export const promotionSchema = z.object(promotionFields).superRefine((v, ctx) => {
  if (v.validFrom && v.validUntil && v.validUntil < v.validFrom) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['validUntil'], message: 'Must be on or after the start date' });
  }
});
export const updatePromotionSchema = z
  .object({ ...promotionFields, audience: z.enum(PROMOTION_AUDIENCES), isPublic: z.boolean(), status: z.enum(PROMOTION_STATUSES) })
  .partial();
export const promotionListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  state: z.enum([...PROMOTION_STATES, 'all']).default('all'),
});
export const validatePromotionCodeSchema = z.object({
  code: z.string().trim().min(1).max(40),
  memberId: z.string().uuid().optional(),
});

// ---------- GymPin plan & billing ----------
const saasInterval = z.enum(SAAS_INTERVALS);

/** POST /saas/change-plan (owner). Trial: switches now. Upgrade: now, with an invoice for the rest of the period. Downgrade / interval change: at the end of the period. */
export const saasChangePlanSchema = z.object({ planId: z.string().uuid(), interval: saasInterval.default('MONTH') });

/** POST /saas/invoices/:id/payments: "we paid GymPin" (a platform admin confirms). */
export const saasReportPaymentSchema = z
  .object({
    amount: z.number().int().min(1, 'Enter the amount you paid'),
    method: z.enum(SAAS_PAYMENT_METHODS),
    reference: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
    payerPhone: optionalPhone,
    paidAt: z.string().datetime({ offset: true, message: 'Enter the date and time from your payment message' }),
    note: optionalText(500),
  })
  .superRefine((v, ctx) => {
    if (!v.reference && !v.payerPhone) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'Enter the transaction ID, or the number you paid from' });
  });

/** Platform admin: create / edit a GymPin plan. */
export const saasPlanSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,40}$/, 'Use letters, numbers and _'),
  name: trimmed(80).min(2),
  description: optionalText(500),
  monthlyPrice: money,
  annualPrice: money,
  maxMembers: z.number().int().min(1).nullable().default(null),
  maxBranches: z.number().int().min(1).nullable().default(null),
  maxStaff: z.number().int().min(1).nullable().default(null),
  messagesPerMonth: z.number().int().min(0).nullable().default(null),
  features: z.array(z.enum(SAAS_FEATURES)).default([]).transform((f) => [...new Set(f)]),
  isPublic: z.boolean().default(true),
  status: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE'),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});
export const updateSaasPlanSchema = saasPlanSchema.omit({ code: true }).partial();

/** Platform admin settings for billing gyms. */
export const saasSettingsSchema = z.object({
  trialDays: z.number().int().min(0).max(90),
  /** Plan a new gym tries (its code). */
  trialPlanCode: z.string().trim().toUpperCase().min(2).max(40),
  /** Days after the due date before the paused areas (SUSPENDED) apply. */
  graceDays: z.number().int().min(0).max(60),
  /** Days after the due date before an unpaid gym is ended (CANCELLED, unpaid invoices voided, data kept). 0 = never. */
  autoEndAfterDays: z.number().int().min(0).max(365),
  /** Renewal invoices are issued this many days before the period ends. */
  invoiceDaysBefore: z.number().int().min(1).max(30),
  /** VAT % added to invoices (0 = not charged). */
  vatRate: z.number().min(0).max(50),
  /** How gyms pay GymPin (shown on invoices). */
  payTo: gymPaymentDetailsSchema.omit({ enabled: true }),
  /** What is paused for gyms that are late (PAST_DUE), unpaid after the grace days (SUSPENDED) or ended (CANCELLED). */
  restrictions: z
    .object({
      PAST_DUE: z.array(z.enum(SAAS_AREAS)).transform((a) => [...new Set(a)]),
      SUSPENDED: z.array(z.enum(SAAS_AREAS)).transform((a) => [...new Set(a)]),
      CANCELLED: z.array(z.enum(SAAS_AREAS)).transform((a) => [...new Set(a)]),
    })
    .partial(),
}).partial();

export const saasCreditSchema = z.object({ amount: z.number().int().min(1), reason: trimmed(300).min(3, 'Give a reason') });
export const saasExtendTrialSchema = z.object({ days: z.number().int().min(1).max(90), reason: trimmed(300).min(3, 'Give a reason') });
export const saasAdminChangePlanSchema = z.object({ planId: z.string().uuid(), interval: saasInterval.default('MONTH'), reason: trimmed(300).min(3, 'Give a reason') });
export const saasRecordPaymentSchema = z.object({
  amount: z.number().int().min(1),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
  paidAt: z.string().datetime({ offset: true }).optional(),
  note: optionalText(500),
});
export const saasTenantListQuerySchema = z.object({
  status: z.enum([...SAAS_STATUSES, 'all']).default('all'),
  q: z.string().trim().max(100).optional(),
});

/**
 * PUT /admin/saas/mode. Turning ON gives every gym (except free-forever ones) a fresh trial of
 * `trialDays` from today and emails the owners (announce), so nobody gets a surprise invoice.
 */
export const saasModeSchema = z.object({
  mode: z.enum(SAAS_BILLING_MODES),
  trialDays: z.number().int().min(1).max(180).optional(),
  announce: z.boolean().default(true),
});

/** POST /admin/saas/tenants/:id/deal: founding gym (free forever) and/or a lasting discount. */
export const saasDealSchema = z.object({
  freeForever: z.boolean(),
  discountPercent: z.number().int().min(0).max(100).default(0),
  note: optionalText(300),
});

// ---------- Calendars & live displays ----------
/** GET /members/:id/calendar: default the current month (gym time); at most 400 days (a year heatmap). */
export const memberCalendarQuerySchema = z
  .object({ from: calendarDate.optional(), to: calendarDate.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'Must be on or after the start' });

/** GET /calendar/renewals: memberships ending per day; default the next 30 days; at most 92 days. */
export const renewalsCalendarQuerySchema = z
  .object({ from: calendarDate.optional(), to: calendarDate.optional(), branchId: z.string().uuid().optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'Must be on or after the start' });

/**
 * POST /attendance/manual (attendance.override): a visit that happened but was not recorded
 * (paper log during a blackout, forgot to scan). Up to 60 days back; never counted twice.
 */
/** One scan made while the door was offline (staff app queue). Send `qr` or `memberId`. */
export const offlineScanSchema = z
  .object({
    /** The app's own id for this scan (uuid): uploading it twice records it once. */
    id: z.string().uuid(),
    qr: z.string().trim().min(8).max(200).optional(),
    /** Picked from the door list by name. */
    memberId: z.string().uuid().optional(),
    /** When it was scanned (the phone's time). */
    scannedAt: z.string().datetime({ offset: true }),
    branchId: z.string().uuid().optional(),
    /** What the staff member did at the door. */
    letIn: z.boolean().default(true),
  })
  .refine((x) => !!x.qr !== !!x.memberId, { message: 'Send qr or memberId', path: ['qr'] });

/** POST /attendance/offline-sync */
export const offlineSyncSchema = z.object({ scans: z.array(offlineScanSchema).min(1).max(500) });

export const addPastVisitSchema = z.object({
  memberId: z.string().uuid(),
  /** When they came (date and time). */
  checkedInAt: z.string().datetime({ offset: true, message: 'Enter the date and time of the visit' }),
  branchId: z.string().uuid().optional(),
  reason: trimmed(500).min(3, 'Say why it is added later, e.g. "Power cut, from the paper list"'),
});

/** GET /attendance/now: checked in within the last `hours` and not checked out. */
export const attendanceNowQuerySchema = z.object({
  hours: z.coerce.number().min(0.5).max(12).default(2),
  branchId: z.string().uuid().optional(),
});

/**
 * GET /members/print.pdf: a printable member list (for the door during power or internet cuts).
 * which: covered = active, expiring soon, frozen or starting soon (default); expiring; expired; all.
 * ticks: empty boxes per member for a paper check-in log (0–7).
 */
export const memberPrintQuerySchema = z.object({
  which: z.enum(['covered', 'expiring', 'expired', 'all']).default('covered'),
  branchId: z.string().uuid().optional(),
  sort: z.enum(['name', 'number', 'validUntil']).default('name'),
  ticks: z.coerce.number().int().min(0).max(7).default(0),
  /** A4 portrait when the columns fit, else landscape (auto); or force one (a wide list then gets smaller text). */
  orientation: z.enum(['auto', 'portrait', 'landscape']).default('auto'),
  /** Language of the list; default: the staff member's own, else the gym's. */
  language: z.enum(LANGUAGES).optional(),
});

/** GET /search?q: the top-bar search (at least 2 characters). */
export const globalSearchQuerySchema = z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(100) });

// ---------- Gym page ----------
const httpsUrl = z
  .string()
  .trim()
  .max(300)
  .url('Enter a full link, e.g. https://instagram.com/yourgym')
  .refine((u) => /^https?:\/\//i.test(u), 'Use a link starting with https://');

/** PATCH /page (page.manage): what the gym page shows besides the profile. */
export const gymPageSchema = z
  .object({
    amenities: z.array(z.enum(GYM_AMENITIES)).max(GYM_AMENITIES.length).transform((a) => [...new Set(a)]),
    /** Activities / specialties as short tags, e.g. "Boxing", "Zumba", "Powerlifting". */
    activities: z
      .array(trimmed(40).min(2))
      .max(12, 'At most 12')
      .transform((a) => [...new Map(a.map((x) => [x.toLowerCase(), x])).values()]),
    socialLinks: z
      .object({
        instagram: httpsUrl.nullable(),
        facebook: httpsUrl.nullable(),
        tiktok: httpsUrl.nullable(),
        x: httpsUrl.nullable(),
        youtube: httpsUrl.nullable(),
        website: httpsUrl.nullable(),
        /** A WhatsApp number visitors can message. */
        whatsapp: optionalPhone,
      })
      .partial(),
    /** Accent colour for the gym page and member page, e.g. #fd6b22. */
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #fd6b22').nullable(),
  })
  .partial();

export const galleryImageSchema = z.object({ caption: optionalText(160) });
/** PUT /page/gallery/order: every image id, in the new order. */
export const galleryOrderSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100) });

/** Rich text from the editor (HTML): cleaned to the allowlist; it must say something. */
const postContent = z
  .string()
  .max(RICH_TEXT_MAX, `At most ${RICH_TEXT_MAX.toLocaleString('en-US')} characters`)
  .transform(sanitizeRichText)
  .refine((html) => richTextToPlain(html).length > 0, 'Write something');
/** Earlier apps sent plain text as `body`: it becomes paragraphs. */
const legacyBody = trimmed(5000).min(1, 'Write something');

/**
 * POST /page/posts, PATCH /page/posts/:id. content: HTML from the editor (p, br, h2, h3, strong,
 * em, u, s, a, ul, ol, li, blockquote, hr; anything else is removed, links get target/rel). The
 * response's content is the cleaned HTML. publishAt: when it appears (null = draft; a future time
 * schedules it). expiresAt: when it disappears.
 */
export const gymPostSchema = z
  .object({
    title: trimmed(160).min(2, 'Give the post a title'),
    content: postContent.optional(),
    /** @deprecated Plain text; send content. */
    body: legacyBody.optional(),
    visibility: z.enum(POST_VISIBILITIES).default('PUBLIC'),
    pinned: z.boolean().default(false),
    publishAt: z.string().datetime({ offset: true }).nullable().default(null),
    expiresAt: z.string().datetime({ offset: true }).nullable().default(null),
  })
  .refine((v) => v.content !== undefined || v.body !== undefined, { path: ['content'], message: 'Write something' })
  .refine((v) => !v.publishAt || !v.expiresAt || v.expiresAt > v.publishAt, { path: ['expiresAt'], message: 'Must be after it is published' })
  .transform(({ body, content, ...v }) => ({ ...v, content: content ?? plainToRichText(body!) }));
export const updateGymPostSchema = z
  .object({
    title: trimmed(160).min(2),
    content: postContent,
    /** @deprecated Plain text; send content. */
    body: legacyBody,
    visibility: z.enum(POST_VISIBILITIES),
    pinned: z.boolean(),
    publishAt: z.string().datetime({ offset: true }).nullable(),
    expiresAt: z.string().datetime({ offset: true }).nullable(),
  })
  .partial();
export const gymPostListQuerySchema = z.object({
  status: z.enum(['all', 'published', 'scheduled', 'draft', 'expired', 'hidden']).default('all'),
});

/** POST /public/gyms/:slug/posts/:id/report */
export const reportPostSchema = z.object({ reason: trimmed(500).min(5, 'Tell us what is wrong with this post') });

/** PATCH /staff/:id/page-profile: the trainer card on the gym page. */
export const staffPageProfileSchema = z
  .object({
    showOnPage: z.boolean(),
    publicBio: optionalText(500),
    specialties: z.array(trimmed(40).min(2)).max(8),
  })
  .partial();
/** POST /admin/posts/:id/hide */
export const hidePostSchema = z.object({ reason: trimmed(300).min(3, 'Give the gym a reason') });

// ---------- Directory listing review ----------
/** POST /public/gyms/:slug/report: anyone can report a gym page (no sign-in). OTHER needs details. */
export const reportListingSchema = z
  .object({
    reason: z.enum(LISTING_REPORT_REASONS),
    details: optionalText(500),
    /** A phone number or email, if the visitor wants an answer. */
    contact: optionalText(120),
  })
  .refine((v) => v.reason !== 'OTHER' || !!v.details, { path: ['details'], message: 'Tell us what is wrong' });

/** GET /admin/listings?status&q&page&pageSize (PENDING: oldest request first). */
export const adminListingListQuerySchema = z.object({
  status: z.enum(LISTING_FILTERS).default('PENDING'),
  /** Gym name or page address. */
  q: z.string().trim().max(100).optional().transform((v) => v || undefined),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/** POST /admin/listings/:tenantId/reject and …/hide: the reason is emailed to the owners and shown on their gym page editor. */
export const listingDecisionSchema = z.object({ reason: trimmed(500).min(3, 'Give the gym a reason') });

/** GET /admin/listing-reports?status&tenantId&page&pageSize (newest first). */
export const adminListingReportListQuerySchema = z.object({
  status: z.enum(['OPEN', 'RESOLVED']).default('OPEN'),
  tenantId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/**
 * POST /admin/listing-reports/:id/resolve. DISMISS: nothing wrong (this report only). HIDE: takes the gym
 * off the directory with `reason` (emailed to the owners) and resolves all its open reports. `note` stays internal.
 */
export const resolveListingReportSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('DISMISS'), note: optionalText(500) }),
  z.object({ action: z.literal('HIDE'), reason: trimmed(500).min(3, 'Give the gym a reason'), note: optionalText(500) }),
]);

// ---------- Events ----------
const eventFields = {
  title: trimmed(160).min(2, 'Give the event a name'),
  description: trimmed(5000).min(1, 'Describe the event'),
  location: optionalText(200),
  branchId: z.string().uuid().nullable().optional(),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  /** People in total (sign-ups + guests); null = no limit. */
  capacity: z.number().int().min(1).max(10000).nullable().optional(),
  /** Shown only ("pay at the gym"); 0 = free. */
  price: money.default(0),
  /** No sign-ups after this (default: when it starts). */
  signupDeadline: z.string().datetime({ offset: true }).nullable().optional(),
  /** Guests each person may bring. */
  maxGuests: z.number().int().min(0).max(10).default(0),
  visibility: z.enum(POST_VISIBILITIES).default('PUBLIC'),
};
const eventTimes = (v: { startsAt?: string; endsAt?: string; signupDeadline?: string | null }, ctx: z.RefinementCtx) => {
  if (v.startsAt && v.endsAt && v.endsAt <= v.startsAt) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endsAt'], message: 'Must be after the start' });
  if (v.signupDeadline && v.endsAt && v.signupDeadline > v.endsAt) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signupDeadline'], message: 'Must be before the event ends' });
};

/** POST /page/events: DRAFT (default) or PUBLISHED straight away. */
export const gymEventSchema = z
  .object({ ...eventFields, status: z.enum(['DRAFT', 'PUBLISHED']).default('DRAFT') })
  .superRefine(eventTimes);
/** PATCH /page/events/:id (status DRAFT → PUBLISHED publishes; cancel with /cancel). */
export const updateGymEventSchema = z
  .object({ ...eventFields, status: z.enum(['DRAFT', 'PUBLISHED']) })
  .partial()
  .superRefine(eventTimes);
export const eventListQuerySchema = z.object({ when: z.enum(['upcoming', 'past', 'all']).default('upcoming') });
export const cancelEventSchema = z.object({ reason: trimmed(300).min(3, 'Tell people why') });

/** POST /public/gyms/:slug/events/:id/signups: a visitor signs up. */
export const eventSignupSchema = z.object({
  name: trimmed(150).min(2, 'Your name is required'),
  phone: phoneSchema,
  email: optionalEmail,
  guests: z.number().int().min(0).max(10).default(0),
  note: optionalText(500),
  /** The page's language, for their emails. */
  language: z.enum(LANGUAGES).optional(),
  /** Leave empty: a hidden field that only spam bots fill in. */
  website: z.string().max(200).optional(),
});
/** POST /portal/events/:id/signup (member page). */
export const memberEventSignupSchema = z.object({ guests: z.number().int().min(0).max(10).default(0), note: optionalText(500) });
/** POST /page/events/:id/signups (staff): a member, or a name + phone. force: past capacity / deadline. */
export const staffEventSignupSchema = z
  .object({
    memberId: z.string().uuid().optional(),
    name: trimmed(150).min(2).optional(),
    phone: phoneSchema.optional(),
    email: optionalEmail,
    guests: z.number().int().min(0).max(10).default(0),
    note: optionalText(500),
    force: z.boolean().default(false),
  })
  .refine((v) => v.memberId || (v.name && v.phone), { path: ['memberId'], message: 'Choose a member, or enter a name and phone' });
/** POST /public/events/cancel: a visitor cancels with the link from their email. */
export const cancelEventSignupSchema = z.object({ token: z.string().trim().min(20).max(100) });

/** The gym page address (gympin.app/gyms/<slug>): 3–40 lowercase letters, digits and single hyphens. */
export const pageSlug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'At least 3 characters')
  .max(40, 'At most 40 characters')
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens (e.g. kacyiru-wellness)');
/** PUT /page/slug */
export const pageSlugSchema = z.object({ slug: pageSlug });

// ---------- Member login (app + web) ----------
/** POST /member-auth/code: send a 6-digit login code (SMS by default). */
export const memberCodeRequestSchema = z.object({
  phone: phoneSchema,
  channel: z.enum(['SMS', 'WHATSAPP']).default('SMS'),
});
/** POST /member-auth/verify */
export const memberVerifySchema = z.object({
  phone: phoneSchema,
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  /** e.g. "Aline's iPhone" (shown in the list of signed-in devices). */
  deviceName: optionalText(120),
  platform: z.enum(['ios', 'android', 'web']).optional(),
  /** The app's / page's language: set on the member's gyms that don't have one yet. */
  language: z.enum(LANGUAGES).optional(),
});
/** POST /member-auth/select: which gym (membership) to show by default. */
export const memberSelectSchema = z.object({ memberId: z.string().uuid() });

/** PATCH /member-auth/me: the member's language, for every gym they belong to. */
export const memberLanguageSchema = z.object({ language: z.enum(LANGUAGES) });

/** POST /member-auth/push-device and /auth/push-device: the app's Expo push token. */
export const pushDeviceSchema = z.object({
  token: z
    .string()
    .trim()
    .max(200)
    .regex(/^Expo(nent)?PushToken\[[^\]]{10,}\]$/, 'Not an Expo push token'),
  platform: z.enum(PUSH_PLATFORMS),
});
