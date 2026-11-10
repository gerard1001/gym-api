export const PAYMENT_METHODS = ['CASH', 'MTN_MOMO', 'AIRTEL_MONEY', 'BANK_TRANSFER', 'CARD', 'OTHER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  MTN_MOMO: 'MTN Mobile Money',
  AIRTEL_MONEY: 'Airtel Money',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  OTHER: 'Other',
};

export const DURATION_UNITS = ['DAY', 'WEEK', 'MONTH', 'YEAR'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export const GENDERS = ['FEMALE', 'MALE', 'OTHER'] as const;
export type Gender = (typeof GENDERS)[number];

export const RENEWAL_MODES = ['AFTER_CURRENT', 'IMMEDIATE'] as const;
export type RenewalMode = (typeof RENEWAL_MODES)[number];

export const TENANT_STATUSES = ['ACTIVE', 'SUSPENDED', 'DEACTIVATED'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export const MEMBERSHIP_STATUSES = ['ACTIVE', 'EXPIRING_SOON', 'UPCOMING', 'SUSPENDED', 'EXPIRED', 'NONE'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const PAYMENT_STATUSES = ['UNPAID', 'PARTIAL', 'PAID', 'OVERPAID', 'FREE'] as const;
export type SubscriptionPaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const SUPPORTED_CURRENCIES = ['RWF', 'USD', 'EUR', 'KES', 'UGX', 'TZS', 'BIF'] as const;

export const COMMON_TIMEZONES = [
  'Africa/Kigali',
  'Africa/Nairobi',
  'Africa/Kampala',
  'Africa/Dar_es_Salaam',
  'Africa/Bujumbura',
  'Africa/Lagos',
  'Africa/Johannesburg',
  'Europe/London',
  'Europe/Paris',
  'UTC',
] as const;

export const BRANCH_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type BranchStatus = (typeof BRANCH_STATUSES)[number];

export const USER_STATUSES = ['ACTIVE', 'PENDING', 'SUSPENDED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** 0=Sunday … 6=Saturday, matching JS Date#getDay(). */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export const GROUP_TYPES = ['FAMILY', 'COMPANY', 'SCHOOL', 'CLUB', 'OTHER'] as const;
export type GroupType = (typeof GROUP_TYPES)[number];

export const GROUP_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type GroupStatus = (typeof GROUP_STATUSES)[number];

export const PRICING_KINDS = ['PERIOD', 'DAY_PASS', 'VISIT_PACK'] as const;
export type PricingKind = (typeof PRICING_KINDS)[number];
export const PRICING_KIND_LABELS: Record<PricingKind, string> = {
  PERIOD: 'Period',
  DAY_PASS: 'Day pass',
  VISIT_PACK: 'Visit pack',
};

export const ADJUSTMENT_TYPES = ['EXTEND', 'SHORTEN', 'CORRECT', 'FREEZE', 'UNFREEZE'] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const FREEZE_STATUSES = ['REQUESTED', 'ACTIVE', 'ENDED', 'CANCELLED'] as const;
export type FreezeStatus = (typeof FREEZE_STATUSES)[number];

export const PAYER_TYPES = ['MEMBER', 'GROUP', 'COMPANY', 'OTHER'] as const;
export type PayerType = (typeof PAYER_TYPES)[number];

export const DISCOUNT_VALUE_TYPES = ['PERCENT', 'FIXED', 'PRICE'] as const;
export type DiscountValueType = (typeof DISCOUNT_VALUE_TYPES)[number];

/** PLAN / PRICE_OPTION: limited to chosen plans/options · SUBSCRIPTION: any sale · GROUP: only when sold through a group. */
export const DISCOUNT_SCOPES = ['SUBSCRIPTION', 'PLAN', 'PRICE_OPTION', 'GROUP'] as const;
export type DiscountScope = (typeof DISCOUNT_SCOPES)[number];

export const DISCOUNT_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
export type DiscountStatus = (typeof DISCOUNT_STATUSES)[number];

/** Statuses staff set; SCHEDULED / EXPIRED / USED_UP are derived from dates and usage. */
export const PROMOTION_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const;
export const PROMOTION_STATES = ['DRAFT', 'PAUSED', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'USED_UP'] as const;
export type PromotionState = (typeof PROMOTION_STATES)[number];

export const PROMOTION_AUDIENCES = ['ALL', 'NEW_MEMBERS', 'RETURNING'] as const;
export type PromotionAudience = (typeof PROMOTION_AUDIENCES)[number];
