import {
  Body,
  Controller,
  Get,
  HttpCode,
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
import { AuthService } from "./auth.service";
import { SessionService } from "./session.service";

const STRICT = { default: { limit: 10, ttl: 60_000 } };

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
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
    await this.sessions.start(res, req, user.id, tenant.id);
    return { tenantId: tenant.id };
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
    await this.sessions.start(res, req, user.id, tenantId);
    return { tenantId, isPlatformAdmin: user.isPlatformAdmin };
  }

  @Post("logout")
  @Public()
  @HttpCode(200)
  async logout(@Res({ passthrough: true }) res: Response) {
    const sessionId = ctx().sessionId;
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
    await this.auth.requestPasswordReset(body.email);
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
