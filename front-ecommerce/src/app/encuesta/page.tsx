import type { Metadata } from 'next';
import Link from 'next/link';
import { SurveyForm } from '@/features/feedback/components/survey-form';
import { presetScore, scaleLabels, surveyByToken } from '@/features/feedback/feedback';
import { formatDate } from '@/lib/format';
import { type SearchParams, param } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Encuesta', robots: { index: false }, referrer: 'no-referrer' };

export default async function SurveyPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  const query = await searchParams;
  const token = param(query, 'token');
  const survey = await surveyByToken(token);
  return (
    <div className="mx-auto max-w-xl space-y-4 py-6">
      {survey === null || token === undefined ? (
        <>
          <h1 className="text-2xl font-semibold">Encuesta</h1>
          <p>Este enlace no es válido. Revisa que lo hayas copiado completo del correo.</p>
          <Link href="/" className="underline">
            Ir a la tienda
          </Link>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold">{survey.name}</h1>
          {survey.status === 'answered' && <p>Ya respondiste esta encuesta. ¡Gracias!</p>}
          {survey.status === 'expired' && (
            <p>Esta encuesta venció el {formatDate(survey.expiresAt)}. ¡Gracias de todas formas!</p>
          )}
          {survey.status === 'open' && (
            <SurveyForm
              token={token}
              survey={survey}
              preset={presetScore(param(query, 'puntaje'), survey.scale)}
              labels={scaleLabels(survey.type)}
            />
          )}
        </>
      )}
    </div>
  );
}
