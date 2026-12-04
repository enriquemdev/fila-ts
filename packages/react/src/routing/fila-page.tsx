import { type ReactNode, Suspense } from 'react';
import { FilaView } from './fila-view.tsx';

export interface FilaPageProps {
  /** The catch-all route's `params` (`app/{basePath}/[[...slug]]/page.tsx`). */
  params: Promise<{ slug?: string[] }>;
  /** Shown while the params resolve. */
  fallback?: ReactNode;
}

/**
 * The page of a panel's catch-all route. Works as a Server Component (no `'use client'`):
 *
 * ```tsx
 * // app/admin/[[...slug]]/page.tsx
 * export default function Page({ params }: PageProps<'/admin/[[...slug]]'>) {
 *   return <FilaPage params={params} />;
 * }
 * ```
 *
 * `params` is URL data, so it is awaited inside `<Suspense>`: the layout (shell) renders at once
 * and only the page body waits. The view is picked from these params, not from Refine's current
 * pathname (docs/WORKPLAN.md §5, "Desviación WP0.2").
 */
export function FilaPage({ params, fallback = null }: FilaPageProps) {
  return (
    <Suspense fallback={fallback}>
      <ResolvedFilaPage params={params} />
    </Suspense>
  );
}

async function ResolvedFilaPage({ params }: Pick<FilaPageProps, 'params'>) {
  const { slug = [] } = await params;
  return <FilaView slug={slug} />;
}
