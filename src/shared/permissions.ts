export const PERMISSIONS = [
  'members.view',
  'members.create',
  'members.edit',
  'members.archive',
  'members.merge',
  'members.export',
  'members.import',
  'members.notes',
  'members.notes_manage',
  'groups.manage',
  'billing.manage',
  'discounts.manage',
  'plans.manage',
  'subscriptions.manage',
  'subscriptions.override_price',
  'subscriptions.adjust',
  'payments.view',
  'payments.record',
  'payments.reverse',
  'expenses.record',
  'expenses.manage',
  'equipment.report',
  'equipment.manage',
  'tasks.manage',
  'messages.send',
  'messages.marketing',
  'attendance.checkin',
  'attendance.override',
  'classes.manage',
  'classes.book',
  'staff.manage',
  'settings.manage',
  'page.manage',
  'reports.view',
  'audit.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const STAFF_ROLES = ['OWNER', 'ADMIN', 'RECEPTIONIST', 'TRAINER'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Roles an owner/admin may assign through invitations or role changes. */
export const ASSIGNABLE_ROLES = ['ADMIN', 'RECEPTIONIST', 'TRAINER'] as const;

export const ROLE_DEFAULT_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  OWNER: PERMISSIONS,
  ADMIN: PERMISSIONS,
  RECEPTIONIST: [
    'members.view',
    'members.create',
    'members.edit',
    'members.notes',
    'subscriptions.manage',
    'payments.view',
    'payments.record',
    'expenses.record',
    'equipment.report',
    'messages.send',
    'attendance.checkin',
    'classes.book',
  ],
  TRAINER: ['members.view', 'classes.book', 'equipment.report'],
};

export const PERMISSION_LABELS: Record<Permission, string> = {
  'members.view': 'View members',
  'members.create': 'Register members',
  'members.edit': 'Edit member details',
  'members.archive': 'Archive / restore members',
  'members.merge': 'Merge duplicate members',
  'members.export': 'Export member lists',
  'members.import': 'Import members from a spreadsheet',
  'members.notes': 'Write notes on members',
  'members.notes_manage': "See private notes & edit anyone's notes",
  'groups.manage': 'Manage member groups (families, companies…)',
  'billing.manage': 'Manage billing accounts (companies & groups that pay)',
  'discounts.manage': 'Create & edit discounts and promotions',
  'plans.manage': 'Manage membership plans',
  'subscriptions.manage': 'Activate & renew memberships',
  'subscriptions.override_price': 'Give special prices',
  'subscriptions.adjust': 'Adjust dates, freeze & cancel memberships',
  'payments.view': 'View payments',
  'payments.record': 'Record payments',
  'payments.reverse': 'Reverse & refund payments',
  'expenses.record': 'Record expenses (petty cash, purchases) for approval',
  'expenses.manage': 'Approve, pay and void expenses; see all expenses',
  'equipment.report': 'See equipment and report broken machines',
  'equipment.manage': 'Manage equipment, schedule and complete maintenance',
  'tasks.manage': "Assign tasks to others and see everyone's tasks",
  'messages.send': 'Send WhatsApp / SMS messages to members about their membership',
  'messages.marketing': 'Send offers and promotions (to members who opted in)',
  'attendance.checkin': 'Check members in at the door',
  'attendance.override': 'Let members in when the gym policy blocks them',
  'classes.manage': 'Create classes and plan the timetable',
  'classes.book': 'Book members into classes and mark who came',
  'staff.manage': 'Manage staff & permissions',
  'settings.manage': 'Change gym settings',
  'reports.view': 'View revenue figures & reports',
  'audit.view': 'View audit log',
  'page.manage': 'Edit the gym page: photos, posts, amenities',
};

/**
 * Effective permissions = role defaults + grants − revokes.
 * Owners always have every permission (cannot be locked out of their own gym).
 */
export function effectivePermissions(
  role: StaffRole,
  grants: readonly string[] = [],
  revokes: readonly string[] = [],
): Permission[] {
  if (role === 'OWNER') return [...PERMISSIONS];
  const set = new Set<Permission>(ROLE_DEFAULT_PERMISSIONS[role]);
  for (const g of grants) if ((PERMISSIONS as readonly string[]).includes(g)) set.add(g as Permission);
  for (const r of revokes) set.delete(r as Permission);
  return PERMISSIONS.filter((p) => set.has(p));
}

/**
 * GymPin support (a platform admin inside a gym, POST /admin/tenants/:id/enter) works with the
 * owner's permissions except these: a whole member list leaving the gym is the gym's own call.
 * Owner-only actions (changing the GymPin plan) stay with the owner too.
 */
export const SUPPORT_EXCLUDED_PERMISSIONS = ['members.export'] as const satisfies readonly Permission[];
export const SUPPORT_PERMISSIONS: readonly Permission[] = PERMISSIONS.filter((p) => !(SUPPORT_EXCLUDED_PERMISSIONS as readonly string[]).includes(p));
/** A support visit ends by itself this long after it started (enter again to continue). */
export const SUPPORT_HOURS = 8;
