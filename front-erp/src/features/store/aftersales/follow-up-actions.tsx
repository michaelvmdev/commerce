import { ActionButton } from '@/components/action/action-button';
import { type FollowUp, RESOLVE_FOLLOW_UP_FIELDS } from './aftersales';

/** Tomar, soltar y cerrar el seguimiento de un detractor (48 h para contactarlo). */
export function FollowUpActions({
  followUp,
  userId,
}: {
  readonly followUp: FollowUp;
  readonly userId: string;
}) {
  if (followUp.status !== 'open') return null;
  const path = `/backoffice/feedback/follow-ups/${followUp.id}`;
  const mine = followUp.assignedToStaffId === userId;
  return (
    <div className="flex flex-wrap gap-1">
      <ActionButton
        label={mine ? 'Soltar' : 'Tomar'}
        variant="outline"
        size="sm"
        request={{
          api: 'store',
          path: `${path}/assign`,
          body: { version: followUp.version, assignToMe: !mine },
        }}
        success={mine ? 'Caso liberado' : 'Caso tomado'}
      />
      <ActionButton
        label="Resolver"
        size="sm"
        title="Resolver el seguimiento"
        request={{ api: 'store', path: `${path}/resolve`, body: { version: followUp.version } }}
        fields={RESOLVE_FOLLOW_UP_FIELDS}
        success="Seguimiento resuelto"
      />
    </div>
  );
}
