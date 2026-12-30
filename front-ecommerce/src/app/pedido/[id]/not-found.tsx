import Link from 'next/link';

/** Pedido inexistente o sin acceso desde este navegador: lleva al seguimiento por número y correo. */
export default function OrderNotFound() {
  return (
    <div className="mx-auto max-w-md space-y-4 py-12 text-center">
      <h1 className="text-2xl font-semibold">No pudimos abrir este pedido</h1>
      <p className="text-sm text-muted-foreground">
        Si compraste sin cuenta, búscalo con el número de pedido y el correo que usaste. Si lo hiciste con tu
        cuenta, inicia sesión.
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Link
          href="/seguimiento"
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
        >
          Buscar mi pedido
        </Link>
        <Link href="/ingresar?next=%2Fcuenta%2Fpedidos" className="rounded-md border px-4 py-2 text-sm">
          Iniciar sesión
        </Link>
      </div>
    </div>
  );
}
