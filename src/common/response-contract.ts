/**
 * Compile-time contract between the handlers and the response types in src/shared/responses.ts
 * (which the frontend copies). Nothing here runs: `pnpm typecheck` fails when a handler's JSON
 * shape and its shared type stop matching in either direction (field added, removed or retyped).
 * When it fails, update the shared type (and tell the frontend) or fix the handler.
 */
import type { AuthController } from '../auth/auth.controller';
import type { AuthService } from '../auth/auth.service';
import type { SessionService } from '../auth/session.service';
import type { DashboardController } from '../dashboard/dashboard.controller';
import type { InvoicesService } from '../invoices/invoices.service';
import type { InvoicesController } from '../invoices/invoices.controller';
import type { StatementsService } from '../invoices/statements.service';
import type { MembersService } from '../members/members.service';
import type { MembersController } from '../members/members.controller';
import type { MemberNotesController } from '../members/member-notes.controller';
import type { SubscriptionsController } from '../subscriptions/subscriptions.controller';
import type { PaymentsService } from '../payments/payments.service';
import type { PublicController } from '../public/public.controller';
import type { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { TenantController } from '../tenant/tenant.controller';
import type { AuditController } from '../audit/audit.controller';
import type { EventsController } from '../events/events.controller';
import type { CalendarController } from '../calendar/calendar.controller';
import type { SearchController } from '../search/search.controller';
import type { PageController } from '../page/page.controller';
import type { PageAdminController } from '../page/page-admin.controller';
import type { AdminController } from '../admin/admin.controller';
import type { SupportController } from '../auth/support.controller';
import type { AdminListingsController } from '../listings/listings.controller';
import type { GymEventsController } from '../gym-events/gym-events.controller';
import type { MemberAuthController } from '../member-auth/member-auth.controller';
import type { AdminSaasController, PublicSaasPlansController, SaasController } from '../saas/saas.controller';
import type { BillingAccountsController } from '../billing/billing-accounts.controller';
import type { BranchesController } from '../branches/branches.controller';
import type { DiscountsController, PromotionsController } from '../discounts/discounts.controller';
import type { GroupsController } from '../groups/groups.controller';
import type { PaymentsController, RefundsController } from '../payments/payments.controller';
import type { PlansController } from '../plans/plans.controller';
import type { InvitationsController, StaffController } from '../staff/staff.controller';
import type { ReportsController } from '../reports/reports.controller';
import type { AttendanceController } from '../attendance/attendance.controller';
import type { ClassesController } from '../classes/classes.controller';
import type { ImportsController } from '../imports/imports.controller';
import type { ExpensesController } from '../expenses/expenses.controller';
import type { EquipmentController } from '../equipment/equipment.controller';
import type { TasksController } from '../tasks/tasks.controller';
import type { MessagingController } from '../messaging/messaging.controller';
import type { TemplatesController } from '../messaging/templates.controller';
import type { RemindersController } from '../messaging/reminders.controller';
import type { MemberPageLinkController, PaymentClaimsController, PortalController } from '../portal/portal.controller';
import type * as S from '../shared/responses';

/** What JSON.stringify makes of a value: Dates become strings, undefined fields become optional. */
type JsonValue<T> = T extends Date ? string : T extends readonly (infer U)[] ? JsonValue<U>[] : T extends object ? Jsonify<T> : T;
type UndefinedKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T];
type Flat<T> = { [K in keyof T]: T[K] };
export type Jsonify<T> = T extends unknown
  ? Flat<{ [K in Exclude<keyof T, UndefinedKeys<T>>]: JsonValue<T[K]> } & { [K in UndefinedKeys<T>]?: JsonValue<Exclude<T[K], undefined>> }>
  : never;

type Returns<F extends (...args: never[]) => unknown> = JsonValue<Awaited<ReturnType<F>>>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;
/** One-way check, for handlers that return a union of shapes the shared type merges (dry run vs real). */
type Fits<A, B> = [A] extends [B] ? true : false;

