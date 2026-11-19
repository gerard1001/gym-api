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
export type Weekday = (typeof WEEKDAYS)[number];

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
/** Discount as shown: SCHEDULED / EXPIRED / USED_UP are derived from dates and usage. */
export const DISCOUNT_STATES = ['ACTIVE', 'INACTIVE', 'ARCHIVED', 'SCHEDULED', 'EXPIRED', 'USED_UP'] as const;
export type DiscountState = (typeof DISCOUNT_STATES)[number];

/** Stored promotion status: what staff set, plus EXPIRED. */
export type PromotionStatus = (typeof PROMOTION_STATUSES)[number] | 'EXPIRED';

export const PROMOTION_STATES = ['DRAFT', 'PAUSED', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'USED_UP'] as const;
export type PromotionState = (typeof PROMOTION_STATES)[number];

export const PROMOTION_AUDIENCES = ['ALL', 'NEW_MEMBERS', 'RETURNING'] as const;
export type PromotionAudience = (typeof PROMOTION_AUDIENCES)[number];

export const REGISTRATION_SOURCES = ['MANUAL', 'IMPORT', 'PORTAL'] as const;
export type RegistrationSource = (typeof REGISTRATION_SOURCES)[number];

export const SUBSCRIPTION_STATUSES = ['ACTIVE', 'SUSPENDED', 'CANCELLED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
/** Subscription status as shown: adds date-derived UPCOMING / EXPIRED, and FROZEN (suspended or in a freeze). */
export const SUBSCRIPTION_STATES = ['ACTIVE', 'UPCOMING', 'EXPIRED', 'FROZEN', 'CANCELLED'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const SUBSCRIPTION_KINDS = ['NEW', 'RENEWAL', 'PLAN_CHANGE'] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

/** A subscription's payment status, or CANCELLED for a cancelled subscription. */
export type SubscriptionPaymentState = SubscriptionPaymentStatus | 'CANCELLED';

/** Freeze state: SCHEDULED / CURRENT / PAST for active freezes, else the status. */
export const FREEZE_STATES = ['REQUESTED', 'SCHEDULED', 'CURRENT', 'PAST', 'ENDED', 'CANCELLED'] as const;
export type FreezeState = (typeof FREEZE_STATES)[number] | 'ACTIVE';

/** A recorded payment (not to be confused with a subscription's payment status). */
export const PAYMENT_RECORD_STATUSES = ['COMPLETED', 'REVERSED'] as const;
export type PaymentRecordStatus = (typeof PAYMENT_RECORD_STATUSES)[number];

export const REFUND_STATUSES = ['REQUESTED', 'REJECTED', 'COMPLETED'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const INVOICE_STATUSES = ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
/** Invoice status as shown: OVERDUE is derived from the due date, never stored. */
export type InvoiceState = InvoiceStatus | 'OVERDUE';

export const STAFF_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];

export const PLAN_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Where a discount on a sale came from: picked by staff, the group's default, or a promotion. */
export const DISCOUNT_SOURCES = ['MANUAL', 'GROUP', 'PROMOTION'] as const;
export type DiscountSource = (typeof DISCOUNT_SOURCES)[number];

/** Why a discount or promotion did not apply to a sale (pricing `notApplied[].reason`). */
export const DISCOUNT_SKIP_REASONS = [
  'BETTER_DISCOUNT_APPLIED',
  'DISCOUNT_INACTIVE',
  'NOT_STARTED',
  'EXPIRED',
  'USED_UP',
  'WRONG_PLAN',
  'WRONG_OPTION',
  'TOO_SHORT',
  'GROUP_ONLY',
  'GROUP_TOO_SMALL',
  'NEW_MEMBERS_ONLY',
  'RETURNING_ONLY',
  /** A special price was given, so no discount applies. */
  'SPECIAL_PRICE',
  'PROMOTION_NOT_ACTIVE',
  'PROMOTION_NOT_STARTED',
  'PROMOTION_EXPIRED',
  'PROMOTION_USED_UP',
  'PROMOTION_MEMBER_LIMIT',
] as const;
export type DiscountSkipReason = (typeof DISCOUNT_SKIP_REASONS)[number];

/** What the door does when a member is not covered or owes money (gym setting). */
export const DOOR_POLICIES = ['ALLOW', 'WARN', 'BLOCK'] as const;
export type DoorPolicy = (typeof DOOR_POLICIES)[number];

export const ATTENDANCE_METHODS = ['MANUAL', 'QR', 'KIOSK'] as const;
export type AttendanceMethod = (typeof ATTENDANCE_METHODS)[number];

/** Why a check-in got the result it did. */
/** OUTSIDE_HOURS = before opening / after closing; CLOSED = a closed day or a branch closure. */
export const DOOR_STATUSES = ['ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'NO_MEMBERSHIP', 'UPCOMING', 'FROZEN', 'VISITS_USED_UP', 'OWING', 'OUTSIDE_HOURS', 'CLOSED'] as const;
export type DoorStatus = (typeof DOOR_STATUSES)[number];

export const CLASS_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type ClassStatus = (typeof CLASS_STATUSES)[number];

export const CLASS_SESSION_STATUSES = ['SCHEDULED', 'CANCELLED'] as const;
export type ClassSessionStatus = (typeof CLASS_SESSION_STATUSES)[number];

export const BOOKING_STATUSES = ['BOOKED', 'WAITLISTED', 'CANCELLED', 'ATTENDED', 'NO_SHOW'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const IMPORT_STATUSES = ['UPLOADED', 'VALIDATED', 'IMPORTING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED', 'CANCELLED'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export const IMPORT_ROW_STATUSES = ['PENDING', 'VALID', 'INVALID', 'DUPLICATE', 'SKIPPED', 'IMPORTED', 'FAILED'] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

/** Fields a member import can fill, in the order the template lists them. */
export const IMPORT_FIELDS = [
  'fullName',
  'phone',
  'email',
  'gender',
  'dateOfBirth',
  'address',
  'emergencyContactName',
  'emergencyContactPhone',
  'registrationDate',
  'branch',
  'notes',
  'plan',
  'startDate',
  'endDate',
  'price',
  'amountPaid',
  'paymentMethod',
  'paymentDate',
  'paymentReference',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** DRAFT = waiting for approval; APPROVED = approved, not paid; PAID = money out; VOID = cancelled. */
export const EXPENSE_STATUSES = ['DRAFT', 'APPROVED', 'PAID', 'VOID'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const EQUIPMENT_STATUSES = ['ACTIVE', 'OUT_OF_ORDER', 'RETIRED'] as const;
export type EquipmentStatus = (typeof EQUIPMENT_STATUSES)[number];

export const MAINTENANCE_TYPES = ['ROUTINE', 'REPAIR', 'INSPECTION', 'CLEANING'] as const;
export type MaintenanceType = (typeof MAINTENANCE_TYPES)[number];

export const MAINTENANCE_STATUSES = ['OPEN', 'DONE', 'CANCELLED'] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

export const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'BLOCKED', 'COMPLETED', 'CANCELLED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_REPEATS = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type TaskRepeat = (typeof TASK_REPEATS)[number];

export const MESSAGE_CHANNELS = ['WHATSAPP', 'SMS'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];
/** Channels a sent message can have: the two above, plus PUSH (GymPin app notification, chosen automatically). */
export const OUTBOUND_CHANNELS = ['WHATSAPP', 'SMS', 'PUSH'] as const;
export type OutboundChannel = (typeof OUTBOUND_CHANNELS)[number];
export const PUSH_PLATFORMS = ['ios', 'android'] as const;
/** UTILITY = about their own membership (allowed unless they opted out); MARKETING = offers (opt-in only). */
export const MESSAGE_PURPOSES = ['UTILITY', 'MARKETING'] as const;
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number];
export const MESSAGE_STATUSES = ['QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNDELIVERED', 'SKIPPED'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** What a reminder rule reacts to. */
export const REMINDER_TRIGGERS = ['EXPIRING', 'EXPIRED', 'BALANCE_DUE', 'INACTIVE', 'BIRTHDAY', 'RECEIPT', 'WELCOME'] as const;
export type ReminderTrigger = (typeof REMINDER_TRIGGERS)[number];
