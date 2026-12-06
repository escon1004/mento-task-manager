import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { config } from '../config';
import { PrismaService } from '../services/prisma.service';
import { AppError, Errors } from './errors';

export interface AuthUser {
  id: string;
  workspaceId: string;
  workspaceRole: 'admin' | 'member';
  name: string;
  email: string;
  /** 'agent' when the request comes from mento-agent/MCP with a delegated user token */
  via: 'user' | 'agent';
}

export interface AccessTokenPayload {
  sub: string;
  typ: 'access';
  via?: 'agent';
  /** project the delegated agent token was issued for */
  pid?: string;
}

export const IS_PUBLIC = 'mento:public';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const IS_INTERNAL = 'mento:internal';
/** Service-to-service endpoints: require the INTERNAL_TOKEN header instead of a user token. */
export const Internal = () => SetMetadata(IS_INTERNAL, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<Request & { user: AuthUser }>().user;
});

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();

    if (this.reflector.getAllAndOverride<boolean>(IS_INTERNAL, targets)) {
      // X-Internal-Token or Authorization: Bearer <INTERNAL_TOKEN>
      const bearer = req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
      const token = req.header('x-internal-token') ?? bearer;
      if (!config.internalToken || (token !== config.internalToken && bearer !== config.internalToken)) throw new AppError(401, 'UNAUTHENTICATED', '내부 토큰이 올바르지 않아요');
      return true;
    }
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const header = req.header('authorization');
    // EventSource cannot set headers, so SSE endpoints may pass ?access_token=
    const token = header?.startsWith('Bearer ') ? header.slice(7) : typeof req.query.access_token === 'string' ? req.query.access_token : null;
    if (!token) throw Errors.unauthenticated();

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch (e) {
      if ((e as Error).name === 'TokenExpiredError') throw Errors.tokenExpired();
      throw Errors.unauthenticated();
    }
    if (payload.typ !== 'access') throw Errors.unauthenticated();

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'active') throw Errors.unauthenticated();
    req.user = {
      id: user.id,
      workspaceId: user.workspaceId,
      workspaceRole: user.workspaceRole === 'admin' ? 'admin' : 'member',
      name: user.name,
      email: user.email,
      // delegated agent token, or MCP applying a confirmed proposal (X-Mento-Via: agent) → "Agent(이름 요청)"
      via: payload.via === 'agent' || req.header('x-mento-via')?.toLowerCase() === 'agent' ? 'agent' : 'user',
    };
    return true;
  }
}

export function requireWorkspaceAdmin(user: AuthUser) {
  if (user.workspaceRole !== 'admin') throw Errors.forbidden('workspace.settings', '워크스페이스 관리자만 할 수 있어요');
}
