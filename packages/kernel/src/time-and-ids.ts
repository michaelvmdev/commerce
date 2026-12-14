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

/** Máximo del contador de 12 bits (`rand_a`) por milisegundo. */
const MAX_COUNTER = 0xfff;

/**
 * Generador **monótono** (RFC 9562 §6.2, método 1): dentro del mismo milisegundo usa un contador
 * de 12 bits en lugar de bits aleatorios, así los ids de una misma operación (variantes de un
 * producto, líneas de un pedido) quedan en el orden en que se crearon al ordenar por id.
 * Si el reloj retrocede o el contador se agota, sigue desde el último instante usado.
 */
export class UuidV7Generator implements IdGenerator {
  private lastMs = -1;
  private counter = 0;

  constructor(private readonly clock: Clock = new SystemClock()) {}

  next(): string {
    let ms = this.clock.now().getTime();
    if (ms > this.lastMs) {
      // Arranque aleatorio en la mitad baja: deja margen para incrementar sin agotarse.
      this.counter = randomBytes(2).reduce((acc, byte) => (acc << 8) | byte, 0) & 0x7ff;
    } else {
      ms = this.lastMs;
      this.counter += 1;
      if (this.counter > MAX_COUNTER) {
        ms += 1;
        this.counter = 0;
      }
    }
    this.lastMs = ms;
    const random = randomBytes(10);
    random[0] = this.counter >> 8;
    random[1] = this.counter & 0xff;
    return uuidv7(ms, random);
  }
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}
