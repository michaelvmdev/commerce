'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Textarea } from '@commerce/ui/components/textarea';
import { FormError } from '@/components/form-field';
import { replyAsGuest, replyToTicket } from '../actions';

export type ReplyTarget =
  | { readonly kind: 'customer'; readonly ticketId: string }
  | { readonly kind: 'guest'; readonly token: string };

export function TicketReplyForm({ target }: { readonly target: ReplyTarget }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          setError(null);
          const result =
            target.kind === 'customer'
              ? await replyToTicket(target.ticketId, body)
              : await replyAsGuest(target.token, body);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          setBody('');
          toast.success('Mensaje enviado');
          router.refresh();
        });
      }}
    >
      <FormError message={error} />
      <label htmlFor="respuesta" className="text-sm font-medium">
        Responder
      </label>
      <Textarea
        id="respuesta"
        rows={4}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        maxLength={10_000}
      />
      <Button type="submit" disabled={pending || body.trim() === ''}>
        {pending ? 'Enviando…' : 'Enviar'}
      </Button>
    </form>
  );
}
