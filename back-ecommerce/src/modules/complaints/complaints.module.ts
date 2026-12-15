import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  CloseComplaintHandler,
  ComplaintNotificationSentLaterHandler,
  FileComplaintHandler,
  GetComplaintHandler,
  ListComplaintsHandler,
  LookupComplaintHandler,
  ResendComplaintEmailHandler,
  RespondToComplaintHandler,
  StartComplaintReviewHandler,
} from './application/complaint-commands';
import { COMPLAINT_QUERIES, COMPLAINT_REPOSITORY } from './application/ports';
import {
  ComplaintsBackofficeController,
  StoreComplaintsController,
} from './infrastructure/http/complaints.controllers';
import {
  PrismaComplaintQueries,
  PrismaComplaintRepository,
} from './infrastructure/persistence/prisma-complaints';

/**
 * Libro de Reclamaciones virtual (doc 06 §6, doc 10 §3.3): registro público con correlativo sin
 * huecos, constancia por correo, plazo de 15 días hábiles y respuesta desde el backoffice.
 * Publica `ComplaintFiled` en el outbox para la gestión interna del ERP.
 */
@Module({
  imports: [CqrsModule],
  controllers: [StoreComplaintsController, ComplaintsBackofficeController],
  providers: [
    { provide: COMPLAINT_REPOSITORY, useClass: PrismaComplaintRepository },
    { provide: COMPLAINT_QUERIES, useClass: PrismaComplaintQueries },
    FileComplaintHandler,
    LookupComplaintHandler,
    ListComplaintsHandler,
    GetComplaintHandler,
    StartComplaintReviewHandler,
    RespondToComplaintHandler,
    CloseComplaintHandler,
    ResendComplaintEmailHandler,
    ComplaintNotificationSentLaterHandler,
  ],
})
export class ComplaintsModule {}
