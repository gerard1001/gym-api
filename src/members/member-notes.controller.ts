import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { memberNoteSchema, memberNotesQuerySchema, updateMemberNoteSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { MemberNotesService } from './member-notes.service';
import { BillingArea } from '../saas/saas.guard';

@Controller('members/:memberId/notes')
@BillingArea('members')
export class MemberNotesController {
  constructor(private readonly notes: MemberNotesService) {}

  @Get()
  @RequirePermissions('members.view')
  list(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Query(new ZodPipe(memberNotesQuerySchema)) query: z.infer<typeof memberNotesQuerySchema>,
  ) {
    return this.notes.list(memberId, query);
  }

  @Post()
  @RequirePermissions('members.view', 'members.notes')
  create(@Param('memberId', ParseUUIDPipe) memberId: string, @Body(new ZodPipe(memberNoteSchema)) body: z.infer<typeof memberNoteSchema>) {
    return this.notes.create(memberId, body);
  }

  /** Author (with members.notes) or members.notes_manage — checked in the service. */
  @Patch(':noteId')
  @RequirePermissions('members.view')
  update(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Body(new ZodPipe(updateMemberNoteSchema)) body: z.infer<typeof updateMemberNoteSchema>,
  ) {
    return this.notes.update(memberId, noteId, body);
  }

  @Delete(':noteId')
  @RequirePermissions('members.view')
  @HttpCode(200)
  async remove(@Param('memberId', ParseUUIDPipe) memberId: string, @Param('noteId', ParseUUIDPipe) noteId: string) {
    await this.notes.remove(memberId, noteId);
    return { ok: true };
  }
}
