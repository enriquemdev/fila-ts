// @vitest-environment jsdom
/**
 * Independent review of WP2.7 (docs/reviews/wp2.7.md), finding M5: the form can be submitted while
 * a file is still uploading, so the record is saved without it (the key arrives after the POST).
 */
import { defineResource } from '@fila-ts/core';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaQueryClient, FilaPanel, ResourceForm } from '../index.ts';

const API = 'http://upload.fila.test/api/admin';

const router = vi.hoisted(() => ({ pathname: '/admin/profiles/create', go: vi.fn() }));
vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: router.pathname, params: {} }),
    go: () => router.go,
    back: () => () => undefined,
    Link: ({
      to,
      ref,
      ...props
    }: { to: string; ref?: Ref<HTMLAnchorElement> } & ComponentProps<'a'>) => (
      <a href={to} ref={ref} data-router-link {...props} />
    ),
  },
}));

const profiles = defineResource('profiles', {
  model: 'Profile',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    avatar: z.string().nullable(),
  }),
  input: z.object({
    name: z.string().min(2),
    avatar: z.string().nullable().optional(),
  }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      {
        type: 'file',
        name: 'avatar',
        label: 'Avatar',
        accept: ['image/png', 'image/jpeg'],
        maxSize: 1024,
      },
    ],
  },
});

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  router.go.mockReset();
});
afterAll(() => server.close());

function renderForm(action: 'create' | 'edit', id?: number) {
  const queryClient = createFilaQueryClient();
  return render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <FilaPanel
        basePath="/admin"
        apiUrl={API}
        resources={[profiles]}
        abilities={false}
        queryClient={queryClient}
      >
        <ResourceForm resource={profiles} action={action} id={id} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('WP2.7 review: FileFieldControl in ResourceForm', () => {
  it.fails('M5: the form is not submitted while a file is still uploading', async () => {
    const user = userEvent.setup();
    const createdBodies: unknown[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:slow', revokeObjectURL: () => undefined }),
    );
    // A slow upload (msw cannot hold a multipart request open here): answered after 800 ms.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/profiles/uploads/avatar') && init?.method === 'POST') {
        await new Promise((resolve) => setTimeout(resolve, 800));
        return HttpResponse.json(
          { key: 's'.repeat(43), name: 'slow.png', size: 4, type: 'image/png' },
          { status: 201 },
        );
      }
      return realFetch(input, init);
    });
    server.use(
      http.post(`${API}/profiles`, async ({ request }) => {
        const body = await request.json();
        createdBodies.push(body);
        return HttpResponse.json({ id: 1, ...(body as object) }, { status: 201 });
      }),
    );

    renderForm('create');
    await user.type(screen.getByLabelText('Name'), 'Ada');
    const input = screen.getByLabelText('Avatar') as HTMLInputElement;
    await user.upload(
      input,
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'slow.png', { type: 'image/png' }),
    );
    expect(await screen.findByText('Uploading…')).toBeTruthy();

    // The upload is still in flight: submitting now must not save the record without the file.
    await user.click(screen.getByRole('button', { name: /create/i }));
    // Let the upload finish: the record must still not have been saved without the file.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    vi.stubGlobal('fetch', realFetch);
    expect(createdBodies.filter((body) => (body as { avatar?: unknown }).avatar == null)).toEqual(
      [],
    );
  });
});
