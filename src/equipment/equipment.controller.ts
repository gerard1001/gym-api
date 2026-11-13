import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';
import {
  completeMaintenanceSchema,
  equipmentListQuerySchema,
  equipmentSchema,
  maintenanceListQuerySchema,
  reasonSchema,
  reportFaultSchema,
  scheduleMaintenanceSchema,
  updateEquipmentSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { uploadOptions } from '../files/storage.service';
import { EquipmentService } from './equipment.service';
import { BillingArea, RequireFeature } from '../saas/saas.guard';

/** Equipment: equipment.report to see it and report faults; equipment.manage for the rest. */
@RequireFeature('equipment')
@Controller()
@BillingArea('operations')
export class EquipmentController {
  constructor(private readonly equipment: EquipmentService) {}

  @Get('equipment')
  @RequirePermissions('equipment.report')
  list(@Query(new ZodPipe(equipmentListQuerySchema)) q: z.infer<typeof equipmentListQuerySchema>) {
    return this.equipment.list(q);
  }

  @Post('equipment')
  @RequirePermissions('equipment.manage')
  create(@Body(new ZodPipe(equipmentSchema)) body: z.infer<typeof equipmentSchema>) {
    return this.equipment.create(body);
  }

  @Get('equipment/:id')
  @RequirePermissions('equipment.report')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.equipment.get(id);
  }

  @Patch('equipment/:id')
  @RequirePermissions('equipment.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateEquipmentSchema)) body: z.infer<typeof updateEquipmentSchema>) {
    return this.equipment.update(id, body);
  }

  @Post('equipment/:id/photo')
  @HttpCode(200)
  @RequirePermissions('equipment.manage')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  photo(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.equipment.setPhoto(id, file);
  }

  /** Something is wrong with it (marks it out of order by default). */
  @Post('equipment/:id/faults')
  @RequirePermissions('equipment.report')
  reportFault(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reportFaultSchema)) body: z.infer<typeof reportFaultSchema>) {
    return this.equipment.reportFault(id, body);
  }

  @Post('equipment/:id/maintenance')
  @RequirePermissions('equipment.manage')
  schedule(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(scheduleMaintenanceSchema)) body: z.infer<typeof scheduleMaintenanceSchema>) {
    return this.equipment.schedule(id, body);
  }

  /** Open fault reports and planned work across all equipment (default OPEN). */
  @Get('maintenance')
  @RequirePermissions('equipment.report')
  listMaintenance(@Query(new ZodPipe(maintenanceListQuerySchema)) q: z.infer<typeof maintenanceListQuerySchema>) {
    return this.equipment.listMaintenance(q);
  }

  @Post('maintenance/:id/complete')
  @HttpCode(200)
  @RequirePermissions('equipment.manage')
  complete(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(completeMaintenanceSchema)) body: z.infer<typeof completeMaintenanceSchema>) {
    return this.equipment.complete(id, body);
  }

  @Post('maintenance/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('equipment.manage')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.equipment.cancel(id, body.reason);
  }
}
