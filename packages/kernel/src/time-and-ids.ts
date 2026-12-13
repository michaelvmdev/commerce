/** Reloj inyectable: el dominio nunca llama a `new Date()` directamente. */
export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

/** Reloj fijo para pruebas. */
export class FixedClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(date: Date): void {
    this.current = date;
  }

  advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

/** Generador de ids inyectable. */
export interface IdGenerator {
  next(): string;
}

/**
 * UUID versión 7 (RFC 9562): 48 bits de timestamp en ms + aleatorio.
 * Ordenable por tiempo → índices B-tree compactos en PostgreSQL.
 */
export function uuidv7(timestampMs: number = Date.now(), random: Uint8Array = randomBytes(10)): string {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || timestampMs > 0xffffffffffff) {
    throw new RangeError('timestamp fuera del rango de 48 bits');
  }
  if (random.length < 10) throw new RangeError('se requieren 10 bytes aleatorios');

  const bytes = new Uint8Array(16);
  let ts = timestampMs;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ts % 256;
    ts = Math.floor(ts / 256);
  }
  bytes[6] = 0x70 | (random[0]! & 0x0f); // versión 7
  bytes[7] = random[1]!;
  bytes[8] = 0x80 | (random[2]! & 0x3f); // variante RFC
  for (let i = 9; i < 16; i++) bytes[i] = random[i - 6]!;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class UuidV7Generator implements IdGenerator {
  constructor(private readonly clock: Clock = new SystemClock()) {}

  next(): string {
    return uuidv7(this.clock.now().getTime());
  }
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}
