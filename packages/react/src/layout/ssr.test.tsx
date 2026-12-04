import { ThemeProvider } from 'next-themes';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdminShell, DatePicker, EmptyState, FilaToaster, PageHeader } from '../index.ts';

// Node environment: the shell must render on the server (no window/document access while rendering).
describe('server rendering', () => {
  it('renders the shell, a page and a date picker to HTML', () => {
    const html = renderToString(
      <ThemeProvider attribute="class">
        <AdminShell
          brand={{ name: 'Acme', href: '/admin' }}
          navigation={[{ label: 'Shop', items: [{ label: 'Orders', href: '/admin/orders' }] }]}
          currentPath="/admin/orders"
          breadcrumbs={[{ label: 'Orders' }]}
          user={{ name: 'Ada Lovelace' }}
        >
          <PageHeader title="Orders" />
          <DatePicker aria-label="From" />
          <EmptyState title="No orders" />
        </AdminShell>
        <FilaToaster />
      </ThemeProvider>,
    );
    expect(html).toContain('Acme');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('<h1');
    expect(html).toContain('Switch to dark mode');
  });
});
