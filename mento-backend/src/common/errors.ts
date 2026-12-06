import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError } from 'zod';

export interface ErrorDetail {
  field?: string;
  reason?: string;
  [k: string]: unknown;
}

/** Every API error: `{ error: { code, message, details } }` (spec §0.3). */
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: ErrorDetail[] | Record<string, unknown> | null = null,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const Errors = {
  validation: (message: string, details: ErrorDetail[] = []) => new AppError(400, 'VALIDATION_ERROR', message, details),
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', '로그인이 필요해요'),
  tokenExpired: () => new AppError(401, 'TOKEN_EXPIRED', '로그인이 만료됐어요'),
  refreshInvalid: () => new AppError(401, 'REFRESH_INVALID', '다시 로그인해 주세요'),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', '이메일 또는 비밀번호가 올바르지 않아요'),
  forbidden: (permission: string, message = '이 작업을 할 권한이 없어요') =>
    new AppError(403, 'PERMISSION_DENIED', message, { permission }),
  notFound: (what = '대상') => new AppError(404, 'NOT_FOUND', `${what}${objectParticle(what)} 찾을 수 없어요`),
  conflict: (message = '다른 사람이 먼저 수정했어요. 새로고침 후 다시 시도해 주세요', details: Record<string, unknown> | null = null) =>
    new AppError(409, 'CONFLICT', message, details),
  rateLimited: (retryAfterSec: number, message = '요청이 너무 많아요. 잠시 후 다시 시도해 주세요') =>
    new AppError(429, 'RATE_LIMITED', message, null, { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSec))) }),
};

const STATUS_CODE: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  405: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
};

export function zodDetails(err: ZodError): ErrorDetail[] {
  return err.issues.map((i) => ({ field: i.path.join('.') || undefined, reason: i.code.toUpperCase(), message: i.message }));
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      // streaming response already started (SSE): just end it
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    let status = 500;
    let body: { code: string; message: string; details: unknown } = { code: 'INTERNAL', message: '서버 오류가 발생했어요', details: null };
    let headers: Record<string, string> = {};

    if (exception instanceof AppError) {
      status = exception.status;
      body = { code: exception.code, message: exception.message, details: exception.details };
      headers = exception.headers;
    } else if (exception instanceof ZodError) {
      status = 400;
      body = { code: 'VALIDATION_ERROR', message: '입력값을 확인해 주세요', details: zodDetails(exception) };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      const msg = typeof r === 'string' ? r : ((r as { message?: string | string[] }).message ?? exception.message);
      body = {
        code: STATUS_CODE[status] ?? (status >= 500 ? 'INTERNAL' : 'VALIDATION_ERROR'),
        message: status === 404 ? '요청한 주소를 찾을 수 없어요' : Array.isArray(msg) ? msg.join(', ') : String(msg),
        details: null,
      };
    } else {
      this.log.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    }
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.status(status).json({ error: body });
  }
}

/** 을/를 by the last syllable's final consonant (Hangul); Latin words: by common consonant endings (Task → 를) */
export function objectParticle(word: string) {
  const ch = word.trim().at(-1) ?? '';
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? '을' : '를';
  return /[bcdgjklmnpqtvxz]$/i.test(ch) && !/k$/i.test(word) ? '을' : '를';
}
