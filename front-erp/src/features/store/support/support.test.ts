import { describe, expect, it } from 'vitest';
import { REGISTER_FIELDS, classifyFields, eventText, minutesText, supportTabs } from './support';

describe('eventText', () => {
  it('labels the changes of the conversation', () => {
    expect(eventText({ type: 'status', from: 'open', to: 'pending' })).toBe(
      'Estado: Abierto → Esperando al cliente',
    );
    expect(eventText({ type: 'priority', from: 'normal', to: 'urgent' })).toBe('Prioridad: Normal → Urgente');
    expect(eventText({ type: 'category', from: 'other', to: 'shipping' })).toBe('Tema: Otro → Envío');
    expect(eventText({ type: 'assignee', from: null, to: 'Ana' })).toBe('Responsable: nadie → Ana');
  });
});

describe('minutesText', () => {
  it('shows hours and minutes', () => {
    expect(minutesText(null)).toBe('—');
    expect(minutesText(42.4)).toBe('42 min');
    expect(minutesText(120)).toBe('2 h');
    expect(minutesText(85)).toBe('1 h 25 min');
  });
});

describe('support forms', () => {
  it('registers only WhatsApp or phone tickets', () => {
    const channel = REGISTER_FIELDS.find((field) => field.name === 'channel');
    expect(channel?.options?.map((option) => option.value)).toEqual(['whatsapp', 'phone']);
  });

  it('starts the classification with the current values', () => {
    const fields = classifyFields({ priority: 'high', category: 'returns' });
    expect(fields.map((field) => [field.name, field.defaultValue])).toEqual([
      ['priority', 'high'],
      ['category', 'returns'],
    ]);
  });

  it('marks the active tab', () => {
    expect(
      supportTabs('metrics')
        .filter((tab) => tab.active)
        .map((tab) => tab.href),
    ).toEqual(['/tienda/atencion/metricas']);
  });
});
