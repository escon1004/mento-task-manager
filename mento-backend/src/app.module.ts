import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ServeStaticModule } from '@nestjs/serve-static';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { LoggerModule } from 'nestjs-pino';
import { config } from './config';
import { AuthGuard } from './common/auth';
import { AllExceptionsFilter } from './common/errors';
import { AccessRequestsController, AuthController } from './modules/auth.controller';
import { AgentController } from './modules/agent.controller';
import { MembersController } from './modules/members.controller';
import { EventsController, HealthController, NotificationsController, SearchController } from './modules/misc.controller';
import { ProjectsController } from './modules/projects.controller';
import { InternalController, SettingsController } from './modules/settings.controller';
import { AgentSettingsController, ConversationsController, MemoriesController } from './modules/memory.controller';
import { SearchSettingsController, TaskSearchController } from './modules/search.controller';
import { OutboxService } from './search/outbox.service';
import { SearchService } from './search/search.service';
import { MemoryService } from './services/memory.service';
import { TasksController } from './modules/tasks.controller';
import { UsersController } from './modules/users.controller';
import { AccessService } from './services/access.service';
import { ActivityService } from './services/activity.service';
import { DashboardService } from './services/dashboard.service';
import { EventsService } from './services/events.service';
import { LlmService } from './services/llm.service';
import { NotificationsService } from './services/notifications.service';
import { PrismaService } from './services/prisma.service';
import { TaskQueryService } from './services/task-query.service';

const staticModules = existsSync(config.frontendDist)
  ? [ServeStaticModule.forRoot({ rootPath: config.frontendDist, exclude: ['/api/{*path}'] })]
  : [];

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: config.logLevel,
        // requestId: propagated from x-request-id (agent/MCP) or generated, echoed back
        genReqId: (req, res) => {
          const id = (req.headers['x-request-id'] as string) || randomUUID();
          res.setHeader('x-request-id', id);
          return id;
        },
        redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-internal-token"]'],
        autoLogging: { ignore: (req) => (req.url ?? '').endsWith('/health') },
        ...(config.logPretty ? { transport: { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:HH:MM:ss' } } } : {}),
      },
    }),
    JwtModule.register({ global: true, secret: config.jwtSecret }),
    ...staticModules,
  ],
  controllers: [
    HealthController,
    AuthController,
    AccessRequestsController,
    UsersController,
    ProjectsController,
    TaskSearchController,
    TasksController,
    MembersController,
    SearchController,
    NotificationsController,
    EventsController,
    SettingsController,
    InternalController,
    AgentController,
    MemoriesController,
    ConversationsController,
    AgentSettingsController,
    SearchSettingsController,
  ],
  providers: [
    PrismaService,
    AccessService,
    ActivityService,
    EventsService,
    NotificationsService,
    TaskQueryService,
    DashboardService,
    LlmService,
    OutboxService,
    SearchService,
    MemoryService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
