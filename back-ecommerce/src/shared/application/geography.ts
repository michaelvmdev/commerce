import { type IsoDate } from '@commerce/peru';

/**
 * Datos de referencia de Perú compartidos por los módulos: el catálogo de Ubigeos del INEI
 * (tabla `ubigeos`, semilla `prisma/seed/02_ubigeos.sql`) y los feriados nacionales (`holidays`).
 */

export interface UbigeoPlace {
  /** 6 dígitos (distrito). */
  readonly code: string;
  readonly department: string;
  readonly province: string;
  readonly district: string;
}

export interface UbigeoArea {
  /** 2 dígitos (departamento) o 4 (provincia) o 6 (distrito). */
  readonly code: string;
  readonly name: string;
}

export interface UbigeoDirectory {
  /** El distrito si existe y está activo. */
  find(code: string): Promise<UbigeoPlace | null>;
  departments(): Promise<UbigeoArea[]>;
  provinces(departmentCode: string): Promise<UbigeoArea[]>;
  districts(provinceCode: string): Promise<UbigeoArea[]>;
}

export interface HolidayCalendar {
  /** Feriados nacionales entre dos fechas de Lima (ambas incluidas). */
  between(from: IsoDate, to: IsoDate): Promise<ReadonlySet<IsoDate>>;
}

export const UBIGEO_DIRECTORY = Symbol('UbigeoDirectory');
export const HOLIDAY_CALENDAR = Symbol('HolidayCalendar');
