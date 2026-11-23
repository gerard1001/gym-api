/**
 * Response shapes of the main API endpoints, as the client receives them (JSON).
 * Timestamps are ISO strings (`IsoDateTime`); calendar days are `YYYY-MM-DD` (`CalendarDate`);
 * money is an integer in minor units of `currency`.
 *
 * The backend checks these against what its handlers actually return
 * (src/common/response-contract.ts), so a change on either side fails the backend typecheck.
 */
import type { CalendarDate } from './dates';
import type { Language } from './languages';
import type { ContactTopic } from './schemas';
import type {
  ReminderTrigger,
  MessageChannel,
  OutboundChannel,
  MessagePurpose,
  MessageStatus,
  TaskPriority,
  TaskRepeat,
  TaskStatus,
  EquipmentStatus,
  MaintenanceStatus,
  MaintenanceType,
  ExpenseStatus,
  ImportField,
  ImportRowStatus,
  ImportStatus,
  AttendanceMethod,
  BookingStatus,
  ClassSessionStatus,
  ClassStatus,
  DoorPolicy,
  DoorStatus,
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
import type { OverlapResolution, RevenueGrouping } from './schemas';
import type { TemplateKey, TemplatePlaceholder } from './message-templates';
import type { EventSignupStatus, EventStatus, GymAmenity, ListingReportAction, ListingReportReason, ListingReview, PostVisibility } from './gym-page';
import type { SaasArea, SaasBillingMode, SaasFeature, SaasFreeAccess, SaasInterval, SaasLimit, SaasRestrictions, SaasStatus } from './saas';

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
    /** Language of GymPin's emails to them; null = English. */
    language: Language | null;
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
  /** The staff member's branch in this gym (null = none / all branches). */
  branch: Ref | null;
  /** Receptionist with a branch: check-in is locked to it (other branches → 403 WRONG_BRANCH). */
  branchLocked: boolean;
  permissions: Permission[];
  /** The gym's GymPin plan for banners / upgrade prompts; null = no plan (nothing limited). */
  gymPlan: GymPlanSummary | null;
  /** Gyms the user can switch to; `permissions` is a count. */
  gyms: { id: string; name: string; role: StaffRole; permissions: number }[];
  /**
   * Gyms they work at that GymPin stopped (SUSPENDED) or archived (DEACTIVATED), so the app can say
   * why instead of "no gyms". Deleted gyms are left out. since: null for gyms stopped before 2026-12.
   */
  unavailableGyms: { id: string; name: string; status: 'SUSPENDED' | 'DEACTIVATED'; reason: string | null; since: IsoDateTime | null }[];
  /**
   * Set while a platform admin works in `tenant` as GymPin support (show the fixed banner with Exit).
   * role, branch are null then; permissions are SUPPORT_PERMISSIONS.
   */
  support: SupportAccess | null;
}

/**
 * GymPin support inside a gym. endsAt: the visit ends by itself (SUPPORT_HOURS after `since`);
 * after that, gym routes answer 403 SUPPORT_ENDED and GET /auth/me has no tenant.
 * readOnly: the gym is suspended or archived, so changes answer 403 SUPPORT_READ_ONLY.
 */
export interface SupportAccess {
  since: IsoDateTime;
  endsAt: IsoDateTime;
  readOnly: boolean;
}

/** GET /admin/stats (platform admin overview). Gym counts per status; a status with no gyms is absent. */
export interface AdminStats {
  gyms: Partial<Record<TenantStatus, number>>;
  newGymsLast30Days: number;
  /** Not archived, across all gyms. */
  members: number;
  /** Active staff memberships across all gyms. */
  staff: number;
  /** Completed payments recorded in the last 30 days, across all gyms. */
  paymentsLast30Days: number;
}

