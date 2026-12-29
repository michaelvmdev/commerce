'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Star } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Textarea } from '@commerce/ui/components/textarea';
import { cn } from '@commerce/ui/lib/utils';
import { FormError } from '@/components/form-field';
import { type CustomerReviewDto } from '@/generated/store/model';
import { editReview, writeReview } from '../account-actions';
import { ASPECT_LABELS, FIT_LABELS } from '../labels';
import { type ReviewForm, reviewSchema } from '../review-schema';

function StarInput({
  value,
  onChange,
  label,
  id,
}: {
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly label: string;
  readonly id: string;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium" id={id}>
        {label}
      </legend>
      <div className="flex gap-1" role="radiogroup" aria-labelledby={id}>
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            role="radio"
            aria-checked={value === star}
            aria-label={`${star} de 5`}
            onClick={() => onChange(star)}
            className="rounded p-0.5 focus-visible:outline-2"
          >
            <Star
              className={cn(
                'size-6',
                star <= value ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground',
              )}
              aria-hidden
            />
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function ReviewFormView({
  productId,
  review,
  onDone,
}: {
  readonly productId: string;
  readonly review?: CustomerReviewDto;
  readonly onDone?: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const aspect = (name: string) => review?.aspects.find((item) => item.aspect === name)?.rating ?? 0;
  const form = useForm<ReviewForm>({
    resolver: zodResolver(reviewSchema),
    defaultValues: {
      rating: review?.rating ?? 0,
      title: review?.title ?? '',
      body: review?.body ?? '',
      fit: review?.fit ?? '',
      wouldRecommend:
        review?.wouldRecommend === null || review?.wouldRecommend === undefined
          ? ''
          : review.wouldRecommend
            ? 'yes'
            : 'no',
      aspects: { quality: aspect('quality'), value: aspect('value'), comfort: aspect('comfort') },
    },
  });
  const errors = form.formState.errors;
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = review
            ? await editReview(review.id, review.version, values)
            : await writeReview(productId, values);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          toast.success(
            result.data.status === 'approved'
              ? 'Reseña publicada'
              : 'Gracias: la publicamos cuando la revisemos',
          );
          onDone?.();
          router.replace('/cuenta/resenas');
          router.refresh();
        }),
      )}
    >
      <FormError message={error} />
      <Controller
        control={form.control}
        name="rating"
        render={({ field }) => (
          <StarInput
            id={`calificacion-${productId}`}
            label="Tu calificación"
            value={field.value}
            onChange={field.onChange}
          />
        )}
      />
      {errors.rating && <p className="text-xs text-destructive">{errors.rating.message}</p>}
      <div className="space-y-1">
        <label htmlFor={`titulo-${productId}`} className="text-sm font-medium">
          Título (opcional)
        </label>
        <Input id={`titulo-${productId}`} maxLength={160} {...form.register('title')} />
      </div>
      <div className="space-y-1">
        <label htmlFor={`texto-${productId}`} className="text-sm font-medium">
          Tu opinión (opcional)
        </label>
        <Textarea
          id={`texto-${productId}`}
          rows={5}
          maxLength={5000}
          aria-invalid={errors.body !== undefined}
          {...form.register('body')}
        />
        {errors.body && <p className="text-xs text-destructive">{errors.body.message}</p>}
        <p className="text-xs text-muted-foreground">
          No incluyas datos personales (teléfonos, correos, direcciones).
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`talla-${productId}`} className="text-sm font-medium">
            ¿Cómo te quedó? (opcional)
          </label>
          <select
            id={`talla-${productId}`}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            {...form.register('fit')}
          >
            <option value="">No aplica</option>
            {Object.entries(FIT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor={`recomienda-${productId}`} className="text-sm font-medium">
            ¿Lo recomendarías?
          </label>
          <select
            id={`recomienda-${productId}`}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            {...form.register('wouldRecommend')}
          >
            <option value="">Prefiero no decir</option>
            <option value="yes">Sí</option>
            <option value="no">No</option>
          </select>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {(Object.keys(ASPECT_LABELS) as (keyof typeof ASPECT_LABELS)[]).map((name) => (
          <Controller
            key={name}
            control={form.control}
            name={`aspects.${name}`}
            render={({ field }) => (
              <StarInput
                id={`aspecto-${name}-${productId}`}
                label={`${ASPECT_LABELS[name]} (opcional)`}
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
        ))}
      </div>
      <Button type="submit" disabled={pending}>
        {review ? 'Guardar cambios' : 'Publicar reseña'}
      </Button>
    </form>
  );
}
