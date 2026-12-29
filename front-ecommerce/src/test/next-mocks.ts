import { vi } from 'vitest';

/** `redirect()` de Next lanza; aquí con un error reconocible para afirmar el destino. */
export class RedirectError extends Error {
  constructor(readonly location: string) {
    super(`NEXT_REDIRECT ${location}`);
  }
}

export function cookieJar(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: vi.fn((name: string) => (values.has(name) ? { name, value: values.get(name) ?? '' } : undefined)),
    set: vi.fn((name: string, value: string) => {
      values.set(name, value);
    }),
    delete: vi.fn((name: string) => {
      values.delete(name);
    }),
  };
}
