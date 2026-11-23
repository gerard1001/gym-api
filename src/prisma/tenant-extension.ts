import { Prisma } from '@prisma/client';
import { requestContext } from '../common/request-context';

/**
 * Models owned by a gym. Every query on them gets `tenantId` from the request context injected
 * into its `where` (reads, updates, deletes, counts, aggregates) or `data` (creates).
 * A query without tenant context throws — isolation fails closed instead of leaking.
 *
 * Rules for code using the scoped client:
 *  - create with scalar foreign keys (`memberId`), not nested `connect` — the extension sets tenantId.
 *  - no nested writes into tenant models (nested reads via include/select are fine: the parent
 *    is already tenant-filtered and children share its tenant).
 *  - raw SQL must filter by tenant explicitly.
 */
export const TENANT_MODELS = new Set<string>([
  'AttendanceRecord',
  'PaymentClaim',
  'MemberAccessLink',
  'ReminderRule',
  'MessageTemplate',
  'GymImage',
  'GymPost',
  'GymListingReport',
  'GymEvent',
  'EventSignup',
  'MessageMedia',
  'MemberConsent',
  'OutboundMessage',
  'Task',
  'Equipment',
  'EquipmentMaintenance',
  'ExpenseCategory',
  'Expense',
  'ImportJob',
  'ImportRow',
  'GymClass',
  'ClassSession',
  'ClassBooking',
  'MemberQrCode',
  'StaffMembership',
  'Invitation',
  'Member',
  'MembershipPlan',
  'Subscription',
  'Payment',
  'Branch',
  'BranchOperatingHours',
  'BranchClosure',
  'StaffProfile',
  'MemberNote',
  'MemberGroup',
  'GroupMember',
  'MemberUserLink',
  'PlanPriceOption',
  'SubscriptionAdjustment',
  'MemberFreeze',
  'BillingAccount',
  'Discount',
  'DiscountPlan',
  'PlanPriceDiscount',
  'Promotion',
  'SubscriptionDiscount',
  'PromotionRedemption',
  'PaymentAllocation',
  'PaymentRefund',
  'PaymentRefundAllocation',
  'Invoice',
  'InvoiceLine',
]);

export const tenantIsolation = Prisma.defineExtension({
  name: 'tenant-isolation',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (!TENANT_MODELS.has(model)) return query(args);
        const tenantId = requestContext.getStore()?.tenant?.id;
        if (!tenantId) {
          throw new Error(`Tenant context is required for ${model}.${operation}`);
        }
        const a = (args ?? {}) as Record<string, any>;
        switch (operation) {
          case 'create':
            a.data = { ...a.data, tenantId };
            break;
          case 'createMany':
          case 'createManyAndReturn':
            a.data = (Array.isArray(a.data) ? a.data : [a.data]).map((d: object) => ({ ...d, tenantId }));
            break;
          case 'upsert':
            a.where = { ...a.where, tenantId };
            a.create = { ...a.create, tenantId };
            if (a.update && 'tenantId' in a.update) delete a.update.tenantId;
            break;
          default:
            // findUnique/findFirst/findMany/update/updateMany/delete/deleteMany/count/aggregate/groupBy
            a.where = { ...(a.where ?? {}), tenantId };
            if ((operation === 'update' || operation === 'updateMany') && a.data && 'tenantId' in a.data) {
              delete a.data.tenantId; // records can never move between gyms
            }
        }
        return query(a);
      },
    },
  },
});
