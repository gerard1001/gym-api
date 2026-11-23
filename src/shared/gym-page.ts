/** Amenities a gym can tick on its page (the frontend shows an icon for each). */
export const GYM_AMENITIES = [
  'showers',
  'changing_rooms',
  'lockers',
  'towels',
  'parking',
  'wifi',
  'air_conditioning',
  'sauna',
  'steam_room',
  'pool',
  'massage',
  'physiotherapy',
  'personal_training',
  'group_classes',
  'cardio_area',
  'free_weights',
  'boxing_ring',
  'kids_area',
  'women_only_area',
  'cafe',
  'juice_bar',
  'shop',
  'wheelchair_access',
  'open_24h',
] as const;
export type GymAmenity = (typeof GYM_AMENITIES)[number];
export const GYM_AMENITY_LABELS: Record<GymAmenity, string> = {
  showers: 'Showers',
  changing_rooms: 'Changing rooms',
  lockers: 'Lockers',
  towels: 'Towels',
  parking: 'Parking',
  wifi: 'Wi-Fi',
  air_conditioning: 'Air conditioning',
  sauna: 'Sauna',
  steam_room: 'Steam room',
  pool: 'Swimming pool',
  massage: 'Massage',
  physiotherapy: 'Physiotherapy',
  personal_training: 'Personal training',
  group_classes: 'Group classes',
  cardio_area: 'Cardio area',
  free_weights: 'Free weights',
  boxing_ring: 'Boxing ring',
  kids_area: 'Kids area',
  women_only_area: 'Women-only area',
  cafe: 'Café',
  juice_bar: 'Juice bar',
  shop: 'Shop',
  wheelchair_access: 'Wheelchair access',
  open_24h: 'Open 24 hours',
};

export const GYM_SOCIAL_NETWORKS = ['instagram', 'facebook', 'tiktok', 'x', 'youtube', 'website'] as const;
export type GymSocialNetwork = (typeof GYM_SOCIAL_NETWORKS)[number];

export const POST_VISIBILITIES = ['PUBLIC', 'MEMBERS'] as const;
export type PostVisibility = (typeof POST_VISIBILITIES)[number];

export const EVENT_STATUSES = ['DRAFT', 'PUBLISHED', 'CANCELLED'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];
export const EVENT_SIGNUP_STATUSES = ['CONFIRMED', 'WAITLISTED', 'CANCELLED', 'ATTENDED', 'NO_SHOW'] as const;
export type EventSignupStatus = (typeof EVENT_SIGNUP_STATUSES)[number];

/** GymPin's review before a gym appears in the public directory (null on a gym = never asked). */
export const LISTING_REVIEWS = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type ListingReview = (typeof LISTING_REVIEWS)[number];
/** Admin listing tabs: HIDDEN = approved but taken off the directory by GymPin. */
export const LISTING_FILTERS = ['PENDING', 'APPROVED', 'REJECTED', 'HIDDEN'] as const;
export type ListingFilter = (typeof LISTING_FILTERS)[number];
/** Why a visitor reports a gym page. */
export const LISTING_REPORT_REASONS = ['FAKE', 'CLOSED', 'WRONG_INFO', 'OFFENSIVE', 'OTHER'] as const;
export type ListingReportReason = (typeof LISTING_REPORT_REASONS)[number];
/** What the admin did with a report: nothing wrong, or the gym was taken off the directory. */
export const LISTING_REPORT_ACTIONS = ['DISMISS', 'HIDE'] as const;
export type ListingReportAction = (typeof LISTING_REPORT_ACTIONS)[number];

/** Page addresses gyms cannot take (they would look official or clash with app routes). */
export const RESERVED_SLUGS = [
  'admin', 'api', 'app', 'auth', 'billing', 'blog', 'dashboard', 'docs', 'events', 'gym', 'gyms', 'gympin', 'help', 'login',
  'logout', 'm', 'map', 'member', 'members', 'new', 'official', 'pricing', 'public', 'register', 'search', 'settings', 'signup',
  'staff', 'support', 'terms', 'privacy', 'www',
] as const;
