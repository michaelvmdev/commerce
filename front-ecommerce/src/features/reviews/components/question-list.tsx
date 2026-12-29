import { BadgeCheck, Store } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { type PublicQuestionDto } from '@/generated/store/model';
import { AnswerQuestionForm } from './question-forms';

export function QuestionList({ questions }: { readonly questions: readonly PublicQuestionDto[] }) {
  if (questions.length === 0)
    return <p className="text-sm text-muted-foreground">Nadie ha preguntado todavía.</p>;
  return (
    <ul className="divide-y">
      {questions.map((question) => (
        <li key={question.id} className="space-y-2 py-4">
          <p className="font-medium">
            <span className="sr-only">Pregunta: </span>
            {question.body}
          </p>
          <p className="text-xs text-muted-foreground">
            {question.displayName} · {formatDate(question.publishedAt)}
          </p>
          {question.answers.length > 0 && (
            <ul className="space-y-2 border-l-2 pl-4">
              {question.answers.map((answer) => (
                <li key={answer.id} className="text-sm">
                  <p className="whitespace-pre-line">{answer.body}</p>
                  <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    {answer.isStore ? (
                      <>
                        <Store className="size-3.5" aria-hidden /> Respuesta de la tienda
                      </>
                    ) : (
                      <>
                        {answer.displayName}
                        {answer.isVerifiedBuyer && (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <BadgeCheck className="size-3.5" aria-hidden /> Compró el producto
                          </span>
                        )}
                      </>
                    )}
                    {' · '}
                    {formatDate(answer.publishedAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <AnswerQuestionForm questionId={question.id} />
        </li>
      ))}
    </ul>
  );
}
