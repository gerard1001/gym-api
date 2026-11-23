import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  pushDeviceSchema,
  registerGymSchema,
  resetPasswordSchema,
  switchTenantSchema,
  updateProfileSchema,
  verifyEmailSchema,
} from "../shared";
import type { z } from "zod";
import { NoTenant, Public } from "../common/decorators";
import { ZodPipe } from "../common/zod.pipe";
import { ctx } from "../common/request-context";
import { notFound } from "../common/errors";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "./auth.service";
import { SessionService } from "./session.service";
import { PushService } from "../push/push.service";
import { SupportService } from "./support.service";

const STRICT = { default: { limit: 10, ttl: 60_000 } };

/**
 * Sign-in endpoints set an httpOnly session cookie (web). Non-browser clients that send
 * `X-Client: mobile` or `X-Client: api` also get the token in the body (`token`,
 * `tokenType: "Bearer"`) and send it as `Authorization: Bearer <token>`; the global AuthGuard
 * accepts either. `expiresAt` and `sessionId` are always returned.
 */
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly push: PushService,
    private readonly support: SupportService,
  ) {}

  @Post("register-gym")
  @Public()
  @Throttle(STRICT)
  async registerGym(
    @Body(new ZodPipe(registerGymSchema))
    body: z.infer<typeof registerGymSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, tenant } = await this.auth.registerGym(body);
    const session = await this.sessions.start(res, req, user.id, tenant.id);
    return { tenantId: tenant.id, ...session };
  }

  @Post("login")
  @Public()
  @HttpCode(200)
  @Throttle(STRICT)
  async login(
    @Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, tenantId } = await this.auth.validateLogin(body);
    const session = await this.sessions.start(res, req, user.id, tenantId);
    return { tenantId, isPlatformAdmin: user.isPlatformAdmin, ...session };
  }

  @Post("logout")
  @Public()
  @HttpCode(200)
  async logout(@Res({ passthrough: true }) res: Response) {
    const sessionId = ctx().sessionId;
    await this.support.recordLeaving();
    if (sessionId) await this.sessions.revoke(sessionId);
    this.sessions.clearCookie(res);
    return { ok: true };
  }

  @Get("me")
  @NoTenant()
  me() {
    return this.auth.me();
  }

  @Patch("me")
  @NoTenant()
  updateMe(
    @Body(new ZodPipe(updateProfileSchema))
    body: z.infer<typeof updateProfileSchema>,
  ) {
    return this.auth.updateProfile(body);
  }

  @Post("change-password")
  @NoTenant()
  @HttpCode(200)
  @Throttle(STRICT)
  async changePassword(
    @Body(new ZodPipe(changePasswordSchema))
    body: z.infer<typeof changePasswordSchema>,
  ) {
    await this.auth.changePassword(body);
    return { ok: true };
  }

  @Post("forgot-password")
  @Public()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async forgotPassword(
    @Body(new ZodPipe(forgotPasswordSchema))
    body: z.infer<typeof forgotPasswordSchema>,
  ) {
    await this.auth.requestPasswordReset(body.email, body.language);
    return {
      ok: true,
      message:
        "If an account exists for this email, a reset link has been sent.",
    };
  }

  @Post("reset-password")
  @Public()
  @HttpCode(200)
  @Throttle(STRICT)
  async resetPassword(
    @Body(new ZodPipe(resetPasswordSchema))
    body: z.infer<typeof resetPasswordSchema>,
  ) {
    await this.auth.resetPassword(body.token, body.password);
    return {
      ok: true,
      message: "Password updated. Sign in with your new password.",
    };
  }

  @Post("verify-email/request")
  @NoTenant()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  requestEmailVerification() {
    return this.auth.requestEmailVerification();
  }

  @Post("verify-email")
  @Public()
  @HttpCode(200)
  @Throttle(STRICT)
  async verifyEmail(
    @Body(new ZodPipe(verifyEmailSchema))
    body: z.infer<typeof verifyEmailSchema>,
  ) {
    await this.auth.verifyEmail(body.token);
    return { ok: true };
  }

  // ---------- Signed-in devices ----------

  @Get("sessions")
  @NoTenant()
  listSessions() {
    const c = ctx();
    return this.sessions.listForUser(c.userId!, c.sessionId);
  }

  /** Sign out every other device; keeps the session making this request. */
  @Delete("sessions")
  @NoTenant()
  @HttpCode(200)
  async revokeOtherSessions() {
    const c = ctx();
    const revoked = await this.sessions.revokeAllForUser(
      c.userId!,
      c.sessionId,
    );
    await this.audit.log({
      tenantId: null,
      action: "user.sessions_revoked",
      entityType: "User",
      entityId: c.userId,
      summary: `Signed out ${revoked} other device${revoked === 1 ? "" : "s"}`,
      after: { revoked, kept: c.sessionId },
    });
    // `kept` is the session making this request: it stays signed in.
    return { ok: true, revoked, kept: c.sessionId };
  }

  /** Sign out one device. Only the user's own sessions can be revoked. */
  @Delete("sessions/:id")
  @NoTenant()
  @HttpCode(200)
  async revokeSession(
    @Param("id", ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const c = ctx();
    if (!(await this.sessions.revokeOwn(c.userId!, id))) {
      throw notFound("Session");
    }
    await this.audit.log({
      tenantId: null,
      action: "user.session_revoked",
      entityType: "Session",
      entityId: id,
      summary: "Signed out a device",
    });
    const current = id === c.sessionId;
    if (current) this.sessions.clearCookie(res);
    return { ok: true, current };
  }

  // ---------- App notifications (staff app) ----------

  /** The app's Expo push token: this signed-in device gets staff notifications (e.g. "says they paid"). */
  @Post("push-device")
  @NoTenant()
  @HttpCode(200)
  registerPush(
    @Body(new ZodPipe(pushDeviceSchema)) body: z.infer<typeof pushDeviceSchema>,
  ) {
    return this.push.register({ sessionId: ctx().sessionId! }, body);
  }

  /** No more notifications on this device (optional body {token}). */
  @Delete("push-device")
  @NoTenant()
  @HttpCode(200)
  unregisterPush(@Body("token") token?: string) {
    return this.push.unregister(
      { sessionId: ctx().sessionId! },
      typeof token === "string" ? token : undefined,
    );
  }

  @Post("switch-tenant")
  @NoTenant()
  @HttpCode(200)
  async switchTenant(
    @Body(new ZodPipe(switchTenantSchema))
    body: z.infer<typeof switchTenantSchema>,
  ) {
    await this.auth.switchTenant(body.tenantId);
    return { ok: true };
  }
}
