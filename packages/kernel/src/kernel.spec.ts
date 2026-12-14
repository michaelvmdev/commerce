import {
  AggregateRoot,
  ConcurrencyConflictError,
  DomainError,
  Entity,
  FixedClock,
  SystemClock,
  UUID_PATTERN,
  UuidV7Generator,
  ValueObject,
  andThen,
  combine,
  err,
  map,
  ok,
  unwrap,
  uuidv7,
  type DomainEvent,
} from './index';

describe('Result', () => {
  it('map transforma solo los Ok', () => {
    expect(map(ok(2), (n) => n * 3)).toEqual(ok(6));
    expect(map(err('x'), (n: number) => n * 3)).toEqual(err('x'));
  });

  it('andThen encadena operaciones que pueden fallar', () => {
    const half = (n: number) => (n % 2 === 0 ? ok(n / 2) : err('impar'));
    expect(andThen(ok(8), half)).toEqual(ok(4));
    expect(andThen(ok(3), half)).toEqual(err('impar'));
    expect(andThen(err('antes'), half)).toEqual(err('antes'));
  });

  it('combine devuelve todos los valores o el primer error', () => {
    expect(combine([ok(1), ok(2)])).toEqual(ok([1, 2]));
    expect(combine([ok(1), err('a'), err('b')])).toEqual(err('a'));
  });

  it('unwrap devuelve el valor o lanza con un mensaje legible', () => {
    expect(unwrap(ok('v'))).toBe('v');
    expect(() => unwrap(err(new Error('falló')))).toThrow('falló');
    expect(() => unwrap(err('texto'))).toThrow('texto');
    expect(() => unwrap(err({ code: 'x' }))).toThrow('{"code":"x"}');
  });
});

describe('ConcurrencyConflictError', () => {
  it('identifica el agregado y el id en conflicto', () => {
    const error = new ConcurrencyConflictError('StaffUser', 'u-1');
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'ConcurrencyConflictError',
      aggregate: 'StaffUser',
      aggregateId: 'u-1',
    });
    expect(error.message).toBe('StaffUser u-1 fue modificado por otra operación');
  });
});

describe('DomainError', () => {
  it.each([
    ['validation', DomainError.validation],
    ['not_found', DomainError.notFound],
    ['conflict', DomainError.conflict],
    ['business_rule', DomainError.businessRule],
    ['unauthorized', DomainError.unauthorized],
    ['forbidden', DomainError.forbidden],
  ] as const)('crea errores de tipo %s con código y detalles', (kind, factory) => {
    const error = factory('some.code', 'mensaje', { field: 'x' });
    expect(error).toBeInstanceOf(Error);
    expect(error.kind).toBe(kind);
    expect(error.code).toBe('some.code');
    expect(error.message).toBe('mensaje');
    expect(error.details).toEqual({ field: 'x' });
  });
});

class Point extends ValueObject<{ x: number; y: number }> {
  static of(x: number, y: number): Point {
    return new Point({ x, y });
  }
}
class OtherPoint extends ValueObject<{ x: number; y: number }> {
  static of(x: number, y: number): OtherPoint {
    return new OtherPoint({ x, y });
  }
}

describe('ValueObject', () => {
  it('se compara por valor y solo con su misma clase', () => {
    expect(Point.of(1, 2).equals(Point.of(1, 2))).toBe(true);
    expect(Point.of(1, 2).equals(Point.of(2, 1))).toBe(false);
    expect(Point.of(1, 2).equals(OtherPoint.of(1, 2))).toBe(false);
    expect(Point.of(1, 2).equals(null)).toBe(false);
    expect(Point.of(1, 2).equals(undefined)).toBe(false);
  });
});

class Customer extends Entity {
  constructor(id: string) {
    super(id);
  }
}
class Order extends AggregateRoot {
  constructor(id: string) {
    super(id);
  }
  place(at: Date): void {
    this.record({ eventType: 'OrderPlaced', occurredAt: at, aggregateId: this.id });
  }
}

