'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { formatDate } from '@/lib/format';
import { type CustomerQuestionDto, type CustomerReviewDto } from '@/generated/store/model';
import { deleteQuestion, deleteReview } from '../account-actions';
import { RatingStars } from '@/features/catalog/components/rating-stars';
import { ReviewFormView } from './review-form';

const STATUS: Record<string, string> = {
  pending: 'En revisión',
  approved: 'Publicada',
  rejected: 'No publicada',
  flagged: 'En revisión',
};

export function MyReviewList({ reviews }: { readonly reviews: readonly CustomerReviewDto[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (reviews.length === 0)
    return <p className="text-sm text-muted-foreground">Aún no escribiste reseñas.</p>;
  return (
    <ul className="space-y-3">
      {reviews.map((review) => (
        <li key={review.id} className="space-y-2 rounded-lg border p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link href={`/productos/${review.productSlug}`} className="font-medium hover:underline">
              {review.productTitle}
            </Link>
            <span className="text-xs text-muted-foreground">
              {STATUS[review.status] ?? review.status} · {formatDate(review.createdAt)}
            </span>
          </div>
          {editing === review.id ? (
            <ReviewFormView productId={review.productId} review={review} onDone={() => setEditing(null)} />
          ) : (
            <>
              <RatingStars value={review.rating} />
              {review.title && <p className="font-medium">{review.title}</p>}
              {review.body && <p className="whitespace-pre-line">{review.body}</p>}
              {review.rejectionReason && <p className="text-destructive">Motivo: {review.rejectionReason}</p>}
              {review.response && (
                <p className="rounded bg-muted p-2">
                  <span className="font-medium">Respuesta de la tienda:</span> {review.response.body}
                </p>
              )}
              <div className="flex gap-1">
                <Button size="sm" variant="outline" onClick={() => setEditing(review.id)}>
                  Editar
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const result = await deleteReview(review.id, review.version);
                      if (!result.ok) {
                        toast.error(result.message);
                        return;
                      }
                      toast.success('Reseña eliminada');
                      router.refresh();
                    })
                  }
                >
                  Eliminar
                </Button>
              </div>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function MyQuestionList({ questions }: { readonly questions: readonly CustomerQuestionDto[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (questions.length === 0)
    return <p className="text-sm text-muted-foreground">Aún no hiciste preguntas.</p>;
  return (
    <ul className="space-y-3">
      {questions.map((question) => (
        <li key={question.id} className="space-y-2 rounded-lg border p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link
              href={`/productos/${question.productSlug}#preguntas`}
              className="font-medium hover:underline"
            >
              {question.productTitle}
            </Link>
            <span className="text-xs text-muted-foreground">
              {question.status === 'approved'
                ? 'Publicada'
                : question.status === 'rejected'
                  ? 'No publicada'
                  : 'En revisión'}{' '}
              · {formatDate(question.createdAt)}
            </span>
          </div>
          <p>{question.body}</p>
          {question.rejectionReason && <p className="text-destructive">Motivo: {question.rejectionReason}</p>}
          {question.answers.map((answer) => (
            <p key={answer.id} className="rounded bg-muted p-2">
              <span className="font-medium">{answer.isStore ? 'Tienda' : answer.displayName}:</span>{' '}
              {answer.body}
            </p>
          ))}
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await deleteQuestion(question.id, question.version);
                if (!result.ok) {
                  toast.error(result.message);
                  return;
                }
                toast.success('Pregunta eliminada');
                router.refresh();
              })
            }
          >
            Eliminar
          </Button>
        </li>
      ))}
    </ul>
  );
}
