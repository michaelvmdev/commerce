import { npsCategoryOf } from './survey-response';
import { SCALES, type SurveyType } from './survey';

/** Cantidad de respuestas por puntaje (de una encuesta en un periodo). */
export type ScoreCounts = ReadonlyMap<number, number>;

export interface SurveyScore {
  readonly responses: number;
  /**
   * NPS: % promotores − % detractores (−100 a 100). CSAT: % de 4 y 5. CES: % de 5 a 7.
   * null sin respuestas.
   */
  readonly score: number | null;
  /** Promedio del puntaje (null sin respuestas). */
  readonly average: number | null;
  /** Solo NPS. */
  readonly promoters: number | null;
  readonly passives: number | null;
  readonly detractors: number | null;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * Resumen de una encuesta (doc 07 §4.1, §5). Siempre con la cantidad de respuestas al lado: con
 * pocas el valor varía mucho (§4.5).
 */
export function scoreOf(type: SurveyType, counts: ScoreCounts): SurveyScore {
  let responses = 0;
  let sum = 0;
  let good = 0;
  let promoters = 0;
  let passives = 0;
  let detractors = 0;
  const { min, max } = SCALES[type];
  for (const [score, count] of counts) {
    if (score < min || score > max || count <= 0) continue;
    responses += count;
    sum += score * count;
    if (type === 'nps') {
      const category = npsCategoryOf(score);
      if (category === 'promoter') promoters += count;
      else if (category === 'passive') passives += count;
      else detractors += count;
    } else if ((type === 'csat' && score >= 4) || (type === 'ces' && score >= 5)) {
      good += count;
    }
  }
  if (responses === 0) {
    const none = type === 'nps' ? 0 : null;
    return { responses, score: null, average: null, promoters: none, passives: none, detractors: none };
  }
  const score =
    type === 'nps'
      ? Math.round(((promoters - detractors) / responses) * 100)
      : round1((good / responses) * 100);
  return {
    responses,
    score,
    average: Math.round((sum / responses) * 100) / 100,
    promoters: type === 'nps' ? promoters : null,
    passives: type === 'nps' ? passives : null,
    detractors: type === 'nps' ? detractors : null,
  };
}
