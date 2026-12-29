import type { Metadata } from 'next';
import Link from 'next/link';
import { Pagination } from '@/components/pagination';
import { productBySlug, productQuestions } from '@/features/catalog/catalog';
import { Breadcrumbs } from '@/features/catalog/components/breadcrumbs';
import { AskQuestionForm } from '@/features/reviews/components/question-forms';
import { QuestionList } from '@/features/reviews/components/question-list';
import { type SearchParams, hrefWith, pageParam, param } from '@/lib/search-params';

type Props = { readonly params: Promise<{ slug: string }>; readonly searchParams: Promise<SearchParams> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = await productBySlug((await params).slug, '/preguntas');
  return {
    title: `Preguntas sobre ${product.title}`,
    alternates: { canonical: `/productos/${product.slug}/preguntas` },
  };
}

export default async function QuestionsPage({ params, searchParams }: Props) {
  const product = await productBySlug((await params).slug, '/preguntas');
  const query = await searchParams;
  const sort = param(query, 'orden') === 'respondidas' ? 'answered' : 'recent';
  const questions = await productQuestions(product.slug, { page: pageParam(query), pageSize: 20, sort });
  const base = `/productos/${product.slug}/preguntas`;
  return (
    <>
      <Breadcrumbs
        items={[{ name: product.title, href: `/productos/${product.slug}` }, { name: 'Preguntas' }]}
      />
      <h1 id="preguntas" className="mb-4 text-2xl font-semibold">
        Preguntas sobre {product.title}
      </h1>
      <AskQuestionForm slug={product.slug} />
      <nav aria-label="Ordenar preguntas" className="mt-6 flex gap-2 text-sm">
        <Link
          href={base}
          aria-current={sort === 'recent' ? 'true' : undefined}
          className={`rounded-full border px-3 py-1 ${sort === 'recent' ? 'bg-primary text-primary-foreground' : ''}`}
        >
          Más recientes
        </Link>
        <Link
          href={hrefWith(base, { orden: 'respondidas' })}
          aria-current={sort === 'answered' ? 'true' : undefined}
          className={`rounded-full border px-3 py-1 ${sort === 'answered' ? 'bg-primary text-primary-foreground' : ''}`}
        >
          Con respuesta
        </Link>
      </nav>
      <QuestionList questions={questions.items} />
      <Pagination
        page={questions.page}
        pageSize={questions.pageSize}
        total={questions.total}
        hrefFor={(page) =>
          hrefWith(base, { orden: sort === 'answered' ? 'respondidas' : undefined, pagina: page })
        }
      />
    </>
  );
}
