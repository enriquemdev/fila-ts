// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button, EmptyState, ErrorState, LoadingState, PageHeader } from '../index.ts';

describe('PageHeader', () => {
  it('renders the title as a heading of the given level, description and actions', () => {
    render(
      <PageHeader
        title="Orders"
        description="Everything that was sold"
        actions={<Button>New order</Button>}
        headingLevel={2}
      />,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Orders' })).toBeTruthy();
    expect(screen.getByText('Everything that was sold')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New order' })).toBeTruthy();
  });

  it('defaults to h1', () => {
    render(<PageHeader title="Dashboard" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy();
  });
});

describe('states', () => {
  it('EmptyState shows title, description and the call to action', () => {
    render(
      <EmptyState
        title="No customers yet"
        description="Create the first one."
        action={<Button>New customer</Button>}
      />,
    );
    expect(screen.getByText('No customers yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New customer' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ErrorState is an alert with a retry button', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<ErrorState description="The server did not answer." onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Something went wrong');
    expect(alert.textContent).toContain('The server did not answer.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('ErrorState without onRetry has no button', () => {
    render(<ErrorState title="Not found" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('LoadingState is a polite status, as spinner or skeleton rows', () => {
    const { rerender, container } = render(<LoadingState label="Loading orders" />);
    expect(screen.getByRole('status').textContent).toContain('Loading orders');
    rerender(<LoadingState variant="skeleton" rows={3} label="Loading orders" />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
  });
});
