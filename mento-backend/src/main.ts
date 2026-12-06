import { config } from './config'; // must load env before Prisma
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger } from 'nestjs-pino';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { today } from './common/dates';
import { buildOpenApi } from './openapi';

async function bootstrap() {
  const exportOnly = process.argv.includes('--export-openapi');
  const app = await NestFactory.create(AppModule, { bufferLogs: true, logger: exportOnly ? false : undefined });
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.enableCors({ origin: config.corsOrigins, credentials: true, exposedHeaders: ['x-request-id', 'Retry-After'] });
  app.enableShutdownHooks();

  const doc = buildOpenApi(app);
  const outDir = resolve(config.root, 'docs');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'openapi.json'), JSON.stringify(doc, null, 2));
  if (exportOnly) {
    await app.close();
    return;
  }
  // GET /api/v1/openapi.json and Swagger UI at /api/v1/docs
  SwaggerModule.setup('api/v1/docs', app, doc, { jsonDocumentUrl: 'api/v1/openapi.json' });

  await app.listen(config.port);
  app.get(Logger).log(`Mento API on http://localhost:${config.port}/api/v1 (env ${config.envFile}, today=${today()}, agent=${config.agentMode})`);
}
bootstrap();
