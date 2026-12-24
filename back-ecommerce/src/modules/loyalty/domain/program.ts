import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Programa de puntos (doc 08 §4; decisiones en §4.3). Una sola fila (`PUNTOS`): cuántos puntos da
 * cada S/ 1 pagado en productos (sin envío), cuánto valen al canjear (cada 100 puntos), los
 * montos que se pueden canjear por un cupón personal, el tope del pedido que puede cubrir el cupón,
 * el vencimiento de los puntos y cuánto dura el cupón.
 */
export interface ProgramSettings {
  readonly name: string;
  readonly isActive: boolean;
  /** Decimal con hasta 4 decimales, como texto (`"1"`, `"1.5"`). */
  readonly pointsPerSol: string;
  readonly centsPerHundredPoints: number;
  readonly minRedeemPoints: number;
  /** % máximo del subtotal que puede cubrir un cupón de puntos (define su compra mínima). */
  readonly maxRedeemPercent: number;
  /** Meses que vale un lote de puntos (null = no vencen). */
  readonly expirationMonths: number | null;
  /** Puntos que se pueden canjear, de menor a mayor (cada opción es un cupón). */
  readonly redemptionPoints: readonly number[];
  /** Días que vale el cupón; si vence sin usarse, los puntos vuelven. */
  readonly couponValidDays: number;
}

export interface ProgramProps extends ProgramSettings {
  readonly id: string;
  readonly code: string;
  /** Primera activación: solo acumulan los pedidos pagados desde entonces. */
  readonly startedAt: Date | null;
  readonly version: number;
}

export const PROGRAM_LIMITS = {
  name: { min: 3, max: 120 },
  pointsPerSolMax: 1_000,
  centsPerHundredPoints: { min: 1, max: 10_000 },
  points: { min: 100, max: 1_000_000 },
  redemptionOptions: 8,
  expirationMonths: { min: 1, max: 60 },
  couponValidDays: { min: 1, max: 365 },
  /** Cupones de puntos disponibles a la vez por cliente. */
  openCoupons: 10,
  /** Un lote que vuelve de un cupón vencido dura al menos esto. */
  refundMinDays: 30,
} as const;

const DECIMAL = /^\d{1,4}(\.\d{1,4})?$/;
const SCALE = 10_000n;

const invalid = (field: string, message: string) =>
  DomainError.validation('loyalty.invalid_program', message, { field });

/** `"1.5"` → 15 000 (diezmilésimas). */
export function parsePointsPerSol(value: string): bigint | null {
  if (!DECIMAL.test(value)) return null;
  const [int, frac = ''] = value.split('.');
  return BigInt(int!) * SCALE + BigInt(frac.padEnd(4, '0'));
}

/** Texto normalizado sin ceros de más (`"1.5000"` → `"1.5"`). */
export function formatPointsPerSol(tenThousandths: bigint): string {
  const int = tenThousandths / SCALE;
  const frac = (tenThousandths % SCALE).toString().padStart(4, '0').replace(/0+$/, '');
  return frac === '' ? int.toString() : `${int}.${frac}`;
}

/** Puntos por lo pagado en productos (céntimos), hacia abajo. */
export function pointsFor(baseCents: number, pointsPerSol: string): number {
  const rate = parsePointsPerSol(pointsPerSol);
  if (rate === null || baseCents <= 0) return 0;
  return Number((BigInt(Math.trunc(baseCents)) * rate) / (100n * SCALE));
}

export const valueOfPoints = (points: number, centsPerHundredPoints: number): number =>
  Math.floor((points * centsPerHundredPoints) / 100);

/** Compra mínima para que el cupón no cubra más del % permitido (hacia arriba). */
export const minimumSubtotalFor = (valueCents: number, maxRedeemPercent: number): number =>
  Math.ceil((valueCents * 100) / maxRedeemPercent);

/** Fecha + N meses en UTC (el 31 de enero + 1 mes queda en el último día de febrero). */
export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * 86_400_000);

export interface RedemptionOption {
  readonly points: number;
  readonly valueCents: number;
  readonly minimumSubtotalCents: number;
}

