import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { AuthTokenPurpose, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { config } from '../common/config';
import { newToken, sha256 } from '../common/crypto';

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
 *
 * There is no mail provider yet: outside production the token and link are written to the
 * server log so they can be used from Postman. In production nothing secret is logged.
 */
@Injectable()
export class AuthTokensService {
  private readonly logger = new Logger('AuthTokens');

  constructor(private readonly prisma: PrismaService) {}

  async issue(purpose: AuthTokenPurpose, user: Pick<User, 'id' | 'email'>) {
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
    this.deliver(purpose, user.email, token);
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

  private deliver(purpose: AuthTokenPurpose, email: string, token: string) {
    if (process.env.NODE_ENV === 'production') {
      this.logger.warn(`${purpose} requested for a user, but no mail provider is configured — nothing was sent`);
      return;
    }
    const link = `${config.webOrigin}${LINK_PATH[purpose]}?token=${token}`;
    this.logger.log(`[dev only] ${purpose} for ${email}\n  token: ${token}\n  link:  ${link}`);
  }
}
