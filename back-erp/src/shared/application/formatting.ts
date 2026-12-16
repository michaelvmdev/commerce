/** «S/ 1,249.90» (separador de miles con coma, como en los comprobantes de Perú). */
export function formatSoles(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.round(Math.abs(cents));
  const soles = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}S/ ${soles}.${String(abs % 100).padStart(2, '0')}`;
}
