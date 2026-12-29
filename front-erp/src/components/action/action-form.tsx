'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  type Control,
  Controller,
  type FieldErrors,
  type Resolver,
  type UseFormRegister,
  useFieldArray,
  useForm,
} from 'react-hook-form';
import { toast } from 'sonner';
import { cn } from '@commerce/ui/lib/utils';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@commerce/ui/components/alert-dialog';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Label } from '@commerce/ui/components/label';
import { Textarea } from '@commerce/ui/components/textarea';
import { bffFetch } from '@/lib/api/bff-fetch';
import { ApiError, messageOf } from '@/lib/api/problem';
import { type Revealed, RevealDialog } from './reveal-dialog';
import {
  type FieldSpec,
  type FormValues,
  type RevealSpec,
  bodyOf,
  emptyRow,
  redirectTarget,
  routeOf,
  revealedValue,
  formDataOf,
  formPathOf,
  hasFiles,
  initialValues,
  keyOf,
  schemaFor,
  translateValidation,
} from './fields';

export interface ActionRequest {
  readonly api: 'erp' | 'store';
  readonly method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Ruta del backend sin `/api/v1` (p. ej. `/backoffice/complaints/<id>/close`). */
  readonly path: string;
  /** Lo que va siempre en el cuerpo además de los campos (p. ej. `version`). */
  readonly body?: Readonly<Record<string, unknown>>;
  /** Manda `Idempotency-Key` (una por apertura del formulario: un reintento no duplica). */
  readonly idempotent?: boolean;
  /** Acciones sin cuerpo (el backend no espera JSON). */
  readonly noBody?: boolean;
  /** Campos que van en la ruta como `{campo}` (p. ej. la categoría elegida) y no en el cuerpo. */
  readonly pathFields?: readonly string[];
}

export interface ActionFormProps {
  readonly request: ActionRequest;
  readonly fields?: readonly FieldSpec[];
  readonly submitLabel: string;
  /** Mensaje al terminar bien. */
  readonly success: string;
  /** A dónde ir al terminar, con `{campo}` de la respuesta; si no, se recarga la página. */
  readonly redirect?: string;
  /** Pide confirmar antes de enviar (acciones que no se deshacen). */
  readonly confirm?: { readonly title: string; readonly description: string };
  readonly destructive?: boolean;
  /** Muestra un dato de la respuesta una sola vez antes de recargar o ir a `redirect`. */
  readonly reveal?: RevealSpec;
  readonly onDone?: () => void;
  readonly onCancel?: () => void;
  /** Quien contiene el formulario muestra el dato (el formulario se cierra con `onDone`). */
  readonly onRevealed?: (revealed: Revealed) => void;
}

interface ServerFieldError {
  readonly field: string;
  readonly messages: readonly string[];
}

/** Mensaje de un error de la API; los conflictos de versión piden recargar. */
export function actionError(error: unknown): string {
  if (
    error instanceof ApiError &&
    (error.code?.endsWith('version_mismatch') || error.code?.endsWith('.stale'))
  ) {
    return 'Alguien cambió este registro mientras lo veías. Recarga la página para ver lo último.';
  }
  return messageOf(error);
}

export async function sendAction(
  request: ActionRequest,
  body: Record<string, unknown>,
  files: boolean,
  key: string,
) {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (request.idempotent) headers['idempotency-key'] = key;
  const { path, rest } = routeOf(request.path, request.pathFields ?? [], body);
  let payload: BodyInit | undefined;
  if (!request.noBody) {
    if (files) payload = formDataOf(rest);
    else {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(rest);
    }
  }
  return bffFetch<unknown>(`/api/${request.api}${path}`, {
    method: request.method ?? 'POST',
    headers,
    body: payload,
  });
}

