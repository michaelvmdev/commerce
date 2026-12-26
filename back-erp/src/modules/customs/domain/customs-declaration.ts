import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { parseDecimal } from '../../purchasing/domain/amounts';

/**
 * DAM (doc 20 §4): tributos de la importación en soles, tal como los liquidó la aduana (el ERP no
 * los calcula), y su pago en el banco. Los derechos y tasas son costo del producto; el IGV y el IPM
 * son crédito fiscal y la percepción, un pago a cuenta.
 */
export const DECLARATION_NUMBER = /^[0-9]{3}-[0-9]{4}-[0-9]{2}-[0-9]{6}$/;
export const OPERATION_NUMBER = /^[A-Za-z0-9-]{1,40}$/;
/** Hasta S/ 100 millones por tributo. */
const MAX_CENTS = 10_000_000_000;

export interface DeclarationInput {
  readonly number: string;
  readonly declaredOn: string;
  readonly customsAgentSupplierId: string | null;
  /** Soles por dólar de la DAM (hasta 6 decimales). */
  readonly exchangeRate: string;
  readonly fobUsdCents: number;
  readonly freightUsdCents: number;
  readonly insuranceUsdCents: number;
  readonly adValoremCents: number;
  readonly iscCents: number;
  readonly igvCents: number;
  readonly ipmCents: number;
  readonly perceptionCents: number;
  readonly feesCents: number;
  readonly otherCents: number;
}

export interface DeclarationProps {
  readonly id: string;
  readonly importFileId: string;
  readonly number: string;
  readonly declaredOn: IsoDate;
  readonly customsAgentSupplierId: string | null;
  readonly exchangeRate: string;
  readonly fobUsdCents: number;
  readonly freightUsdCents: number;
  readonly insuranceUsdCents: number;
  readonly adValoremCents: number;
  readonly iscCents: number;
  readonly igvCents: number;
  readonly ipmCents: number;
  readonly perceptionCents: number;
  readonly feesCents: number;
  readonly otherCents: number;
  readonly totalCents: number;
  readonly status: 'registered' | 'paid';
  readonly paidOn: IsoDate | null;
  readonly companyBankAccountId: string | null;
  readonly operationNumber: string | null;
  readonly paidBy: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly version: number;
}

export interface PaymentInput {
  readonly paidOn: string;
  readonly account: {
    readonly id: string;
    readonly isActive: boolean;
    readonly type: string;
    readonly currency: string;
  };
  readonly operationNumber: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const invalid = (message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation('customs.invalid_declaration', message, details));

const realDate = (value: string): value is IsoDate =>
  ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

const isAmount = (value: number) => Number.isInteger(value) && value >= 0 && value <= MAX_CENTS;

/** Derechos y tasas que van al costo del producto (gasto «Derechos y tasas de la DAM»). */
export const dutiesOf = (
  d: Pick<DeclarationProps, 'adValoremCents' | 'iscCents' | 'feesCents' | 'otherCents'>,
) => d.adValoremCents + d.iscCents + d.feesCents + d.otherCents;

export function registerDeclaration(input: {
  readonly id: string;
  readonly importFileId: string;
  readonly data: DeclarationInput;
  readonly today: IsoDate;
  readonly createdBy: string;
  readonly now: Date;
}): Result<DeclarationProps, DomainError> {
  const d = input.data;
  const number = d.number.trim();
  if (!DECLARATION_NUMBER.test(number)) {
    return invalid('El número de la DAM es aduana-año-régimen-correlativo (118-2026-10-012345)', { number });
  }
  if (!realDate(d.declaredOn) || d.declaredOn > input.today) {
    return invalid('La fecha de numeración no es válida o es futura', { declaredOn: d.declaredOn });
  }
  const rate = parseDecimal(d.exchangeRate, 6, 3);
  if (rate === null || rate <= 0n || rate > 100_000_000n) {
    return invalid('El tipo de cambio de la DAM debe ser positivo (hasta 6 decimales)');
  }
  const amounts = {
    fobUsdCents: d.fobUsdCents,
    freightUsdCents: d.freightUsdCents,
    insuranceUsdCents: d.insuranceUsdCents,
    adValoremCents: d.adValoremCents,
    iscCents: d.iscCents,
    igvCents: d.igvCents,
    ipmCents: d.ipmCents,
    perceptionCents: d.perceptionCents,
    feesCents: d.feesCents,
    otherCents: d.otherCents,
  };
  const wrong = Object.entries(amounts).find(([, value]) => !isAmount(value));
  if (wrong !== undefined)
    return invalid('Los montos van en céntimos enteros, de 0 en adelante', { field: wrong[0] });
  if (d.fobUsdCents <= 0) return invalid('El valor FOB debe ser mayor que cero');
  const totalCents =
    d.adValoremCents + d.iscCents + d.igvCents + d.ipmCents + d.perceptionCents + d.feesCents + d.otherCents;
  if (totalCents <= 0) return invalid('La DAM no tiene tributos que pagar');
  const whole = rate / 1_000_000n;
  const fraction = (rate % 1_000_000n).toString().padStart(6, '0');
  return ok({
    id: input.id,
    importFileId: input.importFileId,
    number,
    declaredOn: d.declaredOn,
    customsAgentSupplierId: d.customsAgentSupplierId,
    exchangeRate: `${whole}.${fraction}`,
    ...amounts,
    totalCents,
    status: 'registered',
    paidOn: null,
    companyBankAccountId: null,
    operationNumber: null,
    paidBy: null,
    createdBy: input.createdBy,
    createdAt: input.now,
    version: 0,
  });
}

/** Pago de la DAM: en soles, desde una cuenta de la empresa que no sea la de detracciones. */
export function payDeclaration(
  declaration: DeclarationProps,
  payment: PaymentInput,
  today: IsoDate,
  paidBy: string,
): Result<DeclarationProps, DomainError> {
  if (declaration.status === 'paid') {
    return err(DomainError.conflict('customs.declaration_paid', 'La DAM ya está pagada'));
  }
  if (!realDate(payment.paidOn) || payment.paidOn < declaration.declaredOn || payment.paidOn > today) {
    return err(
      DomainError.validation('customs.invalid_payment_date', 'La fecha de pago va de la numeración a hoy', {
        paidOn: payment.paidOn,
      }),
    );
  }
  const account = payment.account;
  if (!account.isActive || account.type === 'detraction' || account.currency !== 'PEN') {
    return err(
      DomainError.businessRule(
        'customs.invalid_bank_account',
        'La DAM se paga en soles desde una cuenta activa de la empresa (no la de detracciones)',
      ),
    );
  }
  const operation = payment.operationNumber.trim();
  if (!OPERATION_NUMBER.test(operation)) {
    return err(
      DomainError.validation('customs.operation_number_required', 'Indica el número de operación del pago'),
    );
  }
  return ok({
    ...declaration,
    status: 'paid',
    paidOn: payment.paidOn as IsoDate,
    companyBankAccountId: account.id,
    operationNumber: operation,
    paidBy,
    version: declaration.version + 1,
  });
}
