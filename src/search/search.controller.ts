import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { globalSearchQuerySchema } from '../shared';
import { ZodPipe } from '../common/zod.pipe';
import { SearchService } from './search.service';

@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /** Top-bar search across members, payments, invoices, groups and payers (what the caller may see). */
  @Get()
  find(@Query(new ZodPipe(globalSearchQuerySchema)) q: z.infer<typeof globalSearchQuerySchema>) {
    return this.search.search(q.q);
  }
}
