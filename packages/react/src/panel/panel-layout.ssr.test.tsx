import { defineResource } from '@fila-ts/core';
import type { DataProvider } from '@refinedev/core';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, ReactNode, Ref } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPageHeaderActions, FilaPanel, FilaView, useFilaPageHeader } from '../index.ts';

// Node environment: what the server sends before any layout effect runs (no page registered yet).
const router = vi.hoisted(() => ({ pathname: '/admin' }));
vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: router.pathname, params: {} }),
    go: () => () => undefined,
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

const customers = defineResource('customers', {
  model: 'Customer',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
});
const resources = [customers];
const dataProvider = {
  getApiUrl: () => '/api',
  getList: async () => ({ data: [], total: 0 }),
} as unknown as DataProvider;

function Settings() {
  useFilaPageHeader({ breadcrumbs: [{ label: 'Settings' }] });
  return (
    <>
      <FilaPageHeaderActions>
        <button type="button">Save settings</button>
      </FilaPageHeaderActions>
      <h1>Settings</h1>
    </>
  );
}

function serverHtml(pathname: string, page: ReactNode, basePath = '/admin') {
  router.pathname = pathname;
  return renderToString(
    <ThemeProvider attribute="class">
      <FilaPanel resources={resources} dataProvider={dataProvider} basePath={basePath}>
        {page}
      </FilaPanel>
    </ThemeProvider>,
  );
}

/** The breadcrumb items in the server HTML, as text. */
function breadcrumbs(html: string): string[] {
  const nav = /<nav[^>]*aria-label="Breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1];
  if (nav === undefined) return [];
  return [...nav.matchAll(/<li[^>]*data-slot="breadcrumb-item"[^>]*>([\s\S]*?)<\/li>/g)].map(
    (match) => (match[1] ?? '').replace(/<[^>]+>/g, ''),
  );
}

describe('PanelLayout on the server (first paint)', () => {
  it('derives the breadcrumbs of a panel page from the pathname', () => {
    const html = serverHtml(
      '/admin/customers/7/edit',
      <FilaView slug={['customers', '7', 'edit']} />,
    );
    expect(breadcrumbs(html)).toEqual(['Customers', '7', 'Edit']);
  });

  it('shows no "Not found" on a custom route under basePath, with or without a header', () => {
    for (const page of [<Settings key="header" />, <h1 key="plain">Analytics</h1>]) {
      for (const path of ['/admin/settings', '/admin/customers/analytics']) {
        const html = serverHtml(path, page);
        expect(html).not.toContain('Not found');
        expect(breadcrumbs(html)).toEqual([]);
      }
    }
  });

  it('marks the home item current only on the home page', () => {
    const current = (html: string) =>
      [...html.matchAll(/<a[^>]*aria-current="page"[^>]*>([\s\S]*?)<\/a>/g)].map((match) =>
        (match[1] ?? '').replace(/<[^>]+>/g, ''),
      );
    expect(current(serverHtml('/admin', <FilaView slug={[]} />))).toEqual(['Dashboard']);
    expect(current(serverHtml('/admin/nope', <FilaView slug={['nope']} />))).toEqual([]);
    expect(current(serverHtml('/admin/settings', <Settings />))).toEqual([]);
    expect(
      current(serverHtml('/admin/customers/3', <FilaView slug={['customers', '3']} />)),
    ).toEqual(['Customers']);
  });

  it('works with a panel at the root (basePath "/")', () => {
    const html = serverHtml('/customers/create', <FilaView slug={['customers', 'create']} />, '/');
    expect(breadcrumbs(html)).toEqual(['Customers', 'Create']);
    expect(serverHtml('/settings', <Settings />, '/')).not.toContain('Not found');
  });
});
