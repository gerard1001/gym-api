import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';
import {
  createExpenseSchema,
  expenseCategorySchema,
  expenseListQuerySchema,
  payExpenseSchema,
  reasonSchema,
  updateExpenseCategorySchema,
  updateExpenseSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { uploadOptions } from '../files/storage.service';
import { ExpensesService } from './expenses.service';
import { BillingArea, RequireFeature } from '../saas/saas.guard';

/**
 * Expenses: expenses.record to record (and see your own), expenses.manage to see all, approve,
 * pay, void and manage categories.
 */
@RequireFeature('expenses')
@Controller()
@BillingArea('operations')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get('expense-categories')
  @RequirePermissions('expenses.record')
  categories(@Query('includeInactive') includeInactive?: string) {
    return this.expenses.listCategories(includeInactive === 'true');
  }

  @Post('expense-categories')
  @RequirePermissions('expenses.manage')
  createCategory(@Body(new ZodPipe(expenseCategorySchema)) body: z.infer<typeof expenseCategorySchema>) {
    return this.expenses.createCategory(body);
  }

  @Post('expense-categories/starter-set')
  @RequirePermissions('expenses.manage')
  starter() {
    return this.expenses.starterCategories();
  }

  @Patch('expense-categories/:id')
  @RequirePermissions('expenses.manage')
  updateCategory(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateExpenseCategorySchema)) body: z.infer<typeof updateExpenseCategorySchema>) {
    return this.expenses.updateCategory(id, body);
  }

  @Get('expenses')
  @RequirePermissions('expenses.record')
  list(@Query(new ZodPipe(expenseListQuerySchema)) q: z.infer<typeof expenseListQuerySchema>) {
    return this.expenses.list(q);
  }

  @Post('expenses')
  @RequirePermissions('expenses.record')
  create(@Body(new ZodPipe(createExpenseSchema)) body: z.infer<typeof createExpenseSchema>) {
    return this.expenses.create(body);
  }

  @Get('expenses/:id')
  @RequirePermissions('expenses.record')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.get(id);
  }

  @Patch('expenses/:id')
  @RequirePermissions('expenses.record')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateExpenseSchema)) body: z.infer<typeof updateExpenseSchema>) {
    return this.expenses.update(id, body);
  }

  @Post('expenses/:id/approve')
  @HttpCode(200)
  @RequirePermissions('expenses.manage')
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.approve(id);
  }

  @Post('expenses/:id/pay')
  @HttpCode(200)
  @RequirePermissions('expenses.manage')
  pay(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(payExpenseSchema)) body: z.infer<typeof payExpenseSchema>) {
    return this.expenses.pay(id, body);
  }

  /** Managers void any; the recorder can void their own while it waits for approval. */
  @Post('expenses/:id/void')
  @HttpCode(200)
  @RequirePermissions('expenses.record')
  void(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.expenses.void(id, body.reason);
  }

  /** Photo of the receipt (JPEG, PNG or WebP). */
  @Post('expenses/:id/receipt')
  @HttpCode(200)
  @RequirePermissions('expenses.record')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  receipt(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.expenses.setReceipt(id, file);
  }
}
