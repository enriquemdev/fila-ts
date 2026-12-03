/**
 * Deterministic seed: same data on every run (fixed faker seed, fixed reference date, identities
 * restarted). Run with `pnpm db:seed`; it wipes the example tables first.
 */
import { faker } from '@faker-js/faker';
import { PrismaPg } from '@prisma/adapter-pg';
import { OrderStatus, PrismaClient, Role } from '../src/generated/prisma/client.js';

const COUNTS = { users: 20, customers: 200, products: 100, orders: 400 } as const;
const REF_DATE = new Date('2026-12-01T12:00:00.000Z');

const connectionString = process.env.DATABASE_URL;
if (!connectionString)
  throw new Error('DATABASE_URL is not set (see apps/example-api/.env.example)');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

faker.seed(20261203);
faker.setDefaultRefDate(REF_DATE);

const pad = (n: number, width: number) => String(n).padStart(width, '0');
const slug = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '')
    .toLowerCase();
/** Money as integer cents, to keep totals exact. */
const toDecimal = (cents: number) => (cents / 100).toFixed(2);

async function main() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "OrderItem", "Order", "Product", "Customer", "User" RESTART IDENTITY CASCADE',
  );

  const users = Array.from({ length: COUNTS.users }, (_, i) => {
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    return i === 0
      ? { email: 'admin@example.com', name: 'Admin', role: Role.admin }
      : {
          email: `${slug(firstName)}.${slug(lastName)}${i}@example.com`,
          name: `${firstName} ${lastName}`,
          role: i < 4 ? Role.admin : Role.editor,
        };
  });
  await prisma.user.createMany({ data: users });

  const customers = Array.from({ length: COUNTS.customers }, (_, i) => {
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    const createdAt = faker.date.past({ years: 2 });
    return {
      name: `${firstName} ${lastName}`,
      email: `${slug(firstName)}.${slug(lastName)}.${i + 1}@${faker.helpers.arrayElement(['example.com', 'example.org', 'example.net'])}`,
      phone: faker.datatype.boolean(0.7) ? faker.phone.number({ style: 'international' }) : null,
      createdAt,
      updatedAt: faker.date.between({ from: createdAt, to: REF_DATE }),
    };
  });
  await prisma.customer.createMany({ data: customers });

  const products = Array.from({ length: COUNTS.products }, (_, i) => {
    const priceCents = faker.number.int({ min: 299, max: 49_999 });
    const createdAt = faker.date.past({ years: 2 });
    return {
      name: faker.commerce.productName(),
      sku: `SKU-${pad(i + 1, 5)}`,
      priceCents,
      stock: faker.number.int({ min: 0, max: 500 }),
      active: faker.datatype.boolean(0.85),
      createdAt,
      updatedAt: faker.date.between({ from: createdAt, to: REF_DATE }),
    };
  });
  await prisma.product.createMany({
    data: products.map(({ priceCents, ...p }) => ({ ...p, price: toDecimal(priceCents) })),
  });

  const statuses = Object.values(OrderStatus);
  const orders = Array.from({ length: COUNTS.orders }, (_, i) => {
    const customerId = faker.number.int({ min: 1, max: COUNTS.customers });
    const lineProducts = faker.helpers.arrayElements(
      products.map((p, idx) => ({ productId: idx + 1, priceCents: p.priceCents })),
      { min: 1, max: 5 },
    );
    const items = lineProducts.map(({ productId, priceCents }) => ({
      productId,
      quantity: faker.number.int({ min: 1, max: 4 }),
      unitPriceCents: priceCents,
    }));
    const totalCents = items.reduce((sum, it) => sum + it.quantity * it.unitPriceCents, 0);
    const createdAt = faker.date.past({ years: 1 });
    return {
      order: {
        reference: `ORD-${pad(i + 1, 6)}`,
        status: faker.helpers.weightedArrayElement(
          statuses.map((value) => ({ value, weight: value === 'delivered' ? 4 : 1 })),
        ),
        customerId,
        total: toDecimal(totalCents),
        notes: faker.datatype.boolean(0.2) ? faker.lorem.sentence() : null,
        createdAt,
        updatedAt: faker.date.between({ from: createdAt, to: REF_DATE }),
      },
      items,
    };
  });
  const created = await prisma.order.createManyAndReturn({
    data: orders.map((o) => o.order),
    select: { id: true, reference: true },
  });
  const idByReference = new Map(created.map((o) => [o.reference, o.id]));

  await prisma.orderItem.createMany({
    data: orders.flatMap(({ order, items }) => {
      const orderId = idByReference.get(order.reference);
      if (orderId === undefined) throw new Error(`Order ${order.reference} was not created`);
      return items.map(({ unitPriceCents, ...it }) => ({
        ...it,
        orderId,
        unitPrice: toDecimal(unitPriceCents),
      }));
    }),
  });

  const [u, c, p, o, oi] = await prisma.$transaction([
    prisma.user.count(),
    prisma.customer.count(),
    prisma.product.count(),
    prisma.order.count(),
    prisma.orderItem.count(),
  ]);
  console.log(`Seeded ${u} users, ${c} customers, ${p} products, ${o} orders, ${oi} order items.`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
