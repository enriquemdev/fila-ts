/** Deterministic data for the FilaModule e2e suites (products, orders and their customers). */
import type { PrismaService } from '../src/prisma/prisma.service.js';

export const CUSTOMERS = [
  { name: 'Ada Lovelace', email: 'ada@example.com' },
  { name: 'Bob Builder', email: 'bob@example.org' },
  { name: 'Cy Twombly', email: 'cy@example.com' },
] as const;

/** 30 products: "Product 01" … "Product 30", `SKU-001` …; every 5th out of stock, even ones inactive. */
export const PRODUCTS = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  return {
    name: `Product ${String(n).padStart(2, '0')}`,
    sku: `SKU-${String(n).padStart(3, '0')}`,
    price: `${n}.50`,
    stock: n % 5 === 0 ? 0 : n,
    active: n % 2 === 1,
    createdAt: new Date(Date.UTC(2026, 0, n, 12)),
  };
});

/** Orders 1–4; order 1 has an item of product 1 (so deleting product 1 is a P2003). */
export const ORDERS = [
  { reference: 'ORD-001', status: 'pending', customerId: 1, total: '10.00' },
  { reference: 'ORD-002', status: 'shipped', customerId: 2, total: '20.00' },
  { reference: 'ORD-003', status: 'cancelled', customerId: 3, total: '30.00' },
  { reference: 'ORD-004', status: 'shipped', customerId: 1, total: '40.00' },
] as const;

export async function seedFila(prisma: PrismaService): Promise<void> {
  if (!/\/fila_test(_[a-z0-9]+)?(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('Refusing to truncate a database that is not fila_test*');
  }
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "OrderItem", "Order", "Product", "Customer" RESTART IDENTITY CASCADE',
  );
  await prisma.customer.createMany({ data: [...CUSTOMERS] });
  await prisma.product.createMany({ data: PRODUCTS });
  await prisma.order.createMany({
    data: ORDERS.map((order, i) => ({ ...order, createdAt: new Date(Date.UTC(2026, 1, i + 1)) })),
  });
  await prisma.orderItem.create({
    data: { orderId: 1, productId: 1, quantity: 2, unitPrice: '1.50' },
  });
}

export const filtersParam = (filters: unknown): string => JSON.stringify(filters);
