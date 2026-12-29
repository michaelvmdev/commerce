import { ActionButton } from '@/components/action/action-button';
import type { FieldOption } from '@/components/action/fields';
import { foreignInvoiceFields, xmlInvoiceFields } from './payables';

/** Registrar una factura nacional (XML) o del exterior (a mano). */
export function RegisterInvoiceActions({
  orders,
  foreignSuppliers,
}: {
  readonly orders: readonly FieldOption[];
  readonly foreignSuppliers: readonly FieldOption[];
}) {
  return (
    <>
      <ActionButton
        label="Factura del exterior"
        variant="outline"
        title="Factura de un proveedor del exterior"
        description="Sin XML ni IGV: se registra a mano, con su cuenta por pagar."
        request={{ api: 'erp', path: '/payables/invoices/foreign' }}
        fields={foreignInvoiceFields(foreignSuppliers, orders)}
        redirect="/cuentas-por-pagar/{id}"
        success="Factura registrada"
      />
      <ActionButton
        label="Registrar factura"
        title="Factura electrónica del proveedor"
        description="Sube el XML UBL 2.1 validado: se cruza con la OC y su recepción (match de 3 vías)."
        request={{ api: 'erp', path: '/payables/invoices' }}
        fields={xmlInvoiceFields(orders)}
        redirect="/cuentas-por-pagar/{id}"
        success="Factura registrada"
      />
    </>
  );
}
