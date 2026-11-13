import { Global, Module } from '@nestjs/common';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';
import { AttentionService } from './attention.service';

@Global()
@Module({ controllers: [EventsController], providers: [EventsService, AttentionService], exports: [EventsService] })
export class EventsModule {}
