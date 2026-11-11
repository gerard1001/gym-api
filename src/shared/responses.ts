/**
 * Response shapes of the main API endpoints, as the client receives them (JSON).
 * Timestamps are ISO strings (`IsoDateTime`); calendar days are `YYYY-MM-DD` (`CalendarDate`);
 * money is an integer in minor units of `currency`.
 *
 * The backend checks these against what its handlers actually return
 * (src/common/response-contract.ts), so a change on either side fails the backend typecheck.
 */
import type { CalendarDate } from './dates';
import type {
  DiscountSkipReason,
  DiscountSource,
  DiscountScope,
  DiscountState,
  DiscountStatus,
  DiscountValueType,
  BranchStatus,
  PlanStatus,
  PromotionState,
  PromotionStatus,
  StaffStatus,
  Weekday,
  DurationUnit,
  FreezeState,
  FreezeStatus,
  Gender,
  GroupStatus,
  GroupType,
  InvoiceState,
  InvoiceStatus,
  MembershipStatus,
  PayerType,
  PaymentMethod,
  PaymentRecordStatus,
  PricingKind,
  PromotionAudience,
  RefundStatus,
  RegistrationSource,
  RenewalMode,
  SubscriptionKind,
  SubscriptionPaymentState,
  SubscriptionState,
  SubscriptionStatus,
  AdjustmentType,
  TenantStatus,
  UserStatus,
} from './enums';
import type { Permission, StaffRole } from './permissions';
import type { OverlapResolution } from './schemas';

/** ISO 8601 timestamp, e.g. "2026-11-11T08:30:00.000Z". */
export type IsoDateTime = string;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Ref {
  id: string;
  name: string;
}
export interface MemberRef {
  id: string;
  fullName: string;
  memberNumber: string;
}
/** Who pays: a member, or a billing account (company / group organiser). */
export type PayerRef = { type: 'MEMBER'; id: string; name: string; memberNumber: string } | { type: 'ACCOUNT'; id: string; name: string };

// ---------- Auth ----------

/**
 * POST /auth/login, /auth/register-gym (+ `tenantId`), /staff-invitations/:token/accept (+ `tenantId`).
 * `token` / `tokenType` are only sent to clients that send `X-Client: mobile` or `X-Client: api`;
 * browsers get the httpOnly cookie only.
 */
export interface SessionResponse {
  token?: string;
  tokenType?: 'Bearer';
  expiresAt: IsoDateTime;
  sessionId: string;
}
export interface LoginResponse extends SessionResponse {
  /** The gym the session opened in; null only for a platform admin with no gym. */
  tenantId: string | null;
  isPlatformAdmin: boolean;
}
export interface RegisterGymResponse extends SessionResponse {
  tenantId: string;
}

/** GET /auth/me */
export interface MeResponse {
  user: {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    status: UserStatus;
    emailVerifiedAt: IsoDateTime | null;
    phoneVerifiedAt: IsoDateTime | null;
    isPlatformAdmin: boolean;
  };
  /** The gym this session works in; null when signed in without one. */
  tenant: {
    id: string;
    name: string;
    address: string | null;
    phone: string;
    email: string;
    currency: string;
    timezone: string;
    renewalMode: RenewalMode;
    expiringSoonDays: number;
    logoUrl: string | null;
  } | null;
  role: StaffRole | null;
  permissions: Permission[];
  /** Gyms the user can switch to; `permissions` is a count. */
  gyms: { id: string; name: string; role: StaffRole; permissions: number }[];
}

/** GET /auth/sessions */
export interface SessionListItem {
  id: string;
  current: boolean;
  gym: Ref | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: IsoDateTime;
  lastUsedAt: IsoDateTime;
  expiresAt: IsoDateTime;
}

// ---------- Gym settings ----------

