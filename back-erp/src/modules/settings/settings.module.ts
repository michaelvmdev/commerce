import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { GetEffectiveSettingHandler, GetEffectiveSettingsHandler } from './application/queries';
import { SETTINGS_REPOSITORY } from './domain/settings.repository';
import { PrismaSettingsRepository } from './infrastructure/persistence/prisma-settings.repository';
import { SettingsController } from './infrastructure/http/settings.controller';

@Module({
  imports: [CqrsModule],
  controllers: [SettingsController],
  providers: [
    GetEffectiveSettingsHandler,
    GetEffectiveSettingHandler,
    { provide: SETTINGS_REPOSITORY, useClass: PrismaSettingsRepository },
  ],
})
export class SettingsModule {}
