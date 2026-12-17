import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ImportEntity, type ImportJobRepository } from './ports';

/** Una ejecución que lleva más que esto ya murió (una función de Vercel dura como máximo ~13 min). */
export const STALE_EXECUTION_MS = 15 * 60_000;

/**
 * Reglas comunes antes de ejecutar un trabajo simulado: que exista y sea de esta entidad, que no
 * se haya ejecutado, que la simulación no tuviera errores y que nadie más lo esté ejecutando
 * (lo toma de forma atómica; una ejecución que murió se puede retomar). Devuelve la hora de inicio.
 */
export async function startExecution(
  jobs: ImportJobRepository,
  jobId: string,
  entity: ImportEntity,
  clock: Clock,
): Promise<Result<Date, DomainError>> {
  const job = await jobs.find(jobId);
  if (job === null || job.entity !== entity) {
    return err(DomainError.notFound('imports.job_not_found', 'La importación no existe', { jobId }));
  }
  if (job.status === 'completed') {
    return err(DomainError.conflict('imports.already_executed', 'La importación ya se ejecutó', { jobId }));
  }
  if (job.status === 'validated' && job.errorRows > 0) {
    return err(
      DomainError.businessRule(
        'imports.has_errors',
        'La simulación tiene filas con errores: corrige el archivo y vuelve a subirlo',
        { errorRows: job.errorRows },
      ),
    );
  }
  const now = clock.now();
  if (!(await jobs.claim(jobId, now, new Date(now.getTime() - STALE_EXECUTION_MS)))) {
    return err(
      DomainError.conflict('imports.in_progress', 'La importación ya se está ejecutando', { jobId }),
    );
  }
  return ok(now);
}
