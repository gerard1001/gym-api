/** GymPin plans: what a gym's plan switches on. Core features (members, memberships, payments,
 *  check-in, basic reports, tasks, messaging by hand) are in every plan. */
export const SAAS_FEATURES = ['classes', 'member_page', 'reminders', 'imports', 'expenses', 'equipment', 'advanced_reports'] as const;
export type SaasFeature = (typeof SAAS_FEATURES)[number];
export const SAAS_FEATURE_LABELS: Record<SaasFeature, string> = {
  classes: 'Classes & bookings',
  member_page: 'Member page & online "I paid"',
  reminders: 'Automatic reminders',
  imports: 'Spreadsheet import',
  expenses: 'Expenses & profit',
  equipment: 'Equipment & maintenance',
  advanced_reports: 'Advanced reports (retention, attendance, profit)',
};

/** What a plan limits (null limit = unlimited). messages = WhatsApp/SMS per calendar month. */
export const SAAS_LIMITS = ['members', 'branches', 'staff', 'messages'] as const;
export type SaasLimit = (typeof SAAS_LIMITS)[number];

export const SAAS_INTERVALS = ['MONTH', 'YEAR'] as const;
export type SaasInterval = (typeof SAAS_INTERVALS)[number];

/**
 * TRIALING: free trial. ACTIVE: paid up. PAST_DUE: an invoice is late (still working, grace days).
 * SUSPENDED: unpaid after the grace days → read-only (data kept). CANCELLED: ended → read-only.
 */
export const SAAS_STATUSES = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'] as const;
export type SaasStatus = (typeof SAAS_STATUSES)[number];

/** How gyms may pay GymPin (no card processing yet). */
export const SAAS_PAYMENT_METHODS = ['MTN_MOMO', 'AIRTEL_MONEY', 'BANK_TRANSFER'] as const;

/**
 * Whether GymPin charges gyms yet (platform admin setting).
 * OFF: nothing about plans or billing is shown or enforced (early access, everything free).
 * PREVIEW: plans and prices are shown as "coming later"; nothing is charged or limited.
 * ON: trials, invoices, limits and read-only when unpaid.
 */
export const SAAS_BILLING_MODES = ['OFF', 'PREVIEW', 'ON'] as const;
export type SaasBillingMode = (typeof SAAS_BILLING_MODES)[number];
/** Why a gym is not charged: everyone free (early access) or this gym (founding gym). */
export type SaasFreeAccess = 'EARLY_ACCESS' | 'FOUNDING_GYM';

/**
 * Parts of the app a platform admin can pause for gyms that have not paid (per status).
 * Seeing data is never blocked; paying GymPin and signing in always work.
 */
export const SAAS_AREAS = ['checkin', 'members', 'sales', 'payments', 'classes', 'messaging', 'operations', 'settings', 'member_page'] as const;
export type SaasArea = (typeof SAAS_AREAS)[number];
export const SAAS_AREA_LABELS: Record<SaasArea, string> = {
  checkin: 'Check-in at the door',
  members: 'Adding and editing members',
  sales: 'Selling memberships',
  payments: 'Recording payments and refunds',
  classes: 'Classes and bookings',
  messaging: 'Sending messages and reminders',
  operations: 'Expenses, equipment and tasks',
  settings: 'Gym settings, branches and staff',
  member_page: 'Members paying from their page',
};
/** Statuses that can have paused areas. */
export const SAAS_RESTRICTED_STATUSES = ['PAST_DUE', 'SUSPENDED', 'CANCELLED'] as const;
export type SaasRestrictedStatus = (typeof SAAS_RESTRICTED_STATUSES)[number];
export type SaasRestrictions = Record<SaasRestrictedStatus, SaasArea[]>;
/** Defaults: late = warning only; unpaid after grace = everything but the door; ended = everything. */
export const SAAS_DEFAULT_RESTRICTIONS: SaasRestrictions = {
  PAST_DUE: [],
  SUSPENDED: SAAS_AREAS.filter((a) => a !== 'checkin'),
  CANCELLED: [...SAAS_AREAS],
};
