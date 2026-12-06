import { describe, expect, it } from 'vitest';
import { columnSpanClass, gridColumnsClass } from './grid.ts';

describe('gridColumnsClass', () => {
  it('defaults to 1 column when undefined', () => {
    expect(gridColumnsClass(undefined)).toBe('grid-cols-1');
  });

  it('maps fixed numbers 1–12 and clamps out-of-range values', () => {
    expect(gridColumnsClass(1)).toBe('grid-cols-1');
    expect(gridColumnsClass(2)).toBe('grid-cols-2');
    expect(gridColumnsClass(12)).toBe('grid-cols-12');
    expect(gridColumnsClass(0)).toBe('grid-cols-1');
    expect(gridColumnsClass(20)).toBe('grid-cols-12');
  });

  it('maps responsive breakpoint maps and prepends grid-cols-1 when default is omitted', () => {
    expect(gridColumnsClass({ default: 1, md: 2, xl: 4 })).toBe(
      'grid-cols-1 md:grid-cols-2 xl:grid-cols-4',
    );
    expect(gridColumnsClass({ sm: 2, lg: 3 })).toBe('grid-cols-1 sm:grid-cols-2 lg:grid-cols-3');
    expect(gridColumnsClass({ default: 2, '2xl': 6 })).toBe('grid-cols-2 2xl:grid-cols-6');
  });
});

describe('columnSpanClass', () => {
  it('returns empty string when undefined', () => {
    expect(columnSpanClass(undefined)).toBe('');
  });

  it('maps fixed spans and full', () => {
    expect(columnSpanClass('full')).toBe('col-span-full');
    expect(columnSpanClass(2)).toBe('col-span-2');
    expect(columnSpanClass(12)).toBe('col-span-12');
  });

  it('maps responsive breakpoint spans', () => {
    expect(columnSpanClass({ default: 'full', md: 2, lg: 3 })).toBe(
      'col-span-full md:col-span-2 lg:col-span-3',
    );
    expect(columnSpanClass({ sm: 'full', xl: 4 })).toBe('sm:col-span-full xl:col-span-4');
  });
});
