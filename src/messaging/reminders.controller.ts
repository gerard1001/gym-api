import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { reminderRuleSchema, reminderStarterSchema, runRemindersSchema, updateReminderRuleSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { RemindersService } from './reminders.service';
import { BillingArea, RequireFeature } from '../saas/saas.guard';

/** Automatic reminders: see them with members.view; change and run them with settings.manage. */
@RequireFeature('reminders')
@Controller()
@BillingArea('messaging')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get('reminder-rules')
  @RequirePermissions('members.view')
  list() {
    return this.reminders.list();
  }

  @Post('reminder-rules')
  @RequirePermissions('settings.manage')
  create(@Body(new ZodPipe(reminderRuleSchema)) body: z.infer<typeof reminderRuleSchema>) {
    return this.reminders.create(body);
  }

  /** The recommended reminders (only while the gym has none). */
  @Post('reminder-rules/starter-set')
  @RequirePermissions('settings.manage')
  starter(@Body(new ZodPipe(reminderStarterSchema)) body: z.infer<typeof reminderStarterSchema>) {
    return this.reminders.starterSet(body.channel);
  }

  @Patch('reminder-rules/:id')
  @RequirePermissions('settings.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateReminderRuleSchema)) body: z.infer<typeof updateReminderRuleSchema>) {
    return this.reminders.update(id, body);
  }

  @Delete('reminder-rules/:id')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.reminders.remove(id);
  }

  /** Send what is due now (ignores the send hour), or preview it with dryRun. Safe to repeat: nobody gets the same reminder twice. */
  @Post('reminders/run')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  run(@Body(new ZodPipe(runRemindersSchema)) body: z.infer<typeof runRemindersSchema>) {
    return this.reminders.run({ dryRun: body.dryRun, ruleId: body.ruleId });
  }
}
