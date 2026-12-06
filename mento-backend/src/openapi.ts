import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

/** OpenAPI 3.1 document built from controller metadata + zod schemas (JSON Schema 2020-12). */
export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Mento API')
      .setDescription(
        'Mento backend REST API (/api/v1). Errors: `{ error: { code, message, details } }`. ' +
          'Auth: `Authorization: Bearer <accessToken>`; refresh token in the HttpOnly cookie `mento_rt`.',
      )
      .setVersion('0.1.0')
      .addBearerAuth()
      .addServer('/api/v1')
      .build(),
    { ignoreGlobalPrefix: true },
  );
  doc.openapi = '3.1.0';
  doc.security = [{ bearer: [] }];
  return doc;
}
