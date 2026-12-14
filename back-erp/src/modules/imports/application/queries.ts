import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  IMPORT_READ_MODEL,
  type ImportJobView,
  type ImportReadModel,
  type ImportRowStatus,
  type ImportRowView,
  type Page,
} from './ports';

const notFound = (jobId: string) =>
  err(DomainError.notFound('imports.job_not_found', 'La importación no existe', { jobId }));

export class ListImportJobsQuery {
  constructor(readonly criteria: { entity?: string; page: number; pageSize: number }) {}
}

@QueryHandler(ListImportJobsQuery)
export class ListImportJobsHandler implements IQueryHandler<ListImportJobsQuery, Page<ImportJobView>> {
  constructor(@Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel) {}

  execute({ criteria }: ListImportJobsQuery): Promise<Page<ImportJobView>> {
    return this.reads.list(criteria);
  }
}

export class GetImportJobQuery {
  constructor(readonly jobId: string) {}
}

@QueryHandler(GetImportJobQuery)
export class GetImportJobHandler implements IQueryHandler<
  GetImportJobQuery,
  Result<ImportJobView, DomainError>
> {
  constructor(@Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel) {}

  async execute({ jobId }: GetImportJobQuery): Promise<Result<ImportJobView, DomainError>> {
    const job = await this.reads.job(jobId);
    return job ? ok(job) : notFound(jobId);
  }
}

export class ListImportRowsQuery {
  constructor(
    readonly jobId: string,
    readonly criteria: { status?: ImportRowStatus; page: number; pageSize: number },
  ) {}
}

@QueryHandler(ListImportRowsQuery)
export class ListImportRowsHandler implements IQueryHandler<
  ListImportRowsQuery,
  Result<Page<ImportRowView>, DomainError>
> {
  constructor(@Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel) {}

  async execute({ jobId, criteria }: ListImportRowsQuery): Promise<Result<Page<ImportRowView>, DomainError>> {
    if ((await this.reads.job(jobId)) === null) return notFound(jobId);
    return ok(await this.reads.rows(jobId, criteria));
  }
}
