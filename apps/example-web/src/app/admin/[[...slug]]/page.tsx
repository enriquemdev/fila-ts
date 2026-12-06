import { FilaPage } from '@fila-ts/react';

/** One catch-all serves every page of the panel (list, create, show, edit, home, not found). */
export default function Page({ params }: PageProps<'/admin/[[...slug]]'>) {
  return <FilaPage params={params} />;
}
