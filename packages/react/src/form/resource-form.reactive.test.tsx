// @vitest-environment jsdom
import { decimalString, defineResource } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaQueryClient, FilaPanel, FilaView, ResourceForm } from '../index.ts';

/** Reactive forms in the browser (WP2.4, docs/protocol.md §14): the same rules as the server. */
const API = 'http://form-reactive.fila.test/api/admin';

const router = vi.hoisted(() => ({ pathname: '/admin', go: vi.fn() }));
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

const KINDS = ['digital', 'physical'] as const;
const slugOf = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, '-') : null;

const gadgets = defineResource('gadgets', {
  model: 'Gadget',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    slug: z.string().nullable(),
    kind: z.enum(KINDS),
    shipping: z.string().nullable(),
    secret: z.string().nullable(),
    quantity: z.number().int(),
  }),
  input: z.object({
    name: z.string().min(2, 'Name is too short'),
    slug: z.string().nullish(),
    kind: z.enum(KINDS).default('physical'),
    shipping: z.string().nullish(),
    secret: z.string().nullish(),
    quantity: z.number().int().default(1),
  }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: {
    fields: [
      {
        type: 'text',
        name: 'name',
        afterStateUpdated: ({ state, set }) => set('slug', slugOf(state)),
      },
      { type: 'text', name: 'slug' },
      // Overrides the schema default (`physical`) in the form.
      { type: 'select', name: 'kind', default: 'digital' },
      {
        type: 'select',
        name: 'shipping',
        options: ({ get }) =>
          get('kind') === 'digital'
            ? [{ value: 'email', label: 'Email' }]
            : [
                { value: 'courier', label: 'Courier' },
                { value: 'pickup', label: 'Pickup' },
              ],
      },
      { type: 'text', name: 'secret' },
      // Computed from the defaults before it, in document order.
      {
        type: 'number',
        name: 'quantity',
        default: ({ get }) => (get('kind') === 'digital' ? 1 : 5),
      },
    ],
  },
});

const server = setupServer(
  http.get(`${API}/_me`, () => HttpResponse.json({ message: 'Not found' }, { status: 404 })),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  router.go.mockReset();
});
afterAll(() => server.close());

