import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  memberPrintQuerySchema,
  checkDuplicateSchema,
  createMemberSchema,
  memberListQuerySchema,
  mergeMembersSchema,
  optionalReasonSchema,
  updateMemberSchema,
  type MemberListQuery,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { gymToday } from '../common/request-context';
import { uploadOptions } from '../files/storage.service';
import { MembersService } from './members.service';
import { MemberListPdfService } from './member-list-pdf.service';
import { BillingArea } from '../saas/saas.guard';

const updateWithConfirm = updateMemberSchema.extend({ confirmDuplicate: z.boolean().optional() });

@Controller('members')
@BillingArea('members')
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly memberList: MemberListPdfService,
  ) {}

  @Get()
  @RequirePermissions('members.view')
  list(@Query(new ZodPipe(memberListQuerySchema)) q: MemberListQuery) {
    return this.members.list(q);
  }

  @Get('search')
  @RequirePermissions('members.view')
  search(@Query('q') q: string) {
    return this.members.quickSearch(String(q ?? '').slice(0, 100));
  }

  @Get('export.csv')
  @RequirePermissions('members.view', 'members.export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async export(@Query(new ZodPipe(memberListQuerySchema)) q: MemberListQuery, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="members-${gymToday()}.csv"`);
    return this.members.exportCsv(q);
  }

  /** Printable member list (PDF) for the desk: who is covered until when, who owes; optional paper check-in boxes. */
  @Get('print.pdf')
  @RequirePermissions('members.view')
  async print(@Query(new ZodPipe(memberPrintQuerySchema)) q: z.infer<typeof memberPrintQuerySchema>, @Res({ passthrough: true }) res: Response) {
    const { pdf, filename, count } = await this.memberList.build(q);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('X-Member-Count', String(count));
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(pdf);
  }

  @Post('check-duplicate')
  @HttpCode(200)
  @RequirePermissions('members.view')
  async checkDuplicate(@Body(new ZodPipe(checkDuplicateSchema)) body: z.infer<typeof checkDuplicateSchema>) {
    return { duplicates: await this.members.findDuplicates(body.phone, body.excludeId) };
  }

  @Post()
  @RequirePermissions('members.create')
  create(@Body(new ZodPipe(createMemberSchema)) body: z.infer<typeof createMemberSchema>) {
    return this.members.create(body);
  }

  @Get(':id')
  @RequirePermissions('members.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.members.get(id);
  }

  @Patch(':id')
  @RequirePermissions('members.edit')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateWithConfirm)) body: z.infer<typeof updateWithConfirm>) {
    return this.members.update(id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermissions('members.archive')
  archive(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(optionalReasonSchema)) body: z.infer<typeof optionalReasonSchema>) {
    return this.members.archive(id, body.reason);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermissions('members.archive')
  restore(@Param('id', ParseUUIDPipe) id: string) {
    return this.members.restore(id);
  }

  @Post(':id/merge')
  @HttpCode(200)
  @RequirePermissions('members.merge')
  merge(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(mergeMembersSchema)) body: z.infer<typeof mergeMembersSchema>) {
    return this.members.merge(id, body.duplicateId, body.reason);
  }

  @Post(':id/photo')
  @RequirePermissions('members.edit')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  photo(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.members.setPhoto(id, file);
  }
}
