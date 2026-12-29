import { describe, expect, it } from 'vitest';
import {
  aftersalesTabs,
  ratingSettingsFields,
  scoreText,
  stars,
  surveyFields,
  themesFields,
} from './aftersales';

const score = { responses: 4, score: 25, average: 7.5, promoters: 2, passives: 1, detractors: 1 };

describe('postventa', () => {
  it('dibuja las estrellas', () => {
    expect(stars(3)).toBe('★★★☆☆');
  });

  it('muestra el NPS con signo y el promedio de CSAT o CES', () => {
    expect(scoreText('nps', score)).toBe('NPS +25');
    expect(scoreText('nps', { ...score, score: -10 })).toBe('NPS -10');
    expect(scoreText('csat', { ...score, average: 4.256 })).toBe('Promedio 4.26');
    expect(scoreText('ces', { ...score, responses: 0 })).toBe('Sin respuestas');
  });

  it('propone los parámetros sugeridos si no hay propios', () => {
    const fields = ratingSettingsFields(undefined, { meanRating: 4.4, confidenceWeight: 8 });
    expect(fields.map((field) => field.defaultValue)).toEqual([4.4, 8]);
    expect(ratingSettingsFields({ meanRating: 4, confidenceWeight: 12 }, null)[1]?.defaultValue).toBe(12);
  });

  it('pide código y tipo solo al crear la encuesta, y si está activa solo al editarla', () => {
    const created = surveyFields().map((field) => field.name);
    expect(created.slice(0, 2)).toEqual(['code', 'type']);
    expect(created).not.toContain('isActive');
    const edited = surveyFields({
      id: 's1',
      code: 'nps',
      type: 'nps',
      name: 'NPS',
      delayDays: 7,
      frequencyDays: 90,
      question: '¿?',
      commentQuestion: null,
      isActive: true,
      version: 2,
    });
    expect(edited.map((field) => field.name)).not.toContain('code');
    expect(edited.find((field) => field.name === 'isActive')?.defaultValue).toBe(true);
  });

  it('precarga los temas', () => {
    expect(themesFields(['price'])[0]?.defaultValue).toEqual(['price']);
  });

  it('muestra solo las pestañas permitidas', () => {
    expect(aftersalesTabs('surveys', ['ecommerce:feedback.manage']).map((tab) => tab.label)).toEqual([
      'Encuestas',
      'Respuestas',
      'Seguimientos',
    ]);
    expect(aftersalesTabs('reviews', ['ecommerce:reviews.moderate'])).toHaveLength(3);
  });
});
