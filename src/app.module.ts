import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from './prisma/prisma.module';
import { AuditModule } from './audit/audit.module';
import { EventsModule } from './events/events.module';
import { MailModule } from './mail/mail.service';
import { SaasModule } from './saas/saas.module';
import { SaasGuard } from './saas/saas.guard';
import { GracefulShutdown } from './common/graceful-shutdown';
import { FilesModule } from './files/files.module';
import { AuthGuard } from './common/auth.guard';
import { CsrfGuard } from './common/csrf.guard';
import { AllExceptionsFilter } from './common/exception.filter';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { SupportService } from './auth/support.service';
import { SupportController } from './auth/support.controller';
import { SessionService } from './auth/session.service';
import { AuthTokensService } from './auth/auth-tokens.service';
import { BranchesController } from './branches/branches.controller';
import { BranchesService } from './branches/branches.service';
import { StaffController, InvitationsController } from './staff/staff.controller';
import { StaffService } from './staff/staff.service';
import { TenantController } from './tenant/tenant.controller';
import { PlansController } from './plans/plans.controller';
import { MembersController } from './members/members.controller';
import { MembersService } from './members/members.service';
import { MemberNotesController } from './members/member-notes.controller';
import { MemberNotesService } from './members/member-notes.service';
import { GroupsController } from './groups/groups.controller';
import { GroupsService } from './groups/groups.service';
import { PlansService } from './plans/plans.service';
import { FreezesService } from './subscriptions/freezes.service';
import { BillingAccountsController } from './billing/billing-accounts.controller';
import { BillingAccountsService } from './billing/billing-accounts.service';
import { DiscountsController, PromotionsController } from './discounts/discounts.controller';
import { DiscountsService } from './discounts/discounts.service';
import { PromotionsService } from './discounts/promotions.service';
import { SubscriptionsController } from './subscriptions/subscriptions.controller';
import { SubscriptionsService } from './subscriptions/subscriptions.service';
import { PaymentsController, RefundsController } from './payments/payments.controller';
import { PaymentsService } from './payments/payments.service';
import { RefundsService } from './payments/refunds.service';
import { LedgerService } from './payments/ledger.service';
import { InvoicesController, StatementsController } from './invoices/invoices.controller';
import { InvoicesService } from './invoices/invoices.service';
import { StatementsService } from './invoices/statements.service';
import { DashboardController } from './dashboard/dashboard.controller';
import { ReportsController } from './reports/reports.controller';
import { AttendanceController } from './attendance/attendance.controller';
import { CalendarController } from './calendar/calendar.controller';
import { SearchController } from './search/search.controller';
import { PageController } from './page/page.controller';
import { PageAdminController } from './page/page-admin.controller';
import { PageService } from './page/page.service';
import { GymEventsController } from './gym-events/gym-events.controller';
import { GymEventsService } from './gym-events/gym-events.service';
import { MemberAuthController } from './member-auth/member-auth.controller';
import { MemberAuthService } from './member-auth/member-auth.service';
import { PushService } from './push/push.service';
import { SearchService } from './search/search.service';
import { CalendarService } from './calendar/calendar.service';
import { MemberCalendarService } from './members/member-calendar.service';
import { MemberListPdfService } from './members/member-list-pdf.service';
import { AttendanceService } from './attendance/attendance.service';
import { MemberQrService } from './attendance/member-qr.service';
import { ClassesController } from './classes/classes.controller';
import { ClassesService } from './classes/classes.service';
import { ImportsController } from './imports/imports.controller';
import { ImportsService } from './imports/imports.service';
import { ExpensesController } from './expenses/expenses.controller';
import { ExpensesService } from './expenses/expenses.service';
import { EquipmentController } from './equipment/equipment.controller';
import { EquipmentService } from './equipment/equipment.service';
import { TasksController } from './tasks/tasks.controller';
import { TasksService } from './tasks/tasks.service';
import { MediaController, MessagingController, TwilioWebhooksController } from './messaging/messaging.controller';
import { MessagingService } from './messaging/messaging.service';
import { TemplatesController } from './messaging/templates.controller';
import { TemplatesService } from './messaging/templates.service';
import { RemindersController } from './messaging/reminders.controller';
import { RemindersService } from './messaging/reminders.service';
import { MemberLinksService } from './portal/member-links.service';
import { MemberPageLinkController, PaymentClaimsController, PortalController } from './portal/portal.controller';
import { PortalService } from './portal/portal.service';
import { PaymentClaimsService } from './portal/payment-claims.service';
import { ReportsService } from './reports/reports.service';
import { AdminController } from './admin/admin.controller';
import { GymLifecycleService } from './admin/gym-lifecycle.service';
import { HealthController } from './health.controller';
import { PublicController } from './public/public.controller';
import { PublicDirectoryService } from './public/directory.service';
import { GymDetailService } from './public/gym-detail.service';
import { AdminListingsController } from './listings/listings.controller';
import { ListingsService } from './listings/listings.service';

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300) }],
      skipIf: () => process.env.DISABLE_RATE_LIMIT === 'true',
    }),
    PrismaModule,
    AuditModule,
    EventsModule,
    MailModule,
    SaasModule,
    FilesModule,
  ],
  controllers: [
    HealthController,
    PublicController,
    AuthController,
    InvitationsController,
    StaffController,
    TenantController,
    BranchesController,
    PlansController,
    MembersController,
    MemberNotesController,
    GroupsController,
    BillingAccountsController,
    DiscountsController,
    PromotionsController,
    SubscriptionsController,
    PaymentsController,
    RefundsController,
    InvoicesController,
    StatementsController,
    DashboardController,
    ReportsController,
    CalendarController,
    SearchController,
    PageController,
    PageAdminController,
    GymEventsController,
    MemberAuthController,
    AttendanceController,
    ClassesController,
    ImportsController,
    ExpensesController,
    EquipmentController,
    TasksController,
    MessagingController,
    TwilioWebhooksController,
    MediaController,
    TemplatesController,
    RemindersController,
    PortalController,
    MemberPageLinkController,
    PaymentClaimsController,
    AdminController,
    AdminListingsController,
    SupportController,
  ],
  providers: [
    PublicDirectoryService,
    GymDetailService,
    ListingsService,
    ReportsService,
    AttendanceService,
    MemberQrService,
    ClassesService,
    ImportsService,
    ExpensesService,
    EquipmentService,
    TasksService,
    MessagingService,
    TemplatesService,
    RemindersService,
    MemberLinksService,
    PortalService,
    PaymentClaimsService,
    AuthService,
    SessionService,
    SupportService,
    AuthTokensService,
    BranchesService,
    StaffService,
    MembersService,
    MemberNotesService,
    GroupsService,
    PlansService,
    FreezesService,
    BillingAccountsService,
    DiscountsService,
    PromotionsService,
    SubscriptionsService,
    PaymentsService,
    RefundsService,
    LedgerService,
    InvoicesService,
    StatementsService,
    // Order matters: rate limit → CSRF → authentication/authorization.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: SaasGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    GracefulShutdown,
    CalendarService,
    MemberCalendarService,
    MemberListPdfService,
    SearchService,
    PageService,
    GymEventsService,
    MemberAuthService,
    PushService,
    GymLifecycleService,
  ],
})
export class AppModule {}
