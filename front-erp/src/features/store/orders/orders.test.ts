import { describe, expect, it } from 'vitest';
import { ORDER_EVENT, erpOrderNumber } from './orders';

describe('store orders', () => {
  it('names the ERP sales order after the store number', () => {
    expect(erpOrderNumber(10001)).toBe('WEB-10001');
  });

  it('labels the order events', () => {
    expect(ORDER_EVENT['order.placed']).toBe('Pedido creado');
  });
});
