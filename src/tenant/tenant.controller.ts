import { Prisma } from '@prisma/client';
import type { GymPaymentDetails, Language } from '../shared';
import { Body, Controller, Delete, Get, HttpCode, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';
import { updateTenantSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { currentTenant } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { StorageService, uploadOptions } from '../files/storage.service';
import { decimalToNumber } from '../common/db-values';
import { BillingArea } from '../saas/saas.guard';

@Controller('tenant')
@BillingArea('settings')
export class TenantController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  private load() {
    return this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id } });
  }

  private present(t: Awaited<ReturnType<TenantController['load']>>) {
    // Gym page fields (amenities, activities, social links, brand colour) are served by /page.
    const {
      memberSeq,
      receiptSeq,
      refundSeq,
      invoiceSeq,
      logoPath,
      coverImagePath,
      latitude,
      longitude,
      paymentDetails,
      amenities,
      activities,
      socialLinks,
      brandColor,
      statusChangedAt,
      pendingStatus,
      pendingStatusAt,
      pendingReason,
      deleteAt,
      deletionReason,
      deletedAt,
      ...rest
    } = t;
    return {
      ...rest,
      defaultLanguage: rest.defaultLanguage as Language,
      /** GymPin plans to stop this gym (show a banner to staff). */
      plannedStop: pendingStatus && pendingStatusAt ? { status: pendingStatus as 'SUSPENDED' | 'DEACTIVATED', at: pendingStatusAt, reason: pendingReason } : null,
      paymentDetails: (paymentDetails as GymPaymentDetails | null) ?? null,
      latitude: decimalToNumber(latitude),
      longitude: decimalToNumber(longitude),
      logoUrl: logoPath ? `/api/files/${logoPath}` : null,
      coverImageUrl: coverImagePath ? `/api/files/${coverImagePath}` : null,
    };
  }

  @Get()
  async get() {
    return this.present(await this.load());
  }

  @Patch()
  @RequirePermissions('settings.manage')
  async update(@Body(new ZodPipe(updateTenantSchema)) body: z.infer<typeof updateTenantSchema>) {
    const before = await this.load();
    const { before: b, after: a, changed } = diff(this.present(before), body);
    if (!changed.length) return this.present(before);
    const updated = await this.prisma.system.$transaction(async (tx) => {
      const { paymentDetails, ...rest } = body;
      const t = await tx.tenant.update({
        where: { id: before.id },
        data: { ...rest, ...(paymentDetails !== undefined ? { paymentDetails: paymentDetails ?? Prisma.DbNull } : {}) },
      });
      await this.audit.log(
        { action: 'tenant.settings_changed', entityType: 'Tenant', entityId: t.id, summary: `Updated gym settings (${changed.join(', ')})`, before: b, after: a },
        tx,
      );
      return t;
    });
    return this.present(updated);
  }

  @Post('logo')
  @RequirePermissions('settings.manage')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  async uploadLogo(@UploadedFile() file: Express.Multer.File) {
    const tenant = await this.load();
    const path = await this.storage.saveImage(tenant.id, file, 'logo');
    const updated = await this.prisma.system.tenant.update({ where: { id: tenant.id }, data: { logoPath: path } });
    await this.storage.remove(tenant.logoPath);
    await this.audit.log({ action: 'tenant.logo_changed', entityType: 'Tenant', entityId: tenant.id, summary: 'Updated gym logo' });
    return this.present(updated);
  }

  @Delete('logo')
  @RequirePermissions('settings.manage')
  @HttpCode(200)
  async removeLogo() {
    const tenant = await this.load();
    const updated = await this.prisma.system.tenant.update({ where: { id: tenant.id }, data: { logoPath: null } });
    await this.storage.remove(tenant.logoPath);
    return this.present(updated);
  }

  @Post('cover')
  @RequirePermissions('settings.manage')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  async uploadCover(@UploadedFile() file: Express.Multer.File) {
    const tenant = await this.load();
    const path = await this.storage.saveImage(tenant.id, file, 'cover');
    const updated = await this.prisma.system.tenant.update({ where: { id: tenant.id }, data: { coverImagePath: path } });
    await this.storage.remove(tenant.coverImagePath);
    await this.audit.log({ action: 'tenant.cover_changed', entityType: 'Tenant', entityId: tenant.id, summary: 'Updated gym cover image' });
    return this.present(updated);
  }

  @Delete('cover')
  @RequirePermissions('settings.manage')
  @HttpCode(200)
  async removeCover() {
    const tenant = await this.load();
    const updated = await this.prisma.system.tenant.update({ where: { id: tenant.id }, data: { coverImagePath: null } });
    await this.storage.remove(tenant.coverImagePath);
    await this.audit.log({ action: 'tenant.cover_removed', entityType: 'Tenant', entityId: tenant.id, summary: 'Removed gym cover image' });
    return this.present(updated);
  }
}
