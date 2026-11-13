import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  branchSchema,
  closureSchema,
  closuresQuerySchema,
  operatingHoursSchema,
  updateBranchSchema,
  updateClosureSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { BranchesService } from './branches.service';
import { BillingArea } from '../saas/saas.guard';

/** Branches, their weekly opening hours and closures. Reading is open to all staff; changes need settings.manage. */
@Controller('branches')
@BillingArea('settings')
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get()
  list(@Query('includeInactive') includeInactive?: string) {
    return this.branches.list(includeInactive === 'true');
  }

  @Post()
  @RequirePermissions('settings.manage')
  create(@Body(new ZodPipe(branchSchema)) body: z.infer<typeof branchSchema>) {
    return this.branches.create(body);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.branches.get(id);
  }

  @Patch(':id')
  @RequirePermissions('settings.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateBranchSchema)) body: z.infer<typeof updateBranchSchema>) {
    return this.branches.update(id, body);
  }

  // ---------- Opening hours ----------

  @Get(':id/hours')
  hours(@Param('id', ParseUUIDPipe) id: string) {
    return this.branches.getHours(id);
  }

  @Put(':id/hours')
  @RequirePermissions('settings.manage')
  replaceHours(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(operatingHoursSchema)) body: z.infer<typeof operatingHoursSchema>) {
    return this.branches.replaceHours(id, body);
  }

  // ---------- Closures ----------

  @Get(':id/closures')
  closures(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(closuresQuerySchema)) query: z.infer<typeof closuresQuerySchema>) {
    return this.branches.listClosures(id, query);
  }

  @Post(':id/closures')
  @RequirePermissions('settings.manage')
  createClosure(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(closureSchema)) body: z.infer<typeof closureSchema>) {
    return this.branches.createClosure(id, body);
  }

  @Patch(':id/closures/:closureId')
  @RequirePermissions('settings.manage')
  updateClosure(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('closureId', ParseUUIDPipe) closureId: string,
    @Body(new ZodPipe(updateClosureSchema)) body: z.infer<typeof updateClosureSchema>,
  ) {
    return this.branches.updateClosure(id, closureId, body);
  }

  @Delete(':id/closures/:closureId')
  @RequirePermissions('settings.manage')
  @HttpCode(200)
  async deleteClosure(@Param('id', ParseUUIDPipe) id: string, @Param('closureId', ParseUUIDPipe) closureId: string) {
    await this.branches.deleteClosure(id, closureId);
    return { ok: true };
  }
}
