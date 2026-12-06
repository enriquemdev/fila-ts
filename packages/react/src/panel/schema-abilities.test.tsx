// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSchemaAbilities } from './abilities.tsx';

describe('useSchemaAbilities (WP2.3 review I2)', () => {
  it('is optimistic while _me is unknown, so closures using can() are not always hidden', () => {
    const { result } = renderHook(() => useSchemaAbilities('orders'));
    expect(result.current.can('create')).toBe(true);
    expect(result.current.can('update')).toBe(true);
    expect(result.current.canWriteField('notes')).toBe(true);
  });

  it("uses the record's $abilities for record abilities and field writes", () => {
    const record = {
      id: 1,
      $abilities: {
        view: true,
        update: false,
        delete: true,
        actions: {},
        fields: { notes: false },
      },
    };
    const { result } = renderHook(() => useSchemaAbilities('orders', record));
    expect(result.current.can('update')).toBe(false);
    expect(result.current.can('delete')).toBe(true);
    expect(result.current.canWriteField('notes')).toBe(false);
    expect(result.current.canWriteField('total')).toBe(true);
  });
});
