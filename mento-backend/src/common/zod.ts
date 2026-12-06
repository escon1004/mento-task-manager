import { applyDecorators, Injectable, PipeTransform } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';

/** Validates and transforms a request part with a zod schema; ZodError becomes 400 VALIDATION_ERROR. */
@Injectable()
export class ZodPipe<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.output<T> {
    return this.schema.parse(value ?? {});
  }
}
export const zp = <T extends z.ZodType>(schema: T) => new ZodPipe(schema);

/** JSON Schema (2020-12, used by OpenAPI 3.1) of a zod schema. */
export function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'output'): Record<string, unknown> {
  const s = z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

export interface DocOptions {
  summary: string;
  /** permission(s) checked, shown in the description */
  permission?: string;
  description?: string;
  body?: z.ZodType;
  query?: z.ZodObject;
  response?: z.ZodType;
  status?: number;
  tag?: string;
}

/** OpenAPI metadata from the same zod schemas used for validation. */
export function Doc(o: DocOptions) {
  const decorators = [
    ApiOperation({
      summary: o.summary,
      description: [o.permission ? `권한: \`${o.permission}\`` : null, o.description].filter(Boolean).join('\n\n') || undefined,
    }),
  ];
  if (o.tag) decorators.push(ApiTags(o.tag));
  if (o.body) decorators.push(ApiBody({ schema: jsonSchema(o.body, 'input') as object }));
  if (o.query) {
    for (const [name, field] of Object.entries(o.query.shape)) {
      const f = field as z.ZodType;
      decorators.push(
        ApiQuery({ name, required: !f.safeParse(undefined).success, schema: jsonSchema(f, 'input') as object }),
      );
    }
  }
  const status = o.status ?? 200;
  decorators.push(
    ApiResponse(
      o.response ? { status, schema: jsonSchema(o.response) as object } : { status, description: status === 204 ? 'No Content' : 'OK' },
    ),
  );
  return applyDecorators(...decorators);
}

// ---- common field schemas ----
export const zDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD 형식이어야 해요')
  .refine((s) => {
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, '올바른 날짜가 아니에요');
export const zId = z.string().min(1).max(100);
export const zColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, '#RRGGBB 형식이어야 해요');
export const zBoolQuery = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');
export const zLimit = (def: number, max: number) => z.coerce.number().int().min(1).max(max).default(def);
/** comma separated list in a query string */
export const zCsv = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(values)));
