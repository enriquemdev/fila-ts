import { AdminPage } from './admin-page';

/**
 * Single catch-all for every admin page. The view is chosen from this route's own `params`, not
 * from Refine's `useResourceParams()`: with `cacheComponents` Next keeps previously visited pages
 * mounted but hidden, and Refine's hooks read the *current* pathname, so every hidden instance
 * would otherwise re-render as the current page.
 */
export default async function Page({ params }: PageProps<'/admin/[[...slug]]'>) {
  const { slug = [] } = await params;
  return <AdminPage slug={slug} />;
}
