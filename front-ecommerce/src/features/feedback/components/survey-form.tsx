'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Button } from '@commerce/ui/components/button';
import { Textarea } from '@commerce/ui/components/textarea';
import { FormError } from '@/components/form-field';
import { type PublicSurveyDto, type SurveyAnswerResultDto } from '@/generated/store/model';
import { answerSurvey } from '../actions';

/**
 * Escala de la encuesta con el puntaje del correo ya marcado. No se envía sola al abrir el enlace
 * (los antivirus del correo abren los enlaces): la persona confirma con el botón.
 */
export function SurveyForm({
  token,
  survey,
  preset,
  labels,
}: {
  readonly token: string;
  readonly survey: PublicSurveyDto;
  readonly preset: number | null;
  readonly labels: { readonly min: string; readonly max: string };
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [score, setScore] = useState<number | null>(preset);
  const [comment, setComment] = useState('');
  const [answered, setAnswered] = useState<SurveyAnswerResultDto | null>(null);
  const values = Array.from(
    { length: survey.scale.max - survey.scale.min + 1 },
    (_, i) => survey.scale.min + i,
  );

  if (answered !== null) {
    return (
      <section aria-live="polite" className="space-y-2">
        <h2 className="text-xl font-semibold">¡Gracias por responder!</h2>
        {answered.nextStep === 'review' ? (
          <p>
            Nos alegra que te haya gustado. ¿Nos ayudas con una{' '}
            <Link href="/cuenta/resenas" className="underline">
              reseña de lo que compraste
            </Link>
            ?
          </p>
        ) : (
          <p className="text-muted-foreground">Tu opinión nos ayuda a mejorar.</p>
        )}
      </section>
    );
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (score === null) {
          setError('Elige un puntaje.');
          return;
        }
        startTransition(async () => {
          setError(null);
          const result = await answerSurvey(token, score, comment);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          setAnswered(result.data);
        });
      }}
    >
      <FormError message={error} />
      <fieldset>
        <legend className="font-medium">{survey.question}</legend>
        <div className="mt-3 flex flex-wrap gap-2">
          {values.map((value) => (
            <label
              key={value}
              className={`flex h-10 min-w-10 cursor-pointer items-center justify-center rounded-md border px-2 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
                score === value ? 'bg-primary text-primary-foreground' : 'hover:bg-accent'
              }`}
            >
              <input
                type="radio"
                name="puntaje"
                value={value}
                checked={score === value}
                onChange={() => setScore(value)}
                className="sr-only"
              />
              {value}
            </label>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-muted-foreground">
          <span>{labels.min}</span>
          <span>{labels.max}</span>
        </div>
      </fieldset>
      <div className="space-y-1">
        <label htmlFor="comentario" className="text-sm font-medium">
          {survey.commentQuestion ?? '¿Quieres contarnos el motivo?'} (opcional)
        </label>
        <Textarea
          id="comentario"
          rows={4}
          maxLength={2000}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
      </div>
      <Button type="submit" disabled={pending || score === null}>
        {pending ? 'Enviando…' : 'Enviar respuesta'}
      </Button>
    </form>
  );
}
