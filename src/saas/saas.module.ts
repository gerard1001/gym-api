import { Global, Module } from '@nestjs/common';
import { AdminSaasController, PublicSaasPlansController, SaasController } from './saas.controller';
import { SaasBillingService } from './saas-billing.service';
import { SaasService } from './saas.service';

@Global()
@Module({ controllers: [SaasController, PublicSaasPlansController, AdminSaasController], providers: [SaasService, SaasBillingService], exports: [SaasService, SaasBillingService] })
export class SaasModule {}