/** GET /tenant */
export interface TenantSettings {
  id: string;
  name: string;
  slug: string;
  email: string;
  phone: string;
  status: TenantStatus;
  statusReason: string | null;
  address: string | null;
  currency: string;
  timezone: string;
  renewalMode: RenewalMode;
  expiringSoonDays: number;
  isListed: boolean;
  tagline: string | null;
  description: string | null;
  city: string | null;
  district: string | null;
  sector: string | null;
  countryCode: string | null;
  latitude: number | null;
  longitude: number | null;
  openingHours: string | null;
  showPricesPublicly: boolean;
  logoUrl: string | null;
  coverImageUrl: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

// ---------- Public directory ----------

export interface Coordinates {
  /** Both set, or both null. */
  latitude: number | null;
  longitude: number | null;
}

/** GET /public/gyms → Paginated<PublicGymListItem> (`?near=lat,lng&radiusKm=` sorts by distance). */
export interface PublicGymListItem extends Coordinates {
  slug: string;
  name: string;
  tagline: string | null;
  city: string | null;
  district: string | null;
  sector: string | null;
  address: string | null;
  /** Only with `near`; km, one decimal. */
  distanceKm: number | null;
  currency: string;
  logoUrl: string | null;
  planCount: number;
  /** Cheapest public plan; null when the gym hides prices. */
  priceFrom: number | null;
}

export interface PublicBranch extends Coordinates {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  district: string | null;
}

export interface PublicPriceOption {
  id: string;
  label: string;
  pricingKind: PricingKind;
  durationValue: number | null;
  durationUnit: DurationUnit | null;
  visitLimit: number | null;
  validityDays: number | null;
  /** What it costs now (sale price when on sale). */
  price: number;
  basePrice: number;
  onSale: boolean;
  isDefault: boolean;
}

export interface PublicPlan {
  id: string;
  name: string;
  description: string | null;
  price: number;
  durationValue: number;
  durationUnit: DurationUnit;
  benefits: string[];
  restrictions: string | null;
  options: PublicPriceOption[];
}

/** GET /public/gyms/:slug */
export interface PublicGymDetail extends Coordinates {
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  city: string | null;
  district: string | null;
  sector: string | null;
  address: string | null;
  /** Active branches, oldest first. */
  branches: PublicBranch[];
  phone: string;
  email: string;
  openingHours: string | null;
  currency: string;
  logoUrl: string | null;
  /** Empty when the gym hides prices. */
  plans: PublicPlan[];
  showPrices: boolean;
}

/** GET /public/gyms/:slug/promotions */
export interface PublicPromotion {
  name: string;
  description: string | null;
  /** e.g. "20% off", "RWF 5,000 off". */
  offer: string;
  code: string | null;
  audience: PromotionAudience;
  validUntil: CalendarDate | null;
  plans: string[];
}

// ---------- Members ----------

export interface MembershipInfo {
  status: MembershipStatus;
  validUntil: CalendarDate | null;
  daysLeft: number | null;
  currentPlan: string | null;
  currentSubscriptionId: string | null;
  upcomingSubscriptionId: string | null;
}

/** GET /members → Paginated<MemberListItem> */
export interface MemberListItem {
  id: string;
  memberNumber: string;
  fullName: string;
  phone: string;
  email: string | null;
  photoUrl: string | null;
  registrationDate: CalendarDate;
  branch: Ref | null;
  archivedAt: IsoDateTime | null;
  membership: MembershipInfo;
  /** What the member owes on their own memberships (positive = owes). */
  balance: number;
}

export interface Freeze {
  id: string;
  subscriptionId: string;
  /** First frozen day. */
  startDate: CalendarDate;
  /** Last frozen day; null while open-ended. */
  endDate: CalendarDate | null;
  /** Day the member is back. */
  returnDate: CalendarDate | null;
  openEnded: boolean;
  reason: string | null;
  status: FreezeStatus;
  state: FreezeState;
  extendedDays: number;
  createdAt: IsoDateTime;
}

export interface SubscriptionSummary {
  id: string;
  planId: string;
  planName: string;
  priceOptionId: string | null;
  priceOptionName: string | null;
  pricingKind: PricingKind;
  kind: SubscriptionKind;
  status: SubscriptionStatus;
  state: SubscriptionState;
  startDate: CalendarDate;
  endDate: CalendarDate;
  durationValue: number | null;
  durationUnit: DurationUnit | null;
  visitLimit: number | null;
  visitsUsed: number;
  visitsLeft: number | null;
  currency: string;
  listPrice: number;
  discountAmount: number;
  price: number;
  priceOverrideReason: string | null;
  amountPaid: number;
  balance: number;
  paymentStatus: SubscriptionPaymentState;
  payer: 'MEMBER' | 'ACCOUNT';
  /** Sold on top of another membership on purpose (onOverlap STACK); not moved when that one is extended. */
  isStacked: boolean;
  stackReason: string | null;
  billingAccountId: string | null;
  memberGroupId: string | null;
  branchId: string | null;
  currentFreeze: Freeze | null;
  /** Only where freezes were loaded (member detail). */
  freezes?: Freeze[];
  suspendedAt: CalendarDate | null;
  suspendedReason: string | null;
  cancelledAt: IsoDateTime | null;
  cancelReason: string | null;
  createdAt: IsoDateTime;
}

export interface RefundSummary {
  id: string;
  refundNumber: string;
  amount: number;
  status: RefundStatus;
  refundedAt: IsoDateTime | null;
}

/** A payment as listed on the member page. */
export interface MemberPayment {
  id: string;
  receiptNumber: string;
  amount: number;
  currency: string;
  method: PaymentMethod;
  methodOther: string | null;
  reference: string | null;
  paidAt: IsoDateTime;
  notes: string | null;
  status: PaymentRecordStatus;
  reversalReason: string | null;
  allocations: { subscriptionId: string; planName: string; amount: number }[];
  unallocated: number;
  refunded: number;
  pendingRefunds: number;
  refunds: RefundSummary[];
  recordedBy: string | null;
}

/** GET /members/:id */
export interface MemberDetail {
  id: string;
  memberNumber: string;
  fullName: string;
  phone: string;
  email: string | null;
  gender: Gender | null;
  dateOfBirth: CalendarDate | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  photoUrl: string | null;
  registrationDate: CalendarDate;
  registrationSource: RegistrationSource;
  branch: Ref | null;
  groups: { id: string; name: string; groupType: GroupType; status: GroupStatus; joinedAt: IsoDateTime }[];
  notesCount: number;
  /** Private notes; null unless the viewer has members.notes. */
  notes: string | null;
  archivedAt: IsoDateTime | null;
  archivedReason: string | null;
  mergedInto: MemberRef | null;
  createdAt: IsoDateTime;
  membership: MembershipInfo;
  balance: number;
  credit: number;
  money: { due: number; received: number; paid: number; owed: number; credit: number; pendingRefunds: number; balance: number };
  subscriptions: SubscriptionSummary[];
  payments: MemberPayment[];
  possibleDuplicates: DuplicateMember[];
}

// ---------- Subscriptions ----------

/** GET /subscriptions/:id */
export interface SubscriptionDetail extends Omit<SubscriptionSummary, 'freezes'> {
  freezes: Freeze[];
  discountLines: {
    id: string;
    label: string;
    discountId: string | null;
    promotionId: string | null;
    valueType: DiscountValueType;
    appliedValue: number;
    amount: number;
    reason: string | null;
    approvedById: string | null;
  }[];
  /** Payments allocated to it; `counts` is what still counts toward it (allocated − refunded, 0 if reversed). */
  payments: {
    id: string;
    receiptNumber: string;
    method: PaymentMethod;
    status: PaymentRecordStatus;
    paidAt: IsoDateTime;
    allocated: number;
    refunded: number;
    counts: number;
  }[];
  adjustments: {
    id: string;
    type: AdjustmentType;
    previousStartDate: CalendarDate | null;
    previousEndDate: CalendarDate | null;
    newStartDate: CalendarDate | null;
    newEndDate: CalendarDate | null;
    reason: string;
    adjustedById: string | null;
    createdAt: IsoDateTime;
  }[];
  member: MemberRef;
  billingAccount: { id: string; name: string; payerType: PayerType } | null;
  memberGroup: Ref | null;
  branch: Ref | null;
}

// ---------- Payments ----------

/** GET /payments/:id (also each item of GET /payments, plus `planName`). */
export interface PaymentDetail {
  id: string;
  receiptNumber: string;
  amount: number;
  currency: string;
  method: PaymentMethod;
  methodOther: string | null;
  reference: string | null;
  paidAt: IsoDateTime;
  notes: string | null;
  status: PaymentRecordStatus;
  reversedAt: IsoDateTime | null;
  reversedBy: string | null;
  reversalReason: string | null;
  payer: PayerRef;
  member: (MemberRef & { phone: string }) | null;
  billingAccount: { id: string; name: string; payerType: PayerType; contactName: string | null; contactPhone: string | null } | null;
  branch: Ref | null;
  allocations: {
    id: string;
    subscriptionId: string;
    planName: string;
    priceOptionName: string | null;
    startDate: CalendarDate;
    endDate: CalendarDate;
    member: MemberRef;
    invoice: { id: string; invoiceNumber: string | null } | null;
    amount: number;
    refunded: number;
  }[];
  allocated: number;
  /** Credit: received but not on any membership. */
  unallocated: number;
  refunded: number;
  pendingRefunds: number;
  refundable: number;
  refunds: (RefundSummary & { method: PaymentMethod; reason: string; createdAt: IsoDateTime })[];
  recordedBy: string | null;
  createdAt: IsoDateTime;
}

export interface PaymentListItem extends PaymentDetail {
  /** First allocated plan, for the list column. */
  planName: string | null;
}

/**
 * Totals of GET /payments, same filters as the list (method, branch, …).
 * - scope 'range': over the requested from/to — needs reports.view, or a query for one payer
 *   (memberId / billingAccountId / subscriptionId), which is that customer's own history.
 * - scope 'today': otherwise; today only (gym timezone) whatever from/to was asked — the cash
 *   drawer (filter method=CASH for cash in hand). The rows still follow from/to.
 */
export interface PaymentTotals {
  received: number;
  refunded: number;
  net: number;
  scope: 'range' | 'today';
  /** Days covered; null = open-ended (no from / to sent). Both equal today for scope 'today'. */
  from: CalendarDate | null;
  to: CalendarDate | null;
}

/** GET /payments */
export interface PaymentList extends Paginated<PaymentListItem> {
  totals: PaymentTotals;
}

// ---------- Invoices & statements ----------

export interface InvoiceLine {
  id: string;
  subscriptionId: string | null;
  itemName: string;
  description: string | null;
  member: MemberRef | null;
  quantity: number;
  unitPrice: number;
  discountAmount: number;
  taxAmount: number;
  lineTotal: number;
  paid: number;
  subscriptionStatus: SubscriptionStatus | null;
}

interface InvoiceBase {
  id: string;
  /** Null while DRAFT. */
  invoiceNumber: string | null;
  status: InvoiceStatus;
  state: InvoiceState;
  daysOverdue: number;
  billTo: PayerRef;
  member: (MemberRef & { email: string | null; phone: string; address: string | null }) | null;
  billingAccount: {
    id: string;
    name: string;
    address: string | null;
    payerType: PayerType;
    contactName: string | null;
    contactPhone: string | null;
    contactEmail: string | null;
  } | null;
  branch: Ref | null;
  periodStart: CalendarDate | null;
  periodEnd: CalendarDate | null;
  issuedAt: IsoDateTime | null;
  dueDate: CalendarDate | null;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  amountPaid: number;
  balance: number;
  currency: string;
  notes: string | null;
  payments: { id: string; receiptNumber: string; paidAt: IsoDateTime; method: string; status: string; amount: number }[];
  voidedAt: IsoDateTime | null;
  voidReason: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /invoices/:id */
export interface InvoiceDetail extends InvoiceBase {
  lines: InvoiceLine[];
}

/** DELETE /invoices/:id (drafts only). */
export interface InvoiceDeleted {
  deleted: boolean;
}

/**
 * POST /invoices/:id/payments: records one payment against the invoice's memberships.
 * `replayed` = the Idempotency-Key matched an earlier request; nothing new was recorded.
 */
export interface InvoicePaid {
  invoice: InvoiceDetail;
  payment: PaymentDetail;
  replayed: boolean;
}

/** GET /invoices/:id/document: ready-to-print invoice; `*Label` fields are formatted money ("RWF 30,000"). */
export interface InvoiceDocument {
  gym: { name: string; address: string | null; phone: string; email: string; logoUrl: string | null };
  /** Null while DRAFT (print as "Draft"). */
  invoiceNumber: string | null;
  state: InvoiceState;
  /** Day issued, in the gym's timezone. */
  issuedOn: CalendarDate | null;
  dueDate: CalendarDate | null;
  period: { start: CalendarDate | null; end: CalendarDate | null } | null;
  billTo: { name: string; contactName: string | null; phone: string | null; email: string | null; address: string | null };
  lines: (Omit<InvoiceLine, 'member'> & { member: MemberRef | null; unitPriceLabel: string; lineTotalLabel: string })[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  amountPaid: number;
  balance: number;
  labels: { subtotal: string; discountTotal: string; total: string; amountPaid: string; balance: string };
  currency: string;
  notes: string | null;
  voidReason: string | null;
}

export interface InvoiceListItem extends InvoiceBase {
  lineCount: number;
}

/** GET /invoices */
export interface InvoiceList extends Paginated<InvoiceListItem> {
  totals: { open: { count: number; amount: number }; overdue: { count: number; amount: number } };
}

export interface StatementEntry {
  date: CalendarDate;
  type: 'CHARGE' | 'PAYMENT' | 'REFUND';
  reference: string | null;
  description: string;
  /** Adds to what is owed (memberships, refunds paid out). */
  debit: number;
  /** Paid. */
  credit: number;
  /** Running balance after this entry; positive = owes. */
  balance: number;
}

interface StatementBase {
  from: CalendarDate;
  to: CalendarDate;
  currency: string;
  openingBalance: number;
  entries: StatementEntry[];
  totals: { charges: number; payments: number; refunds: number };
  /** Positive = owes, negative = in credit. */
  closingBalance: number;
  openInvoices: { id: string; invoiceNumber: string | null; state: InvoiceState; dueDate: CalendarDate | null; total: number; balance: number }[];
}

/** GET /members/:id/statement */
export interface MemberStatement extends StatementBase {
  payer: MemberRef & { type: 'MEMBER'; phone: string };
}

/** GET /billing-accounts/:id/statement */
export interface AccountStatement extends StatementBase {
  payer: { type: 'ACCOUNT'; id: string; name: string; payerType: PayerType; contactName: string | null; contactPhone: string | null };
}

// ---------- Dashboard ----------

export interface DashboardMember {
  id: string;
  memberNumber: string;
  fullName: string;
  phone: string;
  createdAt: IsoDateTime;
  membership: MembershipInfo;
}

/** Desk money: needs payments.view. Not revenue — who owes, what is waiting, today's payments. */
export interface DashboardOps {
  currency: string;
  outstanding: { total: number; members: number };
  /** Top 10 members by balance owed. */
  owing: (MemberRef & { phone: string; balance: number })[];
  /** Refunds waiting for approval. */
  refundRequests: { count: number; amount: number };
  /** Issued, not fully paid (amount = still due), and those past their due date. */
  invoices: { open: { count: number; amount: number }; overdue: { count: number; amount: number } };
  /** Latest 6 payments taken today (gym timezone). */
  recentPayments: {
    id: string;
    receiptNumber: string;
    amount: number;
    method: PaymentMethod;
    status: PaymentRecordStatus;
    paidAt: IsoDateTime;
    member: MemberRef | null;
    billingAccount: Ref | null;
  }[];
}

/** Revenue figures for the period: needs reports.view. */
export interface DashboardFinance {
  currency: string;
  revenue: { received: number; refunded: number; net: number };
  renewals: number;
  paymentMethods: { method: string; amount: number; count: number }[];
  revenueByMonth: { month: string; net: number }[];
  revenueByPlan: { planName: string; net: number }[];
  planDistribution: { planName: string; count: number }[];
  recentRenewals: { id: string; kind: SubscriptionKind; planName: string; createdAt: IsoDateTime; member: MemberRef }[];
}

/** GET /dashboard */
export interface DashboardResponse {
  today: CalendarDate;
  period: { from: CalendarDate; to: CalendarDate };
  counts: { total: number; active: number; expiring: number; expired: number; newThisPeriod: number };
  alerts: { expiring: DashboardMember[]; expiringTotal: number; recentlyExpired: DashboardMember[] };
  recentMembers: DashboardMember[];
  promotions: { id: string; name: string; code: string | null; validUntil: CalendarDate | null; usageCount: number; usageLimit: number | null; endsSoon: boolean }[];
  setup: { hasPlans: boolean; hasLogo: boolean; hasStaff: boolean; hasMembers: boolean };
  /** Null without payments.view. */
  ops: DashboardOps | null;
  /** Null without reports.view. */
  finance: DashboardFinance | null;
}

// ---------- Staff & invitations ----------

/** GET /invitations/:token (public): what the invite page shows before accepting. */
export interface InvitationDescription {
  email: string;
  role: StaffRole;
  gymName: string;
  /** True when this email already has a GymDesk account: ask for the password only. */
  hasAccount: boolean;
}

/** POST /invitations/:token/accept: signs the user in to the gym. */
export type AcceptInvitationResponse = RegisterGymResponse;

export interface StaffMember {
  /** Staff membership id (use for /staff/:id). */
  id: string;
  userId: string;
  fullName: string;
  email: string;
  phone: string | null;
  role: StaffRole;
  status: StaffStatus;
  jobTitle: string | null;
  branch: Ref | null;
  grants: string[];
  revokes: string[];
  /** Effective permissions: role defaults + grants − revokes. */
  permissions: Permission[];
  lastLoginAt: IsoDateTime | null;
  /** The signed-in user. */
  isYou: boolean;
}

export interface PendingInvitation {
  id: string;
  email: string;
  role: StaffRole;
  branchId: string | null;
  expiresAt: IsoDateTime;
  createdAt: IsoDateTime;
}

/** GET /staff */
export interface StaffListResponse {
  staff: StaffMember[];
  invitations: PendingInvitation[];
}

/** POST /staff/invitations. `inviteUrl` is shown once (email is not sent yet). */
export interface InvitationCreated {
  id: string;
  email: string;
  role: StaffRole;
  branchId: string | null;
  expiresAt: IsoDateTime;
  inviteUrl: string;
}

/** PATCH /staff/:id */
export interface StaffUpdated {
  id: string;
  role: StaffRole;
  status: StaffStatus;
  branchId: string | null;
  permissions: Permission[];
}

/** GET / PUT /staff/:id/profile (HR details; all null until first saved). */
export interface StaffProfile {
  staffMembershipId: string;
  jobTitle: string | null;
  employeeNumber: string | null;
  startDate: CalendarDate | null;
  endDate: CalendarDate | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  notes: string | null;
  updatedAt: IsoDateTime | null;
}

// ---------- Plans ----------

/** POST /plans/:id/options, PATCH /plans/:id/options/:optionId (also inside Plan.options). */
export interface PriceOption {
  id: string;
  planId: string;
  label: string;
  pricingKind: PricingKind;
  durationValue: number | null;
  durationUnit: DurationUnit | null;
  visitLimit: number | null;
  validityDays: number | null;
  currency: string;
  basePrice: number;
  salePrice: number | null;
  /** What it sells for now (salePrice when set). */
  price: number;
  isDefault: boolean;
  sortOrder: number;
  status: PlanStatus;
}

/** GET /plans (items), GET /plans/:id, POST /plans, PATCH /plans/:id, POST /plans/starter-set (items). */
export interface Plan {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  price: number;
  durationValue: number;
  durationUnit: DurationUnit;
  benefits: string[];
  restrictions: string | null;
  isPublic: boolean;
  status: PlanStatus;
  options: PriceOption[];
  /** Only in GET /plans: members with a live subscription on it. */
  activeMembers?: number;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

// ---------- Branches ----------

/** One weekday; GET / PUT /branches/:id/hours return all seven, Sunday first. */
export interface BranchHoursDay {
  /** 0 = Sunday. */
  dayOfWeek: number;
  day: Weekday;
  /** "HH:mm" in the gym's timezone; null when closed or not set. */
  opensAt: string | null;
  closesAt: string | null;
  isClosed: boolean;
  /** False when the gym has not set this day yet. */
  configured: boolean;
}

/** GET /branches/:id/closures (items), POST, PATCH. Times are in the gym's timezone with offset. */
export interface BranchClosure {
  id: string;
  branchId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  reason: string | null;
  createdAt: IsoDateTime;
}

/** POST /branches, PATCH /branches/:id */
export interface Branch extends Coordinates {
  id: string;
  tenantId: string;
  name: string;
  address: string | null;
  phone: string | null;
  district: string | null;
  status: BranchStatus;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /branches */
export interface BranchListItem extends Branch {
  hours: BranchHoursDay[];
  staffCount: number;
}

/** GET /branches/:id */
export interface BranchDetail extends Branch {
  hours: BranchHoursDay[];
  upcomingClosures: BranchClosure[];
}

// ---------- Groups ----------

/** GET /groups (items), POST /groups (PATCH /groups/:id returns GroupUpdated). */
export interface Group {
  id: string;
  tenantId: string;
  name: string;
  groupType: GroupType;
  status: GroupStatus;
  description: string | null;
  contactName: string | null;
  contactPhone: string | null;
  defaultDiscountId: string | null;
  memberCount: number;
  createdById: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** PATCH /groups/:id */
export type GroupUpdated = Omit<Group, 'memberCount'>;

/** GET /groups/:id */
export interface GroupDetail extends Group {
  members: (MemberRef & { phone: string; archivedAt: IsoDateTime | null; joinedAt: IsoDateTime; leftAt: IsoDateTime | null; membership: MembershipInfo })[];
  /** The account that pays for the group (organiser / company), if any. */
  billingAccount: { id: string; name: string; payerType: PayerType; isActive: boolean } | null;
  defaultDiscount: { id: string; name: string; status: DiscountStatus; label: string } | null;
}

/** POST /groups/:id/members: member ids by outcome. */
export interface GroupMembersAdded {
  added: string[];
  rejoined: string[];
  alreadyMembers: string[];
  skipped: { id: string; reason: string }[];
}

export interface GroupSaleLine {
  memberId: string;
  /** Only once created (not on a dry run). */
  subscriptionId?: string;
  fullName: string;
  memberNumber: string;
  kind: SubscriptionKind;
  startDate: CalendarDate;
  endDate: CalendarDate;
  listPrice: number;
  discountAmount: number;
  price: number;
  /** Discount labels applied. */
  discounts: string[];
  /** onOverlap STACK and it really overlaps: saved with isStacked. */
  stacked: boolean;
  /** onOverlap REPLACE: memberships that end the day before this one starts. */
  replaces: { id: string; planName: string; endDate: CalendarDate; newEndDate: CalendarDate; unusedValue: number }[];
}

/**
 * POST /groups/:id/subscriptions. A dry run fills `wouldCreate`; a real sale fills `created`.
 * Members whose dates overlap another membership are skipped (reason OVERLAP) unless `onOverlap`
 * is sent; with REPLACE, ones that cannot be replaced are skipped as REPLACE_NOT_POSSIBLE.
 */
export interface GroupSaleResponse {
  dryRun: boolean;
  group: Ref;
  plan: Ref;
  priceOption: { id: string; label: string; pricingKind: PricingKind };
  billingAccount: { id: string; name: string; payerType: PayerType } | null;
  created: GroupSaleLine[];
  wouldCreate: GroupSaleLine[];
  skipped: { memberId: string; fullName: string | null; reason: string; message: string }[];
  totals: { count: number; amount: number; skipped: number };
  /** Only when the sale asked for an invoice. */
  invoice: InvoiceDetail | null;
}

// ---------- Discounts & promotions ----------

/** GET /discounts (items), POST /discounts, PATCH /discounts/:id */
export interface Discount {
  id: string;
  name: string;
  description: string | null;
  /** e.g. "20% off". */
  label: string;
  scope: DiscountScope;
  valueType: DiscountValueType;
  value: number;
  maxDiscountAmount: number | null;
  minimumDurationValue: number | null;
  minimumDurationUnit: DurationUnit | null;
  minimumGroupSize: number | null;
  usageLimit: number | null;
  usageCount: number;
  usesLeft: number | null;
  validFrom: CalendarDate | null;
  validUntil: CalendarDate | null;
  combinable: boolean;
  status: DiscountStatus;
  state: DiscountState;
  plans: Ref[];
  priceOptions: { id: string; planId: string; label: string }[];
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /discounts/:id */
export interface DiscountDetail extends Discount {
  promotions: { id: string; name: string; status: PromotionStatus; code: string | null }[];
  defaultForGroups: { id: string; name: string; status: GroupStatus }[];
  stats: { subscriptions: number; totalDiscounted: number };
}

/** GET /promotions (items), POST /promotions, PATCH /promotions/:id */
export interface Promotion {
  id: string;
  name: string;
  description: string | null;
  code: string | null;
  /** No code: applies by itself to eligible sales while ACTIVE. */
  automatic: boolean;
  audience: PromotionAudience;
  isPublic: boolean;
  usageLimit: number | null;
  usageCount: number;
  usesLeft: number | null;
  perMemberLimit: number | null;
  validFrom: CalendarDate | null;
  validUntil: CalendarDate | null;
  status: PromotionStatus;
  state: PromotionState;
  discount: Discount;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /promotions/:id */
export interface PromotionDetail extends Promotion {
  stats: { redemptions: number; newMembers: number; revenue: number; discountGiven: number };
}

/** GET /promotions/active (for the sale form). */
export interface ActivePromotion extends Omit<Promotion, 'discount'> {
  discount: { id: string; name: string; label: string };
}

/** POST /promotions/validate-code. `reason` is an error code when not valid. */
export interface PromotionCodeCheck {
  valid: boolean;
  reason: string | null;
  message: string;
  promotion: Promotion;
}

// ---------- Billing accounts ----------

export interface BillingAccountTotals {
  subscriptions: number;
  activeNow: number;
  due: number;
  received: number;
  paid: number;
  owed: number;
  credit: number;
  balance: number;
}

/** POST /billing-accounts, PATCH /billing-accounts/:id */
export interface BillingAccount {
  id: string;
  tenantId: string;
  name: string;
  payerType: PayerType;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  memberId: string | null;
  member: MemberRef | null;
  groupId: string | null;
  group: { id: string; name: string; status: GroupStatus; groupType: GroupType } | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /billing-accounts */
export interface BillingAccountListItem extends BillingAccount {
  totals: BillingAccountTotals;
}

/** GET /billing-accounts/:id */
export interface BillingAccountDetail extends BillingAccountListItem {
  subscriptions: (Omit<SubscriptionSummary, 'createdAt'> & { member: MemberRef; createdAt: IsoDateTime })[];
  payments: { id: string; receiptNumber: string; amount: number; method: PaymentMethod; reference: string | null; status: PaymentRecordStatus; paidAt: IsoDateTime }[];
}

// ---------- Refunds ----------

/** GET /refunds (items), GET /refunds/:id, POST /refunds/:id/approve and /reject. */
export interface Refund {
  id: string;
  refundNumber: string;
  amount: number;
  currency: string;
  method: PaymentMethod;
  reference: string | null;
  reason: string;
  status: RefundStatus;
  payment: { id: string; receiptNumber: string; amount: number; status: PaymentRecordStatus; paidAt: IsoDateTime };
  payer: PayerRef;
  /** Memberships the money came off. */
  takenFrom: { subscriptionId: string; planName: string; startDate: CalendarDate; endDate: CalendarDate; amount: number }[];
  requestedBy: string | null;
  decidedBy: string | null;
  decidedAt: IsoDateTime | null;
  decisionNote: string | null;
  refundedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

/** POST /payments/:id/refunds. `replayed` = same Idempotency-Key seen before. */
export interface RefundCreated extends Refund {
  replayed: boolean;
}

// ---------- Audit ----------

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** GET /audit → Paginated<AuditEntry> */
export interface AuditEntry {
  id: string;
  tenantId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  actorUserId: string | null;
  actorName: string | null;
  reason: string | null;
  ip: string | null;
  before: Json;
  after: Json;
  createdAt: IsoDateTime;
}

// ---------- Front desk: members ----------

export type DuplicateMember = MemberRef & { phone: string; archivedAt: IsoDateTime | null };

/** POST /members/check-duplicate */
export interface DuplicateCheckResponse {
  duplicates: DuplicateMember[];
}

/** GET /members/search?q= (top 8, not archived; empty under 2 characters). `balance` is always 0 here. */
export type MemberSearchResult = MemberListItem;

/**
 * POST /members. Load GET /members/:id for the full record.
 * Error 409 POSSIBLE_DUPLICATE when the phone is already used and `confirmDuplicate` is not true:
 * body `{ code, message, duplicates: DuplicateMember[] }`. Resend with `confirmDuplicate: true`.
 * PATCH /members/:id raises the same error when the phone changes to one in use.
 */
export interface MemberCreated {
  id: string;
  memberNumber: string;
}

/** PATCH /members/:id, POST /members/:id/archive, /restore, /merge (merge: the kept member's id). */
export interface MemberIdResponse {
  id: string;
}

/** POST /members/:id/photo */
export interface MemberPhotoResponse {
  photoUrl: string;
}

// ---------- Front desk: selling a membership ----------

interface PricingLineSource {
  discountId: string;
  promotionId: string | null;
  source: DiscountSource;
  discountName: string;
  promotionName: string | null;
}

/**
 * Price breakdown of a sale. `applied` lines are taken off in order; `notApplied` says why a
 * discount or promotion did not count (e.g. TOO_SHORT, PROMOTION_EXPIRED, BETTER_DISCOUNT_APPLIED).
 * On preview this never fails: a code or discount staff picked that cannot apply shows here.
 * Creating the sale with such a pick fails with 400 DISCOUNT_NOT_ELIGIBLE: body
 * `{ code, message, reason: DiscountSkipReason, fieldErrors: { promotionCode | discountIds } }`
 * (BETTER_DISCOUNT_APPLIED does not fail the sale). An unknown code is 400 PROMOTION_CODE_INVALID
 * and an unknown discount 400 DISCOUNT_NOT_FOUND, on preview too.
 */
export interface SalePricing {
  /** Total taken off by discounts. */
  total: number;
  applied: (PricingLineSource & { label: string; amount: number })[];
  notApplied: (PricingLineSource & { reason: DiscountSkipReason; message: string })[];
}

/** POST /members/:memberId/subscriptions/preview */
export interface SubscriptionPreview {
  kind: SubscriptionKind;
  startMode: 'AFTER_CURRENT' | 'IMMEDIATE' | 'CUSTOM';
  startDate: CalendarDate;
  endDate: CalendarDate;
  pricingKind: PricingKind;
  visitLimit: number | null;
  planName: string;
  priceOption: { id: string; label: string; pricingKind: PricingKind };
  /** Option's base price. */
  listPrice: number;
  /** Saved by the option's sale price (listPrice − offerPrice). */
  saleSaving: number;
  /** Price before discounts. */
  offerPrice: number;
  discountAmount: number;
  /** What the member pays. */
  price: number;
  /** A special price was given (needs subscriptions.override_price and a reason). */
  overridden: boolean;
  discounts: SalePricing;
  previousSubscriptionId: string | null;
  /**
   * Live (not cancelled) memberships whose dates overlap the new one, after `onOverlap` was
   * applied (START_AFTER leaves none). Creating the sale while this is not empty and no
   * `onOverlap` was sent fails with 409 OVERLAP `{ code, message, overlapsWith }`.
   */
  overlapsWith: { id: string; planName: string; startDate: CalendarDate; endDate: CalendarDate }[];
  /** The choice sent, echoed. */
  onOverlap: OverlapResolution | null;
  /**
   * With REPLACE: each overlapped membership and what happens to it (ends the day before this one
   * starts). `unusedValue` is the share of its price left unused (days, or visits for a visit pack):
   * a suggestion for a discount or special price — nothing is credited automatically. When one
   * cannot be replaced (starts on/after the new one, or frozen across the start) preview and create
   * fail with 409 REPLACE_NOT_POSSIBLE.
   */
  replaces: {
    id: string;
    planName: string;
    startDate: CalendarDate;
    endDate: CalendarDate;
    newEndDate: CalendarDate;
    unusedDays: number;
    unusedValue: number;
    amountPaid: number;
    problem: string | null;
  }[];
  /** STACK was chosen and the dates really overlap: saved with isStacked. */
  stacked: boolean;
  hasUpcoming: boolean;
  currentValidUntil: CalendarDate | null;
  payer: 'MEMBER' | 'ACCOUNT';
  billingAccount: { id: string; name: string; payerType: PayerType } | null;
  memberGroupId: string | null;
  branchId: string | null;
}

/** POST /members/:memberId/subscriptions. `payment` is set when the sale included one. */
export interface SubscriptionCreated extends SubscriptionSummary {
  discounts: SalePricing;
  payment: PaymentDetail | null;
}

// ---------- Front desk: payments ----------

/** POST /payments. `replayed` = the Idempotency-Key matched an earlier request; nothing new was recorded. */
export interface PaymentCreated extends PaymentDetail {
  replayed: boolean;
}

/** GET /payments/:id/receipt: ready-to-print text; labels are already formatted in the gym's currency. */
export interface PaymentReceipt {
  gym: { name: string; address: string | null; phone: string; email: string; logoUrl: string | null };
  receiptNumber: string;
  status: PaymentRecordStatus;
  paidAt: IsoDateTime;
  /** Day paid, in the gym's timezone. */
  paidOn: CalendarDate;
  branch: string | null;
  payer:
    | { type: 'MEMBER'; id: string; name: string; memberNumber: string; phone: string | null; contactName: string | null }
    | { type: 'ACCOUNT'; id: string; name: string; phone: string | null; contactName: string | null };
  /** Method label, e.g. "MTN MoMo". */
  method: string;
  reference: string | null;
  /** What the money paid for. */
  lines: { description: string; member: string | null; period: string; amount: number; amountLabel: string }[];
  /** Kept as credit (not on any membership). */
  creditKept: number;
  refunded: number;
  currency: string;
  total: number;
  totalLabel: string;
  notes: string | null;
  receivedBy: string | null;
}

// ---------- Member notes ----------

/**
 * GET /members/:memberId/notes → Paginated<MemberNote> (newest first); POST and PATCH return one.
 * Private notes are only listed for their author and staff with members.notes_manage.
 * DELETE returns OkResponse.
 */
export interface MemberNote {
  id: string;
  memberId: string;
  note: string;
  isPrivate: boolean;
  /** Null when the author's account was removed. */
  author: { id: string; fullName: string | null } | null;
  /** Written by the viewer. */
  isMine: boolean;
  /** Viewer may edit / delete it: members.notes_manage, or the author while they have members.notes. */
  canEdit: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface OkResponse {
  ok: boolean;
}

// ---------- Changing a membership ----------

/** POST /subscriptions/:id/extend and /adjust: the membership after the change. */
export type SubscriptionChanged = SubscriptionSummary;

/** POST /subscriptions/:id/cancel. `creditReleased` = money paid on it that became credit. */
export interface SubscriptionCancelled extends SubscriptionSummary {
  creditReleased: number;
}

/**
 * POST /subscriptions/:id/freezes, /freezes/:freezeId/end, /freezes/:freezeId/cancel, and
 * /suspend + /resume (an open-ended freeze): the membership after the change and the freeze.
 * GET /subscriptions/:id/freezes returns Freeze[].
 */
export interface FreezeChange {
  subscription: SubscriptionSummary;
  freeze: Freeze;
}

// ---------- Overlap report ----------

export interface OverlapSide {
  id: string;
  planName: string;
  priceOptionName: string | null;
  startDate: CalendarDate;
  endDate: CalendarDate;
  status: SubscriptionStatus;
  isStacked: boolean;
  payer: 'MEMBER' | 'ACCOUNT';
}

export interface MembershipOverlap {
  /** The one that starts first. */
  first: OverlapSide;
  second: OverlapSide;
  /** Days both run: from → to (inclusive), `days` long. */
  from: CalendarDate;
  to: CalendarDate;
  days: number;
  /** Still running today or later. */
  current: boolean;
}

/**
 * GET /subscriptions/overlaps (members.view; `?includeStacked=true`, `?currentOnly=true`).
 * Members with overlapping live memberships, most recent overlap first. Fix them by cancelling,
 * adjusting dates, or leaving them if they were meant to stack.
 */
export interface MembershipOverlapReport {
  members: number;
  pairs: number;
  items: { member: MemberRef & { phone: string; archivedAt: IsoDateTime | null }; overlaps: MembershipOverlap[] }[];
}
