import { describe, expect, it } from 'vitest';
import { deadlineLabel } from '@/features/complaints/labels';
import { labelOf, optionsOf, toneOf } from './labels';
import { listQuery } from './page';

const MAP = { open: ['Abierta', 'warning'], done: ['Lista'] } as const;

describe('labels', () => {
  it('etiqueta, tono y opciones', () => {
    expect(labelOf(MAP, 'open')).toBe('Abierta');
    expect(labelOf(MAP, 'otro')).toBe('otro');
    expect(labelOf(MAP, null)).toBe('—');
    expect(labelOf(MAP, '')).toBe('—');
    expect(toneOf(MAP, 'open')).toBe('warning');
    expect(toneOf(MAP, 'done')).toBe('secondary');
    expect(toneOf(MAP, undefined)).toBe('secondary');
    expect(optionsOf(MAP)).toEqual([
      { value: 'open', label: 'Abierta' },
      { value: 'done', label: 'Lista' },
    ]);
  });
});

describe('listQuery', () => {
  it('lee los filtros y arma enlaces que vuelven a la página 1', () => {
    const query = listQuery('/x', { status: 'open', q: ' polo ', page: '3', other: 'z' }, ['status', 'q']);
    expect(query.values).toEqual({ status: 'open', q: 'polo' });
    expect(query.page).toBe(3);
    expect(query.href({ status: 'done' })).toBe('/x?status=done&q=polo');
    expect(query.href({ page: 2 })).toBe('/x?status=open&q=polo&page=2');
    expect(query.href({ q: undefined })).toBe('/x?status=open');
  });
});

describe('semáforo del Libro de Reclamaciones', () => {
  it('texto y tono por estado', () => {
    expect(deadlineLabel('overdue', -1)).toEqual({ label: 'Vencida hace 1 día', tone: 'destructive' });
    expect(deadlineLabel('overdue', -4).label).toBe('Vencida hace 4 días');
    expect(deadlineLabel('due_soon', 0)).toEqual({ label: 'Vence hoy', tone: 'warning' });
    expect(deadlineLabel('due_soon', 2).label).toBe('Vence en 2 días');
    expect(deadlineLabel('on_time', 10)).toEqual({ label: 'Faltan 10 días', tone: 'secondary' });
    expect(deadlineLabel('on_time', null).label).toBe('Faltan 0 días');
    expect(deadlineLabel('answered_on_time', null).tone).toBe('success');
    expect(deadlineLabel('answered_late', null).tone).toBe('destructive');
  });
});
