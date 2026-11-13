import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { completeTaskSchema, createTaskSchema, reasonSchema, taskListQuerySchema, updateTaskSchema } from '../shared';
import { ZodPipe } from '../common/zod.pipe';
import { TasksService } from './tasks.service';
import { BillingArea } from '../saas/saas.guard';

/**
 * Tasks for any signed-in staff member of the gym (no permission needed to work on your own);
 * tasks.manage assigns to others and sees all. Checks are per task in the service.
 */
@Controller('tasks')
@BillingArea('operations')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  list(@Query(new ZodPipe(taskListQuerySchema)) q: z.infer<typeof taskListQuerySchema>) {
    return this.tasks.list(q);
  }

  @Post()
  create(@Body(new ZodPipe(createTaskSchema)) body: z.infer<typeof createTaskSchema>) {
    return this.tasks.create(body);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateTaskSchema)) body: z.infer<typeof updateTaskSchema>) {
    return this.tasks.update(id, body);
  }

  @Post(':id/complete')
  @HttpCode(200)
  complete(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(completeTaskSchema)) body: z.infer<typeof completeTaskSchema>) {
    return this.tasks.complete(id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.tasks.cancel(id, body.reason);
  }
}
