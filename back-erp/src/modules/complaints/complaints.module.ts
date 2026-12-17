import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  AssignComplaintCaseHandler,
  ComplaintEvents,
  GetComplaintCaseHandler,
  ListComplaintCasesHandler,
  RecordComplaintActionHandler,
} from './application/complaint-commands';
import { COMPLAINT_ASSIGNEES, COMPLAINT_CASE_QUERIES, COMPLAINT_CASE_REPOSITORY } from './application/ports';
import { ComplaintsController } from './infrastructure/http/complaints.controller';
import {
  PrismaComplaintAssignees,
  PrismaComplaintCaseQueries,
  PrismaComplaintCaseRepository,
} from './infrastructure/persistence/prisma-complaints';

/**
 * Gestión interna del Libro de Reclamaciones (doc 06 §6.3): `ComplaintFiled` abre la hoja,
 * `ComplaintUpdated` trae su estado de la tienda y el personal asigna responsable y registra
 * acciones. La hoja y la respuesta son de la tienda.
 */
@Module({
  imports: [CqrsModule],
  controllers: [ComplaintsController],
  providers: [
    { provide: COMPLAINT_CASE_REPOSITORY, useClass: PrismaComplaintCaseRepository },
    { provide: COMPLAINT_ASSIGNEES, useClass: PrismaComplaintAssignees },
    { provide: COMPLAINT_CASE_QUERIES, useClass: PrismaComplaintCaseQueries },
    ComplaintEvents,
    AssignComplaintCaseHandler,
    RecordComplaintActionHandler,
    ListComplaintCasesHandler,
    GetComplaintCaseHandler,
  ],
  // `integration` entrega `ComplaintFiled`/`ComplaintUpdated` a `ComplaintEvents`.
  exports: [ComplaintEvents],
})
export class ComplaintsModule {}
