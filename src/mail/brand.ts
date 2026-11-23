import type { PrismaClient } from '@prisma/client';
import { config } from '../common/config';
import { fileStem } from '../files/storage.service';

/** How a gym signs what it sends (emails, PDFs). */
export interface GymBrand {
  name: string;
  /** Absolute PNG link (email apps such as Outlook cannot show WebP); null without a logo. */
  logoUrl: string | null;
  /** Accent colour, only when dark enough for white text on it (else null: GymPin's colour). */
  color: string | null;
}

/** The colour if white text stays readable on it (WCAG relative luminance below 0.45), else null. */
export function readableAccent(hex: string | null | undefined): string | null {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45 ? hex.toLowerCase() : null;
}

/** Public address of this API, as email apps must reach it. */
export function publicBase() {
  return config.publicApiUrl || config.webOrigin;
}

export async function gymBrand(prisma: PrismaClient, tenantId: string): Promise<GymBrand> {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, logoPath: true, brandColor: true } });
  // The file name changes with each upload, so a new logo is never hidden by a cached old one.
  return {
    name: t.name,
    logoUrl: t.logoPath ? `${publicBase()}/api/public/brand/${tenantId}/logo.png?v=${fileStem(t.logoPath)}` : null,
    color: readableAccent(t.brandColor),
  };
}
