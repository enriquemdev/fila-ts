import { describe, expect, it } from 'vitest';
import { FILA_VERSION, titleCase } from './index.js';

describe('titleCase', () => {
  it.each([
    ['orderItems', 'Order Items'],
    ['order_items', 'Order Items'],
    ['order-items', 'Order Items'],
    ['  customer  ', 'Customer'],
    ['SKU', 'Sku'],
    ['', ''],
  ])('%j → %j', (input, expected) => {
    expect(titleCase(input)).toBe(expected);
  });
});

describe('FILA_VERSION', () => {
  it('is a semver string', () => {
    expect(FILA_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
