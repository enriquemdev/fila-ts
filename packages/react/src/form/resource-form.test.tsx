// @vitest-environment jsdom
import { belongsTo, decimalString, defineResource, INT32_MAX } from '@fila-ts/core';
import { type NotificationProvider, useWarnAboutChange } from '@refinedev/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaQueryClient, FilaPanel, FilaView, ResourceForm } from '../index.ts';

const API = 'http://form.fila.test/api/admin';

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

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
  input: z.object({ name: z.string().min(2), email: z.email() }),
  table: {
    columns: [{ type: 'text', field: 'name' }],
    search: ['name', 'email'],
  },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
    ],
  },
});

const unsplitTags = defineResource('tags', {
  model: 'Tag',
  recordTitle: 'label',
  schema: z.object({ id: z.number().int(), label: z.string() }),
  input: z.object({ label: z.string().min(1) }),
  table: {
    columns: [{ type: 'text', field: 'label' }],
    search: ['label'],
    splitSearchTerms: false,
  },
  form: { fields: [{ type: 'text', name: 'label' }] },
});

const ORDER_STATUSES = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'] as const;

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(ORDER_STATUSES),
    customerId: z.number().int(),
    tagId: z.number().int().nullable(),
    total: decimalString(),
    quantity: z.number().int(),
    expedited: z.boolean(),
    dueDate: z.iso.date().nullable(),
    notes: z.string().nullable(),
  }),
  input: z.object({
    reference: z
      .string({ error: 'Reference is required' })
      .trim()
      .toUpperCase()
      .min(3, 'Reference must have at least 3 characters')
      .max(50),
    status: z.enum(ORDER_STATUSES).default('pending'),
    customerId: customers.id.schema,
    tagId: unsplitTags.id.schema.nullable().default(null),
    total: decimalString().regex(/^\d{1,10}(?:\.\d{1,2})?$/, 'Enter an amount such as 120.50'),
    quantity: z
      .number({ error: 'Quantity must be a number' })
      .int()
      .min(1)
      .max(INT32_MAX)
      .default(1),
    expedited: z.boolean().default(false),
    dueDate: z.iso.date().nullable().default(null),
    notes: z
      .string()
      .trim()
      .max(500)
      .nullish()
      .transform((v) => v || null),
  }),
  relations: {
    customer: belongsTo(() => customers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchable: ['name', 'email'],
    }),
    tag: belongsTo(() => unsplitTags, {
      foreignKey: 'tagId',
      titleAttribute: 'label',
      searchable: ['label'],
    }),
  },
  table: {
    columns: [{ type: 'text', field: 'reference' }],
    search: ['reference'],
  },
  form: {
    fields: [
      { type: 'text', name: 'reference', placeholder: 'ORD-0001' },
      {
        type: 'belongsTo',
        name: 'customerId',
        relation: 'customer',
        searchable: true,
        label: 'Customer',
      },
      { type: 'belongsTo', name: 'tagId', relation: 'tag', searchable: true, label: 'Tag' },
      { type: 'select', name: 'status' },
      { type: 'number', name: 'total', min: 0, step: 0.01 },
      { type: 'number', name: 'quantity', min: 1, step: 1 },
      { type: 'toggle', name: 'expedited', helperText: 'Ship within 24 hours' },
      { type: 'date', name: 'dueDate', label: 'Due date' },
      { type: 'textarea', name: 'notes', rows: 3 },
    ],
  },
});

const resources = [customers, unsplitTags, orders];
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  router.go.mockReset();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function WarnProbe() {
  const { warnWhen } = useWarnAboutChange();
  return <output data-testid="warn-when">{String(warnWhen)}</output>;
}

