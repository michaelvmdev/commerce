import { ActionButton } from '@/components/action/action-button';
import type { FieldOption } from '@/components/action/fields';
import { type Warehouse, documentFields } from './inventory';

/** Saldo inicial, ajuste y cambio de estado, según los permisos de quien mira. */
export function DocumentActions({
  warehouses,
  variants,
  canMove,
  canAdjust,
}: {
  readonly warehouses: readonly Warehouse[];
  readonly variants: readonly FieldOption[];
  readonly canMove: boolean;
  readonly canAdjust: boolean;
}) {
  const request = { api: 'erp', path: '/inventory/documents' } as const;
  const redirect = '/inventario/documentos/{id}';
  return (
    <>
      {canMove && (
        <ActionButton
          label="Cambio de estado"
          variant="outline"
          title="Cambio de estado del stock"
          description="Mueve unidades entre disponible, cuarentena, dañado y vencido; no pide aprobación."
          request={{ ...request, body: { type: 'status_change' } }}
          fields={documentFields('status_change', warehouses, variants)}
          redirect={redirect}
          success="Cambio de estado registrado"
        />
      )}
      {canAdjust && (
        <>
          <ActionButton
            label="Ajuste"
            variant="outline"
            title="Ajuste de inventario"
            description="Pide aprobación según la política por monto; se contabiliza al aprobarse."
            request={request}
            fields={documentFields('adjustment', warehouses, variants)}
            redirect={redirect}
            confirm={{
              title: '¿Registrar el ajuste?',
              description: 'Cambia el stock y el costo; un error se corrige con otro ajuste.',
            }}
            success="Ajuste registrado"
          />
          <ActionButton
            label="Saldo inicial"
            title="Saldo inicial"
            description="Solo para SKUs sin movimientos en el almacén. Para muchos, usa la carga masiva por CSV."
            request={{ ...request, body: { type: 'initial_balance' } }}
            fields={documentFields('initial_balance', warehouses, variants)}
            redirect={redirect}
            confirm={{ title: '¿Registrar el saldo inicial?', description: 'Entra al kardex y no se edita.' }}
            success="Saldo inicial registrado"
          />
        </>
      )}
    </>
  );
}
