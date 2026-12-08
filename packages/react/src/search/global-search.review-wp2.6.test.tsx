// @vitest-environment jsdom
/**
 * Review WP2.6 (docs/reviews/wp2.6.md): Cmd+K palette accessibility and stale-result findings.
 * `it.fails` = a finding that still reproduces; it flips to a plain `it` when fixed (all fixed in
 * wp/2.15).
 */
import { type AnyResource, defineResource } from '@fila-ts/core';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, GlobalSearch, MinimalLayout } from '../index.ts';

const goSpy = vi.hoisted(() => vi.fn());

vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: '/admin', params: {} }),
    go: () => goSpy,
    back: () => () => undefined,
    Link: ({
      to,
      ref,
      ...props
    }: { to: string; ref?: Ref<HTMLAnchorElement> } & ComponentProps<'a'>) => (
      <a href={to} ref={ref} {...props} />
    ),
  },
}));

const API = 'http://api.test/admin';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
  input: z.object({ name: z.string(), email: z.string() }),
  globalSearch: { details: ['email'] },
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name', 'email'] },
});

const searchQueries: string[] = [];

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: { id: 'demo', name: 'Demo' },
      resources: {
        customers: { viewAny: true, create: true, deleteAny: true, actions: {}, fields: {} },
      },
    }),
  ),
  http.get(`${API}/_search`, ({ request }) => {
    const q = new URL(request.url).searchParams.get('q') ?? '';
    searchQueries.push(q);
    if (q.toLowerCase().includes('ada')) {
      return HttpResponse.json({
        data: [
          {
            resource: 'customers',
            label: 'Customers',
            results: [
              { id: 42, title: 'Ada Lovelace', details: { Email: 'ada@example.test' } },
              { id: 43, title: 'Adam Smith', details: { Email: 'adam@example.test' } },
            ],
          },
        ],
      });
    }
    return HttpResponse.json({ data: [] });
  }),
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(() => {
  searchQueries.length = 0;
  goSpy.mockReset();
});

function renderSearch(resources: readonly AnyResource[] = [customers]) {
  return render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <FilaPanel apiUrl={API} basePath="/admin" resources={resources} layout={MinimalLayout}>
        <GlobalSearch />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('GlobalSearch review WP2.6', () => {
  it('passes axe on the open dialog itself (the existing check scans `container`, not the portal)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    await user.type(input, 'ada');
    await screen.findByRole('option', { name: /Ada Lovelace/i });
    const dialog = screen.getByRole('dialog');
    const results = await axe.run(dialog);
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  // M2 (empty state): passes since WP2.11 rebuilt the dialog (merged after this review's base).
  it('passes axe on the dialog in the empty state', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    await user.type(input, 'zzzz');
    await screen.findByText('No results found.');
    const results = await axe.run(screen.getByRole('dialog'));
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  it('keeps listbox options out of the Tab order (combobox pattern: focus stays on the input)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    await user.type(input, 'ada');
    const options = await screen.findAllByRole('option');
    for (const option of options) expect(option.tabIndex).toBe(-1);
  });

  it('Enter does not open a result of the previous query while the new one is debouncing', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    await user.type(input, 'ada');
    await screen.findByRole('option', { name: /Ada Lovelace/i });
    // The user keeps typing ("adaz" matches nothing) and presses Enter before the 200 ms debounce.
    await user.type(input, 'z{Enter}');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(goSpy).not.toHaveBeenCalled();
  });
});
