import {
  addWorkingMinutes,
  isWorkingSchedule,
  type WorkingSchedule,
  workingMinutesBetween,
} from './working-hours';

describe('Horario de atención (minutos hábiles en Lima)', () => {
  const schedule: WorkingSchedule = {
    mon: ['09:00', '18:00'],
    tue: ['09:00', '18:00'],
    wed: ['09:00', '18:00'],
    thu: ['09:00', '18:00'],
    fri: ['09:00', '18:00'],
    sat: ['09:00', '13:00'],
  };
  // 8 y 9 de diciembre de 2026 son feriados (martes y miércoles).
  const holidays = new Set(['2026-12-08', '2026-12-09']);
  const lima = (local: string) => new Date(`${local}-05:00`);

  it('suma minutos dentro del día y pasa al día siguiente al cerrar', () => {
    expect(addWorkingMinutes(lima('2026-12-07T10:00:00'), 90, schedule, holidays)).toEqual(
      lima('2026-12-07T11:30:00'),
    );
    // Viernes 17:00 + 2 h: 1 h el viernes y 1 h el sábado desde las 09:00.
    expect(addWorkingMinutes(lima('2026-12-04T17:00:00'), 120, schedule, holidays)).toEqual(
      lima('2026-12-05T10:00:00'),
    );
  });

  it('salta el domingo y los feriados', () => {
    expect(addWorkingMinutes(lima('2026-12-05T12:30:00'), 60, schedule, holidays)).toEqual(
      lima('2026-12-07T09:30:00'),
    );
    expect(addWorkingMinutes(lima('2026-12-07T17:00:00'), 120, schedule, holidays)).toEqual(
      lima('2026-12-10T10:00:00'),
    );
  });

  it('fuera del horario empieza a contar en la siguiente apertura', () => {
    expect(addWorkingMinutes(lima('2026-12-06T20:00:00'), 0, schedule, holidays)).toEqual(
      lima('2026-12-07T09:00:00'),
    );
    expect(addWorkingMinutes(lima('2026-12-07T07:15:00'), 30, schedule, holidays)).toEqual(
      lima('2026-12-07T09:30:00'),
    );
    expect(addWorkingMinutes(lima('2026-12-07T10:00:00'), 0, schedule, holidays)).toEqual(
      lima('2026-12-07T10:00:00'),
    );
  });

  it('cuenta los minutos hábiles entre dos instantes', () => {
    // Viernes 17:00 → lunes 09:30: 60 + 240 (sábado) + 30.
    expect(
      workingMinutesBetween(lima('2026-12-04T17:00:00'), lima('2026-12-07T09:30:00'), schedule, holidays),
    ).toBe(330);
    expect(
      workingMinutesBetween(lima('2026-12-07T19:00:00'), lima('2026-12-09T23:00:00'), schedule, holidays),
    ).toBe(0);
    expect(
      workingMinutesBetween(lima('2026-12-07T12:00:00'), lima('2026-12-07T11:00:00'), schedule, holidays),
    ).toBe(0);
  });

  it('valida el horario', () => {
    expect(isWorkingSchedule(schedule)).toBe(true);
    expect(isWorkingSchedule({})).toBe(false);
    expect(isWorkingSchedule(null)).toBe(false);
    expect(isWorkingSchedule([])).toBe(false);
    expect(isWorkingSchedule({ mon: ['18:00', '09:00'] })).toBe(false);
    expect(isWorkingSchedule({ mon: ['9:00', '18:00'] })).toBe(false);
    expect(isWorkingSchedule({ mon: ['09:00'] })).toBe(false);
    expect(isWorkingSchedule({ mon: ['09:00', 1800] })).toBe(false);
    expect(isWorkingSchedule({ holiday: ['09:00', '18:00'] })).toBe(false);
    expect(() => addWorkingMinutes(new Date(), 10, {}, holidays)).toThrow(RangeError);
    expect(() => addWorkingMinutes(new Date(), -1, schedule, holidays)).toThrow(RangeError);
    expect(() => workingMinutesBetween(new Date(), new Date(), {}, holidays)).toThrow(RangeError);
  });

  it('falla si nunca abre', () => {
    const everyMonday = new Set<string>();
    for (let day = Date.UTC(2026, 11, 7); day < Date.UTC(2030, 0, 1); day += 7 * 86_400_000) {
      everyMonday.add(new Date(day).toISOString().slice(0, 10));
    }
    expect(() =>
      addWorkingMinutes(lima('2026-12-07T08:00:00'), 10, { mon: ['09:00', '10:00'] }, everyMonday),
    ).toThrow(RangeError);
  });
});
