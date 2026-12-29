import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  BASIS,
  CONCEPT,
  DECLARATION_STATUS,
  FILE_STATUS,
  type ImportFile,
  TRANSPORT,
  costFields,
  declarationFields,
  fileFields,
  liquidationBlocker,
  paymentFields,
} from '@/features/customs/customs';
import { customsOptions } from '@/features/customs/options';
import { ORDER_STATUS } from '@/features/purchasing/purchasing';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Expediente de importación' };

export default async function ImportFilePage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:customs.read');
  const canManage = hasPermission(user.permissions, 'erp:customs.manage');
  const canPay = hasPermission(user.permissions, 'erp:customs.pay');
  const { id } = await params;
  const file = await loadOrNotFound(() => apiFetch<ImportFile>('erp', `/customs/files/${id}`));
  if (file === null) notFound();
  const options = canManage || canPay ? await customsOptions(user.permissions) : null;
  const path = `/customs/files/${file.id}`;
  const open = file.status === 'open';
  const blocker = liquidationBlocker(file);
  const paidDeclaration = file.declarations.some((declaration) => declaration.status === 'paid');

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Expediente ${file.number}`}
        description={`${file.supplier.legalName} · almacén ${file.warehouse.code}`}
        back={{ href: '/importaciones', label: 'Importaciones' }}
        badge={<StatusBadge map={FILE_STATUS} value={file.status} />}
        actions={
          canManage &&
          options &&
          file.status !== 'cancelled' && (
            <div className="flex flex-wrap gap-2">
              {file.declarations.length === 0 && open && (
                <ActionButton
                  label="Registrar DAM"
                  title="Declaración aduanera (DAM)"
                  description="Los derechos (ad valorem, ISC, tasa y otros) quedan como gasto del expediente; IGV e IPM son crédito fiscal y la percepción va aparte."
                  request={{ api: 'erp', path: `${path}/declarations` }}
                  fields={declarationFields(options.agents)}
                  success="DAM registrada"
                />
              )}
              <ActionButton
                label="Agregar gasto"
                variant="outline"
                title="Gasto de la importación"
                description={
                  open ? undefined : 'El expediente ya se liquidó: el gasto irá a una nueva liquidación.'
                }
                request={{ api: 'erp', path: `${path}/costs` }}
                fields={costFields(options.invoices)}
                success="Gasto agregado"
              />
              {blocker === null && (
                <ActionButton
                  label="Liquidar"
                  title={`Liquidar ${file.number}`}
                  description="Reparte los gastos sin liquidar entre lo recibido y revaloriza el stock; lo ya vendido va al costo de ventas."
                  request={{ api: 'erp', path: `${path}/liquidations`, body: { version: file.version } }}
                  confirm={{
                    title: `¿Liquidar ${file.number}?`,
                    description: 'La liquidación y su documento de inventario no se pueden deshacer.',
                  }}
                  redirect="/importaciones/liquidaciones/{id}"
                  success="Expediente liquidado"
                />
              )}
              <ActionButton
                label="Editar"
                variant="outline"
                title={`Editar ${file.number}`}
                request={{ api: 'erp', method: 'PUT', path, body: { version: file.version } }}
                fields={fileFields({ suppliers: options.suppliers, orders: options.orders, file })}
                success="Expediente guardado"
              />
              {open && !paidDeclaration && (
                <ActionButton
                  label="Anular"
                  variant="outline"
                  destructive
                  title={`Anular ${file.number}`}
                  description="Libera sus órdenes de compra."
                  request={{ api: 'erp', path: `${path}/cancel`, body: { version: file.version } }}
                  fields={[
                    {
                      name: 'reason',
                      label: 'Motivo',
                      kind: 'textarea',
                      required: true,
                      minLength: 3,
                      maxLength: 500,
                    },
                  ]}
                  success="Expediente anulado"
                />
              )}
            </div>
          )
        }
      />
      <Section title="Expediente">
        <DetailList
          columns={3}
          items={[
            ['Incoterm', file.incoterm ?? '—'],
            ['Transporte', labelOf(TRANSPORT, file.transportMode)],
            ['Documento de transporte', file.transportDocument ?? '—'],
            ['País de origen', file.originCountry ?? '—'],
            ['Llegada estimada', formatDate(file.expectedArrival)],
            ['Gastos por liquidar', formatMoney(file.pendingCostsCents)],
            ['Liquidado', formatMoney(file.liquidatedCents)],
            open && ['Para liquidar', blocker ?? 'Listo'],
            file.notes !== null && ['Notas', file.notes],
            file.cancelReason !== null && ['Motivo de anulación', file.cancelReason],
          ]}
        />
      </Section>
      <Section title="Órdenes de compra">
        <RecordTable
          rows={file.orders}
          rowKey={(order) => order.id}
          empty="Sin órdenes."
          columns={[
            {
              header: 'OC',
              cell: (order) => (
                <Link
                  href={`/compras/${order.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {order.number}
                </Link>
              ),
            },
            { header: 'Incoterm', cell: (order) => order.incoterm ?? '—' },
            {
              header: 'Total',
              align: 'right',
              cell: (order) => formatMoney(order.totalCents, order.currency),
            },
            {
              header: 'Estado',
              cell: (order) => <StatusBadge map={ORDER_STATUS} value={order.status} />,
            },
          ]}
        />
      </Section>
      <Section title="DAM">
        <RecordTable
          rows={file.declarations}
          rowKey={(declaration) => declaration.id}
          empty="Todavía no se registra la DAM."
          columns={[
            {
              header: 'Número',
              cell: (declaration) => (
                <div className="grid">
                  <span className="font-mono text-xs">{declaration.number}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatDate(declaration.declaredOn)}
                    {declaration.customsAgent && ` · ${declaration.customsAgent}`}
                  </span>
                </div>
              ),
            },
            {
              header: 'CIF',
              align: 'right',
              cell: (declaration) => (
                <div className="grid">
                  <span>{formatMoney(declaration.cifUsdCents, 'USD')}</span>
                  <span className="text-xs text-muted-foreground">TC {declaration.exchangeRate}</span>
                </div>
              ),
            },
            {
              header: 'Derechos',
              align: 'right',
              cell: (declaration) => formatMoney(declaration.dutiesCents),
            },
            {
              header: 'IGV + IPM',
              align: 'right',
              cell: (declaration) => formatMoney(declaration.igvCents + declaration.ipmCents),
            },
            {
              header: 'Percepción',
              align: 'right',
              cell: (declaration) => formatMoney(declaration.perceptionCents),
            },
            { header: 'Total', align: 'right', cell: (declaration) => formatMoney(declaration.totalCents) },
            {
              header: 'Estado',
              cell: (declaration) => (
                <div className="grid gap-1">
                  <StatusBadge map={DECLARATION_STATUS} value={declaration.status} />
                  {declaration.paidOn && (
                    <span className="text-xs text-muted-foreground">
                      {formatDate(declaration.paidOn)} · op. {declaration.operationNumber} ·{' '}
                      {declaration.reconciled ? 'conciliada' : 'sin conciliar'}
                    </span>
                  )}
                </div>
              ),
            },
            {
              header: '',
              cell: (declaration) =>
                declaration.status !== 'paid' && (
                  <div className="flex gap-1">
                    {canPay && options && (
                      <ActionButton
                        label="Registrar pago"
                        size="sm"
                        title={`Pago de la DAM ${declaration.number}`}
                        description={`Total ${formatMoney(declaration.totalCents)}. Se contabiliza al conciliarse con el extracto.`}
                        request={{
                          api: 'erp',
                          path: `/customs/declarations/${declaration.id}/payment`,
                          body: { version: declaration.version },
                        }}
                        fields={paymentFields(options.accounts)}
                        success="Pago registrado"
                      />
                    )}
                    {canManage && (
                      <ActionButton
                        label="Borrar"
                        size="sm"
                        variant="outline"
                        destructive
                        request={{
                          api: 'erp',
                          method: 'DELETE',
                          path: `/customs/declarations/${declaration.id}`,
                        }}
                        confirm={{
                          title: `¿Borrar la DAM ${declaration.number}?`,
                          description: 'También se quita su gasto de derechos.',
                        }}
                        success="DAM borrada"
                      />
                    )}
                  </div>
                ),
            },
          ]}
        />
      </Section>
      <Section title="Gastos">
        <RecordTable
          rows={file.costs}
          rowKey={(cost) => cost.id}
          empty="Sin gastos todavía."
          columns={[
            {
              header: 'Concepto',
              cell: (cost) => (
                <div className="grid">
                  <span>{labelOf(CONCEPT, cost.concept)}</span>
                  <span className="text-xs text-muted-foreground">{cost.description}</span>
                </div>
              ),
            },
            {
              header: 'Origen',
              cell: (cost) =>
                cost.source.type === 'supplier_invoice' ? (
                  <Link
                    href={`/cuentas-por-pagar/${cost.source.id}`}
                    className="font-mono text-xs underline-offset-4 hover:underline"
                  >
                    {cost.source.number}
                  </Link>
                ) : (
                  <span className="font-mono text-xs">DAM {cost.source.number}</span>
                ),
            },
            { header: 'Base', cell: (cost) => labelOf(BASIS, cost.basis) },
            {
              header: 'Monto',
              align: 'right',
              cell: (cost) => (
                <div className="grid">
                  <span>{formatMoney(cost.amountPenCents)}</span>
                  {cost.currency !== 'PEN' && (
                    <span className="text-xs text-muted-foreground">
                      {formatMoney(cost.amountCents, cost.currency)} · TC {cost.exchangeRate}
                    </span>
                  )}
                </div>
              ),
            },
            {
              header: 'Liquidación',
              cell: (cost) =>
                cost.liquidation ? (
                  <Link
                    href={`/importaciones/liquidaciones/${cost.liquidation.id}`}
                    className="font-mono text-xs underline-offset-4 hover:underline"
                  >
                    {cost.liquidation.number}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">Por liquidar</span>
                ),
            },
            {
              header: '',
              cell: (cost) =>
                canManage &&
                cost.liquidation === null &&
                cost.source.type === 'supplier_invoice' && (
                  <ActionButton
                    label="Quitar"
                    size="sm"
                    variant="outline"
                    destructive
                    request={{ api: 'erp', method: 'DELETE', path: `${path}/costs/${cost.id}` }}
                    confirm={{ title: '¿Quitar este gasto?', description: cost.description }}
                    success="Gasto quitado"
                  />
                ),
            },
          ]}
        />
      </Section>
      <Section title="Liquidaciones">
        <RecordTable
          rows={file.liquidations}
          rowKey={(liquidation) => liquidation.id}
          empty="Todavía no se liquida."
          columns={[
            {
              header: 'Número',
              cell: (liquidation) => (
                <Link
                  href={`/importaciones/liquidaciones/${liquidation.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {liquidation.number}
                </Link>
              ),
            },
            { header: 'Fecha', cell: (liquidation) => formatDateTime(liquidation.createdAt) },
            { header: 'Total', align: 'right', cell: (liquidation) => formatMoney(liquidation.totalCents) },
            {
              header: 'A inventario',
              align: 'right',
              cell: (liquidation) => formatMoney(liquidation.inventoryCents),
            },
            {
              header: 'A costo de ventas',
              align: 'right',
              cell: (liquidation) => formatMoney(liquidation.costOfSalesCents),
            },
          ]}
        />
      </Section>
    </div>
  );
}
