import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';

/** Paginación por enlaces (sirve sin JavaScript y la indexan los buscadores). */
export function Pagination({
  page,
  pageSize,
  total,
  hrefFor,
}: {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly hrefFor: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const from = Math.max(1, page - 2);
  const to = Math.min(pages, page + 2);
  const numbers = Array.from({ length: to - from + 1 }, (_, index) => from + index);
  const item = 'flex h-9 min-w-9 items-center justify-center rounded-md border px-3 text-sm';
  return (
    <nav aria-label="Paginación" className="mt-8 flex flex-wrap items-center justify-center gap-1">
      {page > 1 && (
        <Link href={hrefFor(page - 1)} className={`${item} hover:bg-accent`} rel="prev">
          <ChevronLeft className="size-4" aria-hidden />
          <span className="sr-only">Página anterior</span>
        </Link>
      )}
      {numbers.map((number) =>
        number === page ? (
          <span key={number} aria-current="page" className={`${item} bg-primary text-primary-foreground`}>
            {number}
          </span>
        ) : (
          <Link key={number} href={hrefFor(number)} className={`${item} hover:bg-accent`}>
            {number}
          </Link>
        ),
      )}
      {page < pages && (
        <Link href={hrefFor(page + 1)} className={`${item} hover:bg-accent`} rel="next">
          <span className="sr-only">Página siguiente</span>
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      )}
    </nav>
  );
}
