import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiExcludeController } from '@nestjs/swagger';

import { AppConfig } from '../../../../config/app-config';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { GenerateJournalEntriesCommand, type GenerationRun } from '../../application/accounting';

/**
 * Generación diaria de asientos automáticos (doc 16 §5) para **Vercel Cron** (`vercel.json`), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/accounting')
export class AccountingMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('generate')
  async generate(@Headers('authorization') authorization?: string): Promise<GenerationRun> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<GenerateJournalEntriesCommand, GenerationRun>(
      new GenerateJournalEntriesCommand(),
    );
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
