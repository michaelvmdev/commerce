import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { SEGMENT_QUERIES, SEGMENT_REPOSITORY, SEGMENTATION_STORE } from './application/ports';
import {
  AddSegmentMembersHandler,
  CreateSegmentHandler,
  GetCustomerSegmentationHandler,
  GetRfmOverviewHandler,
  GetSegmentHandler,
  ListSegmentMembersHandler,
  ListSegmentsHandler,
  PreviewSegmentRulesHandler,
  RecomputeSegmentHandler,
  RemoveSegmentMemberHandler,
  RunSegmentationHandler,
  UpdateSegmentHandler,
} from './application/segment-commands';
import {
  BackofficeSegmentsController,
  SegmentsMaintenanceController,
} from './infrastructure/http/segments.controllers';
import {
  PrismaSegmentationStore,
  PrismaSegmentQueries,
  PrismaSegmentRepository,
} from './infrastructure/persistence/prisma-segments';

/**
 * Segmentos de clientes (doc 08 §3): métricas por cliente y RFM recalculados cada noche, segmentos
 * estáticos (listas manuales) y dinámicos (reglas sobre las métricas, solo con consentimiento de
 * perfilamiento). Alimentan la elegibilidad de las promociones y, más adelante, las campañas.
 */
@Module({
  imports: [CqrsModule],
  controllers: [BackofficeSegmentsController, SegmentsMaintenanceController],
  providers: [
    { provide: SEGMENT_REPOSITORY, useClass: PrismaSegmentRepository },
    { provide: SEGMENTATION_STORE, useClass: PrismaSegmentationStore },
    { provide: SEGMENT_QUERIES, useClass: PrismaSegmentQueries },
    CreateSegmentHandler,
    UpdateSegmentHandler,
    RecomputeSegmentHandler,
    AddSegmentMembersHandler,
    RemoveSegmentMemberHandler,
    RunSegmentationHandler,
    PreviewSegmentRulesHandler,
    ListSegmentsHandler,
    GetSegmentHandler,
    ListSegmentMembersHandler,
    GetCustomerSegmentationHandler,
    GetRfmOverviewHandler,
  ],
})
export class SegmentsModule {}
