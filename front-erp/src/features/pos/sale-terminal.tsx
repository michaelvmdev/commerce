'use client';

import { Plus, Search, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Label } from '@commerce/ui/components/label';
import { actionError, sendAction } from '@/components/action/action-form';
import { serverFieldErrors } from '@/components/action/fields';
import { bffFetch } from '@/lib/api/bff-fetch';
import { ApiError } from '@/lib/api/problem';
import { formatMoney } from '@/lib/format';
import {
  type CartLine,
  type CatalogEntry,
  PROVIDERS,
  type PaymentDraft,
  cartTotal,
  basisPointsOf,
  centsOf,
  lineAmounts,
  paymentBalance,
  saleBody,
  solesOf,
} from './pos';

const SELECT = 'h-9 w-full rounded-md border bg-background px-2 text-sm';

const emptyPayment = (amount = ''): PaymentDraft => ({
  medium: 'cash',
  provider: '',
  amount,
  tendered: '',
  operationNumber: '',
  cardBrand: '',
  cardLast4: '',
});

const emptyBuyer = { documentType: 'dni', documentNumber: '', name: '', fiscalAddress: '', email: '' };

/**
 * Caja: busca en el catálogo del almacén de la caja, arma la venta con el total en vivo (mismo
 * redondeo que el ERP) y la cobra. El `saleId` es estable mientras no se complete: reintentar tras
 * un corte no duplica la venta (el ERP es idempotente por ese id).
 */
