import { Suspense } from 'react';
import { AdminPage } from './admin-page';

/**
 * Single catch-all for every admin page. The view is chosen from this route's own `params`, not
 * from Refine's `useResourceParams()`: with `cacheComponents` Next keeps previously visited pages
 * mounted but hidden, and Refine's hooks read the *current* pathname, so every hidden instance
 * would otherwise re-render as the current page.
 *
 * `params` is URL data, so it is read inside `<Suspense>`: the shell (sidebar, header) stays
 * instant and only the page body waits for it.
 */
export default function Page({ params }: PageProps<'/admin/[[...slug]]'>) {
  return (
    <Suspense fallback={null}>
      <ResolvedAdminPage params={params} />
    </Suspense>
  );
}

async function ResolvedAdminPage({ params }: Pick<PageProps<'/admin/[[...slug]]'>, 'params'>) {
  const { slug = [] } = await params;
  return <AdminPage slug={slug} />;
}
