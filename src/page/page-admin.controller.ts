import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { hidePostSchema } from '../shared';
import { PlatformAdminOnly } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { signedMediaUrl } from '../files/signed-media';
import { PageService } from './page.service';

/** Platform admins: reported posts, and taking posts down (or back up). */
@Controller('admin')
@PlatformAdminOnly()
export class PageAdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly page: PageService,
  ) {}

  /** Reports waiting for a decision (open), or all. */
  @Get('post-reports')
  async reports(@Query('status') status?: string) {
    const rows = await this.prisma.system.gymPostReport.findMany({
      where: status === 'all' ? {} : { resolvedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { post: true, tenant: { select: { id: true, name: true, slug: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      reason: r.reason,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt,
      gym: r.tenant,
      post: this.page.presentPost(r.post, signedMediaUrl),
    }));
  }

  @Post('post-reports/:id/dismiss')
  @HttpCode(200)
  async dismiss(@Param('id', ParseUUIDPipe) id: string) {
    const r = await this.prisma.system.gymPostReport.findUnique({ where: { id } });
    if (!r) throw notFound('Report');
    await this.prisma.system.gymPostReport.update({ where: { id }, data: { resolvedAt: new Date() } });
    return { id, dismissed: true as const };
  }

  /** Takes a post down (the gym sees the reason); its open reports are resolved. */
  @Post('posts/:id/hide')
  @HttpCode(200)
  async hide(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(hidePostSchema)) body: z.infer<typeof hidePostSchema>) {
    const p = await this.prisma.system.gymPost.findUnique({ where: { id } });
    if (!p) throw notFound('Post');
    const u = await this.prisma.system.$transaction(async (tx) => {
      const post = await tx.gymPost.update({ where: { id }, data: { hiddenAt: new Date(), hiddenReason: body.reason } });
      await tx.gymPostReport.updateMany({ where: { postId: id, resolvedAt: null }, data: { resolvedAt: new Date() } });
      await this.audit.log(
        {
          tenantId: p.tenantId,
          action: 'page.post_hidden',
          entityType: 'GymPost',
          entityId: id,
          summary: `GymPin took down the post "${p.title}"`,
          reason: body.reason,
        },
        tx,
      );
      return post;
    });
    return this.page.presentPost(u, signedMediaUrl);
  }

  @Post('posts/:id/unhide')
  @HttpCode(200)
  async unhide(@Param('id', ParseUUIDPipe) id: string) {
    const p = await this.prisma.system.gymPost.findUnique({ where: { id } });
    if (!p) throw notFound('Post');
    const u = await this.prisma.system.gymPost.update({ where: { id }, data: { hiddenAt: null, hiddenReason: null } });
    await this.audit.log({
      tenantId: p.tenantId,
      action: 'page.post_unhidden',
      entityType: 'GymPost',
      entityId: id,
      summary: `GymPin put the post "${p.title}" back`,
    });
    return this.page.presentPost(u, signedMediaUrl);
  }
}
