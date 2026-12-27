/** Etiquetas en español de los estados y tipos que devuelven los backends, con su tono visual. */
export type Tone = 'default' | 'secondary' | 'destructive' | 'outline' | 'warning' | 'success';

export type LabelMap = Readonly<Record<string, readonly [label: string, tone?: Tone]>>;

export function labelOf(map: LabelMap, value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return map[value]?.[0] ?? value;
}

export function toneOf(map: LabelMap, value: string | null | undefined): Tone {
  return (value !== null && value !== undefined ? map[value]?.[1] : undefined) ?? 'secondary';
}

/** Opciones de un `<select>` o de los filtros a partir del mapa. */
export function optionsOf(map: LabelMap): { value: string; label: string }[] {
  return Object.entries(map).map(([value, [label]]) => ({ value, label }));
}
