/**
 * Live updates for staff screens (GET /api/events, Server-Sent Events). An event never carries data,
 * only which areas changed, so the page refetches what it shows (with the caller's own permissions).
 */
export const EVENT_TOPICS = [
  'claims',
  'refunds',
  'payments',
  'memberships',
  'members',
  'attendance',
  'tasks',
  'invoices',
  'expenses',
  'equipment',
  'classes',
] as const;
export type EventTopic = (typeof EVENT_TOPICS)[number];

/**
 * SSE event names on GET /api/events:
 * - `ready`   {topics: []} on connect / reconnect: refetch what is on screen (changes may have been missed).
 * - `change`  {topics: EventTopic[]}: these areas changed (bursts are combined, at most about one a second).
 * - `resync`  {topics: []}: the server lost track for a moment; refetch everything on screen.
 * - `ping`    {topics: []} every 25 s, keeps proxies from closing the connection.
 * - `ended`   {topics: []}: signed out / access removed; the server closes the stream. Do not reconnect.
 */
export type LiveEventName = 'ready' | 'change' | 'resync' | 'ping' | 'ended';
export interface LiveEventData {
  topics: EventTopic[];
}

/** Which areas an audit action touches (by its prefix, e.g. "payment_claim.confirmed" → claims). */
export function topicsForAction(action: string): EventTopic[] {
  const [prefix, verb = ''] = action.split('.');
  if (verb === 'exported') return []; // a download changes nothing
  switch (prefix) {
    case 'payment_claim':
      return ['claims'];
    case 'payment':
      // Payments settle memberships, so balances on those screens change too.
      return verb.startsWith('refund') ? ['refunds', 'payments', 'memberships'] : ['payments', 'memberships'];
    case 'subscription':
      return ['memberships'];
    case 'member':
      return ['members'];
    case 'attendance':
      return ['attendance'];
    case 'task':
      return ['tasks'];
    case 'invoice':
      return ['invoices'];
    case 'expense':
      return ['expenses'];
    case 'equipment':
      return ['equipment'];
    case 'class':
      return ['classes'];
    default:
      return [];
  }
}
