import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { requestContext } from './common/request-context';
import { config } from './common/config';

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: process.env.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'],
  });
  app.set('trust proxy', config.trustProxy);
  // HSTS ("https only for this host") only when served over https: in development it would pin
  // localhost to https in the browser, for every port.
  app.use(helmet({ strictTransportSecurity: config.cookieSecure ? undefined : false }));
  app.use(cookieParser());
  // Every request runs inside its own context store (tenant, user, permissions).
  app.use((req: { ip?: string; method?: string }, _res: unknown, next: () => void) =>
    requestContext.run({ ip: req.ip, method: req.method, permissions: new Set() }, next),
  );
  app.useBodyParser('json', { limit: '1mb' });
  // Provider callbacks (Twilio) post forms.
  app.useBodyParser('urlencoded', { extended: false, limit: '100kb' });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  return app;
}
