'use client';

import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Textarea } from '@commerce/ui/components/textarea';
import { useLoginRedirect } from '@/lib/use-login-redirect';
import { answerQuestion, askQuestion } from '../actions';

export function AskQuestionForm({ slug }: { readonly slug: string }) {
  const toLogin = useLoginRedirect('#preguntas');
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();
  if (sent) {
    return (
      <p className="rounded-md bg-muted p-3 text-sm" role="status">
        Recibimos tu pregunta. La publicaremos cuando la revisemos y te avisaremos por correo cuando tenga
        respuesta.
      </p>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await askQuestion(slug, text);
          if (!result.ok) {
            if (result.loginRequired) toLogin();
            else toast.error(result.message);
            return;
          }
          setSent(true);
        });
      }}
    >
      <label htmlFor="nueva-pregunta" className="text-sm font-medium">
        ¿Tienes una pregunta sobre este producto?
      </label>
      <Textarea
        id="nueva-pregunta"
        value={text}
        minLength={10}
        maxLength={500}
        required
        placeholder="Escribe tu pregunta (sin datos personales)"
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{text.trim().length}/500 · Necesitas una cuenta.</span>
        <Button type="submit" size="sm" disabled={pending || text.trim().length < 10}>
          Preguntar
        </Button>
      </div>
    </form>
  );
}

export function AnswerQuestionForm({ questionId }: { readonly questionId: string }) {
  const toLogin = useLoginRedirect('#preguntas');
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();
  if (sent)
    return (
      <p className="text-xs text-muted-foreground" role="status">
        Gracias: publicaremos tu respuesta cuando la revisemos.
      </p>
    );
  if (!open) {
    return (
      <button type="button" className="text-xs underline" onClick={() => setOpen(true)}>
        ¿Lo compraste? Responde
      </button>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await answerQuestion(questionId, text);
          if (!result.ok) {
            if (result.loginRequired) toLogin();
            else toast.error(result.message);
            return;
          }
          setSent(true);
        });
      }}
    >
      <label className="sr-only" htmlFor={`respuesta-${questionId}`}>
        Tu respuesta
      </label>
      <Textarea
        id={`respuesta-${questionId}`}
        value={text}
        maxLength={2000}
        required
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || text.trim().length < 2}>
          Enviar respuesta
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
