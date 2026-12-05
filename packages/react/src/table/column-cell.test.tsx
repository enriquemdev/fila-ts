// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ColumnCell } from './column-cell.tsx';
import { badgeColor, badgeLabel } from './format.ts';

const statusColumn = {
  type: 'badge' as const,
  field: 'status',
  colors: { paid: 'success' as const },
  labels: { paid: 'Paid in full' },
};

describe('badge lookups never read the prototype chain (review WP1.5 I3)', () => {
  it.each(['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty'])(
    'a free-text value "%s" renders as a gray badge with its own label',
    (value) => {
      expect(badgeColor(statusColumn, value)).toBe('gray');
      expect(typeof badgeLabel(statusColumn, value)).toBe('string');
      render(<ColumnCell column={statusColumn} record={{ status: value }} locale="en-US" />);
      expect(screen.getByText(/\S/)).toBeTruthy();
    },
  );

  it('still uses the declared colors and labels', () => {
    expect(badgeColor(statusColumn, 'paid')).toBe('success');
    expect(badgeLabel(statusColumn, 'paid')).toBe('Paid in full');
  });
});