/** Formulario de una acción del backend, declarado con `fields` (ver `fields.ts`). */
export function ActionForm({
  request,
  fields = [],
  submitLabel,
  success,
  redirect,
  confirm,
  destructive,
  reveal,
  onDone,
  onCancel,
  onRevealed,
}: ActionFormProps) {
  const router = useRouter();
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<readonly string[]>([]);
  const [pending, setPending] = useState<FormValues | null>(null);
  const resolver = useMemo(() => zodResolver(schemaFor(fields)) as unknown as Resolver<FormValues>, [fields]);
  const form = useForm<FormValues>({ defaultValues: initialValues(fields), resolver });
  const busy = form.formState.isSubmitting;

  const send = async (values: FormValues) => {
    setError(null);
    setDetails([]);
    try {
      const response = await sendAction(
        request,
        bodyOf(fields, values, request.body),
        hasFiles(fields),
        idempotencyKey,
      );
      toast.success(success);
      const target = redirectTarget(redirect, response);
      const go = () => {
        if (target !== null) router.push(target);
        else router.refresh();
      };
      const value = revealedValue(reveal, response);
      if (value !== null && onRevealed) onRevealed({ value, go });
      else if (value !== null) setRevealed({ value, go });
      onDone?.();
      if (value === null) go();
    } catch (failure) {
      const fieldErrors =
        failure instanceof ApiError ? (failure.problem.errors as ServerFieldError[] | undefined) : undefined;
      const loose: string[] = [];
      for (const item of fieldErrors ?? []) {
        const path = formPathOf(fields, item.field);
        if (path === null) loose.push(`${item.field}: ${item.messages.map(translateValidation).join(', ')}`);
        else
          form.setError(path, { type: 'server', message: item.messages.map(translateValidation).join(', ') });
      }
      setError(actionError(failure));
      setDetails(loose);
    }
  };

  const submit = form.handleSubmit(async (values) => {
    if (confirm) setPending(values);
    else await send(values);
  });

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
      {error !== null && (
        <Alert variant="destructive">
          <AlertDescription>
            {error}
            {details.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            )}
          </AlertDescription>
        </Alert>
      )}
      {fields.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {fields.map((field, index) => (
            <Field
              key={field.name}
              field={field}
              name={keyOf(index)}
              register={form.register}
              control={form.control}
              errors={form.formState.errors}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
        )}
        <Button
          type="submit"
          variant={destructive ? 'destructive' : 'default'}
          disabled={busy || pending !== null}
        >
          {busy ? 'Enviando…' : submitLabel}
        </Button>
      </div>
      {confirm && (
        <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
              <AlertDialogDescription>{confirm.description}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                className={cn(destructive && 'bg-destructive text-white hover:bg-destructive/90')}
                onClick={() => {
                  const values = pending;
                  setPending(null);
                  if (values !== null) void send(values);
                }}
              >
                {submitLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {reveal && <RevealDialog reveal={reveal} revealed={revealed} onClose={() => setRevealed(null)} />}
    </form>
  );
}

function errorAt(errors: FieldErrors<FormValues>, name: string): string | undefined {
  let node: unknown = errors;
  for (const part of name.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  const message =
    typeof node === 'object' && node !== null ? (node as { message?: unknown }).message : undefined;
  if (typeof message === 'string') return message;
  const root =
    typeof node === 'object' && node !== null ? (node as { root?: { message?: unknown } }).root : undefined;
  return typeof root?.message === 'string' ? root.message : undefined;
}

const INPUT_TYPES: Partial<Record<NonNullable<FieldSpec['kind']>, string>> = {
  email: 'email',
  date: 'date',
  datetime: 'datetime-local',
  month: 'month',
};

const DECIMAL_KINDS = new Set(['number', 'integer', 'money']);

interface FieldProps {
  readonly field: FieldSpec;
  readonly name: string;
  readonly register: UseFormRegister<FormValues>;
  readonly control: Control<FormValues>;
  readonly errors: FieldErrors<FormValues>;
  readonly compact?: boolean;
}

function Field({ field, name, register, control, errors, compact }: FieldProps) {
  const kind = field.kind ?? 'text';
  const id = `field-${name}`;
  const error = errorAt(errors, name);
  const describedBy = error ? `${id}-error` : field.help ? `${id}-help` : undefined;
  const wide =
    field.wide ||
    kind === 'textarea' ||
    kind === 'json' ||
    kind === 'lines' ||
    kind === 'list' ||
    kind === 'pairs';
  const label = (
    <Label htmlFor={id} className={cn(compact && 'sr-only')}>
      {field.label}
      {field.required && <span className="text-destructive"> *</span>}
    </Label>
  );
  const common = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy };

  if (kind === 'lines') return <LinesField {...{ field, name, register, control, errors }} />;

  let input;
  if (kind === 'checkbox') {
    return (
      <div className={cn('flex items-center gap-2', !compact && 'sm:col-span-2')}>
        <input type="checkbox" className="size-4 accent-primary" {...common} {...register(name)} />
        <Label htmlFor={id}>{field.label}</Label>
        {field.help && (
          <span id={`${id}-help`} className="text-xs text-muted-foreground">
            {field.help}
          </span>
        )}
      </div>
    );
  }
  if (kind === 'multiselect') {
    return (
      <fieldset className={cn('grid gap-1.5', !compact && 'sm:col-span-2')} aria-describedby={describedBy}>
        <legend className="mb-1 text-sm font-medium">
          {field.label}
          {field.required && <span className="text-destructive"> *</span>}
        </legend>
        <div className="grid max-h-48 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
          {field.options?.map((option) => (
            <label key={option.value} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                value={option.value}
                className="size-4 accent-primary"
                {...register(name)}
              />
              {option.label}
            </label>
          ))}
        </div>
        {error ? (
          <p id={`${id}-error`} className="text-xs text-destructive">
            {error}
          </p>
        ) : (
          field.help && (
            <p id={`${id}-help`} className="text-xs text-muted-foreground">
              {field.help}
            </p>
          )
        )}
      </fieldset>
    );
  }
  if (kind === 'select') {
    input = (
      <select
        {...common}
        {...register(name)}
        {...(field.readOnly ? { tabIndex: -1, 'aria-readonly': true } : {})}
        className={cn(
          'h-9 w-full rounded-md border bg-background px-2 text-sm aria-invalid:border-destructive',
          field.readOnly && 'pointer-events-none appearance-none bg-muted',
        )}
      >
        <option value="">{field.required ? 'Elige una opción' : '—'}</option>
        {field.options?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  } else if (kind === 'textarea' || kind === 'json' || kind === 'list') {
    input = (
      <Textarea
        {...common}
        {...register(name)}
        placeholder={field.placeholder ?? (kind === 'list' ? 'Uno por línea' : undefined)}
        className={cn(kind === 'json' && 'min-h-40 font-mono text-xs')}
      />
    );
  } else if (kind === 'file') {
    input = (
      <Controlled
        name={name}
        control={control}
        id={id}
        accept={field.accept}
        describedBy={describedBy}
        invalid={!!error}
      />
    );
  } else {
    const listId = field.suggestions ? `${id}-list` : undefined;
    input = (
      <>
        <Input
          {...common}
          {...register(name)}
          type={INPUT_TYPES[kind] ?? 'text'}
          inputMode={DECIMAL_KINDS.has(kind) ? 'decimal' : undefined}
          placeholder={
            field.placeholder ??
            (kind === 'money' ? '0.00' : kind === 'pairs' ? 'Talla: M, Color: Rojo' : undefined)
          }
          list={listId}
          autoComplete="off"
        />
        {field.suggestions && (
          <datalist id={listId}>
            {field.suggestions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </datalist>
        )}
      </>
    );
  }
  return (
    <div className={cn('grid content-start gap-1.5', wide && !compact && 'sm:col-span-2')}>
      {label}
      {kind === 'money' && !compact ? (
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">S/</span>
          {input}
        </div>
      ) : (
        input
      )}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        field.help &&
        !compact && (
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {field.help}
          </p>
        )
      )}
    </div>
  );
}

/** Archivo: RHF no guarda un `File` con `register`, así que va con `Controller`. */
function Controlled({
  name,
  control,
  id,
  accept,
  describedBy,
  invalid,
}: {
  readonly name: string;
  readonly control: Control<FormValues>;
  readonly id: string;
  readonly accept?: string;
  readonly describedBy?: string;
  readonly invalid: boolean;
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => (
        <Input
          id={id}
          type="file"
          accept={accept}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          name={field.name}
          ref={field.ref}
          onBlur={field.onBlur}
          onChange={(event) => field.onChange(event.target.files?.[0] ?? null)}
        />
      )}
    />
  );
}

function LinesField({ field, name, register, control, errors }: Omit<FieldProps, 'compact'>) {
  const { fields: rows, append, remove } = useFieldArray({ control, name: name as never });
  const subfields = field.fields ?? [];
  const error = errorAt(errors, name);
  return (
    <fieldset className="grid gap-2 sm:col-span-2">
      <legend className="mb-1 text-sm font-medium">
        {field.label}
        {field.required && <span className="text-destructive"> *</span>}
      </legend>
      {field.help && <p className="text-xs text-muted-foreground">{field.help}</p>}
      <div className="grid gap-2 overflow-x-auto">
        {rows.length > 0 && (
          <div
            className="grid items-end gap-2 text-xs text-muted-foreground"
            style={{ gridTemplateColumns: `repeat(${subfields.length}, minmax(8rem, 1fr)) 2.5rem` }}
          >
            {subfields.map((sub) => (
              <span key={sub.name}>
                {sub.label}
                {sub.required && <span className="text-destructive"> *</span>}
              </span>
            ))}
            <span />
          </div>
        )}
        {rows.map((row, rowIndex) => (
          <div
            key={row.id}
            className="grid items-start gap-2"
            style={{ gridTemplateColumns: `repeat(${subfields.length}, minmax(8rem, 1fr)) 2.5rem` }}
          >
            {subfields.map((sub, subIndex) => (
              <Field
                key={sub.name}
                field={sub}
                name={`${name}.${rowIndex}.${keyOf(subIndex)}`}
                register={register}
                control={control}
                errors={errors}
                compact
              />
            ))}
            {field.fixedRows ? (
              <span />
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Quitar la línea ${rowIndex + 1}`}
                onClick={() => remove(rowIndex)}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        ))}
      </div>
      {!field.fixedRows && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => append(emptyRow(field) as never)}
        >
          <Plus className="size-4" aria-hidden />
          Agregar línea
        </Button>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </fieldset>
  );
}
