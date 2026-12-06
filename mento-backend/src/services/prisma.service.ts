import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Prisma');

  async onModuleInit() {
    await this.$connect();
    if ((process.env.DATABASE_URL ?? '').startsWith('file:')) {
      // SQLite: WAL so reads are not blocked by writes; wait instead of failing on a busy lock
      await this.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
      await this.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
      await this.$queryRawUnsafe('PRAGMA foreign_keys = ON;');
      this.log.log('SQLite WAL mode on');
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
