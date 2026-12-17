import {
  type ImportJobRepository,
  type ImportJobState,
  type ImportJobView,
  type ImportReadModel,
  type ImportRowRecord,
  type ImportRowResult,
  type NewImportJob,
} from '../../src/modules/imports/application/ports';
import { type SheetRow } from '../../src/modules/imports/domain/sheet';

interface StoredJob extends ImportJobState {
  createdByUserId: string;
  fileId: string;
  mode: 'dry_run' | 'execute';
  rows: ImportRowRecord[];
  finishedAt: Date | null;
  createdAt: Date;
}

/** Trabajos de importación en memoria (repositorio y modelo de lectura) para las pruebas. */
export class InMemoryImports implements ImportJobRepository, ImportReadModel {
  readonly jobs = new Map<string, StoredJob>();

  async create(job: NewImportJob): Promise<void> {
    this.jobs.set(job.id, {
      id: job.id,
      entity: job.entity,
      fileId: job.fileId,
      createdByUserId: job.createdByUserId,
      mode: 'dry_run',
      status: 'validated',
      rows: [...job.rows],
      errorRows: job.rows.filter((r) => r.status === 'error').length,
      startedAt: null,
      finishedAt: job.validatedAt,
      createdAt: job.validatedAt,
    });
  }
  async find(id: string): Promise<ImportJobState | null> {
    return this.jobs.get(id) ?? null;
  }
  async claim(id: string, now: Date, staleBefore: Date): Promise<boolean> {
    const job = this.jobs.get(id)!;
    const stale = job.status === 'running' && job.startedAt! < staleBefore;
    if (job.status !== 'validated' && !stale) return false;
    this.jobs.set(id, { ...job, status: 'running', mode: 'execute', startedAt: now });
    return true;
  }
  async pendingRows(id: string): Promise<SheetRow[]> {
    return this.jobs
      .get(id)!
      .rows.filter((r) => r.status === 'ok' && r.createdEntityId === null)
      .map((r) => ({ rowNumber: r.rowNumber, record: r.data }));
  }
  async saveRowResults(id: string, results: readonly ImportRowResult[]): Promise<void> {
    const job = this.jobs.get(id)!;
    job.rows = job.rows.map((row) => {
      const result = results.find((r) => r.rowNumber === row.rowNumber);
      return result ? { ...row, ...result } : row;
    });
  }
  async complete(id: string, now: Date): Promise<void> {
    const job = this.jobs.get(id)!;
    this.jobs.set(id, {
      ...job,
      status: 'completed',
      finishedAt: now,
      errorRows: job.rows.filter((r) => r.status === 'error').length,
    });
  }
  async list() {
    const items = await Promise.all([...this.jobs.keys()].map((id) => this.job(id)));
    return { items: items as ImportJobView[], page: 1, pageSize: 20, total: items.length };
  }
  async job(id: string): Promise<ImportJobView | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    return {
      id: job.id,
      entity: job.entity,
      mode: job.mode,
      status: job.status,
      file: { id: job.fileId, name: `${job.entity}.csv` },
      totalRows: job.rows.length,
      okRows: job.rows.filter((r) => r.status === 'ok').length,
      errorRows: job.rows.filter((r) => r.status === 'error').length,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      createdByUserId: job.createdByUserId,
      createdAt: job.createdAt,
    };
  }
  async rows(jobId: string, criteria: { status?: string }) {
    const items = this.jobs.get(jobId)!.rows.filter((r) => !criteria.status || r.status === criteria.status);
    return { items, page: 1, pageSize: 20, total: items.length };
  }
}
