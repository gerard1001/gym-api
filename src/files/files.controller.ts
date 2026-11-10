import { Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import type { Response } from 'express';
import { currentTenant } from '../common/request-context';
import { StorageService } from './storage.service';

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

@Controller('files')
export class FilesController {
  constructor(private readonly storage: StorageService) {}

  /** Files are only served to staff of the gym that owns them. */
  @Get(':tenantId/:name')
  async get(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('name') name: string, @Res() res: Response) {
    if (tenantId !== currentTenant().id) throw new ForbiddenException();
    const buf = await this.storage.read(tenantId, name);
    if (!buf) throw new NotFoundException();
    res.setHeader('Content-Type', TYPES[name.split('.').pop()!] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  }
}
