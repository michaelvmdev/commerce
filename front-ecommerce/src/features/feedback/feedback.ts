import { type PublicSurveyDto } from '@/generated/store/model';
import { ApiError } from '@/lib/api/problem';
import { shopFetch } from '@/lib/server/shop';

export const SURVEY_TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

/** La encuesta del enlace del correo, o null si el enlace no existe o no es válido. */
export async function surveyByToken(token: string | undefined): Promise<PublicSurveyDto | null> {
  if (token === undefined || !SURVEY_TOKEN.test(token)) return null;
  try {
    return await shopFetch<PublicSurveyDto>(`/store/surveys/${token}`, { auth: 'none', cartToken: null });
  } catch (error) {
    if (error instanceof ApiError && [400, 404, 422].includes(error.status)) return null;
    throw error;
  }
}

/** Puntaje preseleccionado desde el correo (`?puntaje=`), dentro de la escala; si no, null. */
export function presetScore(value: string | undefined, scale: { min: number; max: number }): number | null {
  if (value === undefined || !/^\d{1,2}$/.test(value)) return null;
  const score = Number(value);
  return score >= scale.min && score <= scale.max ? score : null;
}

/** Etiquetas de los extremos de la escala, como en el correo. */
export function scaleLabels(type: PublicSurveyDto['type']): { min: string; max: string } {
  switch (type) {
    case 'nps':
      return { min: 'Nada probable', max: 'Muy probable' };
    case 'ces':
      return { min: 'Muy difícil', max: 'Muy fácil' };
    default:
      return { min: 'Nada satisfecho', max: 'Muy satisfecho' };
  }
}
