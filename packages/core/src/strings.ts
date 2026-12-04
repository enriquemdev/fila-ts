/**
 * Turns an identifier into a human label: `orderItems` / `order_items` / `order-items` → `Order Items`.
 */
export function titleCase(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Default label of a field path, in sentence case: `createdAt` → `Created at`,
 * `customer.name` → `Customer name`, `order_items` → `Order items`.
 */
export function fieldLabel(path: string): string {
  const words = path
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
  const sentence = words.join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