describe('Entity y AggregateRoot', () => {
  it('las entidades se comparan por id y clase', () => {
    expect(new Customer('a').equals(new Customer('a'))).toBe(true);
    expect(new Customer('a').equals(new Customer('b'))).toBe(false);
    expect(new Customer('a').equals(new Order('a'))).toBe(false);
    expect(new Customer('a').equals(null)).toBe(false);
  });

  it('pullDomainEvents devuelve los eventos una sola vez', () => {
    const order = new Order('o-1');
    const at = new Date('2026-12-01T10:00:00Z');
    order.place(at);
    const events: DomainEvent[] = order.pullDomainEvents();
    expect(events).toEqual([{ eventType: 'OrderPlaced', occurredAt: at, aggregateId: 'o-1' }]);
    expect(order.pullDomainEvents()).toEqual([]);
  });
});

describe('Relojes', () => {
  it('FixedClock devuelve copias y permite avanzar o fijar el tiempo', () => {
    const clock = new FixedClock(new Date('2026-12-01T00:00:00Z'));
    const first = clock.now();
    first.setFullYear(2000);
    expect(clock.now().toISOString()).toBe('2026-12-01T00:00:00.000Z');
    clock.advanceMs(1000);
    expect(clock.now().toISOString()).toBe('2026-12-01T00:00:01.000Z');
    clock.set(new Date('2027-01-01T00:00:00Z'));
    expect(clock.now().getUTCFullYear()).toBe(2027);
  });

  it('SystemClock devuelve la hora actual', () => {
    const before = Date.now();
    expect(new SystemClock().now().getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('uuidv7', () => {
  it('codifica el timestamp, la versión 7 y la variante RFC', () => {
    const id = uuidv7(0x0189_5e3a_1b2c, new Uint8Array(10).fill(0xff));
    expect(id).toMatch(UUID_PATTERN);
    expect(id.startsWith('01895e3a-1b2c-7')).toBe(true);
    expect(['8', '9', 'a', 'b']).toContain(id[19]);
  });

  it('los ids posteriores se ordenan después (orden por tiempo)', () => {
    const a = uuidv7(1_000);
    const b = uuidv7(2_000);
    expect(a < b).toBe(true);
  });

  it('rechaza timestamps fuera de rango y bytes insuficientes', () => {
    expect(() => uuidv7(-1)).toThrow(RangeError);
    expect(() => uuidv7(2 ** 48)).toThrow(RangeError);
    expect(() => uuidv7(1, new Uint8Array(5))).toThrow(RangeError);
  });

  it('UuidV7Generator usa el reloj inyectado', () => {
    const clock = new FixedClock(new Date(0x0189_5e3a_1b2c));
    const id = new UuidV7Generator(clock).next();
    expect(id.startsWith('01895e3a-1b2c-7')).toBe(true);
    expect(new UuidV7Generator().next()).toMatch(UUID_PATTERN);
  });

  it('UuidV7Generator es monótono dentro del mismo milisegundo y si el reloj retrocede', () => {
    const clock = new FixedClock(new Date(0x0189_5e3a_1b2c));
    const generator = new UuidV7Generator(clock);
    const sameMs = Array.from({ length: 5000 }, () => generator.next());
    expect([...sameMs].sort()).toEqual(sameMs);
    expect(new Set(sameMs).size).toBe(sameMs.length);
    // Más de 4096 ids en el mismo ms: avanza el timestamp en lugar de repetir o desordenar.
    expect(sameMs.at(-1)!.startsWith('01895e3a-1b2d')).toBe(true);

    clock.set(new Date(0x0189_5e3a_0000)); // el reloj retrocede
    const afterRewind = generator.next();
    expect(afterRewind > sameMs.at(-1)!).toBe(true);
    clock.set(new Date(0x0189_5e3b_0000));
    expect(generator.next().startsWith('01895e3b-0000-7')).toBe(true);
  });
});
