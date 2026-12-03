import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto flex max-w-xl flex-1 flex-col justify-center gap-4 p-8">
      <h1 className="font-semibold text-2xl">fila-ts example</h1>
      <p className="text-muted-foreground">
        Host app for the fila-ts toolkit. The admin panel lives under{' '}
        <Link className="text-primary underline underline-offset-4" href="/admin">
          /admin
        </Link>
        .
      </p>
    </main>
  );
}
