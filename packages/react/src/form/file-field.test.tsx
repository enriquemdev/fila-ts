// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('FileFieldControl in ResourceForm (WP2.7)', () => {
  it('uploads a file, renders preview, submits key, and removes it', async () => {
    const user = userEvent.setup();
    const uploadedKey = 'a'.repeat(43);
    const createdBodies: unknown[] = [];

    const createObjectUrl = vi.fn(() => 'blob:avatar-preview');
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: createObjectUrl, revokeObjectURL: revokeObjectUrl }),
    );

    server.use(
      http.post(`${API}/profiles/uploads/avatar`, async ({ request }) => {
        const contentType = request.headers.get('content-type') ?? '';
        expect(contentType).toContain('multipart/form-data');
        return HttpResponse.json(
          { key: uploadedKey, name: 'me.png', size: 16, type: 'image/png' },
          { status: 201 },
        );
      }),
      http.post(`${API}/profiles`, async ({ request }) => {
        const body = await request.json();
        createdBodies.push(body);
        return HttpResponse.json({ id: 1, ...(body as object) }, { status: 201 });
      }),
    );

    renderForm('create');
    await user.type(screen.getByLabelText('Name'), 'Ada');

    const input = screen.getByLabelText('Avatar') as HTMLInputElement;
    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'me.png', {
      type: 'image/png',
    });
    await user.upload(input, pngFile);

    // Preview appears with filename and image.
    expect(await screen.findByText('me.png')).toBeTruthy();
    const img = screen.getByRole('img', { name: 'me.png' }) as HTMLImageElement;
    expect(img.src).toBe('blob:avatar-preview');

    // Removing clears preview and revokes blob URL.
    await user.click(screen.getByRole('button', { name: 'Remove me.png' }));
    expect(screen.queryByText('me.png')).toBeNull();
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:avatar-preview');

    // Re-upload and submit form → sends the stored key.
    await user.upload(input, pngFile);
    expect(await screen.findByText('me.png')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(createdBodies).toEqual([{ name: 'Ada', avatar: uploadedKey }]);
    });
  });

  it('rejects oversized or wrong-type files before sending and surfaces server errors', async () => {
    const postSpy = vi.fn();
    server.use(
      http.post(`${API}/profiles/uploads/avatar`, () => {
        postSpy();
        return HttpResponse.json(
          {
            statusCode: 422,
            code: 'validation',
            message: 'Validation failed',
            errors: { avatar: ['File content does not match its declared type'] },
          },
          { status: 422 },
        );
      }),
    );

    renderForm('create');
    const input = screen.getByLabelText('Avatar') as HTMLInputElement;

    const tooBig = new File([new Uint8Array(2048)], 'big.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [tooBig] } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/exceeds maximum size/i);
    expect(postSpy).not.toHaveBeenCalled();

    const wrongType = new File(['hello'], 'note.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [wrongType] } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/not allowed/i);
    expect(postSpy).not.toHaveBeenCalled();

    const spoofed = new File(['not-a-png'], 'fake.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [spoofed] } });
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /does not match its declared type/i,
    );
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('loads persisted preview URL on edit and sends ?id= when replacing', async () => {
    const user = userEvent.setup();
    const existingKey = 'e'.repeat(43);
    const nextKey = 'n'.repeat(43);
    let capturedQueryId: string | null = null;

    server.use(
      http.get(`${API}/profiles/5`, () =>
        HttpResponse.json({ id: 5, name: 'Ada', avatar: existingKey }),
      ),
      http.get(`${API}/profiles/uploads/avatar`, ({ request }) => {
        const key = new URL(request.url).searchParams.get('key');
        expect(key).toBe(existingKey);
        return HttpResponse.json({ url: `/api/uploads/${existingKey}` });
      }),
      http.post(`${API}/profiles/uploads/avatar`, ({ request }) => {
        capturedQueryId = new URL(request.url).searchParams.get('id');
        return HttpResponse.json(
          { key: nextKey, name: 'next.png', size: 16, type: 'image/png' },
          { status: 201 },
        );
      }),
    );

    renderForm('edit', 5);
    const img = (await screen.findByRole('img', { name: 'Uploaded file' })) as HTMLImageElement;
    expect(img.src).toBe(`http://upload.fila.test/api/uploads/${existingKey}`);

    const input = screen.getByLabelText('Avatar') as HTMLInputElement;
    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'next.png', {
      type: 'image/png',
    });
    await user.upload(input, pngFile);
    expect(await screen.findByText('next.png')).toBeTruthy();
    expect(capturedQueryId).toBe('5');
  });
});
