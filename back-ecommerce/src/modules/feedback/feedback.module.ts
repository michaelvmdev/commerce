import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import {
  AnswerSurveyHandler,
  CreateSurveyHandler,
  GetResponseHandler,
  GetSurveyByTokenHandler,
  GetSurveyMetricsHandler,
  ListFollowUpsHandler,
  ListResponsesHandler,
  ListSurveysHandler,
  ManageFollowUpHandler,
  SendSurveyInvitationsHandler,
  SetResponseThemesHandler,
  UpdateSurveyHandler,
} from './application/feedback-commands';
import {
  FEEDBACK_QUERIES,
  FEEDBACK_SETTINGS,
  type FeedbackSettings,
  FOLLOW_UP_REPOSITORY,
  INVITATION_STORE,
  RESPONSE_STORE,
  SURVEY_REPOSITORY,
  SURVEY_TOKENS,
} from './application/ports';
import {
  BackofficeFeedbackController,
  FeedbackMaintenanceController,
  StoreSurveysController,
} from './infrastructure/http/feedback.controllers';
import {
  CryptoSurveyTokens,
  PrismaFeedbackQueries,
  PrismaFollowUpRepository,
  PrismaInvitationStore,
  PrismaResponseStore,
  PrismaSurveyRepository,
} from './infrastructure/persistence/prisma-feedback';

/**
 * Encuestas de la tienda (doc 07 §4–§6): NPS, CSAT y CES tras la entrega con enlace de un solo uso,
 * reglas para no sobre-encuestar, métricas por periodo y tema, y el seguimiento de detractores
 * (cierre del ciclo en 48 h).
 */
@Module({
  imports: [CqrsModule],
  controllers: [StoreSurveysController, BackofficeFeedbackController, FeedbackMaintenanceController],
  providers: [
    { provide: SURVEY_REPOSITORY, useClass: PrismaSurveyRepository },
    { provide: INVITATION_STORE, useClass: PrismaInvitationStore },
    { provide: RESPONSE_STORE, useClass: PrismaResponseStore },
    { provide: FOLLOW_UP_REPOSITORY, useClass: PrismaFollowUpRepository },
    { provide: FEEDBACK_QUERIES, useClass: PrismaFeedbackQueries },
    { provide: SURVEY_TOKENS, useClass: CryptoSurveyTokens },
    {
      provide: FEEDBACK_SETTINGS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): FeedbackSettings => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
      }),
    },
    SendSurveyInvitationsHandler,
    GetSurveyByTokenHandler,
    AnswerSurveyHandler,
    ListSurveysHandler,
    CreateSurveyHandler,
    UpdateSurveyHandler,
    GetSurveyMetricsHandler,
    ListResponsesHandler,
    GetResponseHandler,
    SetResponseThemesHandler,
    ListFollowUpsHandler,
    ManageFollowUpHandler,
  ],
})
export class FeedbackModule {}
