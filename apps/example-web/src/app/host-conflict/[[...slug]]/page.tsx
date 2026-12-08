import { FilaPage } from '@fila-ts/react';

export default function Page({ params }: PageProps<'/host-conflict/[[...slug]]'>) {
  return <FilaPage params={params} />;
}
