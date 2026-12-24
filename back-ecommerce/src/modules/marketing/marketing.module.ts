import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { CustomersModule } from '../customers/customers.module';

import {
  ChangeCampaignHandler,
  CreateCampaignHandler,
  CreateFlowHandler,
  GetCampaignHandler,
  GetFlowHandler,
  GetMarketingSettingsHandler,
  ListCampaignsHandler,
  ListFlowsHandler,
  PreviewAudienceHandler,
  UpdateFlowHandler,
  UpdateMarketingSettingsHandler,
} from './application/backoffice-commands';
import { RunMarketingHandler } from './application/marketing-runner';
import {
  ALERT_SUBSCRIPTIONS,
  AUDIENCE,
  CAMPAIGN_REPOSITORY,
  CAMPAIGN_RUNTIME,
  FLOW_COUPONS,
  FLOW_REPOSITORY,
  FLOW_RUNTIME,
  MARKETING_CRYPTO,
  MARKETING_LINKS,
  MARKETING_QUERIES,
  MARKETING_REFERENCES,
  MARKETING_SETTINGS,
  type MarketingLinks,
  PREFERENCE_STORE,
} from './application/ports';
import {
  GetPreferencesHandler,
  GetUnsubscribeHandler,
  ListMyAlertsHandler,
  RemoveMyAlertHandler,
  SubscribeAlertHandler,
  UnsubscribeHandler,
  UpdatePreferencesHandler,
} from './application/store-commands';
import {
  BackofficeMarketingController,
  CustomerMarketingController,
  MarketingCronController,
  StoreMarketingController,
} from './infrastructure/http/marketing.controllers';
import {
  PrismaAlertSubscriptions,
  PrismaAudience,
  PrismaCampaignRepository,
  PrismaCampaignRuntime,
  PrismaFlowCoupons,
  PrismaFlowRepository,
  PrismaFlowRuntime,
  PrismaMarketingQueries,
  PrismaMarketingReferences,
  PrismaMarketingSettings,
  PrismaPreferenceStore,
} from './infrastructure/persistence/prisma-marketing';
import { HmacMarketingCrypto } from './infrastructure/security/marketing-crypto';

/**
 * Marketing (doc 09 §3–§5): flujos automatizados y campañas por correo, solo a clientes con el
 * consentimiento `marketing_email` y con el tope semanal; centro de preferencias, baja en un clic
 * y los avisos de «volvió a stock» y «bajó de precio». Los envíos salen por `NOTIFIER`.
 */
@Module({
  imports: [CqrsModule, CustomersModule],
  controllers: [
    BackofficeMarketingController,
    CustomerMarketingController,
    StoreMarketingController,
    MarketingCronController,
  ],
  providers: [
    { provide: MARKETING_SETTINGS, useClass: PrismaMarketingSettings },
    { provide: FLOW_REPOSITORY, useClass: PrismaFlowRepository },
    { provide: CAMPAIGN_REPOSITORY, useClass: PrismaCampaignRepository },
    { provide: MARKETING_REFERENCES, useClass: PrismaMarketingReferences },
    { provide: FLOW_RUNTIME, useClass: PrismaFlowRuntime },
    { provide: AUDIENCE, useClass: PrismaAudience },
    { provide: FLOW_COUPONS, useClass: PrismaFlowCoupons },
    { provide: MARKETING_CRYPTO, useClass: HmacMarketingCrypto },
    { provide: CAMPAIGN_RUNTIME, useClass: PrismaCampaignRuntime },
    { provide: PREFERENCE_STORE, useClass: PrismaPreferenceStore },
    { provide: ALERT_SUBSCRIPTIONS, useClass: PrismaAlertSubscriptions },
    { provide: MARKETING_QUERIES, useClass: PrismaMarketingQueries },
    {
      provide: MARKETING_LINKS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): MarketingLinks => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
      }),
    },
    RunMarketingHandler,
    GetMarketingSettingsHandler,
    UpdateMarketingSettingsHandler,
    CreateFlowHandler,
    UpdateFlowHandler,
    ListFlowsHandler,
    GetFlowHandler,
    CreateCampaignHandler,
    ChangeCampaignHandler,
    ListCampaignsHandler,
    GetCampaignHandler,
    PreviewAudienceHandler,
    GetPreferencesHandler,
    UpdatePreferencesHandler,
    GetUnsubscribeHandler,
    UnsubscribeHandler,
    SubscribeAlertHandler,
    ListMyAlertsHandler,
    RemoveMyAlertHandler,
  ],
})
export class MarketingModule {}
