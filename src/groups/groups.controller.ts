import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { addGroupMembersSchema, groupDetailQuerySchema, groupListQuerySchema, groupSchema, groupSubscriptionsSchema, updateGroupSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { GroupsService } from './groups.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { BillingArea } from '../saas/saas.guard';

/** Reading groups needs members.view; changes need groups.manage. */
@Controller('groups')
@BillingArea('members')
export class GroupsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly subs: SubscriptionsService,
  ) {}

  @Get()
  @RequirePermissions('members.view')
  list(@Query(new ZodPipe(groupListQuerySchema)) query: z.infer<typeof groupListQuerySchema>) {
    return this.groups.list(query);
  }

  @Post()
  @RequirePermissions('groups.manage')
  create(@Body(new ZodPipe(groupSchema)) body: z.infer<typeof groupSchema>) {
    return this.groups.create(body);
  }

  @Get(':id')
  @RequirePermissions('members.view')
  get(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(groupDetailQuerySchema)) query: z.infer<typeof groupDetailQuerySchema>) {
    return this.groups.get(id, query.includeFormer);
  }

  @Patch(':id')
  @RequirePermissions('groups.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateGroupSchema)) body: z.infer<typeof updateGroupSchema>) {
    return this.groups.update(id, body);
  }

  @Post(':id/members')
  @RequirePermissions('groups.manage')
  @HttpCode(200)
  addMembers(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(addGroupMembersSchema)) body: z.infer<typeof addGroupMembersSchema>) {
    return this.groups.addMembers(id, body);
  }

  /** Activate/renew many members at once (e.g. the organiser's monthly list). Use dryRun to preview. */
  @Post(':id/subscriptions')
  @RequirePermissions('subscriptions.manage')
  @HttpCode(200)
  createSubscriptions(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(groupSubscriptionsSchema)) body: z.infer<typeof groupSubscriptionsSchema>,
  ) {
    return this.subs.createForGroup(id, body);
  }

  @Delete(':id/members/:memberId')
  @RequirePermissions('groups.manage')
  @HttpCode(200)
  async removeMember(@Param('id', ParseUUIDPipe) id: string, @Param('memberId', ParseUUIDPipe) memberId: string) {
    await this.groups.removeMember(id, memberId);
    return { ok: true };
  }
}
