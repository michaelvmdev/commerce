import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-2xl font-semibold">No encontramos esta página</h1>
      <p className="mt-2 text-muted-foreground">
        Puede que el enlace haya cambiado o que el producto ya no esté a la venta.
      </p>
      <div className="mt-6 flex justify-center gap-3">
        <Link
          href="/"
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
        >
          Ir al inicio
        </Link>
        <Link href="/productos" className="rounded-md border px-4 py-2 text-sm font-medium">
          Ver productos
        </Link>
      </div>
    </div>
  );
}
