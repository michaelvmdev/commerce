import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { GetCompanyHandler, UpdateCompanyHandler } from './application/company';
import { GetEffectiveSettingHandler, GetEffectiveSettingsHandler } from './application/queries';
import { COMPANY_REPOSITORY } from './domain/company';
import { SETTINGS_REPOSITORY } from './domain/settings.repository';
import { PrismaCompanyRepository } from './infrastructure/persistence/prisma-company.repository';
import { PrismaSettingsRepository } from './infrastructure/persistence/prisma-settings.repository';
import { SettingsController } from './infrastructure/http/settings.controller';

@Module({
  imports: [CqrsModule],
  controllers: [SettingsController],
  providers: [
    GetEffectiveSettingsHandler,
    GetEffectiveSettingHandler,
    GetCompanyHandler,
    UpdateCompanyHandler,
    { provide: SETTINGS_REPOSITORY, useClass: PrismaSettingsRepository },
    { provide: COMPANY_REPOSITORY, useClass: PrismaCompanyRepository },
  ],
})
export class SettingsModule {}