export function SaleTerminal({
  registerId,
  sessionId,
  maxDiscountPercent,
}: {
  readonly registerId: string;
  readonly sessionId: string;
  readonly maxDiscountPercent: number | null;
}) {
  const router = useRouter();
  const saleId = useRef<string>(crypto.randomUUID());
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [invoiceKind, setInvoiceKind] = useState<'boleta' | 'factura'>('boleta');
  const [buyer, setBuyer] = useState(emptyBuyer);
  const [payments, setPayments] = useState<PaymentDraft[]>([emptyPayment()]);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const total = cartTotal(lines);
  const balance = paymentBalance(total, payments);

  const search = async () => {
    setSearching(true);
    try {
      const found = await bffFetch<CatalogEntry[]>(
        `/api/erp/pos/registers/${registerId}/catalog?limit=20&q=${encodeURIComponent(query.trim())}`,
      );
      setResults(found);
      // Un código de barras o SKU exacto se agrega solo.
      const exact = found.find(
        (entry) => entry.barcode === query.trim() || entry.sku.toUpperCase() === query.trim().toUpperCase(),
      );
      if (exact !== undefined && query.trim() !== '') {
        add(exact);
        setQuery('');
      }
    } catch (failure) {
      toast.error(actionError(failure));
    } finally {
      setSearching(false);
    }
  };

  const add = (entry: CatalogEntry) => {
    if (entry.unitPriceCents === null) {
      toast.error(`${entry.sku} no tiene precio vigente`);
      return;
    }
    const price = entry.unitPriceCents;
    setLines((current) => {
      const existing = current.find((line) => line.variantId === entry.variantId);
      if (existing !== undefined) {
        return current.map((line) =>
          line.variantId === entry.variantId ? { ...line, quantity: line.quantity + 1 } : line,
        );
      }
      return [
        ...current,
        {
          variantId: entry.variantId,
          sku: entry.sku,
          name: entry.name,
          unitPriceCents: price,
          availableUnits: entry.availableUnits,
          quantity: 1,
          discountPercent: '',
        },
      ];
    });
  };

  const updateLine = (index: number, patch: Partial<CartLine>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  const updatePayment = (index: number, patch: Partial<PaymentDraft>) =>
    setPayments((current) => current.map((payment, i) => (i === index ? { ...payment, ...patch } : payment)));

  const reset = () => {
    saleId.current = crypto.randomUUID();
    setLines([]);
    setBuyer(emptyBuyer);
    setInvoiceKind('boleta');
    setPayments([emptyPayment()]);
    setResults([]);
    setError(null);
    setDetails([]);
  };

  const charge = async () => {
    setSending(true);
    setError(null);
    setDetails([]);
    try {
      const sale = (await sendAction(
        { api: 'erp', path: `/pos/sessions/${sessionId}/sales` },
        saleBody({ saleId: saleId.current, invoiceKind, buyer, lines, payments }),
        false,
        saleId.current,
      )) as { number?: string; changeCents?: number } | undefined;
      const change = sale?.changeCents ?? 0;
      toast.success(
        `Venta ${sale?.number ?? ''} registrada${change > 0 ? `: vuelto ${formatMoney(change)}` : ''}`,
      );
      reset();
      router.refresh();
    } catch (failure) {
      setError(actionError(failure));
      if (failure instanceof ApiError) {
        setDetails(
          serverFieldErrors(failure.problem).map((item) => `${item.field}: ${item.messages.join(', ')}`),
        );
      }
    } finally {
      setSending(false);
    }
  };

  const invalidDiscount = lines.some((line) => basisPointsOf(line.discountPercent) === null);
  const canCharge = lines.length > 0 && balance.missingCents === 0 && !invalidDiscount && !sending;

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
      <div className="grid content-start gap-4">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <Label htmlFor="pos-search" className="sr-only">
            Buscar producto
          </Label>
          <Input
            id="pos-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="SKU, código de barras o nombre"
            autoFocus
          />
          <Button type="submit" variant="outline" disabled={searching}>
            <Search className="size-4" />
            Buscar
          </Button>
        </form>
        {results.length > 0 && (
          <ul className="grid max-h-60 gap-1 overflow-y-auto rounded-md border p-2" aria-label="Resultados">
            {results.map((entry) => (
              <li key={entry.variantId} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  <span className="font-mono text-xs">{entry.sku}</span> {entry.name}
                  <span className="ml-2 text-xs text-muted-foreground">{entry.availableUnits} disp.</span>
                </span>
                <span className="flex items-center gap-2">
                  {formatMoney(entry.unitPriceCents)}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => add(entry)}
                    disabled={entry.unitPriceCents === null}
                  >
                    Agregar
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="p-2">Producto</th>
                <th className="p-2 text-right">Precio</th>
                <th className="w-20 p-2">Cant.</th>
                <th className="w-24 p-2">Desc. %</th>
                <th className="p-2 text-right">Total</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-muted-foreground">
                    Busca un producto para empezar la venta.
                  </td>
                </tr>
              )}
              {lines.map((line, index) => {
                const amounts = lineAmounts(line);
                return (
                  <tr key={line.variantId} className="border-t">
                    <td className="p-2">
                      <div className="font-mono text-xs">{line.sku}</div>
                      <div>{line.name}</div>
                      {line.quantity > line.availableUnits && (
                        <div className="text-xs text-destructive">
                          Solo hay {line.availableUnits} en el almacén
                        </div>
                      )}
                    </td>
                    <td className="p-2 text-right">{formatMoney(line.unitPriceCents)}</td>
                    <td className="p-2">
                      <Input
                        aria-label={`Cantidad de ${line.sku}`}
                        type="number"
                        min={1}
                        value={line.quantity}
                        onChange={(event) =>
                          updateLine(index, {
                            quantity: Math.max(1, Number.parseInt(event.target.value, 10) || 1),
                          })
                        }
                      />
                    </td>
                    <td className="p-2">
                      <Input
                        aria-label={`Descuento de ${line.sku}`}
                        inputMode="decimal"
                        value={line.discountPercent}
                        aria-invalid={basisPointsOf(line.discountPercent) === null ? true : undefined}
                        onChange={(event) => updateLine(index, { discountPercent: event.target.value })}
                      />
                    </td>
                    <td className="p-2 text-right">
                      {formatMoney(amounts.totalCents)}
                      {amounts.discountCents > 0 && (
                        <div className="text-xs text-muted-foreground">
                          −{formatMoney(amounts.discountCents)}
                        </div>
                      )}
                    </td>
                    <td className="p-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Quitar ${line.sku}`}
                        onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {maxDiscountPercent !== null && (
          <p className="text-xs text-muted-foreground">Descuento máximo en caja: {maxDiscountPercent} %.</p>
        )}
      </div>

      <aside className="grid content-start gap-4 rounded-md border p-4">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-muted-foreground">Total</span>
          <span className="text-2xl font-semibold" data-testid="pos-total">
            {formatMoney(total)}
          </span>
        </div>

        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">Comprobante</legend>
          <select
            aria-label="Tipo de comprobante"
            className={SELECT}
            value={invoiceKind}
            onChange={(event) => {
              const kind = event.target.value as 'boleta' | 'factura';
              setInvoiceKind(kind);
              if (kind === 'factura') setBuyer((current) => ({ ...current, documentType: 'ruc' }));
            }}
          >
            <option value="boleta">Boleta</option>
            <option value="factura">Factura</option>
          </select>
          <div className="grid grid-cols-[7rem_1fr] gap-2">
            <select
              aria-label="Tipo de documento"
              className={SELECT}
              value={buyer.documentType}
              onChange={(event) => setBuyer({ ...buyer, documentType: event.target.value })}
            >
              <option value="dni">DNI</option>
              <option value="ce">CE</option>
              <option value="ruc">RUC</option>
              <option value="passport">Pasaporte</option>
            </select>
            <Input
              aria-label="Número de documento"
              placeholder={invoiceKind === 'factura' ? 'RUC' : 'Opcional bajo el umbral'}
              value={buyer.documentNumber}
              onChange={(event) => setBuyer({ ...buyer, documentNumber: event.target.value })}
            />
          </div>
          {(buyer.documentNumber.trim() !== '' || invoiceKind === 'factura') && (
            <>
              <Input
                aria-label="Nombre o razón social"
                placeholder="Nombre o razón social"
                value={buyer.name}
                onChange={(event) => setBuyer({ ...buyer, name: event.target.value })}
              />
              {invoiceKind === 'factura' && (
                <Input
                  aria-label="Domicilio fiscal"
                  placeholder="Domicilio fiscal"
                  value={buyer.fiscalAddress}
                  onChange={(event) => setBuyer({ ...buyer, fiscalAddress: event.target.value })}
                />
              )}
              <Input
                aria-label="Correo"
                type="email"
                placeholder="Correo (opcional)"
                value={buyer.email}
                onChange={(event) => setBuyer({ ...buyer, email: event.target.value })}
              />
            </>
          )}
        </fieldset>

        <fieldset className="grid gap-3">
          <legend className="text-sm font-medium">Cobro</legend>
          {payments.map((payment, index) => (
            <div key={index} className="grid gap-2 rounded-md border p-2">
              <div className="flex gap-2">
                <select
                  aria-label={`Medio del cobro ${index + 1}`}
                  className={SELECT}
                  value={payment.medium}
                  onChange={(event) => {
                    const medium = event.target.value as PaymentDraft['medium'];
                    updatePayment(index, {
                      medium,
                      provider: medium === 'cash' ? '' : (PROVIDERS[medium][0]?.value ?? ''),
                    });
                  }}
                >
                  <option value="cash">Efectivo</option>
                  <option value="card">Tarjeta</option>
                  <option value="wallet">Yape / Plin</option>
                </select>
                {payment.medium !== 'cash' && (
                  <select
                    aria-label={`Adquirente del cobro ${index + 1}`}
                    className={SELECT}
                    value={payment.provider}
                    onChange={(event) => updatePayment(index, { provider: event.target.value })}
                  >
                    {PROVIDERS[payment.medium].map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                )}
                {payments.length > 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Quitar el cobro ${index + 1}`}
                    onClick={() => setPayments((current) => current.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Input
                  aria-label={`Monto del cobro ${index + 1}`}
                  inputMode="decimal"
                  placeholder="Monto"
                  value={payment.amount}
                  onChange={(event) => updatePayment(index, { amount: event.target.value })}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={balance.missingCents <= 0 && payment.amount !== ''}
                  onClick={() => {
                    const others = balance.paidCents - (centsOf(payment.amount) ?? 0);
                    updatePayment(index, { amount: solesOf(Math.max(0, total - others)) });
                  }}
                >
                  Todo
                </Button>
              </div>
              {payment.medium === 'cash' ? (
                <Input
                  aria-label={`Efectivo recibido del cobro ${index + 1}`}
                  inputMode="decimal"
                  placeholder="Recibido (para el vuelto)"
                  value={payment.tendered}
                  onChange={(event) => updatePayment(index, { tendered: event.target.value })}
                />
              ) : (
                <Input
                  aria-label={`N.º de operación del cobro ${index + 1}`}
                  placeholder="N.º de operación"
                  value={payment.operationNumber}
                  onChange={(event) => updatePayment(index, { operationNumber: event.target.value })}
                />
              )}
              {payment.medium === 'card' && (
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    aria-label={`Marca de la tarjeta del cobro ${index + 1}`}
                    placeholder="Marca (Visa…)"
                    value={payment.cardBrand}
                    onChange={(event) => updatePayment(index, { cardBrand: event.target.value })}
                  />
                  <Input
                    aria-label={`Últimos 4 dígitos del cobro ${index + 1}`}
                    placeholder="Últimos 4"
                    maxLength={4}
                    value={payment.cardLast4}
                    onChange={(event) => updatePayment(index, { cardLast4: event.target.value })}
                  />
                </div>
              )}
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPayments((current) => [...current, emptyPayment()])}
          >
            <Plus className="size-4" />
            Otro medio
          </Button>
          <dl className="grid grid-cols-2 gap-1 text-sm">
            <dt className="text-muted-foreground">Cobrado</dt>
            <dd className="text-right">{formatMoney(balance.paidCents)}</dd>
            <dt className="text-muted-foreground">{balance.missingCents >= 0 ? 'Falta' : 'Sobra'}</dt>
            <dd className={balance.missingCents === 0 ? 'text-right' : 'text-right text-destructive'}>
              {formatMoney(Math.abs(balance.missingCents))}
            </dd>
            <dt className="text-muted-foreground">Vuelto</dt>
            <dd className="text-right font-medium">{formatMoney(balance.changeCents)}</dd>
          </dl>
        </fieldset>

        {error !== null && (
          <Alert variant="destructive">
            <AlertDescription>
              {error}
              {details.length > 0 && (
                <ul className="mt-1 list-disc pl-4">
                  {details.map((detail) => (
                    <li key={detail}>{detail}</li>
                  ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
        <div className="flex gap-2">
          <Button className="flex-1" disabled={!canCharge} onClick={() => void charge()}>
            {sending ? 'Cobrando…' : `Cobrar ${formatMoney(total)}`}
          </Button>
          <Button variant="outline" onClick={reset} disabled={sending}>
            Limpiar
          </Button>
        </div>
      </aside>
    </div>
  );
}
