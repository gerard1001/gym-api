import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';
import { config } from './common/config';

async function main() {
  const app = await createApp();
  await app.listen(config.port);
  new Logger('Gym API').log(`Listening on http://localhost:${config.port}/api`);
}

void main();
