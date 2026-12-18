import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiExcludeController } from '@nestjs/swagger';
import { AppConfig } from '../../../../config/app-config';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { PurgeRetainedDataCommand } from '../../application/purge';
import { type RetentionRun } from '../../domain/retention-policy';

/**
 * Purga de datos por retención (doc 17 §3.10) para **Vercel Cron** (`vercel.json`, diario), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/retention')
export class RetentionMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('purge')
  async purge(@Headers('authorization') authorization?: string): Promise<RetentionRun> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<PurgeRetainedDataCommand, RetentionRun>(new PurgeRetainedDataCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
