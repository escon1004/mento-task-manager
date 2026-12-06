import { Body, Controller, Get, HttpCode, Logger, Param, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { Public, type AccessTokenPayload } from '../common/auth';
import { AppError, Errors } from '../common/errors';
import { RateLimiter } from '../common/rate-limit';
import { Doc, zp } from '../common/zod';
import { toUserBrief } from '../domain/serializers';
import { S } from '../domain/schemas';
import { ActivityService } from '../services/activity.service';
import { EventsService } from '../services/events.service';
import { NotificationsService } from '../services/notifications.service';
import { PrismaService } from '../services/prisma.service';

const COOKIE = 'mento_rt';
const COOKIE_PATH = '/api/v1/auth';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const LoginBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('이메일 형식이 아니에요')),
  password: z.string().min(1).max(200),
  remember: z.boolean().default(false),
});
const EmailBody = z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) });
const AccessRequestBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  name: z.string().trim().min(1).max(50),
  message: z.string().max(500).default(''),
});
const AcceptBody = z.object({ name: z.string().trim().min(1).max(50), password: z.string().min(8).max(200), job: z.string().max(50).default('') });

const AVATAR_COLORS = ['#6366F1', '#F59E0B', '#0EA5E9', '#EC4899', '#10B981', '#8B5CF6', '#F97316', '#14B8A6', '#E11D48', '#0284C7', '#65A30D', '#64748B'];

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private readonly log = new Logger('Auth');
  /** spec §2.1: more than 10 failures in 5 minutes → 429 */
  private readonly failures = new RateLimiter(10, 5 * 60_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly activity: ActivityService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
  ) {}

  private accessToken(userId: string) {
    return this.jwt.signAsync({ sub: userId, typ: 'access' } satisfies AccessTokenPayload, { expiresIn: config.accessTtl });
  }

  private async issueRefresh(res: Response, userId: string, persistent: boolean) {
    const raw = randomBytes(32).toString('base64url');
    const ttlMs = (persistent ? config.refreshTtlDays : 1) * 86400_000;
    await this.prisma.refreshToken.create({
      data: { userId, tokenHash: sha256(raw), persistent, expiresAt: new Date(Date.now() + ttlMs) },
    });
    res.cookie(COOKIE, raw, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'lax',
      path: COOKIE_PATH,
      ...(persistent ? { maxAge: ttlMs } : {}),
    });
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @Doc({ summary: '로그인 (2.1)', body: LoginBody, response: S.LoginResponse })
  async login(@Body(zp(LoginBody)) body: z.infer<typeof LoginBody>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const key = `${body.email}|${req.ip}`;
    const wait = this.failures.blockedFor(key);
    if (wait > 0) throw Errors.rateLimited(wait, '로그인 시도가 너무 많아요. 잠시 후 다시 시도해 주세요');

    const user = await this.prisma.user.findUnique({ where: { email: body.email } });
    const ok = !!user?.passwordHash && user.status === 'active' && (await verify(user.passwordHash, body.password).catch(() => false));
    if (!user || !ok) {
      this.failures.hit(key);
      throw Errors.invalidCredentials();
    }
    this.failures.reset(key);
    await this.issueRefresh(res, user.id, body.remember);
    return { accessToken: await this.accessToken(user.id), expiresIn: config.accessTtl, user: toUserBrief(user) };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @Doc({ summary: '토큰 갱신 (2.2) — refresh token 쿠키, 회전', response: S.RefreshResponse })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = req.cookies?.[COOKIE] as string | undefined;
    if (!raw) throw Errors.refreshInvalid();
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(raw) }, include: { user: true } });
    if (!row || row.revokedAt || row.expiresAt < new Date() || row.user.status !== 'active') {
      if (row && row.revokedAt) {
        // reuse of a rotated token: revoke the whole family for safety
        await this.prisma.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      res.clearCookie(COOKIE, { path: COOKIE_PATH });
      throw Errors.refreshInvalid();
    }
    await this.prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    await this.issueRefresh(res, row.userId, row.persistent);
    return { accessToken: await this.accessToken(row.userId), expiresIn: config.accessTtl };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @Doc({ summary: '로그아웃 (2.3)', status: 204 })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = req.cookies?.[COOKIE] as string | undefined;
    if (raw) await this.prisma.refreshToken.updateMany({ where: { tokenHash: sha256(raw), revokedAt: null }, data: { revokedAt: new Date() } });
    res.clearCookie(COOKIE, { path: COOKIE_PATH });
  }

  @Public()
  @Post('password-reset')
  @HttpCode(202)
  @Doc({ summary: '비밀번호 찾기 (2.4) — 항상 202', body: EmailBody, status: 202 })
  async passwordReset(@Body(zp(EmailBody)) body: z.infer<typeof EmailBody>) {
    // No mail server in demo mode: log only. Same response whether or not the email exists.
    const exists = await this.prisma.user.count({ where: { email: body.email } });
    this.log.log(`password reset requested (${exists ? 'known' : 'unknown'} email)`);
    return { accepted: true };
  }

  @Public()
  @Get('sso/start')
  @Doc({ summary: 'SSO 시작 (2.6, P2) — 아직 IdP 미정이라 501' })
  ssoStart() {
    throw new AppError(501, 'NOT_IMPLEMENTED', 'SSO는 아직 준비 중이에요');
  }

  @Public()
  @Post('invitations/:token/accept')
  @Doc({ summary: '초대 수락 후 계정 생성', body: AcceptBody, response: S.LoginResponse })
  async acceptInvitation(
    @Param('token') token: string,
    @Body(zp(AcceptBody)) body: z.infer<typeof AcceptBody>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const inv = await this.prisma.invitation.findUnique({ where: { token }, include: { project: true } });
    if (!inv || inv.acceptedAt) throw Errors.notFound('초대');
    const passwordHash = await hash(body.password);
    const count = await this.prisma.user.count();
    const user = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email: inv.email } });
      const u = existing
        ? await tx.user.update({ where: { id: existing.id }, data: { status: 'active', passwordHash: existing.passwordHash ?? passwordHash } })
        : await tx.user.create({
            data: {
              workspaceId: inv.project.workspaceId,
              email: inv.email,
              name: body.name,
              job: body.job,
              color: AVATAR_COLORS[count % AVATAR_COLORS.length],
              passwordHash,
              searchText: `${body.name} ${inv.email}`.toLowerCase(),
            },
          });
      // accept every pending invitation for this email
      const pending = await tx.invitation.findMany({ where: { email: inv.email, acceptedAt: null } });
      for (const p of pending) {
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId: p.projectId, userId: u.id } },
          create: { projectId: p.projectId, userId: u.id, role: p.role },
          update: {},
        });
        await tx.invitation.update({ where: { id: p.id }, data: { acceptedAt: new Date() } });
      }
      return u;
    });
    await this.activity.log({ projectId: inv.projectId, type: 'member_added', actor: null, text: `${user.name} 님이 초대를 수락했어요` });
    this.events.emit({ projectId: inv.projectId, type: 'member.updated', data: { userId: user.id } });
    await this.issueRefresh(res, user.id, false);
    return { accessToken: await this.accessToken(user.id), expiresIn: config.accessTtl, user: toUserBrief(user) };
  }
}

@ApiTags('auth')
@Controller('access-requests')
export class AccessRequestsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  @Public()
  @Post()
  @HttpCode(202)
  @Doc({ summary: '관리자에게 초대 요청 (2.5)', body: AccessRequestBody, status: 202 })
  async create(@Body(zp(AccessRequestBody)) body: z.infer<typeof AccessRequestBody>) {
    await this.prisma.accessRequest.create({ data: body });
    const admins = await this.prisma.user.findMany({ where: { workspaceRole: 'admin', status: 'active' } });
    for (const a of admins) {
      await this.notifications.create({ userId: a.id, type: 'access_request', text: `${body.name}(${body.email}) 님이 초대를 요청했어요` });
    }
    return { accepted: true };
  }
}
