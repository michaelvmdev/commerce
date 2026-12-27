import { Badge } from '@commerce/ui/components/badge';
import { type LabelMap, labelOf, toneOf } from '@/lib/labels';

export function StatusBadge({
  map,
  value,
}: {
  readonly map: LabelMap;
  readonly value: string | null | undefined;
}) {
  if (value === null || value === undefined || value === '')
    return <span className="text-muted-foreground">—</span>;
  return <Badge variant={toneOf(map, value)}>{labelOf(map, value)}</Badge>;
}
