/** Evento de dominio: algo que ya ocurrió dentro de un agregado. */
export interface DomainEvent {
  readonly eventType: string;
  readonly occurredAt: Date;
  readonly aggregateId: string;
}

/** Value object: inmutable y comparado por valor. */
export abstract class ValueObject<Props extends object> {
  protected readonly props: Readonly<Props>;

  protected constructor(props: Props) {
    this.props = Object.freeze({ ...props });
  }

  equals(other: ValueObject<Props> | null | undefined): boolean {
    if (other === null || other === undefined) return false;
    if (other.constructor !== this.constructor) return false;
    return JSON.stringify(this.props) === JSON.stringify(other.props);
  }
}

/** Entidad: identidad propia, se compara por id. */
export abstract class Entity<Id extends string = string> {
  protected constructor(readonly id: Id) {}

  equals(other: Entity<Id> | null | undefined): boolean {
    if (other === null || other === undefined) return false;
    return other.constructor === this.constructor && other.id === this.id;
  }
}

/** Raíz de agregado: acumula eventos de dominio que la aplicación publica tras guardar. */
export abstract class AggregateRoot<Id extends string = string> extends Entity<Id> {
  private domainEvents: DomainEvent[] = [];

  protected record(event: DomainEvent): void {
    this.domainEvents.push(event);
  }

  /** Devuelve y vacía los eventos pendientes. */
  pullDomainEvents(): DomainEvent[] {
    const events = this.domainEvents;
    this.domainEvents = [];
    return events;
  }
}
