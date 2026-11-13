import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { z } from 'zod';
import { importMappingSchema, importRowsQuerySchema, importRowUpdateSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ImportsService } from './imports.service';
import { MAX_IMPORT_BYTES } from './import-parse';
import { BillingArea, RequireFeature } from '../saas/saas.guard';

/**
 * Members from a spreadsheet: upload → map columns (rows are checked) → review and fix → run.
 * Everything needs members.import.
 */
@RequireFeature('imports')
@Controller('imports')
@RequirePermissions('members.import')
@BillingArea('members')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  /** A CSV to fill in, with an example row. */
  @Get('template.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="gympin-members-template.csv"')
  template() {
    return this.imports.template();
  }

  @Get()
  list() {
    return this.imports.list();
  }

  /** multipart/form-data with `file` (.xlsx or .csv, up to 10 MB / 20,000 rows). */
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES, files: 1 } }))
  upload(@UploadedFile() file: Express.Multer.File | undefined) {
    return this.imports.upload(file);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(id);
  }

  /** Choose columns and options; every row is checked. Can be sent again to change the choices. */
  @Put(':id/mapping')
  map(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(importMappingSchema)) body: z.infer<typeof importMappingSchema>) {
    return this.imports.map(id, body);
  }

  /** `?status=VALID|INVALID|DUPLICATE|SKIPPED|IMPORTED|FAILED|PROBLEMS` (PROBLEMS = invalid, duplicate, failed). */
  @Get(':id/rows')
  rows(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(importRowsQuerySchema)) q: z.infer<typeof importRowsQuerySchema>) {
    return this.imports.rows(id, q);
  }

  @Patch(':id/rows/:rowNumber')
  updateRow(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rowNumber', ParseIntPipe) rowNumber: number,
    @Body(new ZodPipe(importRowUpdateSchema)) body: z.infer<typeof importRowUpdateSchema>,
  ) {
    return this.imports.updateRow(id, rowNumber, body);
  }

  /** Starts importing in the background; poll GET /imports/:id until COMPLETED / COMPLETED_WITH_ERRORS. */
  @Post(':id/run')
  @HttpCode(202)
  run(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.run(id);
  }

  /** Rows not imported, with the original cells and the reason. */
  @Get(':id/problems.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async problems(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="import-problems-${id.slice(0, 8)}.csv"`);
    return this.imports.problemsCsv(id);
  }

  @Delete(':id')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.cancel(id);
  }
}
