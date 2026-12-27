import { Badge } from '@commerce/ui/components/badge';
import { type DeadlineState, deadlineLabel } from './labels';

export function DeadlineBadge({
  state,
  daysLeft,
}: {
  readonly state: DeadlineState;
  readonly daysLeft?: number | null;
}) {
  const { label, tone } = deadlineLabel(state, daysLeft);
  return <Badge variant={tone}>{label}</Badge>;
}
