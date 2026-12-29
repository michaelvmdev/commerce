import type { Metadata } from 'next';
import { MyQuestionList } from '@/features/reviews/components/my-reviews';
import { shopFetch } from '@/lib/server/shop';
import { type CustomerQuestionDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Mis preguntas', robots: { index: false } };

export default async function MyQuestionsPage() {
  const questions = await shopFetch<CustomerQuestionDto[]>('/customers/me/questions', { auth: 'required' });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Mis preguntas</h1>
      <MyQuestionList questions={questions} />
    </div>
  );
}
