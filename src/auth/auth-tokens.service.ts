import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { AuthTokenPurpose, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { config } from '../common/config';
import { newToken, sha256 } from '../common/crypto';
import { MailService } from '../mail/mail.service';
import { passwordReset, verifyEmail } from '../mail/emails';
import { staffLanguage } from '../mail/language';
import { isLanguage, type Language } from '../shared';

type DeliverOpts = { isNewGym?: boolean; tenantId?: string; pageLanguage?: Language };

const TTL_MINUTES: Record<AuthTokenPurpose, number> = {
  PASSWORD_RESET: 60,
  EMAIL_VERIFY: 24 * 60,
  PHONE_OTP: 10,
};

const LINK_PATH: Record<AuthTokenPurpose, string> = {
  PASSWORD_RESET: '/reset-password',
  EMAIL_VERIFY: '/verify-email',
  PHONE_OTP: '',
};

/**
 * Single-use tokens (password reset, email verification). Only the SHA-256 hash is stored.
 * The link is emailed (Mailjet); outside production it is also written to the server log so it
 * can be used from Postman. In production nothing secret is logged.
 */
@Injectable()
export class AuthTokensService {
  private readonly logger = new Logger('AuthTokens');

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  async issue(purpose: AuthTokenPurpose, user: Pick<User, 'id' | 'email' | 'fullName' | 'language'>, opts: DeliverOpts = {}) {
    const token = newToken();
    const now = new Date();
    await this.prisma.system.$transaction([
      // A new token replaces any older unused one for the same purpose.
      this.prisma.system.authToken.updateMany({
        where: { userId: user.id, purpose, consumedAt: null },
        data: { consumedAt: now },
      }),
      this.prisma.system.authToken.create({
        data: {
          userId: user.id,
          email: user.email,
          purpose,
          tokenHash: sha256(token),
          expiresAt: new Date(now.getTime() + TTL_MINUTES[purpose] * 60_000),
        },
      }),
    ]);
    await this.deliver(purpose, user, token, opts);
  }

  /** Atomically marks the token used and returns its user id; throws if invalid, used or expired. */
  async consume(purpose: AuthTokenPurpose, token: string): Promise<string> {
    const row = await this.prisma.system.authToken.findUnique({ where: { tokenHash: sha256(token) } });
    const invalid = new AppError('TOKEN_INVALID', 'This link is invalid or has expired. Request a new one.', HttpStatus.BAD_REQUEST);
    if (!row || row.purpose !== purpose || row.consumedAt || row.expiresAt < new Date() || !row.userId) throw invalid;
    // Conditional update so two concurrent requests cannot both use the same token.
    const { count } = await this.prisma.system.authToken.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: new Date(), attemptCount: { increment: 1 } },
    });
    if (count !== 1) throw invalid;
    return row.userId;
  }

  private async deliver(purpose: AuthTokenPurpose, user: Pick<User, 'id' | 'email' | 'fullName' | 'language'>, token: string, opts: DeliverOpts) {
    // Their own language; else the page they asked from; else their gym's.
    const language = isLanguage(user.language) ? user.language : (opts.pageLanguage ?? (await staffLanguage(this.prisma.system, user, opts.tenantId)));
    const link = `${config.webOrigin}${LINK_PATH[purpose]}?token=${token}`;
    if (process.env.NODE_ENV !== 'production') this.logger.log(`[dev only] ${purpose} for ${user.email}\n  token: ${token}\n  link:  ${link}`);
    const email = purpose === 'PASSWORD_RESET' ? passwordReset(user.fullName, link, language) : purpose === 'EMAIL_VERIFY' ? verifyEmail(user.fullName, link, !!opts.isNewGym, language) : null;
    if (!email) return;
    await this.mail.send({ to: { email: user.email, name: user.fullName }, category: purpose === 'PASSWORD_RESET' ? 'password-reset' : 'verify-email', ...email });
  }
}