export type Contract = [
  Expect<Same<Returns<AuthController['login']>, S.LoginResponse>>,
  Expect<Same<Returns<AuthController['registerGym']>, S.RegisterGymResponse>>,
  Expect<Same<Returns<AuthService['me']>, S.MeResponse>>,
  Expect<Same<Returns<SupportController['enter']>, S.MeResponse>>,
  Expect<Same<Returns<SupportController['exit']>, S.MeResponse>>,
  Expect<Same<Returns<SessionService['listForUser']>, S.SessionListItem[]>>,
  Expect<Same<Returns<TenantController['get']>, S.TenantSettings>>,
  Expect<Same<Returns<PublicController['gyms']>, S.Paginated<S.PublicGymListItem>>>,
  Expect<Same<Returns<PublicController['gym']>, S.PublicGymDetail>>,
  Expect<Same<Returns<PublicController['promotions']>, S.PublicPromotion[]>>,
  Expect<Same<Returns<PublicController['areas']>, S.PublicArea[]>>,
  Expect<Same<Returns<PublicController['upcomingClasses']>, S.PublicUpcomingClass[]>>,
  Expect<Same<Returns<PublicController['activities']>, S.PublicActivityCounts>>,
  Expect<Same<Returns<PublicController['prices']>, S.PublicPrices>>,
  Expect<Same<Returns<MembersService['list']>, S.Paginated<S.MemberListItem>>>,
  Expect<Same<Returns<MembersService['get']>, S.MemberDetail>>,
  Expect<Same<Returns<SubscriptionsService['get']>, S.SubscriptionDetail>>,
  Expect<Same<Returns<PaymentsService['get']>, S.PaymentDetail>>,
  Expect<Same<Returns<PaymentsService['list']>, S.PaymentList>>,
  Expect<Same<Returns<InvoicesService['get']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesService['list']>, S.InvoiceList>>,
  Expect<Same<Returns<InvoicesController['create']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesController['update']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesController['addLines']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesController['removeLine']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesController['issue']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesController['void']>, S.InvoiceDetail>>,
  Expect<Same<Returns<InvoicesController['remove']>, S.InvoiceDeleted>>,
  Expect<Same<Returns<InvoicesController['document']>, S.InvoiceDocument>>,
  Expect<Same<Returns<InvoicesController['pay']>, S.InvoicePaid>>,
  Expect<Same<Returns<StatementsService['forMember']>, S.MemberStatement>>,
  Expect<Same<Returns<StatementsService['forAccount']>, S.AccountStatement>>,
  Expect<Same<Returns<DashboardController['get']>, S.DashboardResponse>>,

  Expect<Same<Returns<InvitationsController['describe']>, S.InvitationDescription>>,
  Expect<Same<Returns<InvitationsController['sendCode']>, S.InvitationCodeSent>>,
  Expect<Same<Returns<InvitationsController['accept']>, S.AcceptInvitationResponse>>,
  Expect<Same<Returns<StaffController['list']>, S.StaffListResponse>>,
  Expect<Same<Returns<StaffController['invite']>, S.InvitationCreated>>,
  Expect<Same<Returns<StaffController['update']>, S.StaffUpdated>>,
  Expect<Same<Returns<StaffController['profile']>, S.StaffProfile>>,
  Expect<Same<Returns<StaffController['putProfile']>, S.StaffProfile>>,

  Expect<Same<Returns<PlansController['list']>, S.Plan[]>>,
  Expect<Same<Returns<PlansController['get']>, S.Plan>>,
  Expect<Same<Returns<PlansController['create']>, S.Plan>>,
  Expect<Same<Returns<PlansController['update']>, S.Plan>>,
  Expect<Same<Returns<PlansController['starterSet']>, S.Plan[]>>,
  Expect<Same<Returns<PlansController['addOption']>, S.PriceOption>>,
  Expect<Same<Returns<PlansController['updateOption']>, S.PriceOption>>,

  Expect<Same<Returns<BranchesController['list']>, S.BranchListItem[]>>,
  Expect<Same<Returns<BranchesController['get']>, S.BranchDetail>>,
  Expect<Same<Returns<BranchesController['create']>, S.Branch>>,
  Expect<Same<Returns<BranchesController['update']>, S.Branch>>,
  Expect<Same<Returns<BranchesController['hours']>, S.BranchHoursDay[]>>,
  Expect<Same<Returns<BranchesController['replaceHours']>, S.BranchHoursDay[]>>,
  Expect<Same<Returns<BranchesController['closures']>, S.BranchClosure[]>>,
  Expect<Same<Returns<BranchesController['createClosure']>, S.BranchClosure>>,
  Expect<Same<Returns<BranchesController['updateClosure']>, S.BranchClosure>>,

  Expect<Same<Returns<GroupsController['list']>, S.Group[]>>,
  Expect<Same<Returns<GroupsController['get']>, S.GroupDetail>>,
  Expect<Same<Returns<GroupsController['create']>, S.Group>>,
  Expect<Same<Returns<GroupsController['update']>, S.GroupUpdated>>,
  Expect<Same<Returns<GroupsController['addMembers']>, S.GroupMembersAdded>>,
  Expect<Fits<Returns<GroupsController['createSubscriptions']>, S.GroupSaleResponse>>,

  Expect<Same<Returns<DiscountsController['list']>, S.Discount[]>>,
  Expect<Same<Returns<DiscountsController['get']>, S.DiscountDetail>>,
  Expect<Same<Returns<DiscountsController['create']>, S.Discount>>,
  Expect<Same<Returns<DiscountsController['update']>, S.Discount>>,
  Expect<Same<Returns<PromotionsController['list']>, S.Promotion[]>>,
  Expect<Same<Returns<PromotionsController['get']>, S.PromotionDetail>>,
  Expect<Same<Returns<PromotionsController['create']>, S.Promotion>>,
  Expect<Same<Returns<PromotionsController['update']>, S.Promotion>>,
  Expect<Same<Returns<PromotionsController['active']>, S.ActivePromotion[]>>,
  Expect<Same<Returns<PromotionsController['validateCode']>, S.PromotionCodeCheck>>,

  Expect<Same<Returns<BillingAccountsController['list']>, S.BillingAccountListItem[]>>,
  Expect<Same<Returns<BillingAccountsController['get']>, S.BillingAccountDetail>>,
  Expect<Same<Returns<BillingAccountsController['create']>, S.BillingAccount>>,
  Expect<Same<Returns<BillingAccountsController['update']>, S.BillingAccount>>,

  Expect<Same<Returns<RefundsController['list']>, S.Paginated<S.Refund>>>,
  Expect<Same<Returns<RefundsController['get']>, S.Refund>>,
  Expect<Same<Returns<RefundsController['approve']>, S.Refund>>,
  Expect<Same<Returns<RefundsController['reject']>, S.Refund>>,
  Expect<Same<Returns<PaymentsController['refund']>, S.RefundCreated>>,

  Expect<Same<Returns<MembersController['checkDuplicate']>, S.DuplicateCheckResponse>>,
  Expect<Same<Returns<MembersController['search']>, S.MemberSearchResult[]>>,
  Expect<Same<Returns<MembersController['create']>, S.MemberCreated>>,
  Expect<Same<Returns<MembersController['update']>, S.MemberIdResponse>>,
  Expect<Same<Returns<MembersController['archive']>, S.MemberIdResponse>>,
  Expect<Same<Returns<MembersController['restore']>, S.MemberIdResponse>>,
  Expect<Same<Returns<MembersController['merge']>, S.MemberIdResponse>>,
  Expect<Same<Returns<MembersController['photo']>, S.MemberPhotoResponse>>,
  Expect<Same<Returns<SubscriptionsController['preview']>, S.SubscriptionPreview>>,
  Expect<Same<Returns<SubscriptionsController['create']>, S.SubscriptionCreated>>,
  Expect<Same<Returns<PaymentsController['create']>, S.PaymentCreated>>,
  Expect<Same<Returns<PaymentsController['receipt']>, S.PaymentReceipt>>,

  Expect<Same<Returns<MemberNotesController['list']>, S.Paginated<S.MemberNote>>>,
  Expect<Same<Returns<MemberNotesController['create']>, S.MemberNote>>,
  Expect<Same<Returns<MemberNotesController['update']>, S.MemberNote>>,
  Expect<Same<Returns<MemberNotesController['remove']>, S.OkResponse>>,
  Expect<Same<Returns<SubscriptionsController['extend']>, S.SubscriptionChanged>>,
  Expect<Same<Returns<SubscriptionsController['adjust']>, S.SubscriptionChanged>>,
  Expect<Same<Returns<SubscriptionsController['cancel']>, S.SubscriptionCancelled>>,
  Expect<Same<Returns<SubscriptionsController['listFreezes']>, S.Freeze[]>>,
  Expect<Same<Returns<SubscriptionsController['createFreeze']>, S.FreezeChange>>,
  Expect<Same<Returns<SubscriptionsController['endFreeze']>, S.FreezeChange>>,
  Expect<Same<Returns<SubscriptionsController['unfreezeDays']>, S.FreezeChange>>,
  Expect<Same<Returns<SubscriptionsController['cancelFreeze']>, S.FreezeChange>>,
  Expect<Same<Returns<SubscriptionsController['suspend']>, S.FreezeChange>>,
  Expect<Same<Returns<SubscriptionsController['resume']>, S.FreezeChange>>,
  Expect<Same<Returns<SubscriptionsController['overlaps']>, S.MembershipOverlapReport>>,
  Expect<Same<Returns<ReportsController['revenue']>, S.RevenueReport>>,
  Expect<Same<Returns<ReportsController['retention']>, S.RetentionReport>>,
  Expect<Same<Returns<ReportsController['attendance']>, S.AttendanceReport>>,
  Expect<Same<Returns<ReportsController['inactive']>, S.InactiveMembersReport>>,
  Expect<Same<Returns<AttendanceController['status']>, S.DoorView>>,
  Expect<Same<Returns<AttendanceController['checkIn']>, S.CheckInResponse>>,
  Expect<Same<Returns<AttendanceController['list']>, S.AttendanceList>>,
  Expect<Same<Returns<AttendanceController['void']>, S.AttendanceItem>>,
  Expect<Same<Returns<AttendanceController['addPastVisit']>, S.AttendanceItem>>,
  Expect<Same<Returns<AttendanceController['checkOut']>, S.AttendanceItem>>,
  Expect<Same<Returns<AttendanceController['qrStatus']>, S.MemberQrStatus>>,
  Expect<Same<Returns<AttendanceController['issueQr']>, S.MemberQrIssued>>,
  Expect<Same<Returns<AttendanceController['revokeQr']>, S.MemberQrRevoked>>,
  Expect<Same<Returns<AttendanceController['sendQr']>, S.MemberQrSent>>,
  Expect<Same<Returns<ClassesController['listClasses']>, S.GymClassListItem[]>>,
  Expect<Same<Returns<ClassesController['createClass']>, S.GymClass>>,
  Expect<Same<Returns<ClassesController['getClass']>, S.GymClass>>,
  Expect<Same<Returns<ClassesController['updateClass']>, S.GymClass>>,
  Expect<Same<Returns<ClassesController['createSessions']>, S.ClassSessionsCreated>>,
  Expect<Same<Returns<ClassesController['listSessions']>, S.ClassTimetable>>,
  Expect<Same<Returns<ClassesController['getSession']>, S.ClassSessionDetail>>,
  Expect<Same<Returns<ClassesController['updateSession']>, S.ClassSessionDetail>>,
  Expect<Same<Returns<ClassesController['cancelSession']>, S.ClassSessionDetail>>,
  Expect<Same<Returns<ClassesController['book']>, S.ClassBookingCreated>>,
  Expect<Same<Returns<ClassesController['cancelBooking']>, S.ClassSessionDetail>>,
  Expect<Same<Returns<ClassesController['attend']>, S.ClassAttendResponse>>,
  Expect<Same<Returns<ClassesController['noShow']>, S.ClassBooking>>,
  Expect<Same<Returns<ClassesController['memberBookings']>, S.MemberClassBooking[]>>,
  Expect<Same<Returns<ImportsController['list']>, S.ImportJobView[]>>,
  Expect<Same<Returns<ImportsController['upload']>, S.ImportUploaded>>,
  Expect<Same<Returns<ImportsController['get']>, S.ImportJobDetail>>,
  Expect<Same<Returns<ImportsController['map']>, S.ImportJobDetail>>,
  Expect<Same<Returns<ImportsController['rows']>, S.Paginated<S.ImportRowView>>>,
  Expect<Same<Returns<ImportsController['updateRow']>, S.ImportRowUpdated>>,
  Expect<Same<Returns<ImportsController['run']>, S.ImportJobDetail>>,
  Expect<Same<Returns<ImportsController['cancel']>, S.ImportJobDetail>>,
  Expect<Same<Returns<ExpensesController['categories']>, S.ExpenseCategory[]>>,
  Expect<Same<Returns<ExpensesController['createCategory']>, S.ExpenseCategory>>,
  Expect<Same<Returns<ExpensesController['starter']>, S.ExpenseCategory[]>>,
  Expect<Same<Returns<ExpensesController['updateCategory']>, S.ExpenseCategory>>,
  Expect<Same<Returns<ExpensesController['list']>, S.ExpenseList>>,
  Expect<Same<Returns<ExpensesController['create']>, S.Expense>>,
  Expect<Same<Returns<ExpensesController['get']>, S.Expense>>,
  Expect<Same<Returns<ExpensesController['update']>, S.Expense>>,
  Expect<Same<Returns<ExpensesController['approve']>, S.Expense>>,
  Expect<Same<Returns<ExpensesController['pay']>, S.Expense>>,
  Expect<Same<Returns<ExpensesController['void']>, S.Expense>>,
  Expect<Same<Returns<ExpensesController['receipt']>, S.Expense>>,
  Expect<Same<Returns<ReportsController['profit']>, S.ProfitReport>>,
  Expect<Same<Returns<EquipmentController['list']>, S.EquipmentList>>,
  Expect<Same<Returns<EquipmentController['create']>, S.EquipmentItem>>,
  Expect<Same<Returns<EquipmentController['get']>, S.EquipmentDetail>>,
  Expect<Same<Returns<EquipmentController['update']>, S.EquipmentItem>>,
  Expect<Same<Returns<EquipmentController['photo']>, S.EquipmentItem>>,
  Expect<Same<Returns<EquipmentController['reportFault']>, S.MaintenanceItem>>,
  Expect<Same<Returns<EquipmentController['schedule']>, S.MaintenanceItem>>,
  Expect<Same<Returns<EquipmentController['listMaintenance']>, S.Paginated<S.MaintenanceItem>>>,
  Expect<Same<Returns<EquipmentController['complete']>, S.MaintenanceItem>>,
  Expect<Same<Returns<EquipmentController['cancel']>, S.MaintenanceItem>>,
  Expect<Same<Returns<TasksController['list']>, S.TaskList>>,
  Expect<Same<Returns<TasksController['create']>, S.TaskItem>>,
  Expect<Same<Returns<TasksController['get']>, S.TaskItem>>,
  Expect<Same<Returns<TasksController['update']>, S.TaskItem>>,
  Expect<Same<Returns<TasksController['complete']>, S.TaskCompleted>>,
  Expect<Same<Returns<TasksController['cancel']>, S.TaskItem>>,
  Expect<Same<Returns<MessagingController['status']>, S.MessagingStatus>>,
  Expect<Same<Returns<MessagingController['test']>, S.OutboundMessage>>,
  Expect<Same<Returns<MessagingController['list']>, S.MessageList>>,
  Expect<Same<Returns<MessagingController['get']>, S.OutboundMessage>>,
  Expect<Same<Returns<MessagingController['send']>, S.MessageSent>>,
  Expect<Same<Returns<MessagingController['consents']>, S.MemberConsent[]>>,
  Expect<Same<Returns<MessagingController['setConsent']>, S.MemberConsent[]>>,
  Expect<Same<Returns<TemplatesController['list']>, S.MessageTemplateList>>,
  Expect<Same<Returns<TemplatesController['preview']>, S.TemplatePreview>>,
  Expect<Same<Returns<TemplatesController['createCustom']>, S.MessageTemplate>>,
  Expect<Same<Returns<TemplatesController['updateCustom']>, S.MessageTemplate>>,
  Expect<Same<Returns<TemplatesController['deleteCustom']>, S.OkResponse>>,
  Expect<Same<Returns<TemplatesController['updateBuiltin']>, S.MessageTemplateList>>,
  Expect<Same<Returns<TemplatesController['reset']>, S.MessageTemplateList>>,
  Expect<Same<Returns<RemindersController['list']>, S.ReminderRule[]>>,
  Expect<Same<Returns<RemindersController['create']>, S.ReminderRule>>,
  Expect<Same<Returns<RemindersController['starter']>, S.ReminderRule[]>>,
  Expect<Same<Returns<RemindersController['update']>, S.ReminderRule>>,
  Expect<Same<Returns<RemindersController['remove']>, S.OkResponse>>,
  Expect<Same<Returns<RemindersController['run']>, S.ReminderRunResult>>,
  Expect<Same<Returns<PortalController['me']>, S.PortalMe>>,
  Expect<Same<Returns<PortalController['messages']>, S.PortalMessage[]>>,
  Expect<Same<Returns<PortalController['plans']>, S.PortalPlan[]>>,
  Expect<Same<Returns<PortalController['preview']>, S.PortalPreview>>,
  Expect<Same<Returns<PortalController['claim']>, S.PortalClaim>>,
  Expect<Same<Returns<PortalController['renewWithCredit']>, S.PortalCreditRenewal>>,
  Expect<Same<Returns<PortalController['cancel']>, S.PortalClaim>>,
  Expect<Same<Returns<MemberPageLinkController['create']>, S.MemberPageLink>>,
  Expect<Same<Returns<MemberPageLinkController['send']>, S.MessageSent>>,
  Expect<Same<Returns<MemberPageLinkController['revoke']>, S.MemberPageLinksRevoked>>,
  Expect<Same<Returns<PaymentClaimsController['list']>, S.PaymentClaimList>>,
  Expect<Same<Returns<PaymentClaimsController['get']>, S.PaymentClaim>>,
  Expect<Same<Returns<PaymentClaimsController['confirm']>, S.PaymentClaim>>,
  Expect<Same<Returns<PaymentClaimsController['reject']>, S.PaymentClaim>>,
  Expect<Same<Returns<EventsController['get']>, S.Attention>>,
  Expect<Same<Returns<CalendarController['member']>, S.MemberCalendar>>,
  Expect<Same<Returns<CalendarController['renewals']>, S.RenewalsCalendar>>,
  Expect<Same<Returns<CalendarController['now']>, S.AttendanceNow>>,
  Expect<Same<Returns<SearchController['find']>, S.GlobalSearch>>,
  Expect<Same<Returns<PageController['get']>, S.GymPageEditor>>,
  Expect<Same<Returns<PageController['checkSlug']>, S.PageSlugCheck>>,
  Expect<Same<Returns<PageController['setSlug']>, S.GymPageEditor>>,
  Expect<Same<Returns<PageController['update']>, S.GymPageEditor>>,
  Expect<Same<Returns<PageController['addImage']>, S.GymPageEditor>>,
  Expect<Same<Returns<PageController['updateTrainer']>, S.GymPageEditor>>,
  Expect<Same<Returns<PageController['posts']>, S.GymPostList>>,
  Expect<Same<Returns<PageController['createPost']>, S.GymPostInfo>>,
  Expect<Same<Returns<PageController['addPostImage']>, S.GymPostInfo>>,
  Expect<Same<Returns<PageController['setPostCover']>, S.GymPostInfo>>,
  Expect<Same<Returns<PageController['addInlineImage']>, S.PostInlineImage>>,
  Expect<Same<Returns<PageController['removePostCover']>, S.GymPostInfo>>,
  Expect<Same<Returns<PublicController['posts']>, S.PublicGymPosts>>,
  Expect<Same<Returns<PublicController['post']>, S.PublicGymPost>>,
  Expect<Same<Returns<PortalController['posts']>, S.GymPostCard[]>>,
  Expect<Same<Returns<PortalController['post']>, S.GymPostInfo>>,
  Expect<Same<Returns<PageAdminController['reports']>, S.GymPostReportInfo[]>>,
  Expect<Same<Returns<AdminController['tenants']>, S.AdminGymRow[]>>,
  Expect<Same<Returns<AdminController['stats']>, S.AdminStats>>,
  Expect<Same<Returns<AdminController['messages']>, S.AdminContactMessageList>>,
  Expect<Same<Returns<AdminController['updateMessage']>, S.AdminContactMessage>>,
  Expect<Same<Returns<AdminController['update']>, S.AdminGymLifecycle>>,
  Expect<Same<Returns<AdminController['cancelPlanned']>, S.AdminGymLifecycle>>,
  Expect<Same<Returns<AdminController['scheduleDeletion']>, S.AdminGymLifecycle>>,
  Expect<Same<Returns<AdminController['cancelDeletion']>, S.AdminGymLifecycle>>,
  Expect<Same<Returns<PageAdminController['hide']>, S.GymPostInfo>>,
  Expect<Same<Returns<PageController['resubmitListing']>, S.GymPageEditor>>,
  Expect<Same<Returns<PublicController['reportGym']>, { ok: true }>>,
  Expect<Same<Returns<AdminListingsController['list']>, S.Paginated<S.AdminListingRow>>>,
  Expect<Same<Returns<AdminListingsController['summary']>, S.AdminListingSummary>>,
  Expect<Same<Returns<AdminListingsController['row']>, S.AdminListingRow>>,
  Expect<Same<Returns<AdminListingsController['preview']>, S.PublicGymDetail>>,
  Expect<Same<Returns<AdminListingsController['approve']>, S.AdminListingRow>>,
  Expect<Same<Returns<AdminListingsController['reject']>, S.AdminListingRow>>,
  Expect<Same<Returns<AdminListingsController['hide']>, S.AdminListingRow>>,
  Expect<Same<Returns<AdminListingsController['unhide']>, S.AdminListingRow>>,
  Expect<Same<Returns<AdminListingsController['reports']>, S.Paginated<S.AdminListingReport>>>,
  Expect<Same<Returns<AdminListingsController['resolve']>, S.AdminListingReport>>,
  Expect<Same<Returns<GymEventsController['list']>, S.GymEventInfo[]>>,
  Expect<Same<Returns<GymEventsController['create']>, S.GymEventDetail>>,
  Expect<Same<Returns<GymEventsController['addSignup']>, S.GymEventDetail>>,
  Expect<Same<Returns<GymEventsController['cancel']>, S.GymEventDetail>>,
  Expect<Same<Returns<PublicController['gymEvents']>, S.PublicGymEvent[]>>,
  Expect<Same<Returns<PublicController['gymEvent']>, S.PublicGymEventDetail>>,
  Expect<Same<Returns<PublicController['signUp']>, S.PublicEventSignupResult>>,
  Expect<Same<Returns<PublicController['cancelSignup']>, S.EventSignupCancelled>>,
  Expect<Same<Returns<PortalController['events']>, S.MemberGymEvent[]>>,
  Expect<Same<Returns<MemberAuthController['code']>, S.MemberCodeSent>>,
  Expect<Same<Returns<MemberAuthController['verify']>, S.MemberLogin>>,
  Expect<Same<Returns<MemberAuthController['me']>, S.MemberMe>>,
  Expect<Same<Returns<MemberAuthController['select']>, S.MemberMe>>,
  Expect<Same<Returns<MemberAuthController['sessions']>, S.MemberDevice[]>>,
  Expect<Same<Returns<MemberAuthController['registerPush']>, S.PushDeviceRegistered>>,
  Expect<Same<Returns<MemberAuthController['cards']>, S.MemberCards>>,
  Expect<Same<Returns<MemberAuthController['setLanguage']>, S.MemberMe>>,
  Expect<Same<Returns<AttendanceController['doorList']>, S.DoorList>>,
  Expect<Same<Returns<AttendanceController['offlineSync']>, S.OfflineSyncResult>>,
  Expect<Same<Returns<MemberAuthController['unregisterPush']>, S.OkResponse>>,
  Expect<Same<Returns<AuthController['registerPush']>, S.PushDeviceRegistered>>,
  Expect<Same<Returns<AuthController['unregisterPush']>, S.OkResponse>>,
  Expect<Same<Returns<PortalController['memberCalendar']>, S.MemberCalendar>>,
  Expect<Same<Returns<SaasController['overview']>, S.SaasOverview>>,
  Expect<Same<Returns<SaasController['plans']>, S.SaasPlanInfo[]>>,
  Expect<Same<Returns<PublicSaasPlansController['list']>, S.SaasPlanInfo[]>>,
  Expect<Same<Returns<SaasController['changePlan']>, S.SaasChangePlanResult>>,
  Expect<Same<Returns<SaasController['cancel']>, S.SaasOverview>>,
  Expect<Same<Returns<SaasController['resume']>, S.SaasOverview>>,
  Expect<Same<Returns<SaasController['invoice']>, S.SaasInvoiceDocument>>,
  Expect<Same<Returns<SaasController['reportPayment']>, S.SaasPaymentInfo>>,
  Expect<Same<Returns<AdminSaasController['plans']>, S.SaasAdminPlan[]>>,
  Expect<Same<Returns<AdminSaasController['createPlan']>, S.SaasPlanInfo>>,
  Expect<Same<Returns<AdminSaasController['settings']>, S.SaasSettingsInfo>>,
  Expect<Same<Returns<AdminSaasController['tenants']>, S.SaasAdminTenantRow[]>>,
  Expect<Same<Returns<AdminSaasController['tenant']>, S.SaasAdminTenantDetail>>,
  Expect<Same<Returns<AdminSaasController['confirm']>, S.SaasAdminTenantDetail>>,
  Expect<Same<Returns<AdminSaasController['pending']>, S.SaasPendingPayment[]>>,
  Expect<Same<Returns<AdminSaasController['setMode']>, S.SaasModeResult>>,
  Expect<Same<Returns<AdminSaasController['deal']>, S.SaasAdminTenantDetail>>,
  Expect<Same<Returns<AdminSaasController['removeCredit']>, S.SaasAdminTenantDetail>>,

  // before/after are free-form JSON (Prisma JsonValue), too recursive to compare; the rest must match.
  Expect<Same<Omit<Returns<AuditController['list']>['items'][number], 'before' | 'after'>, Omit<S.AuditEntry, 'before' | 'after'>>>,
  Expect<Same<Omit<Returns<AuditController['list']>, 'items'>, Omit<S.Paginated<S.AuditEntry>, 'items'>>>,
];
