import { apiFetch } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';
import type { RfmOverview } from './customers';

/** Nombres de los segmentos RFM («champions» → «Campeones») para describir las reglas. */
export async function rfmNames(): Promise<Map<string, string>> {
  const overview = await loadOr(() => apiFetch<RfmOverview>('store', '/backoffice/segments/rfm'), null);
  return new Map((overview?.segments ?? []).map((segment) => [segment.segment, segment.name]));
}
