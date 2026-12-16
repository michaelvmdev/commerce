import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import {
  ApprovalWorkflow,
  CancelApprovalHandler,
  CreateApprovalPolicyHandler,
  DecideApprovalHandler,
  RequestApprovalHandler,
  UpdateApprovalPolicyHandler,
} from './application/approval-commands';
import { EcommerceApprovalEvents } from './application/ecommerce-approval-events';
import {
  APPROVAL_READ_MODEL,
  GetApprovalRequestHandler,
  ListApprovalPoliciesHandler,
  ListApprovalRequestsHandler,
} from './application/queries';
import {
  APPROVAL_POLICY_REPOSITORY,
  APPROVAL_REQUEST_REPOSITORY,
  APPROVER_DIRECTORY,
} from './domain/repositories';
import {
  ApprovalPoliciesController,
  ApprovalRequestsController,
} from './infrastructure/http/approvals.controller';
import {
  PrismaApprovalPolicyRepository,
  PrismaApprovalReadModel,
  PrismaApprovalRequestRepository,
  PrismaApproverDirectory,
} from './infrastructure/persistence/prisma-approvals';

/**
 * Motor común de aprobaciones (doc 17 §3.7): políticas por tipo de documento, solicitudes con
 * niveles y decisiones. Los módulos del ERP piden con `RequestApprovalCommand` y escuchan
 * `ApprovalRequestClosed`; el e-commerce, por eventos (`ApprovalRequested` → `ApprovalDecided`).
 */
@Module({
  imports: [CqrsModule],
  controllers: [ApprovalPoliciesController, ApprovalRequestsController],
  providers: [
    ApprovalWorkflow,
    RequestApprovalHandler,
    DecideApprovalHandler,
    CancelApprovalHandler,
    CreateApprovalPolicyHandler,
    UpdateApprovalPolicyHandler,
    ListApprovalRequestsHandler,
    ListApprovalPoliciesHandler,
    GetApprovalRequestHandler,
    EcommerceApprovalEvents,
    { provide: APPROVAL_POLICY_REPOSITORY, useClass: PrismaApprovalPolicyRepository },
    { provide: APPROVAL_REQUEST_REPOSITORY, useClass: PrismaApprovalRequestRepository },
    { provide: APPROVER_DIRECTORY, useClass: PrismaApproverDirectory },
    { provide: APPROVAL_READ_MODEL, useClass: PrismaApprovalReadModel },
  ],
  exports: [EcommerceApprovalEvents],
})
export class ApprovalsModule {}
