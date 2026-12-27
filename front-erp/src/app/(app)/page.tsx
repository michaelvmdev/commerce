import type { Metadata } from 'next';
import { unstable_rethrow } from 'next/navigation';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { AlertList } from '@/features/alerts/alert-list';
import { type StaffAlert, mergeAlerts, toStaffAlert } from '@/features/alerts/alerts';
import type { StaffAlertsDto } from '@/generated/erp/model';
import { apiFetch, currentUser } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Inicio' };

async function alertsOf(api: 'erp' | 'store', path: string): Promise<StaffAlert[] | null> {
  try {
    const response = await apiFetch<StaffAlertsDto>(api, path);
    return response.alerts.map(toStaffAlert);
  } catch (error) {
    // Un redirect al login (sesión vencida) sigue su curso.
    unstable_rethrow(error);
    return null;
  }
}

/** Bandeja de avisos: la del ERP y la de la tienda, cada una filtrada por los permisos del token. */
export default async function HomePage() {
  const [user, erp, store] = await Promise.all([
    currentUser(),
    alertsOf('erp', '/staff-alerts'),
    alertsOf('store', '/backoffice/staff-alerts'),
  ]);
  const alerts = mergeAlerts(erp ?? [], store ?? []);
  const firstName = user.fullName.split(' ')[0] ?? user.fullName;

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Hola, {firstName}</h1>
        <p className="text-muted-foreground">Lo que necesita tu atención hoy.</p>
      </div>
      {(erp === null || store === null) && (
        <Alert variant="warning">
          <AlertDescription>
            {erp === null && store === null
              ? 'No se pudieron cargar los avisos.'
              : `No se pudieron cargar los avisos ${erp === null ? 'del ERP' : 'de la tienda'}.`}
          </AlertDescription>
        </Alert>
      )}
      <AlertList alerts={alerts} />
    </div>
  );
}