function renderRoute(slug: string[]) {
  router.pathname = `/admin/${slug.join('/')}`;
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel apiUrl={API} resources={[gadgets]} queryClient={createFilaQueryClient()}>
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

async function pick(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
}

const record = {
  id: 9,
  name: 'Old radio',
  slug: 'old-radio',
  kind: 'physical',
  shipping: 'courier',
  secret: 'x',
  quantity: 3,
};

describe('ResourceForm reactive rules (WP2.4)', () => {
  it('fills `default` values, static and computed from earlier ones, and sends them', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let posted: unknown;
    server.use(
      http.post(`${API}/gadgets`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 1, ...(posted as object) }, { status: 201 });
      }),
    );
    renderRoute(['gadgets', 'create']);

    expect((await screen.findByRole('combobox', { name: 'Kind' })).textContent).toContain(
      'Digital',
    );
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveProperty('value', '1');
    await user.type(screen.getByLabelText('Name'), 'Ebook');
    await pick(user, 'Shipping', 'Email');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(posted).toEqual({
        name: 'Ebook',
        slug: 'ebook',
        kind: 'digital',
        shipping: 'email',
        secret: null,
        quantity: 1,
      }),
    );
  });

  it('runs afterStateUpdated with set(): the field it sets follows the typed one', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderRoute(['gadgets', 'create']);
    await user.type(await screen.findByLabelText('Name'), 'Blue Widget');
    expect(screen.getByRole('textbox', { name: 'Slug' })).toHaveProperty('value', 'blue-widget');
  });

  it('computes options from another field and rejects a value left outside them', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let posted: unknown;
    server.use(
      http.post(`${API}/gadgets`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 2, ...(posted as object) }, { status: 201 });
      }),
    );
    renderRoute(['gadgets', 'create']);

    await user.type(await screen.findByLabelText('Name'), 'Lamp');
    await user.click(screen.getByRole('combobox', { name: 'Shipping' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'None',
      'Email',
    ]);
    await user.click(screen.getByRole('option', { name: 'Email' }));

    await pick(user, 'Kind', 'Physical');
    await user.click(screen.getByRole('combobox', { name: 'Shipping' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'None',
      'Courier',
      'Pickup',
    ]);
    await user.keyboard('{Escape}');

    // `email` is no longer an option: the client says so, as the server would (422).
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Invalid option')).toBeTruthy();
    expect(posted).toBeUndefined();

    await pick(user, 'Shipping', 'Courier');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posted).toMatchObject({ kind: 'physical', shipping: 'courier' }));
  });

  it('edit: a field denied by $abilities.fields is disabled and never sent; set() fields are', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let patched: unknown;
    server.use(
      http.get(`${API}/gadgets/9`, () =>
        HttpResponse.json({
          ...record,
          $abilities: {
            view: true,
            update: true,
            delete: true,
            actions: {},
            fields: { secret: false },
          },
        }),
      ),
      http.patch(`${API}/gadgets/9`, async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ ...record, ...(patched as object) });
      }),
    );
    renderRoute(['gadgets', '9', 'edit']);

    const secret = await screen.findByRole('textbox', { name: 'Secret' });
    expect(secret).toHaveProperty('disabled', true);
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'New radio');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual({ name: 'New radio', slug: 'new-radio' }));
  });

  it('create: a field denied by _me fields is disabled', async () => {
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: {},
          resources: {
            gadgets: {
              viewAny: true,
              create: true,
              deleteAny: true,
              actions: {},
              fields: { secret: false },
            },
          },
        }),
      ),
    );
    renderRoute(['gadgets', 'create']);
    const secret = await screen.findByRole('textbox', { name: 'Secret' });
    await waitFor(() => expect(secret).toHaveProperty('disabled', true));
  });

  it('edit: a field dirtied then hidden is omitted from the PATCH payload and its options update', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const isFree = (price: unknown) =>
      typeof price === 'string' && /^0+(?:\.0{1,2})?$/.test(price.trim());
    const items = defineResource('items', {
      model: 'Item',
      recordTitle: 'name',
      schema: z.object({
        id: z.number().int(),
        name: z.string(),
        price: decimalString(),
        active: z.boolean(),
        stock: z.number().int(),
      }),
      input: z.object({
        name: z.string().min(2),
        price: decimalString(),
        active: z.boolean().default(true),
        stock: z.number().int().min(0).default(0),
      }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name' },
          {
            type: 'number',
            name: 'price',
            afterStateUpdated: ({ state, set }) => {
              if (isFree(state)) set('active', false);
            },
          },
          {
            type: 'select',
            name: 'active',
            label: 'Status',
            options: ({ get }) =>
              isFree(get('price'))
                ? [{ value: false, label: 'Hidden' }]
                : [
                    { value: true, label: 'On sale' },
                    { value: false, label: 'Hidden' },
                  ],
          },
          { type: 'number', name: 'stock', visible: ({ get }) => !isFree(get('price')) },
        ],
      },
    });
    const stored = { id: 3, name: 'Mug', price: '9.50', active: true, stock: 5 };
    let patched: unknown;
    server.use(
      http.get(`${API}/items/3`, () => HttpResponse.json(stored)),
      http.patch(`${API}/items/3`, async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ ...stored, ...(patched as object) });
      }),
    );

    router.pathname = '/admin/items/3/edit';
    render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={[items]} queryClient={createFilaQueryClient()}>
          <FilaView slug={['items', '3', 'edit']} />
        </FilaPanel>
      </ThemeProvider>,
    );

    const stock = await screen.findByLabelText('Stock');
    await user.clear(stock);
    await user.type(stock, '99');

    // Open and close Status before narrowing its options (exercises Base UI's `onMapChange` race).
    const statusBox = screen.getByRole('combobox', { name: 'Status' });
    await user.click(statusBox);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'On sale',
      'Hidden',
    ]);
    await user.keyboard('{Escape}');

    const price = screen.getByLabelText('Price');
    await user.clear(price);
    await user.type(price, '0');

    expect(screen.queryByLabelText('Stock')).toBeNull();
    expect(statusBox.textContent).toContain('Hidden');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual({ price: '0', active: false }));
  });

  it('hiding a field with a client error clears its tab error badge and lets Create submit', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const reports = defineResource('reports', {
      model: 'Report',
      recordTitle: 'title',
      schema: z.object({
        id: z.number().int(),
        title: z.string(),
        needsNote: z.boolean(),
        note: z.string().nullable(),
      }),
      input: z.object({
        title: z.string().min(2),
        needsNote: z.boolean().default(false),
        note: z.string().min(5, 'Note is too short').nullish(),
      }),
      table: { columns: [{ type: 'text', field: 'title' }] },
      form: {
        schema: [
          {
            type: 'tabs',
            tabs: [
              {
                label: 'Main',
                schema: [
                  { type: 'text', name: 'title' },
                  { type: 'toggle', name: 'needsNote', label: 'Needs note' },
                  { type: 'text', name: 'note', visible: ({ get }) => get('needsNote') === true },
                ],
              },
            ],
          },
        ],
      },
    });
    let posted: unknown;
    server.use(
      http.post(`${API}/reports`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 1, ...(posted as object) }, { status: 201 });
      }),
    );

    router.pathname = '/admin/reports/create';
    render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={[reports]} queryClient={createFilaQueryClient()}>
          <FilaView slug={['reports', 'create']} />
        </FilaPanel>
      </ThemeProvider>,
    );

    await user.type(await screen.findByLabelText('Title'), 'Q1');
    await user.click(screen.getByRole('switch', { name: 'Needs note' }));
    await user.type(await screen.findByLabelText('Note'), 'ab');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const mainTab = screen.getByRole('tab', { name: /Main/ });
    expect(await screen.findByText('Note is too short')).toBeTruthy();
    expect(within(mainTab).getByLabelText('1 error')).toBeTruthy();

    // Hiding the errored field clears its error count immediately and unblocks Create.
    await user.click(screen.getByRole('switch', { name: 'Needs note' }));
    expect(within(mainTab).queryByLabelText(/error/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posted).toEqual({ title: 'Q1', needsNote: false }));
  });

  it('passes the caller `can` prop to `default` closures on the initial render', async () => {
    const gated = defineResource('gated', {
      model: 'Gated',
      recordTitle: 'label',
      schema: z.object({ id: z.number().int(), label: z.string() }),
      input: z.object({ label: z.string() }),
      table: { columns: [{ type: 'text', field: 'label' }] },
      form: {
        fields: [
          {
            type: 'text',
            name: 'label',
            default: ({ can }) => (can('delete') ? 'Privileged' : 'Standard'),
          },
        ],
      },
    });
    router.pathname = '/admin/gated/create';
    render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={[gated]} queryClient={createFilaQueryClient()}>
          <ResourceForm resource={gated} action="create" can={() => false} />
        </FilaPanel>
      </ThemeProvider>,
    );
    expect(await screen.findByRole('textbox', { name: 'Label' })).toHaveProperty(
      'value',
      'Standard',
    );
  });
});
