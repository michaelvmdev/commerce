'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@commerce/ui/components/dialog';
import { Field, FormError } from '@/components/form-field';
import { UbigeoPicker } from '@/components/ubigeo-picker';
import { type AddressResponseDto } from '@/generated/store/model';
import { deleteAddress, makeDefaultAddress, saveAddress } from '../account-actions';
import { placeName } from '@/lib/peru';
import { type AddressForm, addressSchema } from '../schemas';

function AddressDialog({
  address,
  open,
  onClose,
}: {
  readonly address: AddressResponseDto | null;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<AddressForm>({
    resolver: zodResolver(addressSchema),
    defaultValues: {
      label: address?.label ?? '',
      recipientName: address?.recipientName ?? '',
      phone: address?.phone ?? '',
      ubigeoCode: address?.ubigeo.code ?? '',
      addressLine1: address?.addressLine1 ?? '',
      addressLine2: address?.addressLine2 ?? '',
      reference: address?.reference ?? '',
      makeDefaultShipping: address?.isDefaultShipping ?? false,
    },
  });
  const errors = form.formState.errors;
  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{address === null ? 'Nueva dirección' : 'Editar dirección'}</DialogTitle>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={form.handleSubmit((values) =>
            startTransition(async () => {
              setError(null);
              const result = await saveAddress(values, address?.id);
              if (!result.ok) {
                setError(result.message);
                return;
              }
              toast.success('Dirección guardada');
              onClose();
              router.refresh();
            }),
          )}
        >
          <FormError message={error} />
          <Field
            label="Nombre de la dirección (opcional)"
            id="etiqueta"
            placeholder="Casa, oficina…"
            registration={form.register('label')}
            error={errors.label}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Quién recibe"
              id="recibe"
              autoComplete="name"
              registration={form.register('recipientName')}
              error={errors.recipientName}
            />
            <Field
              label="Celular"
              id="celular-direccion"
              type="tel"
              autoComplete="tel"
              registration={form.register('phone')}
              error={errors.phone}
            />
          </div>
          <UbigeoPicker
            value={address?.ubigeo.code ?? null}
            idPrefix="direccion"
            onChange={(code) =>
              form.setValue('ubigeoCode', code ?? '', { shouldValidate: form.formState.isSubmitted })
            }
          />
          {errors.ubigeoCode && <p className="text-xs text-destructive">{errors.ubigeoCode.message}</p>}
          <Field
            label="Dirección"
            id="linea1"
            autoComplete="address-line1"
            placeholder="Av. Larco 123"
            registration={form.register('addressLine1')}
            error={errors.addressLine1}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Dpto., piso, interior (opcional)"
              id="linea2"
              autoComplete="address-line2"
              registration={form.register('addressLine2')}
              error={errors.addressLine2}
            />
            <Field
              label="Referencia (opcional)"
              id="referencia-direccion"
              registration={form.register('reference')}
              error={errors.reference}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" {...form.register('makeDefaultShipping')} /> Usar como
            dirección principal de envío
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={pending}>
              Guardar
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AddressBook({ addresses }: { readonly addresses: readonly AddressResponseDto[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<AddressResponseDto | null | 'new'>(null);
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<{ ok: boolean; message?: string }>, success: string) =>
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(result.message ?? 'No se pudo completar.');
        return;
      }
      toast.success(success);
      router.refresh();
    });

  return (
    <div className="space-y-4">
      <Button onClick={() => setEditing('new')}>
        <Plus className="size-4" aria-hidden /> Agregar dirección
      </Button>
      {addresses.length === 0 ? (
        <p className="text-sm text-muted-foreground">Todavía no guardaste direcciones.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {addresses.map((address) => (
            <li key={address.id} className="space-y-2 rounded-lg border p-4 text-sm">
              <p className="flex items-center gap-2 font-medium">
                {address.label ?? address.recipientName}
                {address.isDefaultShipping && (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Principal</span>
                )}
              </p>
              <p>
                {address.addressLine1}
                {address.addressLine2 ? `, ${address.addressLine2}` : ''}
              </p>
              <p>
                {placeName(address.ubigeo.district)}, {placeName(address.ubigeo.province)},{' '}
                {placeName(address.ubigeo.department)}
              </p>
              <p className="text-muted-foreground">
                {address.recipientName} · {address.phone}
              </p>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="outline" onClick={() => setEditing(address)}>
                  <Pencil className="size-3.5" aria-hidden /> Editar
                </Button>
                {!address.isDefaultShipping && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => run(() => makeDefaultAddress(address.id), 'Dirección principal cambiada')}
                  >
                    <Star className="size-3.5" aria-hidden /> Hacer principal
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Eliminar ${address.label ?? address.addressLine1}`}
                  disabled={pending}
                  onClick={() => run(() => deleteAddress(address.id), 'Dirección eliminada')}
                >
                  <Trash2 className="size-3.5" aria-hidden /> Eliminar
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing !== null && (
        <AddressDialog
          key={editing === 'new' ? 'new' : editing.id}
          address={editing === 'new' ? null : editing}
          open
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
