import { describe, expect, it } from 'vitest';
import type { StaffAlertDto } from '@/generated/erp/model';
import { alertHref, mergeAlerts, toStaffAlert } from './alerts/alerts';
import { documentTypeLabel } from './approvals/labels';
import { optionLabel, priceRange } from './products/products';

function alert(overrides: Partial<StaffAlertDto>): StaffAlertDto {
  return {
    code: 'a',
    system: 'erp',
    severity: 'info',
    permission: 'erp:x',
    title: 'Aviso',
    count: 1,
    oldestAt: null,
    items: [],
    ...overrides,
  } as StaffAlertDto;
}

describe('avisos', () => {
  it('normaliza fechas que el Swagger tipa como objeto', () => {
    const normalized = toStaffAlert(
      alert({ oldestAt: '2026-12-20T00:00:00Z' as never, items: [{ id: '1', label: 'x', at: {} as never }] }),
    );
    expect(normalized.oldestAt).toBe('2026-12-20T00:00:00Z');
    expect(normalized.items).toEqual([{ id: '1', label: 'x', at: null }]);
  });

  it('ordena por gravedad y luego lo más antiguo, sin fecha al final', () => {
    const merged = mergeAlerts(
      [
        toStaffAlert(alert({ code: 'info', severity: 'info' })),
        toStaffAlert(
          alert({ code: 'w-new', severity: 'warning', oldestAt: '2026-12-25T00:00:00Z' as never }),
        ),
        toStaffAlert(alert({ code: 'w-null', severity: 'warning' })),
      ],
      [
        toStaffAlert(alert({ code: 'crit', system: 'ecommerce', severity: 'critical' })),
        toStaffAlert(
          alert({ code: 'w-old', severity: 'warning', oldestAt: '2026-12-01T00:00:00Z' as never }),
        ),
        toStaffAlert(alert({ code: 'w-a', severity: 'warning' })),
      ],
    );
    expect(merged.map((item) => item.code)).toEqual(['crit', 'w-old', 'w-new', 'w-a', 'w-null', 'info']);
  });

  it('enlaza los avisos que ya tienen pantalla', () => {
    expect(alertHref({ system: 'erp', code: 'approvals.to_decide' })).toBe('/aprobaciones');
    expect(alertHref({ system: 'ecommerce', code: 'approvals.to_decide' })).toBeNull();
  });
});

describe('aprobaciones y productos', () => {
  it('nombre del tipo de documento', () => {
    expect(documentTypeLabel('purchase_order')).toBe('Orden de compra');
    expect(documentTypeLabel('nuevo_tipo')).toBe('nuevo_tipo');
  });

  it('rango de precios de las variantes con precio', () => {
    const price = (priceCents: number) => ({
      priceCents,
      compareAtPriceCents: null,
      minimumPriceCents: null,
      currency: 'PEN',
    });
    expect(priceRange([])).toBeNull();
    expect(priceRange([{ price: null }, { price: price(5990) }, { price: price(4990) }] as never)).toEqual({
      min: 4990,
      max: 5990,
    });
  });

  it('opciones de la variante', () => {
    expect(optionLabel({ Color: 'Rojo', Talla: 'M', Vacío: '', Otro: 3 })).toBe('Color: Rojo · Talla: M');
    expect(optionLabel(null)).toBe('');
  });
});