function renderRoute(slug: string[], notificationProvider?: NotificationProvider) {
  router.pathname = `/admin/${slug.join('/')}`;
  const queryClient = createFilaQueryClient();
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel
        apiUrl={API}
        resources={resources}
        queryClient={queryClient}
        {...(notificationProvider ? { notificationProvider } : {})}
      >
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('ResourceForm (mounted in <FilaPanel> / <Refine>)', () => {
  // Long user-event sequences: generous timeouts so a loaded machine does not fail them (WP2.4
  // review N3).
  it('validates on the client, searches belongsTo via options/:relation, and POSTs a created record', {
    timeout: 20_000,
  }, async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let postedBody: unknown;
    const optionRequests: string[] = [];

    server.use(
      http.get(`${API}/orders/options/customer`, ({ request }) => {
        optionRequests.push(request.url);
        const search = new URL(request.url).searchParams.get('search') ?? '';
        // Simulates searching by email while returning the customer name as label.
        if (search.toLowerCase().includes('ada')) {
          return HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] });
        }
        return HttpResponse.json({
          data: [
            { value: 26, label: 'Ada Lovelace' },
            { value: 27, label: 'Alan Turing' },
          ],
        });
      }),
      http.post(`${API}/orders`, async ({ request }) => {
        postedBody = await request.json();
        return HttpResponse.json({ id: 99, ...(postedBody as object) }, { status: 201 });
      }),
    );

    renderRoute(['orders', 'create']);
    expect(screen.getByRole('heading', { level: 1, name: 'Create order' })).toBeTruthy();

    // Client-side Zod validation blocks empty submission.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Reference must have at least 3 characters')).toBeTruthy();
    expect(screen.getByText('Expected a decimal number as a string')).toBeTruthy();
    expect(screen.getByLabelText('Reference').getAttribute('aria-invalid')).toBe('true');

    // Fill fields including searchable belongsTo (search by email → shows Ada Lovelace).
    await user.type(screen.getByLabelText('Reference'), 'ord-100');

    const customerInput = screen.getByRole('combobox', { name: 'Customer' });
    await user.click(customerInput);
    await user.type(customerInput, 'ada@example.org');
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Alan Turing' })).toBeNull());
    const adaOption = await screen.findByRole('option', { name: 'Ada Lovelace' });
    await user.click(adaOption);

    await user.type(screen.getByLabelText('Total'), '125.50');
    await user.clear(screen.getByLabelText('Quantity'));
    await user.type(screen.getByLabelText('Quantity'), '4');
    await user.click(screen.getByRole('switch', { name: 'Expedited' }));
    await user.type(screen.getByLabelText('Notes'), 'Fragile parcel');

    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(postedBody).toBeDefined(), { timeout: 5000 });
    expect(postedBody).toEqual({
      reference: 'ord-100',
      status: 'pending',
      customerId: 26,
      tagId: null,
      total: '125.50',
      quantity: 4,
      expedited: true,
      dueDate: null,
      notes: 'Fragile parcel',
    });
    expect(
      optionRequests.some((url) => new URL(url).searchParams.get('search') === 'ada@example.org'),
    ).toBe(true);
    expect(router.go).toHaveBeenCalled();
  });

  // Long user-event sequences: generous timeouts so a loaded machine does not fail them (WP2.4
  // review N3).
  it('bounds belongsTo search terms using the target resource splitSearchTerms setting', {
    timeout: 20_000,
  }, async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const customerSearches: string[] = [];
    const tagSearches: string[] = [];

    server.use(
      http.get(`${API}/orders/options/customer`, ({ request }) => {
        const s = new URL(request.url).searchParams.get('search');
        if (s) customerSearches.push(s);
        return HttpResponse.json({ data: [] });
      }),
      http.get(`${API}/orders/options/tag`, ({ request }) => {
        const s = new URL(request.url).searchParams.get('search');
        if (s) tagSearches.push(s);
        return HttpResponse.json({ data: [] });
      }),
    );

    renderRoute(['orders', 'create']);
    const tenWords = 'w0 w1 w2 w3 w4 w5 w6 w7 w8 w9';

    // Target `customers` has default splitSearchTerms=true → capped to 8 words.
    const customerInput = screen.getByRole('combobox', { name: 'Customer' });
    await user.click(customerInput);
    await user.type(customerInput, tenWords);
    await waitFor(() => expect(customerSearches).toContain('w0 w1 w2 w3 w4 w5 w6 w7'), {
      timeout: 5000,
    });
    await user.keyboard('{Escape}');

    // Target `tags` sets splitSearchTerms=false → all 10 words sent as one search phrase.
    const tagInput = screen.getByRole('combobox', { name: 'Tag' });
    await user.click(tagInput);
    await user.type(tagInput, tenWords);
    await waitFor(() => expect(tagSearches).toContain(tenWords), { timeout: 5000 });
  });

  it('loads edit record, resolves belongsTo label via ?ids=, publishes recordTitle, and sends partial PATCH', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const idRequests: string[] = [];
    let patchedBody: unknown;

    server.use(
      http.get(`${API}/orders/42`, () =>
        HttpResponse.json({
          id: 42,
          reference: 'ORD-042',
          status: 'processing',
          customerId: 26,
          tagId: null,
          total: '89.90',
          quantity: 2,
          expedited: false,
          dueDate: '2026-12-20',
          notes: 'Initial note',
        }),
      ),
      http.get(`${API}/orders/options/customer`, ({ request }) => {
        idRequests.push(request.url);
        const ids = new URL(request.url).searchParams.getAll('ids');
        if (ids.includes('26')) {
          return HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] });
        }
        return HttpResponse.json({ data: [] });
      }),
      http.patch(`${API}/orders/42`, async ({ request }) => {
        patchedBody = await request.json();
        return HttpResponse.json({
          id: 42,
          reference: 'ORD-042',
          status: 'processing',
          customerId: 26,
          tagId: null,
          total: '89.90',
          quantity: 2,
          expedited: false,
          dueDate: '2026-12-20',
          ...(patchedBody as object),
        });
      }),
    );

    renderRoute(['orders', '42', 'edit']);

    // Heading and breadcrumbs publish `recordTitle` ("ORD-042").
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit ORD-042' })).toBeTruthy();
    const breadcrumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(breadcrumbs).toEqual(['Orders', 'ORD-042', 'Edit']);
    // Top-bar "View" action via <FilaPageHeaderActions>.
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'View' }).getAttribute('href'),
    ).toBe('/admin/orders/42');

    // Initial belongsTo label resolved through ?ids=26.
    const customerInput = screen.getByRole('combobox', { name: 'Customer' }) as HTMLInputElement;
    await waitFor(() => expect(customerInput.value).toBe('Ada Lovelace'));
    expect(
      idRequests.some((url) => new URL(url).searchParams.getAll('ids').join('|') === '26'),
    ).toBe(true);

    // DateOnly value rendered without timezone shift.
    expect(screen.getByRole('button', { name: /Due date/i }).textContent).toContain('Dec 20, 2026');

    // Edit ONLY notes and submit → partial PATCH contains only `{ notes }`.
    const notes = screen.getByLabelText('Notes');
    await user.clear(notes);
    await user.type(notes, 'Updated note');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchedBody).toEqual({ notes: 'Updated note' }));
  });

  it('maps server 422 field/FK/unique errors, _form errors, and 403 forbidden (F0 gate I7)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let attempt = 0;

    server.use(
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] }),
      ),
      http.post(`${API}/orders`, () => {
        attempt++;
        if (attempt === 1) {
          return HttpResponse.json(
            {
              statusCode: 422,
              code: 'validation',
              message: 'Validation failed',
              errors: {
                reference: ['Has already been taken'],
                customerId: ['The selected customer does not exist'],
                _form: ['Orders cannot be created on Sundays'],
                hiddenField: ['Must be enabled'],
              },
            },
            { status: 422 },
          );
        }
        return HttpResponse.json(
          {
            statusCode: 403,
            code: 'forbidden',
            message: 'Record is outside your scope',
          },
          { status: 403 },
        );
      }),
    );

    renderRoute(['orders', 'create']);
    await user.type(screen.getByLabelText('Reference'), 'ORD-DUP');
    const customerInput = screen.getByRole('combobox', { name: 'Customer' });
    await user.click(customerInput);
    await user.click(await screen.findByRole('option', { name: 'Ada Lovelace' }));
    await user.type(screen.getByLabelText('Total'), '50.00');

    // Attempt 1: 422 field + FK + _form + unrendered field errors.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Has already been taken')).toBeTruthy();
    expect(screen.getByLabelText('Reference').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('The selected customer does not exist')).toBeTruthy();
    expect(customerInput.getAttribute('aria-invalid')).toBe('true');

    const formErrors = document.querySelector('[data-slot="form-errors"]');
    expect(formErrors?.textContent).toContain('Orders cannot be created on Sundays');
    expect(formErrors?.textContent).toContain('hiddenField: Must be enabled');

    // Attempt 2: 403 forbidden surfaced at form level.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(document.querySelector('[data-slot="form-errors"]')?.textContent).toContain(
        'Record is outside your scope',
      ),
    );
  });

  it('shows a dedicated not-found state on 404 in edit without retrying (F0 gate N1)', async () => {
    let calls = 0;
    server.use(
      http.get(`${API}/orders/999`, () => {
        calls++;
        return HttpResponse.json(
          { statusCode: 404, code: 'not_found', message: 'Record not found' },
          { status: 404 },
        );
      }),
    );

    renderRoute(['orders', '999', 'edit']);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Order not found');
    expect(screen.getByRole('link', { name: 'Back to orders' }).getAttribute('href')).toBe(
      '/admin/orders',
    );
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(calls).toBe(1);
  });

  it('warns before leaving a dirty form and stays silent when clean', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    renderRoute(['customers', 'create']);

    // Clean form: clicking Cancel does not prompt.
    const cancel = screen.getByRole('link', { name: 'Cancel' });
    cancel.addEventListener('click', (e) => e.preventDefault()); // stop jsdom navigation error
    await user.click(cancel);
    expect(confirmSpy).not.toHaveBeenCalled();

    // Dirty form: clicking Cancel prompts and prevents navigation when dismissed.
    await user.type(screen.getByLabelText('Name'), 'Ada');
    const clickListener = vi.fn();
    cancel.addEventListener('click', clickListener);
    await user.click(cancel);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(clickListener).not.toHaveBeenCalled();

    // beforeunload calls preventDefault while dirty.
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('has zero axe-core accessibility violations in create and edit states', async () => {
    server.use(
      http.get(`${API}/orders/42`, () =>
        HttpResponse.json({
          id: 42,
          reference: 'ORD-042',
          status: 'pending',
          customerId: 26,
          tagId: null,
          total: '49.99',
          quantity: 1,
          expedited: true,
          dueDate: '2026-12-05',
          notes: 'Check a11y',
        }),
      ),
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] }),
      ),
    );

    const { container: createContainer, unmount } = renderRoute(['orders', 'create']);
    const createResults = await axe.run(createContainer as unknown as axe.ElementContext, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(createResults.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    unmount();

    const { container: editContainer } = renderRoute(['orders', '42', 'edit']);
    await screen.findByRole('heading', { level: 1, name: 'Edit ORD-042' });
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Customer' }) as HTMLInputElement).value).toBe(
        'Ada Lovelace',
      ),
    );
    const editResults = await axe.run(editContainer as unknown as axe.ElementContext, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(editResults.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it('preserves typed decimal and intermediate characters in non-decimal number fields and parses on submit (B1)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let postedBody: unknown;

    const metrics = defineResource('metrics', {
      model: 'Metric',
      recordTitle: 'label',
      schema: z.object({
        id: z.number().int(),
        label: z.string(),
        ratio: z.number(),
        offset: z.number().nullable(),
      }),
      input: z.object({
        label: z.string().min(1),
        ratio: z.number({ error: 'Ratio must be a number' }),
        offset: z.number({ error: 'Offset must be a number' }).nullable().default(null),
      }),
      table: { columns: [{ type: 'text', field: 'label' }] },
      form: {
        fields: [
          { type: 'text', name: 'label' },
          { type: 'number', name: 'ratio', step: 0.01 },
          { type: 'number', name: 'offset', step: 0.01 },
        ],
      },
    });

    server.use(
      http.post(`${API}/metrics`, async ({ request }) => {
        postedBody = await request.json();
        return HttpResponse.json({ id: 1, ...(postedBody as object) }, { status: 201 });
      }),
    );

    router.pathname = '/admin/metrics/create';
    const queryClient = createFilaQueryClient();
    render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={[metrics]} queryClient={queryClient}>
          <FilaView slug={['metrics', 'create']} />
        </FilaPanel>
      </ThemeProvider>,
    );

    await user.type(screen.getByLabelText('Label'), 'Conversion');
    const ratio = screen.getByLabelText('Ratio') as HTMLInputElement;
    const offset = screen.getByLabelText('Offset') as HTMLInputElement;

    // Intermediate values (`-` and `1.`) stay visible as typed and fail validation if submitted as-is.
    await user.type(ratio, '-');
    expect(ratio.value).toBe('-');
    await user.type(offset, '1.');
    expect(offset.value).toBe('1.');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Ratio must be a number')).toBeTruthy();
    expect(screen.getByText('Offset must be a number')).toBeTruthy();
    expect(ratio.value).toBe('-');
    expect(offset.value).toBe('1.');
    expect(postedBody).toBeUndefined();

    // Typing `1.05` and `-2.50` character by character preserves the exact text and submits numbers.
    await user.clear(ratio);
    await user.type(ratio, '1.05');
    expect(ratio.value).toBe('1.05');

    await user.clear(offset);
    await user.type(offset, '-2.50');
    expect(offset.value).toBe('-2.50');

    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(postedBody).toBeDefined());
    expect(postedBody).toEqual({
      label: 'Conversion',
      ratio: 1.05,
      offset: -2.5,
    });
  });

  it('preserves dirty draft on background refetch with new server data and notifies the user (I2)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let serverNotes = 'Initial note';
    let getCalls = 0;
    let patchedBody: unknown;

    server.use(
      http.get(`${API}/orders/42`, () => {
        getCalls++;
        return HttpResponse.json({
          id: 42,
          reference: 'ORD-042',
          status: 'processing',
          customerId: 26,
          tagId: null,
          total: '89.90',
          quantity: 2,
          expedited: false,
          dueDate: '2026-12-20',
          notes: serverNotes,
        });
      }),
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] }),
      ),
      http.patch(`${API}/orders/42`, async ({ request }) => {
        patchedBody = await request.json();
        const body = patchedBody as Record<string, unknown>;
        if (typeof body.notes === 'string') serverNotes = body.notes;
        return HttpResponse.json({
          id: 42,
          reference: 'ORD-042',
          status: 'processing',
          customerId: 26,
          tagId: null,
          total: '89.90',
          quantity: 2,
          expedited: false,
          dueDate: '2026-12-20',
          notes: serverNotes,
        });
      }),
    );

    router.pathname = '/admin/orders/42/edit';
    const queryClient = createFilaQueryClient();
    render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={resources} queryClient={queryClient}>
          <FilaView slug={['orders', '42', 'edit']} />
        </FilaPanel>
      </ThemeProvider>,
    );

    const notes = (await screen.findByLabelText('Notes')) as HTMLTextAreaElement;
    await waitFor(() => expect(notes.value).toBe('Initial note'));

    // Edit Notes so the form is dirty.
    await user.clear(notes);
    await user.type(notes, 'My local draft');
    expect(notes.value).toBe('My local draft');

    // Background refetch returns different server data.
    serverNotes = 'Server changed';
    await queryClient.invalidateQueries();
    await waitFor(() => expect(getCalls).toBeGreaterThanOrEqual(2));

    // Wait for notice and verify draft + dirty guard stay intact after refetch.
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('updated on the server'),
    );
    expect(notes.value).toBe('My local draft');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // Saving must submit the user's draft, never the clobbered server value.
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchedBody).toEqual({ notes: 'My local draft' }));

    // A second refetch while dirty followed by "Reload latest" adopts the latest server value.
    await user.clear(notes);
    await user.type(notes, 'Second draft');
    serverNotes = 'Server v3';
    await queryClient.invalidateQueries();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload latest' })).toBeTruthy());
    expect(notes.value).toBe('Second draft');
    await user.click(screen.getByRole('button', { name: 'Reload latest' }));
    await waitFor(() => expect(notes.value).toBe('Server v3'));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('focuses belongsTo and toggle on client errors, focuses first field/banner on server 422, and accumulates nested field errors (I3, N3)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    // 1. Client error only on belongsTo → focuses Customer combobox input.
    const { unmount } = renderRoute(['orders', 'create']);
    await user.type(screen.getByLabelText('Reference'), 'ORD-FOCUS');
    await user.type(screen.getByLabelText('Total'), '25.00');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const customerInput = screen.getByRole('combobox', { name: 'Customer' });
    await waitFor(() => expect(customerInput.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(customerInput);
    unmount();

    // 2. Client error on toggle → focuses the Switch element.
    const consents = defineResource('consents', {
      model: 'Consent',
      recordTitle: 'email',
      schema: z.object({ id: z.number().int(), email: z.string(), accepted: z.boolean() }),
      input: z.object({
        email: z.email(),
        accepted: z.literal(true, { error: 'You must accept the terms' }),
      }),
      table: { columns: [{ type: 'text', field: 'email' }] },
      form: {
        fields: [
          { type: 'email', name: 'email' },
          { type: 'toggle', name: 'accepted', label: 'Accept terms' },
        ],
      },
    });
    router.pathname = '/admin/consents/create';
    const { unmount: unmountConsent } = render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={[consents]} queryClient={createFilaQueryClient()}>
          <FilaView slug={['consents', 'create']} />
        </FilaPanel>
      </ThemeProvider>,
    );
    await user.type(screen.getByLabelText('Email'), 'ada@example.org');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('You must accept the terms')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Accept terms' }));
    unmountConsent();

    // 3. Server 422: focuses first field in form order (`customerId` before `notes`), accumulates
    //    nested errors under the same root field (N3), and focuses the alert banner when only
    //    form-level errors exist.
    let attempt = 0;
    server.use(
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] }),
      ),
      http.post(`${API}/orders`, () => {
        attempt++;
        if (attempt === 1) {
          return HttpResponse.json(
            {
              statusCode: 422,
              code: 'validation',
              message: 'Validation failed',
              // Deliberately reverse field order: `notes` before `customerId`.
              errors: {
                'notes.0': ['First note error'],
                'notes.1': ['Second note error'],
                customerId: ['Customer is inactive'],
              },
            },
            { status: 422 },
          );
        }
        return HttpResponse.json(
          {
            statusCode: 422,
            code: 'validation',
            message: 'Validation failed',
            errors: { _form: ['Quota reached', 'Quota reached'] },
          },
          { status: 422 },
        );
      }),
    );

    renderRoute(['orders', 'create']);
    await user.type(screen.getByLabelText('Reference'), 'ORD-422');
    const orderCustomer = screen.getByRole('combobox', { name: 'Customer' });
    await user.click(orderCustomer);
    await user.click(await screen.findByRole('option', { name: 'Ada Lovelace' }));
    await user.type(screen.getByLabelText('Total'), '50.00');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(screen.getByText('Customer is inactive')).toBeTruthy());
    expect(screen.getByText(/First note error.*Second note error/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(orderCustomer));

    // Attempt 2: only `_form` errors → focuses the alert banner.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      const banner = document.querySelector('[data-slot="form-errors"]');
      expect(banner?.textContent).toContain('Quota reached');
      expect(document.activeElement).toBe(banner);
    });
  });

  it('prompts on popstate back/forward while dirty, reverses navigation on cancel, and discards on confirm (I1)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {});

    // Simulate Navigation API with mutable currentEntry.index so we can test both Back and Forward.
    const navState = { currentEntry: { index: 1 } };
    Object.defineProperty(window, 'navigation', {
      configurable: true,
      value: navState,
    });

    try {
      window.history.replaceState({}, '', '/admin/customers/create');
      renderRoute(['customers', 'create']);

      const name = screen.getByLabelText('Name') as HTMLInputElement;
      await user.type(name, 'Ada Draft');
      expect(name.value).toBe('Ada Draft');

      // 1. Browser Back (index 1 -> 0) dismissed → restores via history.go(+1) and keeps draft.
      window.history.replaceState({}, '', '/admin/customers');
      navState.currentEntry = { index: 0 };
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(goSpy).toHaveBeenCalledWith(1);
      expect(name.value).toBe('Ada Draft');

      // Return to guarded URL (simulates history.go(+1)): same-URL popstate must not re-prompt.
      window.history.replaceState({}, '', '/admin/customers/create');
      navState.currentEntry = { index: 1 };
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // 2. Browser Forward (index 1 -> 2) dismissed → restores via history.go(-1) and keeps draft.
      goSpy.mockClear();
      window.history.replaceState({}, '', '/admin/orders');
      navState.currentEntry = { index: 2 };
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(confirmSpy).toHaveBeenCalledTimes(2);
      expect(goSpy).toHaveBeenCalledWith(-1);
      expect(name.value).toBe('Ada Draft');

      // 3. Browser Back accepted → does not reverse history and resets the discarded draft.
      goSpy.mockClear();
      confirmSpy.mockReturnValueOnce(true);
      window.history.replaceState({}, '', '/admin/customers');
      navState.currentEntry = { index: 0 };
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(confirmSpy).toHaveBeenCalledTimes(3);
      expect(goSpy).not.toHaveBeenCalled();
      await waitFor(() => expect(name.value).toBe(''));
    } finally {
      Reflect.deleteProperty(window, 'navigation');
      window.history.replaceState({}, '', '/');
    }
  });

  it('sends raw values without double-applying zod transforms (N1), keeps guard active on redirect={false} (N4), and re-syncs warnWhen on failed submit (N5)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const postedBodies: unknown[] = [];
    let failNext = true;

    const coupons = defineResource('coupons', {
      model: 'Coupon',
      recordTitle: 'code',
      schema: z.object({ id: z.number().int(), code: z.string(), amount: z.number() }),
      input: z.object({
        code: z
          .string()
          .min(2)
          .transform((v) => `PRE-${v}`),
        amount: z
          .number()
          .positive()
          .transform((v) => v * 100),
      }),
      table: { columns: [{ type: 'text', field: 'code' }] },
      form: {
        fields: [
          { type: 'text', name: 'code' },
          { type: 'number', name: 'amount' },
        ],
      },
    });

    server.use(
      http.post(`${API}/coupons`, async ({ request }) => {
        if (failNext) {
          failNext = false;
          return HttpResponse.json(
            {
              statusCode: 422,
              code: 'validation',
              message: 'Validation failed',
              errors: { code: ['Code rejected'] },
            },
            { status: 422 },
          );
        }
        const body = (await request.json()) as Record<string, unknown>;
        postedBodies.push(body);
        return HttpResponse.json({ id: postedBodies.length, ...body }, { status: 201 });
      }),
    );

    router.pathname = '/admin/coupons/create';
    render(
      <ThemeProvider attribute="class">
        <FilaPanel apiUrl={API} resources={[coupons]} queryClient={createFilaQueryClient()}>
          <WarnProbe />
          <ResourceForm resource={coupons} action="create" redirect={false} />
        </FilaPanel>
      </ThemeProvider>,
    );

    const code = screen.getByLabelText('Code') as HTMLInputElement;
    const amount = screen.getByLabelText('Amount') as HTMLInputElement;
    await user.type(code, 'SAVE');
    await user.type(amount, '12');
    expect(screen.getByTestId('warn-when').textContent).toBe('true');

    // Attempt 1 fails with 422 → Refine's `warnWhen` stays re-synced to `true` (N5).
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Code rejected')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('warn-when').textContent).toBe('true'));

    // Attempt 2 succeeds with `redirect={false}` → raw values sent (no double transform, N1),
    // form resets to empty create defaults, and editing again re-arms the unsaved guard (N4).
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(postedBodies).toEqual([{ code: 'SAVE', amount: 12 }]));
    await waitFor(() => expect(code.value).toBe(''));
    expect(amount.value).toBe('');
    expect(screen.getByTestId('warn-when').textContent).toBe('false');

    await user.type(code, 'NEXT');
    await waitFor(() => expect(screen.getByTestId('warn-when').textContent).toBe('true'));
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('does not toast "Please fix the highlighted fields" on a 422 without visible field errors (Gate F1 Gemini I6)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const open = vi.fn();
    const notifications: NotificationProvider = { open, close: vi.fn() };
    let attempt = 0;

    server.use(
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 26, label: 'Ada Lovelace' }] }),
      ),
      http.post(`${API}/orders`, () => {
        attempt++;
        if (attempt === 1) {
          return HttpResponse.json(
            {
              statusCode: 422,
              code: 'validation',
              message: 'Validation failed',
              errors: { _form: ['Quota reached'] },
            },
            { status: 422 },
          );
        }
        if (attempt === 2) {
          return HttpResponse.json(
            {
              statusCode: 422,
              code: 'validation',
              message: 'Validation failed',
              errors: { hiddenField: ['Must be enabled'] },
            },
            { status: 422 },
          );
        }
        return HttpResponse.json(
          {
            statusCode: 422,
            code: 'unique',
            message: 'Validation failed',
            errors: { reference: ['Has already been taken'], _form: ['Check reference'] },
          },
          { status: 422 },
        );
      }),
    );

    renderRoute(['orders', 'create'], notifications);
    await user.type(screen.getByLabelText('Reference'), 'ORD-I6');
    const customerInput = screen.getByRole('combobox', { name: 'Customer' });
    await user.click(customerInput);
    await user.click(await screen.findByRole('option', { name: 'Ada Lovelace' }));
    await user.type(screen.getByLabelText('Total'), '50.00');

    // Attempt 1: 422 with only `_form` → alert banner + matching error toast, never "highlighted fields".
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open.mock.lastCall?.[0]).toMatchObject({
      type: 'error',
      message: 'Could not save',
      description: 'Quota reached',
    });
    expect(open.mock.lastCall?.[0]?.message).not.toMatch(/highlighted/i);
    expect(document.querySelector('[data-slot="form-errors"]')?.textContent).toContain(
      'Quota reached',
    );

    // Attempt 2: 422 with only an unrendered field → same, no highlighted fields exist.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open.mock.lastCall?.[0]).toMatchObject({
      type: 'error',
      message: 'Could not save',
      description: 'hiddenField: Must be enabled',
    });

    // Attempt 3: 422 with a rendered field error → keeps "Please fix the highlighted fields".
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(3));
    expect(open.mock.lastCall?.[0]).toMatchObject({
      type: 'error',
      message: 'Please fix the highlighted fields',
    });
  });
});
