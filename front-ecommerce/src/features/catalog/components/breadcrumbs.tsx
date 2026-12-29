import Link from 'next/link';

export function Breadcrumbs({
  items,
}: {
  readonly items: readonly { readonly name: string; readonly href?: string }[];
}) {
  return (
    <nav aria-label="Migas de pan" className="mb-4 text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-1">
        <li>
          <Link href="/" className="hover:underline">
            Inicio
          </Link>
        </li>
        {items.map((item, index) => (
          <li key={`${item.name}-${index}`} className="flex items-center gap-1">
            <span aria-hidden>/</span>
            {item.href === undefined || index === items.length - 1 ? (
              <span
                aria-current={index === items.length - 1 ? 'page' : undefined}
                className="text-foreground"
              >
                {item.name}
              </span>
            ) : (
              <Link href={item.href} className="hover:underline">
                {item.name}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