/** A message from the public contact form (GET /admin/messages, PATCH /admin/messages/:id). */
export interface AdminContactMessage {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  gymName: string | null;
  topic: ContactTopic;
  message: string;
  status: 'NEW' | 'HANDLED';
  handledAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

/** GET /admin/messages?status=NEW|HANDLED: newest first, at most 200; unread counts all NEW ones. */
export interface AdminContactMessageList {
  items: AdminContactMessage[];
  unread: number;
}

/** A gym's state as the platform admin manages it (PATCH /admin/tenants/:id and the calls below). */
export interface AdminGymLifecycle {
  id: string;
  name: string;
  status: TenantStatus;
  statusReason: string | null;
  statusChangedAt: IsoDateTime | null;
  /** A planned stop (owner warned): becomes `status` at pendingStatusAt. */
  pendingStatus: TenantStatus | null;
  pendingStatusAt: IsoDateTime | null;
  pendingReason: string | null;
  /** Permanent deletion is scheduled for this moment (archived gyms; cancellable until then). */
  deleteAt: IsoDateTime | null;
  deletionReason: string | null;
  /** Deleted: only the name (and GymPin's billing records) remain. */
  deletedAt: IsoDateTime | null;
}

/** GET /admin/tenants?status */
export interface AdminGymRow extends AdminGymLifecycle {
  email: string;
  phone: string;
  currency: string;
  timezone: string;
  createdAt: IsoDateTime;
  owner: { fullName: string; email: string } | null;
  counts: { members: number; staff: number; payments: number };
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
  /** The owner wants the gym in the public directory (it shows once GymPin approves: see `listing`). */
  isListed: boolean;
  listing: GymListingStatus;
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
  /** Door rule when the member is not covered (expired, frozen, no visits left). Default WARN. */
  checkInWhenExpired: DoorPolicy;
  /** Door rule when the member owes money. Default ALLOW. */
  checkInWhenOwing: DoorPolicy;
  /** Door rule outside the branch's opening hours or on a closed day. Default WARN. */
  checkInOutsideHours: DoorPolicy;
  /** Minutes before opening that already count as open. Default 15. */
  checkInGraceMinutes: number;
  /** Automatic messages go as app notifications to members with the GymPin app. Default true. */
  pushFirst: boolean;
  /** Members without their own language get messages in this one. Default en. */
  defaultLanguage: Language;
  /** GymPin plans to suspend (SUSPENDED) or close (DEACTIVATED) the gym at `at`: show a banner to staff. */
  plannedStop: { status: 'SUSPENDED' | 'DEACTIVATED'; at: IsoDateTime; reason: string | null } | null;
  /** How members pay the gym directly (member page); null = not set. */
  paymentDetails: GymPaymentDetails | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** How members can pay the gym directly; `enabled` turns on "I paid" claims on the member page. */
export interface GymPaymentDetails {
  enabled: boolean;
  momoPayCode: string | null;
  /** Merchant name for the pay code (*182*8*1*code#). */
  momoPayCodeName: string | null;
  momoNumber: string | null;
  /** Name on the MoMo number. */
  momoName: string | null;
  airtelNumber: string | null;
  airtelName: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankAccountName: string | null;
  note: string | null;
}

// ---------- Public directory ----------

export interface Coordinates {
  /** Both set, or both null. */
  latitude: number | null;
  longitude: number | null;
}

/** GET /public/gyms → Paginated<PublicGymListItem> (`?near=lat,lng&radiusKm=` sorts by distance). */
/** Open right now (gym time), and when it closes / next opens. */
export interface PublicOpenStatus {
  /** null = no opening hours set. */
  openNow: boolean | null;
  /** "HH:mm" it closes, when open; null when open round the clock. */
  closesAt: string | null;
  /** "HH:mm" it next opens, when closed; null when not within a week. */
  opensAt: string | null;
  /** Day of that opening: 'today', 'tomorrow' or a weekday (0 = Sunday). */
  opensOn: 'today' | 'tomorrow' | number | null;
}

export interface PublicGymListItem extends Coordinates, PublicOpenStatus {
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
  /** Card photo: the cover image, else the first gallery photo (full size, ≤1600 px); null = none. */
  coverUrl: string | null;
  planCount: number;
  /** Cheapest public plan; null when the gym hides prices. */
  priceFrom: number | null;
  /** Cheapest day pass / monthly price (sale price when on sale); null = not offered or prices hidden. */
  cheapestDayPass: number | null;
  cheapestMonthly: number | null;
}

export interface PublicBranch extends Coordinates, PublicOpenStatus {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  district: string | null;
  /** The days the gym set ("HH:mm" gym time; 0 = Sunday); a day left out is closed. Empty = no hours set. */
  hours: { dayOfWeek: number; opensAt: string | null; closesAt: string | null; isClosed: boolean }[];
  /** Closures in the next 30 days (ISO with the gym's offset). */
  closures: { name: string; startsAt: IsoDateTime; endsAt: IsoDateTime; reason: string | null }[];
}

/** GET /public/areas */
export interface PublicArea {
  /** Sector, else district. */
  name: string;
  district: string | null;
  city: string | null;
  gymCount: number;
  /** Centre of its gyms; null when none has a location. */
  lat: number | null;
  lng: number | null;
  /** Only with `near`. */
  distanceKm: number | null;
}

/** GET /public/classes/upcoming */
export interface PublicUpcomingClass {
  sessionId: string;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  name: string;
  /** area: the class's branch district, else the gym's sector / district. */
  gym: { slug: string; name: string; area: string | null; branchName: string | null };
  distanceKm: number | null;
  /** null = no limit. */
  placesLeft: number | null;
  isFull: boolean;
}

/** GET /public/activities */
export interface PublicActivityCounts {
  /** Activity tags (free text, merged case-insensitively), most gyms first. */
  activities: { key: string; count: number }[];
  amenities: { key: GymAmenity; count: number }[];
}

export type PublicPriceKind = 'dayPass' | 'monthly' | 'threeMonths' | 'year';
export interface PublicPriceKindStats {
  min: number;
  /** Median. */
  typical: number;
  max: number;
  gyms: number;
  /** [from, to) with round edges; the last band has to = null ("and above"). */
  bands: { from: number; to: number | null; count: number }[];
}

/** GET /public/prices: only gyms that show prices; null price = not offered. */
export interface PublicPrices {
  /** The currency compared (gyms in another currency are left out). */
  currency: string;
  stats: { listedGyms: number; gymsWithPrices: number; typicalMonthly: number | null; cheapestDayPass: number | null; openBefore6: number };
  kinds: Record<PublicPriceKind, PublicPriceKindStats | null>;
  rows: { slug: string; name: string; area: string | null; distanceKm: number | null; dayPass: number | null; monthly: number | null; threeMonths: number | null; year: number | null }[];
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
  coverUrl: string | null;
  /** Accent colour for the page (null = GymPin default). */
  brandColor: string | null;
  /** GYM_AMENITIES keys; GYM_AMENITY_LABELS has the names. */
  amenities: GymAmenity[];
  /** Activities / specialties tags. */
  activities: string[];
  socialLinks: GymSocialLinks;
  gallery: { url: string; caption: string | null }[];
  trainers: { name: string; jobTitle: string | null; bio: string | null; specialties: string[]; photoUrl: string | null }[];
  /** Classes in the next 7 days. */
  timetable: PublicClassSession[];
  /** Latest 3 public posts (pinned first). */
  posts: PublicGymPostCard[];
  postsTotal: number;
  /** Next 3 public events. */
  events: PublicGymEvent[];
  /** Empty when the gym hides prices. */
  plans: PublicPlan[];
  showPrices: boolean;
}

export interface GymSocialLinks {
  instagram?: string | null;
  facebook?: string | null;
  tiktok?: string | null;
  x?: string | null;
  youtube?: string | null;
  website?: string | null;
  /** WhatsApp number (E.164) visitors can message. */
  whatsapp?: string | null;
}

export interface PublicClassSession {
  className: string;
  color: string | null;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  trainerName: string | null;
  branchName: string | null;
  /** null = no limit. */
  spotsLeft: number | null;
}

/** A post on a card (lists): title, excerpt and cover, no content. Open it for the article. */
export interface PublicGymPostCard {
  id: string;
  title: string;
  /** About 200 characters of plain text, cut at a word. */
  excerpt: string;
  cover: { name: string; url: string } | null;
  visibility: PostVisibility;
  pinned: boolean;
  publishAt: IsoDateTime | null;
  expiresAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

/**
 * A whole post (GET /public/gyms/:slug/posts/:id, GET /portal/posts/:id). content is clean HTML,
 * safe to render as is: p, br, h2, h3, strong, em, u, s, a (target="_blank",
 * rel="noopener noreferrer nofollow"), ul, ol, li, blockquote, hr; images as
 * <img src="…" data-image="name" alt="…" loading="lazy"> (src made for this reader); videos as
 * <div data-youtube-video="" data-video="youtube:ID"><iframe src="https://www.youtube-nocookie.com/embed/ID" …></iframe></div>
 * (or data-vimeo-video / vimeo:ID with player.vimeo.com). text is plain text without images or videos.
 */
export interface PublicGymPost extends PublicGymPostCard {
  content: string;
  text: string;
  /** More photos shown with the article (up to 4). */
  images: { name: string; url: string }[];
}

/** POST /page/posts/:id/inline-images: put <img data-image="{name}" alt="…"> in the content. */
export interface PostInlineImage {
  name: string;
  /** Show it in the editor now (on load, content images carry their own src). */
  url: string;
}

/** GET /public/gyms/:slug/posts?page */
export interface PublicGymPosts {
  items: PublicGymPostCard[];
  total: number;
  page: number;
  pageSize: number;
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
  /** Last check-in that let them in. */
  lastVisitAt: IsoDateTime | null;
  membership: MembershipInfo;
  /** What the member owes on their own memberships (positive = owes). */
  balance: number;
  /**
   * "I paid" claims from the member page waiting for staff to confirm. null = none waiting, or the
   * caller lacks payments.view. Not money received yet: the membership is created on Confirm.
   */
  paymentWaiting: { count: number; amount: number } | null;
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
  /** Language of their messages; null = the gym's default. */
  language: Language | null;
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
  /** Last check-in that let them in. */
  lastVisitAt: IsoDateTime | null;
  mergedInto: MemberRef | null;
  createdAt: IsoDateTime;
  membership: MembershipInfo;
  balance: number;
  credit: number;
  /** As on MemberListItem; show a banner with Confirm / Reject (GET /payment-claims?memberId=<id>). */
  paymentWaiting: { count: number; amount: number } | null;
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
  gym: { name: string; address: string | null; phone: string; email: string; logoUrl: string | null; brandColor: string | null };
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
  /** Payments members sent from their page, waiting to be confirmed (GET /payment-claims). */
  paymentsToConfirm: { count: number; amount: number };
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
  /** Paid expenses in the period (by paid day). */
  expenses: { paid: number; count: number };
  /** revenue.net − expenses.paid. */
  profit: number;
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
  /** Null without equipment.report. serviceDue = routine service due within 7 days or overdue. */
  equipment: { outOfOrder: number; serviceDue: number; openRepairs: number } | null;
  /** Open tasks assigned to the viewer. */
  tasks: { open: number; overdue: number; dueToday: number };
}

// ---------- Staff & invitations ----------

/** GET /invitations/:token (public): what the invite page shows before accepting. */
export interface InvitationDescription {
  email: string;
  role: StaffRole;
  gymName: string;
  /** True when this email already has a GymPin account: ask for the password only. */
  hasAccount: boolean;
  /**
   * New account: after name + password, call POST /invitations/:token/send-code and ask for the
   * 6-digit code emailed to `email`, then accept with { fullName, password, code }.
   */
  needsCode: boolean;
}

/**
 * POST /invitations/:token/send-code (new accounts). Errors: 409 NO_CODE_NEEDED (has an account),
 * 429 CODE_RECENTLY_SENT (retryAfterSeconds) / TOO_MANY_CODES (5 per invitation),
 * 503 EMAIL_FAILED. Accept errors for the code: 400 CODE_REQUIRED, CODE_WRONG (attemptsLeft),
 * CODE_EXPIRED (15 min, or 5 wrong tries: send a new one).
 */
export interface InvitationCodeSent {
  /** Masked, e.g. "a***@gmail.com". */
  sentTo: string;
  expiresAt: IsoDateTime;
  /** Wait this long before "Send a new code". */
  resendAfterSeconds: number;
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
  /** Receptionist without a branch in a gym with several branches: assign one. */
  needsBranch: boolean;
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

/** POST /staff/invitations: emails the invitation (emailSent); `inviteUrl` is shown once as a fallback. */
export interface InvitationCreated {
  id: string;
  email: string;
  role: StaffRole;
  branchId: string | null;
  expiresAt: IsoDateTime;
  /** Shown once; share it another way if the email does not arrive. */
  inviteUrl: string;
  /** The invitation was emailed. false = not sent (show "Copy the link and send it yourself"). */
  emailSent: boolean;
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
  /** Done by GymPin support (a platform admin inside the gym); actorName then ends with " (GymPin support)". */
  viaSupport: boolean;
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

/** A membership's dates, for showing which days are already covered. */
export interface TakenRange {
  id: string;
  planName: string;
  startDate: CalendarDate;
  endDate: CalendarDate;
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
  /**
   * The member's memberships that are not over yet (current and coming), oldest first. A date
   * picker greys these days out; a start inside a gap is fine as long as the whole new range fits.
   */
  takenRanges: TakenRange[];
  /** The day after everything already sold (or today): a start date that never overlaps. */
  firstFreeDate: CalendarDate;
  payer: 'MEMBER' | 'ACCOUNT';
  billingAccount: { id: string; name: string; payerType: PayerType } | null;
  memberGroupId: string | null;
  branchId: string | null;
  /**
   * The payer's credit and what `useCredit: true` would do with it: what they already owe is
   * settled first, then this membership. Show "Use credit" only when `available > 0`.
   */
  credit: SaleCreditOutlook;
}

export interface SaleCreditOutlook {
  /** Usable credit (money kept for a pending refund is left out). */
  available: number;
  /** What the payer owes on their other memberships. */
  alreadyOwed: number;
  /** Credit that would go to `alreadyOwed`. */
  toAlreadyOwed: number;
  /** Credit that would go to this membership; the rest of its price is paid at the desk. */
  toThis: number;
  /** Credit still left after the sale. */
  left: number;
}

/** What `useCredit` did with the payer's credit. */
export interface SaleCreditUsed {
  amount: number;
  onThisMembership: number;
  onAlreadyOwed: number;
  /** Receipt the credit came from, and the membership it now pays for. */
  allocations: { receiptNumber: string; subscriptionId: string; planName: string; amount: number }[];
}

/**
 * POST /members/:memberId/subscriptions. `payment` is set when the sale included one;
 * `creditUsed` when it was sent with `useCredit: true` (null otherwise, or for a free membership).
 */
export interface SubscriptionCreated extends SubscriptionSummary {
  discounts: SalePricing;
  payment: PaymentDetail | null;
  creditUsed: SaleCreditUsed | null;
}

// ---------- Front desk: payments ----------

/** POST /payments. `replayed` = the Idempotency-Key matched an earlier request; nothing new was recorded. */
export interface PaymentCreated extends PaymentDetail {
  replayed: boolean;
}

/** GET /payments/:id/receipt: ready-to-print text; labels are already formatted in the gym's currency. */
export interface PaymentReceipt {
  /** brandColor: the gym's accent for the printed receipt (null = default). */
  gym: { name: string; address: string | null; phone: string; email: string; logoUrl: string | null; brandColor: string | null };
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

// ---------- Reports (reports.view) ----------

/**
 * GET /reports/revenue?from&to&groupBy=day|month|branch|method|staff&branchId. Default period:
 * this month so far; day grouping allows up to 366 days. Payments count when paid, refunds when the
 * money went back. Days / months are all listed (zeros included); other groupings by net, largest first.
 * - branch: key null = payments with no branch ("No branch").
 * - method: refunds count against the method the money went back by.
 * - staff: payments by who recorded them, refunds by who handed the money back.
 */
export interface RevenueReport {
  from: CalendarDate;
  to: CalendarDate;
  currency: string;
  groupBy: RevenueGrouping;
  branchId: string | null;
  totals: { received: number; refunded: number; net: number; payments: number; refunds: number };
  /** key: day "YYYY-MM-DD", month "YYYY-MM", branch / staff id, or method code. */
  items: { key: string | null; label: string; received: number; refunded: number; net: number; payments: number; refunds: number }[];
}

export interface RetentionSummary {
  /** Memberships that ended in the period (day passes left out). */
  ended: number;
  /** Next membership starts by the day after. */
  onTime: number;
  /** Starts within graceDays after the end. */
  withinGrace: number;
  /** Came back, but after the grace days. */
  later: number;
  /** Not back yet, still inside the grace days. */
  pending: number;
  /** Not back, grace days over. */
  lapsed: number;
  /** % renewed (on time + within grace) of those decided (ended − pending); null when none are. */
  renewalRate: number | null;
}

/** GET /reports/retention?from&to&graceDays=7&planId */
export interface RetentionReport {
  from: CalendarDate;
  to: CalendarDate;
  graceDays: number;
  planId: string | null;
  currency: string;
  totals: RetentionSummary;
  byPlan: (RetentionSummary & { planName: string })[];
  /** Lapsed first, then pending; most recent end first (up to 200). Use for win-back calls. */
  notRenewed: {
    member: MemberRef & { phone: string; archivedAt: IsoDateTime | null };
    subscriptionId: string;
    planName: string;
    endDate: CalendarDate;
    outcome: 'LAPSED' | 'PENDING';
    daysSinceEnd: number;
  }[];
}

// ---------- Attendance ----------

/**
 * What the door shows for a member (GET /attendance/status and inside a check-in answer).
 * - allowed: the gym's rules let them in; warning: show amber (not covered, owing, expiring, or a
 *   rule that warns); blocked: a rule blocks — `canOverride` says whether this staff member may
 *   let them in anyway (send `override.reason`).
 * - status: the reason that decided it (OWING only when owing is the stricter problem).
 */
export interface DoorView {
  member: MemberRef & { phone: string; photoUrl: string | null; archivedAt: IsoDateTime | null };
  /** Where the check-in counts: the desk's branch, else the staff member's, the member's, or the only one. null = unknown (whole gym). */
  branch: Ref | null;
  /** Open or closed right now there (message e.g. "Closed now — opens at 08:00"). */
  opening: { state: 'OPEN' | 'OUTSIDE_HOURS' | 'CLOSED'; message: string | null };
  /**
   * Everything worth knowing, whatever the gym's rules: membership problems (EXPIRED, NO_MEMBERSHIP,
   * UPCOMING, FROZEN, VISITS_USED_UP, EXPIRING_SOON), OWING, OUTSIDE_HOURS / CLOSED. Empty = all fine.
   * Use it for chips; `status` is only the reason that decided the result.
   */
  issues: DoorStatus[];
  /** Buttons that help: renew = sell/renew a membership (not covered, used up, ending soon); recordPayment = owes. */
  actions: { renew: boolean; recordPayment: boolean };
  status: DoorStatus;
  allowed: boolean;
  warning: boolean;
  blocked: boolean;
  canOverride: boolean;
  /** e.g. "Gold: 12 days left", "Expired 5 days ago (Gold) · Owes RWF 10,000". */
  message: string;
  membership: {
    status: MembershipStatus;
    validUntil: CalendarDate | null;
    daysLeft: number | null;
    currentPlan: string | null;
    /** The membership the visit counts on (null when not covered). */
    subscriptionId: string | null;
    planName: string | null;
    /** Visit packs only. */
    visitsLeft: number | null;
  };
  /** Positive = owes on their own memberships. */
  balance: number;
  lastVisitAt: IsoDateTime | null;
}

/** GET /attendance (items), and inside check-in / void / check-out answers. */
export interface AttendanceItem {
  id: string;
  member: MemberRef;
  branchId: string | null;
  subscriptionId: string | null;
  checkedInAt: IsoDateTime;
  checkedOutAt: IsoDateTime | null;
  method: AttendanceMethod;
  /** Went in (a counted visit unless voided). */
  allowed: boolean;
  status: DoorStatus;
  message: string;
  /** Let in although the rules blocked. */
  overrideReason: string | null;
  /** A visit-pack visit was used (given back if voided). */
  visitCounted: boolean;
  recordedBy: string | null;
  voidedAt: IsoDateTime | null;
  voidedBy: string | null;
  voidReason: string | null;
}

/**
 * POST /attendance/check-in (always 200). CHECKED_IN: let in (status/message are what the door
 * said before the visit was used; membership.visitsLeft is after). ALREADY_IN: an allowed check-in
 * in the last 10 minutes — `record` is that one, nothing new recorded. REFUSED: blocked; the attempt
 * is recorded. Errors: 404 QR_INVALID, 409 MEMBER_ARCHIVED, 403 when sending override without
 * attendance.override.
 */
export interface CheckInResponse extends DoorView {
  outcome: 'CHECKED_IN' | 'ALREADY_IN' | 'REFUSED';
  record: AttendanceItem;
}

/** GET /attendance?from&to&memberId&branchId&result (default: today). */
export interface AttendanceList extends Paginated<AttendanceItem> {
  from: CalendarDate;
  to: CalendarDate;
  /** Over the whole filter: counted visits, different members, refused attempts. */
  totals: { visits: number; members: number; refused: number };
}

/** GET /members/:id/qr-code (never the code itself). */
export interface MemberQrStatus {
  active: boolean;
  issuedAt: IsoDateTime | null;
  lastUsedAt: IsoDateTime | null;
}

/** POST /members/:id/qr-code: `qr` is the text to encode in the QR image — shown only now. */
export interface MemberQrIssued {
  qr: string;
  member: MemberRef;
  issuedAt: IsoDateTime;
}

/** DELETE /members/:id/qr-code */
export interface MemberQrRevoked {
  ok: boolean;
  revoked: boolean;
}

/** GET /reports/attendance?from&to&branchId (reports.view; default this month, up to 366 days). Gym time. */
export interface AttendanceReport {
  from: CalendarDate;
  to: CalendarDate;
  branchId: string | null;
  totals: { visits: number; members: number; refused: number; averagePerDay: number; busiestHour: number | null };
  /** Every day in the period, zeros included. */
  byDay: { date: CalendarDate; visits: number; members: number }[];
  /** 24 entries, hour 0–23. */
  byHour: { hour: number; visits: number }[];
  /** Monday first. */
  byWeekday: { day: string; visits: number }[];
  /** Busy times: visits per weekday (1 = Monday … 7 = Sunday) and hour (gym time); only non-zero cells. */
  heatmap: { weekday: number; hour: number; visits: number }[];
}

/** GET /reports/inactive-members?days=14 (members.view): covered today, no visit for `days` days or never. */
export interface InactiveMembersReport {
  days: number;
  total: number;
  /** Never came first, then longest absence. */
  items: {
    member: MemberRef & { phone: string };
    lastVisitAt: IsoDateTime | null;
    daysSinceVisit: number | null;
    membership: { status: MembershipStatus; currentPlan: string | null; validUntil: CalendarDate | null; daysLeft: number | null };
  }[];
}

// ---------- Classes ----------

/** POST /classes, PATCH /classes/:id, GET /classes/:id. */
export interface GymClass {
  id: string;
  name: string;
  description: string | null;
  branchId: string | null;
  /** null = no limit. */
  defaultCapacity: number | null;
  defaultDurationMinutes: number;
  /** "#RRGGBB" for the timetable. */
  color: string | null;
  status: ClassStatus;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /classes (items). */
export interface GymClassListItem extends GymClass {
  upcomingSessions: number;
}

/** A session on the timetable. Times are gym time with offset ("2026-11-20T18:00:00+02:00"). */
export interface ClassSession {
  id: string;
  class: { id: string; name: string; color: string | null };
  branchId: string | null;
  startsAt: string;
  endsAt: string;
  /** Gym-time day of the start. */
  date: CalendarDate;
  durationMinutes: number;
  /** null = no limit. */
  capacity: number | null;
  /** Holding a place: booked + attended + no-show. */
  booked: number;
  waitlisted: number;
  attended: number;
  /** null = no limit. */
  spotsLeft: number | null;
  /** id is a staff id (GET /staff). */
  trainer: { id: string; name: string | null } | null;
  status: ClassSessionStatus;
  cancelReason: string | null;
  notes: string | null;
}

/** GET /class-sessions?from&to&classId&branchId&trainerId(=me)&includeCancelled (default next 7 days). */
export interface ClassTimetable {
  from: CalendarDate;
  to: CalendarDate;
  items: ClassSession[];
}

/** POST /classes/:id/sessions */
export interface ClassSessionsCreated {
  created: number;
  /** Already on the timetable (same class, day and time), not created again. */
  skipped: number;
  sessions: ClassSession[];
}

export interface ClassBooking {
  id: string;
  sessionId: string;
  member: MemberRef & { phone: string };
  status: BookingStatus;
  bookedAt: IsoDateTime;
  cancelledAt: IsoDateTime | null;
  /** The check-in that marked them attended. */
  attendanceId: string | null;
}

/**
 * GET /class-sessions/:id; also PATCH, /cancel and DELETE …/bookings/:bookingId (the session
 * after the change). Bookings in booking order; waitlistPosition 1 = next in.
 */
export interface ClassSessionDetail extends ClassSession {
  bookings: (ClassBooking & { waitlistPosition: number | null })[];
}

/**
 * POST /class-sessions/:id/bookings. WAITLISTED when full. `covered` = a membership covers the
 * session day (not enforced here — the door rules apply at check-in). Errors: 409 ALREADY_BOOKED,
 * SESSION_CANCELLED, SESSION_OVER, MEMBER_ARCHIVED.
 */
export interface ClassBookingCreated extends ClassBooking {
  covered: boolean;
}

/**
 * POST …/bookings/:bookingId/attend. `checkIn` is null when they were already let in that day (or
 * already marked attended); otherwise the door answer. When the door REFUSED, the booking is
 * unchanged — act on the door message (override at the door, renew…) and try again.
 */
export interface ClassAttendResponse {
  booking: ClassBooking;
  checkIn: CheckInResponse | null;
}

/** GET /members/:id/class-bookings (`?past=true` for earlier ones). */
export interface MemberClassBooking extends ClassBooking {
  session: { id: string; className: string; startsAt: string; endsAt: string; status: ClassSessionStatus };
}

// ---------- Spreadsheet import (members.import) ----------

export interface ImportPlanUse {
  /** As written in the sheet ("(no plan name)" for rows with dates but no plan). */
  name: string;
  rows: number;
  /** EXISTING plan, CREATE a plan with this name, or IMPORTED = the generic "Imported membership". */
  action: 'EXISTING' | 'CREATE' | 'IMPORTED';
  planId: string | null;
  planName: string;
}

/** GET /imports/:id (also the list items, without `plans`). */
export interface ImportJobView {
  id: string;
  type: string;
  fileName: string;
  /** UPLOADED → VALIDATED (after mapping) → IMPORTING → COMPLETED / COMPLETED_WITH_ERRORS; or FAILED / CANCELLED. */
  status: ImportStatus;
  /** Column headers in the file. */
  headers: string[];
  /** field → header, once chosen. */
  mapping: Partial<Record<ImportField, string | null>> | null;
  options: {
    dateOrder: 'DMY' | 'MDY' | 'YMD';
    duplicates: 'SKIP' | 'IMPORT';
    branchId?: string | null;
    plans: { name: string; action: 'EXISTING' | 'CREATE' | 'IMPORTED'; planId?: string; price?: number; durationValue?: number; durationUnit?: DurationUnit }[];
  } | null;
  counts: { total: number; valid: number; invalid: number; duplicate: number; imported: number; skipped: number; failed: number };
  /** Why the whole import failed (status FAILED). */
  error: string | null;
  startedAt: IsoDateTime | null;
  finishedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

export interface ImportJobDetail extends ImportJobView {
  /** Plan names in the sheet and how each will be used (after mapping). */
  plans: ImportPlanUse[];
}

/** POST /imports (multipart `file`). Errors: 400 BAD_FILE with fieldErrors.file. */
export interface ImportUploaded extends ImportJobDetail {
  /** Our guess of which column is which; edit and send to PUT /imports/:id/mapping. */
  suggestedMapping: Partial<Record<ImportField, string>>;
  sample: { rowNumber: number; raw: Record<string, string> }[];
}

/** What a checked row will create. */
export interface ImportRowValues {
  fullName: string;
  /** E.164, e.g. "+250788123456". */
  phone: string;
  email: string | null;
  gender: Gender | null;
  dateOfBirth: CalendarDate | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  registrationDate: CalendarDate;
  branchId: string | null;
  notes: string | null;
  membership: { planKey: string; planName: string; startDate: CalendarDate; endDate: CalendarDate; price: number } | null;
  payment: { amount: number; method: PaymentMethod; methodOther: string | null; paidOn: CalendarDate; reference: string | null } | null;
}

export interface ImportRowView {
  /** Row in the sheet (header = 1). */
  rowNumber: number;
  status: ImportRowStatus;
  /** header → cell text. */
  raw: Record<string, string>;
  /** Fixes typed in review (field → text). */
  overrides: Record<string, string | null> | null;
  normalized: ImportRowValues | null;
  /** field → problem ("_" = the whole row, e.g. why it failed). */
  errors: Record<string, string> | null;
  /** "Member M00012 Jane Doe" or "Row 5". */
  duplicateOf: string | null;
  memberId: string | null;
  subscriptionId: string | null;
  paymentId: string | null;
}

/** PATCH /imports/:id/rows/:rowNumber */
export interface ImportRowUpdated {
  row: ImportRowView;
  job: ImportJobDetail;
}

// ---------- Expenses ----------

/** GET /expense-categories (items), POST, PATCH, POST …/starter-set (list). */
export interface ExpenseCategory {
  id: string;
  name: string;
  isActive: boolean;
}

/**
 * An expense. Without expenses.manage you only see your own. `can` says what the viewer may do
 * now. `paidAt` on a DRAFT is when the recorder said they paid (petty cash); approving then makes it PAID.
 */
export interface Expense {
  id: string;
  description: string;
  amount: number;
  currency: string;
  /** Day the cost belongs to. */
  expenseDate: CalendarDate;
  status: ExpenseStatus;
  category: Ref | null;
  branch: Ref | null;
  vendorName: string | null;
  paymentMethod: PaymentMethod | null;
  reference: string | null;
  notes: string | null;
  receiptUrl: string | null;
  paidAt: IsoDateTime | null;
  recordedBy: string | null;
  approvedBy: string | null;
  approvedAt: IsoDateTime | null;
  paidBy: string | null;
  voidedAt: IsoDateTime | null;
  voidedBy: string | null;
  voidReason: string | null;
  isMine: boolean;
  can: { edit: boolean; approve: boolean; pay: boolean; void: boolean };
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /expenses?from&to&status&categoryId&branchId&q (default this month, by expense date). */
export interface ExpenseList extends Paginated<Expense> {
  from: CalendarDate;
  to: CalendarDate;
  /** Over the dates and filters, by status (ignores the status filter). */
  totals: { waiting: { count: number; amount: number }; approved: { count: number; amount: number }; paid: { count: number; amount: number }; voided: { count: number; amount: number } };
}

/**
 * GET /reports/profit?from&to&groupBy=month|branch|category&branchId (reports.view). Cash basis:
 * payments when paid, refunds when given back, expenses when paid. month lists every month; for
 * category, items split expenses only (revenue and profit null) — see totals.
 */
export interface ProfitReport {
  from: CalendarDate;
  to: CalendarDate;
  currency: string;
  groupBy: 'month' | 'branch' | 'category';
  branchId: string | null;
  totals: { revenue: number; expenses: number; profit: number };
  items: { key: string | null; label: string; revenue: number | null; expenses: number; profit: number | null }[];
}

// ---------- Equipment ----------

/** POST /equipment, PATCH /equipment/:id, POST …/photo; also GET /equipment items. */
export interface EquipmentItem {
  id: string;
  name: string;
  category: string | null;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  branch: Ref | null;
  purchaseDate: CalendarDate | null;
  purchaseCost: number | null;
  currency: string;
  warrantyExpiresOn: CalendarDate | null;
  underWarranty: boolean;
  serviceIntervalDays: number | null;
  nextServiceDue: CalendarDate | null;
  /** OVERDUE, DUE_SOON (within 7 days), OK; null with no schedule or retired. */
  serviceState: 'OVERDUE' | 'DUE_SOON' | 'OK' | null;
  /** Negative when overdue. */
  daysUntilService: number | null;
  status: EquipmentStatus;
  /** Open fault reports and planned work. */
  openIssues: number;
  notes: string | null;
  photoUrl: string | null;
  retiredAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /equipment?status=in_use|all|ACTIVE|OUT_OF_ORDER|RETIRED&branchId&category&q&serviceDue (equipment.report). */
export interface EquipmentList {
  items: EquipmentItem[];
  /** Whole register, ignoring filters. */
  counts: { active: number; outOfOrder: number; retired: number; serviceDue: number; openRepairs: number };
  /** Categories in use. */
  categories: string[];
}

/** A fault report, planned service or repair. */
export interface MaintenanceItem {
  id: string;
  equipment: Ref;
  type: MaintenanceType;
  status: MaintenanceStatus;
  description: string;
  scheduledFor: CalendarDate | null;
  /** OPEN and planned for an earlier day. */
  overdue: boolean;
  reportedBy: string | null;
  completedOn: CalendarDate | null;
  completedBy: string | null;
  cost: number | null;
  vendorName: string | null;
  performedBy: string | null;
  resolution: string | null;
  /** The expense recorded for its cost. */
  expenseId: string | null;
  cancelReason: string | null;
  createdAt: IsoDateTime;
}

/** GET /equipment/:id */
export interface EquipmentDetail extends EquipmentItem {
  /** Total cost of completed maintenance. */
  maintenanceCost: number;
  /** Newest first (up to 200). */
  maintenance: MaintenanceItem[];
}

// ---------- Tasks ----------

/** A staff to-do. Without tasks.manage you only see tasks assigned to or created by you. */
export interface TaskItem {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: CalendarDate | null;
  /** Open and due before today. */
  overdue: boolean;
  dueToday: boolean;
  repeat: TaskRepeat;
  /** id is a staff id (GET /staff). */
  assignedTo: { id: string; name: string } | null;
  createdBy: string | null;
  branchId: string | null;
  member: MemberRef | null;
  equipment: Ref | null;
  blockedReason: string | null;
  completedAt: IsoDateTime | null;
  completedBy: string | null;
  completionNote: string | null;
  cancelReason: string | null;
  /** The task this one repeats. */
  previousTaskId: string | null;
  /** Assigned to the viewer. */
  isMine: boolean;
  can: { edit: boolean; changeStatus: boolean; complete: boolean; cancel: boolean };
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** GET /tasks?status=open|all|…&assignedTo=me|unassigned|<staffId>&priority&due=overdue|today|week|none&memberId&equipmentId&branchId&q */
export interface TaskList extends Paginated<TaskItem> {
  /** Open tasks the viewer can see, whatever the filters. */
  counts: { open: number; overdue: number; dueToday: number };
}

/** POST /tasks/:id/complete. `next` is the new task when it repeats. */
export interface TaskCompleted {
  task: TaskItem;
  next: TaskItem | null;
}

// ---------- Messaging ----------

/** GET /messaging/status */
export interface MessagingStatus {
  /** "twilio", or "log" = not set up, messages only written to the server log. */
  provider: string;
  channels: { WHATSAPP: { enabled: boolean; sandbox: boolean }; SMS: { enabled: boolean } };
  /** Delivery status and STOP replies come back from the provider. */
  callbacks: boolean;
  /** Images can be sent on WhatsApp (show "Send QR code on WhatsApp"). Needs PUBLIC_API_URL with Twilio. */
  images: boolean;
  dailyLimit: number;
  /** WhatsApp + SMS sent today (app notifications are free and not counted). */
  sentToday: number;
  /** App notifications: "expo", or "log" (only written to the server log). */
  push: { provider: 'expo' | 'log'; pushFirst: boolean; membersWithApp: number };
}

/** GET / PUT /members/:id/consents — always both channels. */
export interface MemberConsent {
  channel: MessageChannel;
  /** Messages about their own membership (default true; STOP turns it off). */
  utility: boolean;
  /** Offers and promotions (default false; opt-in only). */
  marketing: boolean;
  /** STAFF, MEMBER_REPLY…; null = never changed. */
  source: string | null;
  updatedAt: IsoDateTime | null;
}

export interface OutboundMessage {
  id: string;
  member: MemberRef | null;
  /** PUSH = GymPin app notification (`to` is the member's phone). */
  channel: OutboundChannel;
  purpose: MessagePurpose;
  to: string;
  body: string | null;
  contentSid: string | null;
  variables: Record<string, string> | null;
  /** Image sent with it (public for one hour). */
  mediaUrl: string | null;
  /** manual, test, qr-code, reminder.… */
  kind: string;
  /** SKIPPED = not sent (errorCode says why: NO_CONSENT, CHANNEL_OFF, DAILY_LIMIT…). */
  status: MessageStatus;
  provider: string;
  errorCode: string | null;
  errorMessage: string | null;
  sentBy: string | null;
  sentAt: IsoDateTime | null;
  deliveredAt: IsoDateTime | null;
  readAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

/**
 * POST /members/:id/messages. Errors: 409 NO_CONSENT, CHANNEL_OFF, MEMBER_ARCHIVED; 429
 * DAILY_LIMIT; 403 for MARKETING without messages.marketing. A provider error is not an HTTP
 * error: the message comes back FAILED with errorCode / errorMessage.
 */
export interface MessageSent extends OutboundMessage {
  /** Same Idempotency-Key as before: nothing new was sent. */
  replayed: boolean;
}

/** GET /messages?from&to&memberId&channel&status&kind (default last 30 days). */
export interface MessageList extends Paginated<OutboundMessage> {
  from: CalendarDate;
  to: CalendarDate;
  byStatus: Partial<Record<MessageStatus, number>>;
}

/**
 * POST /members/:id/qr-code/send. Makes a NEW code (older cards stop working) and sends it as an
 * image. `qr` is the new code too, so staff can print it if WhatsApp fails (message.status FAILED,
 * e.g. "not on WhatsApp"). Errors before anything changes: 409 NO_CONSENT, CHANNEL_OFF,
 * MEMBER_ARCHIVED, MEDIA_NEEDS_PUBLIC_URL; 429 DAILY_LIMIT.
 */
export interface MemberQrSent {
  message: OutboundMessage;
  qr: MemberQrIssued;
}

// ---------- Message templates ----------

export interface MessageTemplate {
  /** Custom templates: their id (for PATCH/DELETE /message-templates/custom/:id); built-ins: null. */
  id: string | null;
  key: TemplateKey;
  name: string;
  /** Text with {{placeholders}} (see TEMPLATE_PLACEHOLDERS). */
  body: string;
  purpose: MessagePurpose;
  /** Off = not sent (manual sends get 409 TEMPLATE_OFF; reminders skip it). */
  isActive: boolean;
  /** Approved WhatsApp template used on WhatsApp instead of the text. */
  whatsappContentSid: string | null;
  /** Placeholder for each WhatsApp variable in order ({{1}}, {{2}}…). */
  whatsappVariables: TemplatePlaceholder[] | null;
  /** The language of this text (built-ins: the one listed; custom: one entry per name and language). */
  language: Language;
  description: string | null;
  /** Built-ins: changed by the gym (DELETE /message-templates/:key resets to defaultBody). */
  isCustomized: boolean;
  defaultBody: string | null;
  /** Placeholders used in body. */
  placeholders: string[];
}

/** GET /message-templates; also PUT / DELETE /message-templates/:key. */
export interface MessageTemplateList {
  /** The language the built-ins are shown in (?language=, default the gym's). */
  language: Language;
  /** Always all built-ins, in a fixed order. */
  builtins: MessageTemplate[];
  custom: MessageTemplate[];
}

/** POST /message-templates/preview */
export interface TemplatePreview {
  text: string;
  /** Known placeholders that are empty for this member (e.g. no plan). */
  empty: string[];
  /** Typos: not a placeholder we know. */
  unknown: string[];
  length: number;
}

// ---------- Reminders ----------

/** GET /reminder-rules (items), POST, PATCH /reminder-rules/:id. */
export interface ReminderRule {
  id: string;
  trigger: ReminderTrigger;
  /** EXPIRING: days before the end (0 = last day); EXPIRED: days after; INACTIVE: days without a visit; BALANCE_DUE: every N days; others 0. */
  days: number;
  channel: MessageChannel;
  /** When WhatsApp is not possible for a member, use SMS. */
  smsFallback: boolean;
  /** null = the trigger's built-in message. */
  templateKey: TemplateKey | null;
  templateName: string | null;
  /** Name of the template actually used. */
  usesTemplate: string;
  /** Gym-time hour (0–23) from which it goes out. */
  sendHour: number;
  isActive: boolean;
  /** RECEIPT / WELCOME: sent shortly after the event (within 15 minutes), not at the send hour. */
  immediate: boolean;
  lastRunOn: CalendarDate | null;
  /** Sent on lastRunOn. */
  lastSent: number;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/**
 * POST /reminders/run. Per rule: candidates found today, sent / failed / skipped (no consent…),
 * alreadySent (earlier run), retryLater (daily limit or channel off — tried again next run),
 * waiting (one reminder per member per day). Receipts, welcomes and birthdays are not limited.
 * With dryRun nothing is sent and `preview` lists up to 50 members with the channel and text.
 */
export interface ReminderRunResult {
  dryRun: boolean;
  ranAt: IsoDateTime;
  today: CalendarDate;
  rules: {
    ruleId: string;
    trigger: ReminderTrigger;
    days: number;
    /** Why the rule did nothing, e.g. "The template is switched off or missing". */
    note: string | null;
    candidates: number;
    sent: number;
    failed: number;
    skipped: number;
    alreadySent: number;
    retryLater: number;
    /** Got another reminder today (max one per member per day: expiring › expired › owing › not visiting); goes out on a later day. */
    waiting: number;
    /** channel null = cannot be reached (no consent / channel off). */
    preview: { member: MemberRef; channel: MessageChannel | null; text: string }[];
  }[];
}

// ---------- Member page (pay the gym, then claim) ----------

/** POST /members/:id/page-link: a new personal link (valid 30 days) to copy and share. */
export interface MemberPageLink {
  url: string;
  expiresAt: IsoDateTime;
}

/** DELETE /members/:id/page-links: how many links were stopped. */
export interface MemberPageLinksRevoked {
  ok: boolean;
  revoked: number;
}

export interface PortalClaim {
  id: string;
  kind: 'RENEW' | 'BALANCE';
  planName: string | null;
  /** RENEW: the start date they chose; null = after their current membership. */
  startDate: CalendarDate | null;
  amount: number;
  /** What it cost when they sent it (with creditToUse: what was left to pay). */
  expectedAmount: number | null;
  /** Part paid from their credit (applied when the gym confirms); null = none. */
  creditToUse: number | null;
  method: PaymentMethod;
  /** Transaction ID; null for a plain transfer to a number. */
  reference: string | null;
  /** Number the money came from. */
  payerPhone: string | null;
  payerName: string | null;
  paidAt: IsoDateTime;
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'CANCELLED';
  rejectReason: string | null;
  createdAt: IsoDateTime;
}

/**
 * GET /portal/me (header X-Member-Link: <token from /m/<token>>). The member's own page.
 * Errors: 404 LINK_INVALID / LINK_EXPIRED ("Ask the gym for a new one").
 */
export interface PortalMe {
  /** logoUrl / coverUrl are signed links valid about an hour (refetch /portal/me to renew). brandColor: accent for the page. */
  gym: { name: string; phone: string; email: string; address: string | null; currency: string; logoUrl: string | null; coverUrl: string | null; brandColor: string | null };
  member: { fullName: string; memberNumber: string; phone: string; archived: boolean };
  membership: { status: MembershipStatus; validUntil: CalendarDate | null; daysLeft: number | null; currentPlan: string | null };
  /** Latest 5 (not cancelled). */
  memberships: { planName: string; priceOptionName: string | null; startDate: CalendarDate; endDate: CalendarDate; state: SubscriptionState; price: number; amountPaid: number; balance: number }[];
  /** Owed on their own memberships. */
  balance: number;
  /**
   * Money the gym holds for them (overpaid, a cancelled membership…), used on their next
   * membership after what they owe. Credit kept for a refund waiting for approval is left out.
   */
  credit: { available: number };
  /** Latest 5. */
  payments: { receiptNumber: string; amount: number; method: PaymentMethod; paidAt: IsoDateTime; paidOn: CalendarDate }[];
  /** Latest 10 "I paid" claims. */
  claims: PortalClaim[];
  /** How to pay the gym (MoMo code, numbers, bank, note); null = the gym does not take payments this way. */
  payTo: GymPaymentDetails | null;
  /** "I paid" is possible now (payment details on, not archived, fewer than 3 waiting). */
  canClaim: boolean;
  linkExpiresAt: IsoDateTime;
}

/** GET /portal/plans: plans the gym offers publicly. */
export interface PortalPlan {
  id: string;
  name: string;
  description: string | null;
  benefits: string[];
  options: { id: string; label: string; pricingKind: PricingKind; durationValue: number | null; durationUnit: DurationUnit | null; visitLimit: number | null; price: number; basePrice: number; onSale: boolean; isDefault: boolean }[];
}

/**
 * POST /portal/preview {planId | priceOptionId, promotionCode?, startDate?}: price and dates.
 * Without startDate it starts after their current membership. With one (today … latestStartDate)
 * the whole range must be free, else 409 OVERLAP { overlapsWith, firstFreeDate }; a day before
 * today or too far ahead is 400 VALIDATION_FAILED (fieldErrors.startDate). Send the same startDate
 * with POST /portal/claims. 400 PLAN_NOT_AVAILABLE for non-public plans; PROMOTION_CODE_INVALID
 * for an unknown code (discounts.notApplied says why a code does not apply).
 */
export interface PortalPreview {
  planName: string;
  option: { id: string; label: string; pricingKind: PricingKind };
  startDate: CalendarDate;
  endDate: CalendarDate;
  listPrice: number;
  discountAmount: number;
  /** What to pay. */
  price: number;
  discounts: SalePricing;
  /** Their memberships not over yet (current and coming): grey these days out in the date picker. */
  takenRanges: TakenRange[];
  /** The day after everything they have (or today): always free. */
  firstFreeDate: CalendarDate;
  /** Last day they may choose as a start (today + 90 days). */
  latestStartDate: CalendarDate;
  /**
   * Their credit and what using it would do (what they already owe is settled first).
   * toThis === price: POST /portal/renew-with-credit, nothing to pay. 0 < toThis < price:
   * POST /portal/claims with useCredit: true and amount = price − toThis.
   */
  credit: SaleCreditOutlook;
}

/**
 * POST /portal/renew-with-credit. 409 CREDIT_NOT_ENOUGH { credit: SaleCreditOutlook } when the
 * credit no longer covers it (nothing saved), PRICE_CHANGED { price }, NOTHING_TO_PAY (free plan),
 * CLAIMS_OFF; plus the preview's errors (OVERLAP, PLAN_NOT_AVAILABLE, …).
 */
export interface PortalCreditRenewal {
  membership: { id: string; planName: string; priceOptionName: string | null; startDate: CalendarDate; endDate: CalendarDate; price: number; amountPaid: number; balance: number };
  creditUsed: SaleCreditUsed;
  /** Credit still left after it. */
  creditLeft: number;
}

/**
 * A claim as staff see it (GET /payment-claims, …/confirm, …/reject). Compare amount with
 * expectedAmount (`mismatch`) and the reference with the MoMo / bank statement before confirming.
 */
export interface PaymentClaim {
  id: string;
  member: MemberRef & { phone: string };
  kind: 'RENEW' | 'BALANCE';
  planId: string | null;
  priceOptionId: string | null;
  planName: string | null;
  /** RENEW: the start date the member chose; null = after their current membership. Confirm can change it (startDate). */
  startDate: CalendarDate | null;
  promotionCode: string | null;
  expectedAmount: number | null;
  /**
   * RENEW partly paid from credit: the credit it would use when the member sent it ("10,000 from
   * credit + 5,000 MoMo"). Confirming applies their credit then (what they already owe first);
   * the payment pays the rest. Null = no credit.
   */
  creditToUse: number | null;
  amount: number;
  mismatch: boolean;
  method: PaymentMethod;
  /** Member's transaction ID (null for a transfer to a number); once confirmed without one, the gym's ID typed at confirm. */
  reference: string | null;
  /** Number the money came from — match it with the last digits in the gym's "You have received… from NAME (*****915)" message. */
  payerPhone: string | null;
  payerName: string | null;
  paidAt: IsoDateTime;
  /** Waiting only: other waiting/confirmed claims with the same method and amount within 10 minutes — maybe the same payment. */
  similarClaimIds: string[];
  note: string | null;
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'CANCELLED';
  decidedBy: string | null;
  decidedAt: IsoDateTime | null;
  rejectReason: string | null;
  subscriptionId: string | null;
  paymentId: string | null;
  createdAt: IsoDateTime;
}

/** GET /payment-claims?status=PENDING (default)|CONFIRMED|REJECTED|CANCELLED|all&memberId */
export interface PaymentClaimList extends Paginated<PaymentClaim> {
  /** Waiting, whatever the filter. */
  pending: number;
}

/**
 * GET /attention: counts for the sidebar badges. A part is null when the caller cannot act on it
 * (hide that badge). Refetch on the live `change` events: claims → paymentsToConfirm,
 * refunds → refundRequests, tasks → tasks, invoices / payments → overdueInvoices, equipment → equipmentOutOfOrder.
 */
export interface Attention {
  /** payments.record */
  paymentsToConfirm: { count: number; amount: number } | null;
  /** payments.reverse */
  refundRequests: { count: number; amount: number } | null;
  /** The caller's own open tasks (all of them with tasks.manage). */
  tasks: { overdue: number; dueToday: number };
  /** payments.view; amount = still due. */
  overdueInvoices: { count: number; amount: number } | null;
  /** equipment.report */
  equipmentOutOfOrder: number | null;
}

// ---------- GymPin plan & billing ----------

/**
 * On /auth/me. When GymPin is not paid, a platform admin chooses which areas pause (paused):
 * changes there answer 402 GYM_RESTRICTED (status, area). Seeing data, signing in and paying
 * GymPin always work. A missing feature answers 402 FEATURE_NOT_IN_PLAN (feature, upgradeTo); a
 * full limit 402 PLAN_LIMIT (limit, max, used) — extra fields are top-level in the error.
 */
export interface GymPlanSummary {
  /** PREVIEW: show plans as "coming later" (nothing charged). gymPlan is null while OFF. */
  billing: Exclude<SaasBillingMode, 'OFF'>;
  /** The gym pays nothing: EARLY_ACCESS (PREVIEW) or FOUNDING_GYM (free forever). Show a "free" note, no billing banners. */
  freeAccess: SaasFreeAccess | null;
  /** Lasting discount on its invoices. */
  discountPercent: number;
  status: SaasStatus;
  /** Areas paused now because GymPin is not paid (SAAS_AREA_LABELS); changes there answer 402 GYM_RESTRICTED. */
  paused: SaasArea[];
  /** Every area paused: only seeing data and paying GymPin. */
  readOnly: boolean;
  plan: { code: string; name: string };
  features: SaasFeature[];
  limits: Record<SaasLimit, number | null>;
  trialEndsAt: CalendarDate | null;
  /** Including today; null when not trialing. */
  trialDaysLeft: number | null;
  /** Open GymPin invoices still to pay. */
  amountDue: number;
  dueOn: CalendarDate | null;
}

/** GET /saas/plans, GET /public/saas-plans (pricing). Prices in RWF before VAT; null limit = unlimited. */
export interface SaasPlanInfo {
  id: string;
  code: string;
  name: string;
  description: string | null;
  monthlyPrice: number;
  /** Paid once a year. */
  annualPrice: number;
  limits: Record<SaasLimit, number | null>;
  features: SaasFeature[];
  isPublic: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  sortOrder: number;
}

export interface SaasPaymentInfo {
  id: string;
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  payerPhone: string | null;
  paidAt: IsoDateTime;
  note: string | null;
  /** PENDING = reported by the gym, waiting for GymPin to confirm. */
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED';
  rejectReason: string | null;
  createdAt: IsoDateTime;
}

export interface SaasInvoiceInfo {
  id: string;
  /** e.g. GP-2026-00012 */
  number: string;
  /** RENEWAL = next period; UPGRADE = difference for the rest of the period. */
  kind: 'RENEWAL' | 'UPGRADE' | 'MANUAL';
  description: string;
  plan: { code: string; name: string };
  interval: SaasInterval;
  periodStart: CalendarDate;
  periodEnd: CalendarDate;
  subtotal: number;
  /** The gym's lasting discount. */
  discountAmount: number;
  /** Taken from the gym's GymPin credit. */
  creditApplied: number;
  vatRate: number;
  vatAmount: number;
  total: number;
  amountPaid: number;
  /** Still to pay (0 unless OPEN). */
  amountDue: number;
  status: 'OPEN' | 'PAID' | 'VOID';
  issuedOn: CalendarDate;
  dueOn: CalendarDate;
  overdue: boolean;
  paidAt: IsoDateTime | null;
  voidReason: string | null;
  payments: SaasPaymentInfo[];
}

/** GET /saas/invoices/:id: printable. */
export interface SaasInvoiceDocument extends SaasInvoiceInfo {
  billedTo: { name: string; address: string | null; phone: string; email: string };
  payTo: SaasPayTo;
}

/** How to pay GymPin (set by platform admins). */
export interface SaasPayTo {
  momoPayCode?: string | null;
  momoPayCodeName?: string | null;
  momoNumber?: string | null;
  momoName?: string | null;
  airtelNumber?: string | null;
  airtelName?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  bankAccountName?: string | null;
  note?: string | null;
}

/**
 * GET /saas (settings.manage): the gym's GymPin plan, usage and invoices. 404 BILLING_OFF while
 * billing is OFF (hide the page). PREVIEW / founding gym: freeAccess set, nothing to pay; plan
 * changes and payments answer 409 BILLING_NOT_ACTIVE.
 */
export interface SaasOverview {
  billing: SaasBillingMode;
  freeAccess: SaasFreeAccess | null;
  discountPercent: number;
  status: SaasStatus;
  /** Areas paused now (not paid). */
  paused: SaasArea[];
  readOnly: boolean;
  /** What pauses if an invoice stays unpaid after the grace days (for the overdue warning). */
  pausedIfUnpaid: SaasArea[];
  /** Overdue / unpaid: the subscription ends on this day if still unpaid (data kept); null = no end date. */
  endsIfUnpaidOn: CalendarDate | null;
  plan: SaasPlanInfo;
  interval: SaasInterval;
  trialEndsAt: CalendarDate | null;
  trialDaysLeft: number | null;
  currentPeriodStart: CalendarDate | null;
  currentPeriodEnd: CalendarDate | null;
  /** Ends at the end of the period (POST /saas/resume to undo). */
  cancelAtPeriodEnd: boolean;
  /** A downgrade / interval change from `from`. */
  scheduledChange: { plan: { code: string; name: string }; interval: SaasInterval; from: CalendarDate | null } | null;
  creditBalance: number;
  usage: Record<SaasLimit, number>;
  limits: Record<SaasLimit, number | null>;
  /** Already above a limit (after a downgrade): adding more is blocked. */
  overLimits: SaasLimit[];
  /** Latest 12 (not void). */
  invoices: SaasInvoiceInfo[];
  amountDue: number;
  payTo: SaasPayTo;
  vatRate: number;
  /** Days after the due date before read-only. */
  graceDays: number;
}

/**
 * POST /saas/change-plan (owner). effective NOW: trial switch or upgrade (an UPGRADE invoice for the
 * rest of the period); PERIOD_END: downgrade / interval change (scheduledChange). Errors:
 * 409 OVER_PLAN_LIMITS (over[]), NO_CHANGE; 403 OWNER_ONLY.
 */
export interface SaasChangePlanResult extends SaasOverview {
  effective: 'NOW' | 'PERIOD_END';
}

/** GET /admin/saas/tenants */
export interface SaasAdminTenantRow {
  tenantId: string;
  gymName: string;
  gymStatus: TenantStatus;
  owner: { fullName: string; email: string } | null;
  status: SaasStatus;
  plan: { code: string; name: string };
  interval: SaasInterval;
  trialEndsAt: CalendarDate | null;
  currentPeriodEnd: CalendarDate | null;
  cancelAtPeriodEnd: boolean;
  members: number;
  amountDue: number;
  oldestDueOn: CalendarDate | null;
  /** Payments the gym reported, waiting for confirmation. */
  pendingPayments: number;
  creditBalance: number;
  /** Founding gym: never charged. */
  freeForever: boolean;
  discountPercent: number;
  dealNote: string | null;
}

/** GET /admin/saas/tenants/:id (and the answer of every admin action on a gym): all invoices. */
export interface SaasAdminTenantDetail extends SaasOverview {
  gym: { id: string; name: string; email: string; phone: string };
  /**
   * Most "Remove credit" can take back: unused credit plus credit used on open invoices (those go
   * back up). Credit used on paid invoices stays. POST /admin/saas/tenants/:id/credit/remove
   * {amount, reason}; 409 CREDIT_TOO_HIGH (max).
   */
  removableCredit: number;
}

/** GET /admin/saas/payments: reported by gyms, oldest first. */
export interface SaasPendingPayment extends SaasPaymentInfo {
  gym: { id: string; name: string };
  invoice: { id: string; number: string; amountDue: number };
}

/** GET/PUT /admin/saas/settings */
export interface SaasSettingsInfo {
  /** Change with PUT /admin/saas/mode. */
  mode: SaasBillingMode;
  trialDays: number;
  trialPlanCode: string;
  graceDays: number;
  /** Days after the due date before an unpaid gym is ended (0 = never). */
  autoEndAfterDays: number;
  invoiceDaysBefore: number;
  vatRate: number;
  payTo: SaasPayTo;
  /** Areas paused per status: PAST_DUE (late, within grace), SUSPENDED (after grace), CANCELLED (ended). */
  restrictions: SaasRestrictions;
}

/** GET /admin/saas/plans: every plan, with how many gyms use it. */
export interface SaasAdminPlan extends SaasPlanInfo {
  gyms: number;
}

/** PUT /admin/saas/mode */
export interface SaasModeResult {
  mode: SaasBillingMode;
  previous: SaasBillingMode;
  /** Gyms that started a fresh trial (when turned ON). */
  gymsStarted: number;
}

// ---------- Calendars & live displays ----------

/** A day on the member calendar. */
export type MemberDayState = 'COVERED' | 'FROZEN' | 'NONE';

/**
 * GET /members/:id/calendar?from&to (members.view). One entry per day (month grid or a year
 * heatmap), the memberships behind them, and what happened (visits, classes, payments).
 */
export interface MemberCalendar {
  from: CalendarDate;
  to: CalendarDate;
  today: CalendarDate;
  member: { id: string; fullName: string; registrationDate: CalendarDate };
  /** Memberships overlapping the range (not cancelled), oldest first. colorIndex: stable per membership for colouring. */
  memberships: {
    id: string;
    colorIndex: number;
    planName: string;
    priceOptionName: string | null;
    pricingKind: PricingKind;
    state: SubscriptionState;
    startDate: CalendarDate;
    endDate: CalendarDate;
    price: number;
    amountPaid: number;
    balance: number;
    visitLimit: number | null;
    visitsUsed: number;
    visitsLeft: number | null;
  }[];
  freezes: { id: string; subscriptionId: string; startDate: CalendarDate; endDate: CalendarDate | null; reason: string | null; status: 'ACTIVE' | 'ENDED' }[];
  days: {
    date: CalendarDate;
    /** COVERED by a membership, FROZEN (paused), or NONE. */
    state: MemberDayState;
    /** Memberships covering the day (usually one). */
    membershipIds: string[];
    /** A covering membership still has money owing. */
    owing: boolean;
    /** Allowed check-ins / refused attempts / class bookings that day. */
    visits: number;
    refused: number;
    classes: number;
    /** Money received that day. */
    paid: number;
  }[];
  visits: { id: string; checkedInAt: IsoDateTime; date: CalendarDate; allowed: boolean; status: string; message: string; branchName: string | null; method: AttendanceMethod }[];
  /** Class bookings: `id` is the booking, `sessionId` its session (for Came / No-show / Cancel). */
  classes: { id: string; sessionId: string; date: CalendarDate; startsAt: IsoDateTime; className: string; color: string | null; status: BookingStatus }[];
  payments: { id: string; date: CalendarDate; paidAt: IsoDateTime; amount: number; method: PaymentMethod; receiptNumber: string }[];
  summary: {
    coveredDays: number;
    frozenDays: number;
    /** Days since joining (in range) with no membership. */
    uncoveredDays: number;
    visits: number;
    /** Days with at least one visit. */
    visitDays: number;
    refused: number;
    paid: number;
    /** Last day covered without a gap from today (queued renewals count); null if not covered today. */
    coveredUntil: CalendarDate | null;
    /** Days from today until coveredUntil (0 = last day today); null if not covered. */
    daysLeft: number | null;
  };
}

/**
 * GET /calendar/renewals?from&to&branchId (members.view): who is due when. expectedAmount and
 * price are null without payments.view.
 */
export interface RenewalsCalendar {
  from: CalendarDate;
  to: CalendarDate;
  days: { date: CalendarDate; ending: number; renewed: number; notRenewed: number; expectedAmount: number | null }[];
  /** Every membership ending in the range, by end date. */
  items: {
    subscriptionId: string;
    endDate: CalendarDate;
    member: MemberRef & { phone: string };
    planName: string;
    price: number | null;
    /** The member already has a membership after this one. */
    renewed: boolean;
    /** Still owing on this membership. */
    balance: number | null;
  }[];
  totals: { ending: number; renewed: number; notRenewed: number; expectedAmount: number | null };
}

/** GET /attendance/now?hours=2&branchId (members.view): who is in the gym now (checked in, not checked out). */
export interface AttendanceNow {
  hours: number;
  total: number;
  byBranch: { branchId: string | null; branchName: string | null; count: number }[];
  items: { attendanceId: string; member: MemberRef & { photoUrl: string | null }; checkedInAt: IsoDateTime; minutesIn: number; branchName: string | null; status: string }[];
}

/**
 * GET /search?q (at least 2 characters): the top-bar search. Members are ranked by relevance
 * (fuzzy names, member number, phone in any format, email). A section is null when the caller
 * cannot see it (members.view / payments.view).
 */
export interface GlobalSearch {
  q: string;
  /** Up to 6, best first. */
  members: MemberListItem[] | null;
  /** Receipt number or transaction ID; newest first. */
  payments:
    | {
        id: string;
        receiptNumber: string;
        reference: string | null;
        amount: number;
        method: PaymentMethod;
        status: PaymentRecordStatus;
        paidAt: IsoDateTime;
        payer: { kind: 'MEMBER' | 'ACCOUNT'; id: string; name: string } | null;
      }[]
    | null;
  invoices: { id: string; invoiceNumber: string | null; status: InvoiceStatus; total: number; payerName: string | null }[] | null;
  groups: { id: string; name: string; groupType: GroupType }[] | null;
  /** Billing accounts (companies, group organisers). */
  payers: { id: string; name: string; payerType: PayerType }[] | null;
}

// ---------- Gym page (editor) ----------

/** GET /page (page.manage): everything the "My gym page" editor shows. Image URLs are staff URLs (/api/files/…). */
export interface GymPageEditor {
  slug: string;
  isListed: boolean;
  /** GymPin's review: "Under review", "Not approved: <reason>", "Hidden by GymPin: <reason>", live. */
  listing: GymListingStatus;
  publicUrl: string;
  /** Earlier addresses that still lead to the page (newest first). */
  oldAddresses: string[];
  logoUrl: string | null;
  coverUrl: string | null;
  amenities: GymAmenity[];
  activities: string[];
  socialLinks: GymSocialLinks;
  brandColor: string | null;
  gallery: { id: string; url: string; caption: string | null; sortOrder: number }[];
  /** Every active staff member, with their page card. */
  trainers: { staffId: string; name: string; role: StaffRole; jobTitle: string | null; showOnPage: boolean; publicBio: string | null; specialties: string[]; photoUrl: string | null }[];
  posts: { published: number; scheduled: number; drafts: number; hidden: number };
}

/** DRAFT (no publishAt) · SCHEDULED (publishAt later) · PUBLISHED · EXPIRED (expiresAt passed) · HIDDEN (taken down by GymPin). */
export type GymPostStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'EXPIRED' | 'HIDDEN';

/** A post card for staff (GET /page/posts) and members (GET /portal/posts). */
export interface GymPostCard extends PublicGymPostCard {
  status: GymPostStatus;
  /** Why GymPin took it down (HIDDEN). */
  hiddenReason: string | null;
  updatedAt: IsoDateTime;
}

/** A whole post in the editor (GET/POST/PATCH /page/posts…) and for a member (GET /portal/posts/:id). */
export interface GymPostInfo extends PublicGymPost {
  status: GymPostStatus;
  /** Why GymPin took it down (HIDDEN). */
  hiddenReason: string | null;
  updatedAt: IsoDateTime;
}

/** GET /page/posts?status */
export interface GymPostList {
  items: GymPostCard[];
  total: number;
}

/** GET /admin/post-reports (platform admin): reported posts. */
export interface GymPostReportInfo {
  id: string;
  reason: string;
  createdAt: IsoDateTime;
  resolvedAt: IsoDateTime | null;
  gym: { id: string; name: string; slug: string };
  post: GymPostInfo;
}

// ---------- Directory listing review ----------

/**
 * Where a gym stands with the public directory (GET /page and GET /tenant `listing`). Turning `isListed`
 * on asks GymPin for a review (PENDING); once APPROVED the owner can switch listing off and on freely.
 */
export interface GymListingStatus {
  /** null: never asked. PENDING: GymPin is reviewing. APPROVED: may appear. REJECTED: see `reason`. */
  review: ListingReview | null;
  /** Why GymPin did not approve it (REJECTED only). */
  reason: string | null;
  /** When the owner asked for the current review (PENDING). */
  submittedAt: IsoDateTime | null;
  /** When GymPin decided (APPROVED / REJECTED); null for gyms listed before reviews began. */
  reviewedAt: IsoDateTime | null;
  /** Taken off the directory by GymPin; the gym itself keeps working. */
  hidden: boolean;
  hiddenReason: string | null;
  /** In the public directory right now: listing on, approved, not hidden, gym active. */
  live: boolean;
}

/** A gym in the admin listing queue (GET /admin/listings, GET /admin/listings/:tenantId and the decisions). */
export interface AdminListingRow {
  tenantId: string;
  name: string;
  slug: string;
  city: string | null;
  district: string | null;
  sector: string | null;
  /** The gym's own contact details (as shown on its page). */
  phone: string;
  email: string;
  /** A stopped gym is not shown even when approved. */
  status: TenantStatus;
  /** The owner wants it listed. */
  isListed: boolean;
  review: ListingReview | null;
  /** Why it was rejected (REJECTED). */
  reviewReason: string | null;
  submittedAt: IsoDateTime | null;
  reviewedAt: IsoDateTime | null;
  /** The admin who decided. */
  reviewedBy: string | null;
  hiddenAt: IsoDateTime | null;
  hiddenReason: string | null;
  /** In the public directory right now. */
  live: boolean;
  /** When the gym signed up. */
  createdAt: IsoDateTime;
  /** The first active owner. */
  owner: { fullName: string; email: string; phone: string | null; emailVerified: boolean } | null;
  hasLocation: boolean;
  hasLogo: boolean;
  hasCover: boolean;
  /** Active plans shown publicly. */
  plans: number;
  /** Gallery photos. */
  photos: number;
  /** Visitor reports not yet resolved. */
  openReports: number;
}

/** GET /admin/listings/summary: tab counts. The admin nav badge is pending + openReports. */
export interface AdminListingSummary {
  pending: number;
  approved: number;
  rejected: number;
  hidden: number;
  openReports: number;
}

/** A visitor's report on a gym (GET /admin/listing-reports, POST /admin/listing-reports/:id/resolve). */
export interface AdminListingReport {
  id: string;
  reason: ListingReportReason;
  details: string | null;
  /** How to reach the visitor (as typed), if given. */
  contact: string | null;
  createdAt: IsoDateTime;
  resolvedAt: IsoDateTime | null;
  resolution: ListingReportAction | null;
  /** The admin's internal note. */
  resolutionNote: string | null;
  resolvedBy: string | null;
  gym: { id: string; name: string; slug: string; live: boolean; hidden: boolean; openReports: number };
}

// ---------- Events ----------

/** An event as visitors and members see it. Plain-text description: render line breaks, never HTML. */
export interface PublicGymEvent {
  id: string;
  title: string;
  description: string;
  location: string | null;
  branchName: string | null;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  coverUrl: string | null;
  /** 0 = free; otherwise "pay at the gym". */
  price: number;
  capacity: number | null;
  /** null = no limit. */
  spotsLeft: number | null;
  /** New sign-ups go on the waitlist. */
  full: boolean;
  /** Published and before the deadline. */
  signupOpen: boolean;
  signupDeadline: IsoDateTime;
  /** Guests each person may bring. */
  maxGuests: number;
  visibility: PostVisibility;
}

/** GET /public/gyms/:slug/events/:id */
export interface PublicGymEventDetail extends PublicGymEvent {
  /** Show "Cancelled" instead of the sign-up form. */
  cancelled: boolean;
}

/**
 * POST /public/gyms/:slug/events/:id/signups: CONFIRMED (a place) or WAITLISTED. cancelUrl is the
 * private "I can't come" link (also emailed when an email was given). Errors: 409 ALREADY_SIGNED_UP,
 * SIGNUP_CLOSED, EVENT_CANCELLED; 400 TOO_MANY_GUESTS; 404 for drafts / members-only events.
 */
export interface PublicEventSignupResult {
  status: 'CONFIRMED' | 'WAITLISTED';
  cancelUrl: string | null;
  event: PublicGymEvent;
}

/** POST /public/events/cancel {token}: 404 LINK_INVALID when used or unknown; 409 EVENT_STARTED. */
export interface EventSignupCancelled {
  cancelled: true;
  event: { title: string; startsAt: IsoDateTime };
}

/** GET /portal/events: upcoming events for the member, with their own sign-up. */
export interface MemberGymEvent extends PublicGymEvent {
  mySignup: { id: string; status: EventSignupStatus; guests: number } | null;
}

/** GET /page/events (page.manage). */
export interface GymEventInfo extends PublicGymEvent {
  branchId: string | null;
  status: EventStatus;
  cancelReason: string | null;
  /** People holding a place (sign-ups + guests). */
  people: number;
  signups: { confirmed: number; waitlisted: number; attended: number; noShow: number; cancelled: number };
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface EventSignupInfo {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  guests: number;
  note: string | null;
  status: EventSignupStatus;
  /** PUBLIC = a visitor from the gym page (a possible new member), MEMBER = from the member page, STAFF = added by staff. */
  source: 'PUBLIC' | 'MEMBER' | 'STAFF';
  /** Linked member (same phone or the member page). */
  member: { id: string; fullName: string; memberNumber: string } | null;
  createdAt: IsoDateTime;
}

/** GET /page/events/:id (and every staff action on an event). */
export interface GymEventDetail extends GymEventInfo {
  /** Oldest first (= waitlist order). */
  signupList: EventSignupInfo[];
}

/** GET /page/slug/check?slug=… */
export interface PageSlugCheck {
  slug: string;
  available: boolean;
  /** Why not (format, reserved, taken, already yours). */
  reason: string | null;
}

// ---------- Member login (app + web) ----------

/** One gym where the signed-in phone is a member. */
export interface MemberMembership {
  memberId: string;
  fullName: string;
  memberNumber: string;
  /** logoUrl: PNG; brandColor only when readable with white text. */
  gym: { id: string; name: string; slug: string; logoUrl: string | null; brandColor: string | null };
  membership: { status: MembershipStatus; validUntil: CalendarDate | null; daysLeft: number | null; currentPlan: string | null };
}

/**
 * POST /member-auth/code {phone, channel SMS|WHATSAPP}: the same answer whether or not the number
 * is a member anywhere. 429 CODE_RECENTLY_SENT (retryAfterSeconds) / TOO_MANY_CODES (5 per hour).
 */
export interface MemberCodeSent {
  /** "+250 7** *** 456" */
  sentTo: string;
  channel: 'SMS' | 'WHATSAPP';
  expiresAt: IsoDateTime;
  resendAfterSeconds: number;
}

/**
 * POST /member-auth/verify {phone, code, deviceName?, platform?}. Apps send `X-Client: mobile` and
 * get `token` (send it as `Authorization: Bearer gpm_…`); browsers get an httpOnly cookie.
 * 400 CODE_WRONG (attemptsLeft) / CODE_EXPIRED; 403 NO_MEMBERSHIP.
 */
export interface MemberLogin {
  token?: string;
  tokenType?: 'Bearer';
  sessionId: string;
  expiresAt: IsoDateTime;
  selectedMemberId: string | null;
  memberships: MemberMembership[];
}

/**
 * GET /member-auth/me. Every /portal/* endpoint works signed in (no X-Member-Link): send
 * X-Member-Id to pick the gym when there are several (else the selected one is used);
 * 401 MEMBER_UNAUTHENTICATED, 403 MEMBER_REQUIRED (memberships listed).
 */
export interface MemberMe {
  phone: string;
  /** The member's language (from their gyms; null = none set, each gym's default applies). */
  language: Language | null;
  selectedMemberId: string | null;
  sessionId: string;
  expiresAt: IsoDateTime;
  memberships: MemberMembership[];
}

/**
 * GET /member-auth/cards: this device's membership cards (one per gym). The app stores them and
 * shows a QR code that changes every `stepSeconds`, made offline:
 *   step = floor((Date.now() + (serverTime - time of fetch)) / 1000 / stepSeconds)
 *   mac  = base64url(HMAC-SHA256(base64url-decode(secret), `${prefix}.${step}`)).slice(0, macLength)
 *   QR   = `${prefix}.${step}.${mac}`
 * The door scans it into POST /attendance/check-in {qr}. 404 QR_EXPIRED = older than ~1 minute
 * (a screenshot); QR_INVALID = signed out, another gym, or not a GymPin code. Refetch when
 * online to update the status shown on the card; the secret only changes with a new sign-in.
 */
export interface MemberCards {
  serverTime: IsoDateTime;
  format: string;
  stepSeconds: number;
  macLength: 16;
  /** Cards stop working when this device signs out or the sign-in ends. */
  validUntil: IsoDateTime;
  cards: (MemberMembership & { prefix: string; secret: string })[];
}

/** GET /member-auth/sessions: the member's signed-in devices. */
export interface MemberDevice {
  id: string;
  current: boolean;
  deviceName: string | null;
  platform: 'ios' | 'android' | 'web' | null;
  createdAt: IsoDateTime;
  lastUsedAt: IsoDateTime;
}

// ---------- Push notifications ----------

/**
 * POST /member-auth/push-device or /auth/push-device {token, platform}: this signed-in device
 * gets app notifications. Registering the same token again moves it to the current session.
 * DELETE (same paths) stops them for this session. Signing out stops them too.
 */
export interface PushDeviceRegistered {
  id: string;
  platform: 'ios' | 'android';
  createdAt: IsoDateTime;
}

/**
 * The `data` an app notification carries, so the app opens the right gym and screen.
 * Members: kind reminder.* / claim.* / manual; staff: claim.new.
 */
export interface PushData {
  kind: string;
  tenantId: string;
  memberId?: string;
  messageId?: string;
  claimId?: string;
}

/** GET /portal/messages: what the gym sent this member (app, WhatsApp, SMS), newest first, 90 days. */
export interface PortalMessage {
  id: string;
  channel: OutboundChannel;
  kind: string;
  body: string | null;
  sentAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

// ---------- Door offline (staff app) ----------

/**
 * GET /attendance/door-list: everything the staff app needs to run the door without internet.
 * Refresh whenever online (e.g. every 15 minutes and on opening the door screen); statuses are
 * as of `today` and ignore opening hours. App cards (GPA1.<session>.<member id>…): the member id
 * is the 3rd dot-separated part, base64url of the 16 uuid bytes. Printed cards (GP1-…): look up
 * sha256 hex of the scanned text in `printedCards`.
 */
export interface DoorList {
  generatedAt: IsoDateTime;
  today: CalendarDate;
  policies: { expired: DoorPolicy; owing: DoorPolicy };
  members: DoorListMember[];
  printedCards: { codeHash: string; memberId: string }[];
}

export interface DoorListMember {
  id: string;
  memberNumber: string;
  fullName: string;
  photoUrl: string | null;
  branchId: string | null;
  /** What the door says today under the gym's rules (opening hours not included). */
  status: DoorStatus;
  allowed: boolean;
  warning: boolean;
  blocked: boolean;
  message: string;
  validUntil: CalendarDate | null;
}

/**
 * Per scan of POST /attendance/offline-sync. RECORDED = visit saved at scannedAt;
 * ALREADY_SYNCED = this id was uploaded before (safe to retry); DUPLICATE_VISIT = a visit is
 * already recorded within 10 minutes (e.g. checked in online too); INVALID_CODE = the code did
 * not verify for that time (forged, expired screenshot, signed-out phone): nothing recorded;
 * TOO_OLD = more than 72 hours ago, or in the future; NOT_FOUND / ARCHIVED = no such member.
 */
export interface OfflineScanResult {
  id: string;
  result: 'RECORDED' | 'ALREADY_SYNCED' | 'DUPLICATE_VISIT' | 'INVALID_CODE' | 'TOO_OLD' | 'NOT_FOUND' | 'ARCHIVED';
  message: string;
  attendanceId: string | null;
  member: { id: string; fullName: string; memberNumber: string } | null;
}

/** POST /attendance/offline-sync. Remove RECORDED / ALREADY_SYNCED / DUPLICATE_VISIT from the queue; show the others to staff. */
export interface OfflineSyncResult {
  recorded: number;
  /** Scans that were let in but could not be recorded (worth a look). */
  problems: number;
  results: OfflineScanResult[];
}