function validate(s: ProgramSettings): DomainError | null {
  const name = s.name.trim();
  if (name.length < PROGRAM_LIMITS.name.min || name.length > PROGRAM_LIMITS.name.max) {
    return invalid('name', 'El nombre usa de 3 a 120 caracteres');
  }
  const rate = parsePointsPerSol(s.pointsPerSol);
  if (rate === null || rate > BigInt(PROGRAM_LIMITS.pointsPerSolMax) * SCALE) {
    return invalid('pointsPerSol', 'Los puntos por sol son un número de 0 a 1 000 con hasta 4 decimales');
  }
  if (s.isActive && rate === 0n) return invalid('pointsPerSol', 'Un programa activo debe dar puntos');
  const isInt = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const { centsPerHundredPoints: cents, points } = PROGRAM_LIMITS;
  if (!isInt(s.centsPerHundredPoints, cents.min, cents.max)) {
    return invalid('centsPerHundredPoints', 'El valor de 100 puntos va de 1 a 10 000 céntimos');
  }
  const validPoints = (n: number) => isInt(n, points.min, points.max) && n % 100 === 0;
  if (!validPoints(s.minRedeemPoints)) {
    return invalid('minRedeemPoints', 'El mínimo de canje es un múltiplo de 100 entre 100 y 1 000 000');
  }
  if (!isInt(s.maxRedeemPercent, 1, 100)) {
    return invalid('maxRedeemPercent', 'El tope del pedido va de 1 % a 100 %');
  }
  const { expirationMonths: months, couponValidDays: days } = PROGRAM_LIMITS;
  if (s.expirationMonths !== null && !isInt(s.expirationMonths, months.min, months.max)) {
    return invalid('expirationMonths', 'Los puntos vencen de 1 a 60 meses después (o nunca)');
  }
  if (!isInt(s.couponValidDays, days.min, days.max)) {
    return invalid('couponValidDays', 'El cupón vale de 1 a 365 días');
  }
  const options = s.redemptionPoints;
  if (
    options.length === 0 ||
    options.length > PROGRAM_LIMITS.redemptionOptions ||
    options.some((n) => !validPoints(n) || n < s.minRedeemPoints) ||
    new Set(options).size !== options.length
  ) {
    return invalid(
      'redemptionPoints',
      'Indica de 1 a 8 montos de canje distintos, múltiplos de 100 y no menores al mínimo',
    );
  }
  return null;
}

export class LoyaltyProgram extends AggregateRoot<string> {
  private constructor(private props: ProgramProps) {
    super(props.id);
  }

  static restore(props: ProgramProps): LoyaltyProgram {
    return new LoyaltyProgram(props);
  }

  get version(): number {
    return this.props.version;
  }

  get isActive(): boolean {
    return this.props.isActive;
  }

  snapshot(): ProgramProps {
    return this.props;
  }

  /** Cambia la configuración; devuelve si cambió algo. Activarlo por primera vez fija `startedAt`. */
  update(settings: ProgramSettings, now: Date): Result<boolean, DomainError> {
    const error = validate(settings);
    if (error !== null) return err(error);
    const next: ProgramProps = {
      ...this.props,
      ...settings,
      name: settings.name.trim(),
      pointsPerSol: formatPointsPerSol(parsePointsPerSol(settings.pointsPerSol)!),
      redemptionPoints: [...settings.redemptionPoints].sort((a, b) => a - b),
      startedAt: this.props.startedAt ?? (settings.isActive ? now : null),
    };
    const changed = JSON.stringify(next) !== JSON.stringify(this.props);
    this.props = next;
    return ok(changed);
  }

  redemptionOptions(): RedemptionOption[] {
    return this.props.redemptionPoints.map((points) => {
      const valueCents = valueOfPoints(points, this.props.centsPerHundredPoints);
      return {
        points,
        valueCents,
        minimumSubtotalCents: minimumSubtotalFor(valueCents, this.props.maxRedeemPercent),
      };
    });
  }

  pointsFor(baseCents: number): number {
    return pointsFor(baseCents, this.props.pointsPerSol);
  }

  /** Vencimiento de un lote ganado en `from` (null si los puntos no vencen). */
  expiryFrom(from: Date): Date | null {
    return this.props.expirationMonths === null ? null : addMonths(from, this.props.expirationMonths);
  }
}
