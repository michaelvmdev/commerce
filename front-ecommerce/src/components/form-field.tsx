import { type FieldError, type UseFormRegisterReturn } from 'react-hook-form';
import { Input } from '@commerce/ui/components/input';

/** Campo con etiqueta, ayuda y error accesibles (`aria-invalid` + `aria-describedby`). */
export function Field({
  label,
  id,
  error,
  hint,
  registration,
  ...props
}: {
  readonly label: string;
  readonly id: string;
  readonly error?: FieldError | undefined;
  readonly hint?: string;
  readonly registration: UseFormRegisterReturn;
} & Omit<React.ComponentProps<'input'>, 'id'>) {
  const described = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        aria-invalid={error !== undefined}
        aria-describedby={described}
        {...registration}
        {...props}
      />
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error.message}
        </p>
      )}
    </div>
  );
}

/** Mensaje de error del formulario (lo que devolvió el backend). */
export function FormError({ message }: { readonly message: string | null }) {
  return (
    <div aria-live="polite">
      {message && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {message}
        </p>
      )}
    </div>
  );
}
