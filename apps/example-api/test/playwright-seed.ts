/**
 * Data for the Playwright e2e of example-web (`pnpm --filter @fila-ts/example-web test:e2e`).
 * Wipes the customers/orders tables of the TEST database and inserts a known set of customers.
 * Run through `pnpm db:prepare:e2e` (migrate deploy + this script) with DATABASE_URL=fila_test.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString || !/\/fila_test(_[a-z0-9]+)?(\?|$)/.test(connectionString)) {
  throw new Error(
    `Refusing to seed: DATABASE_URL must point to fila_test or a lane copy fila_test_<suffix> (got ${connectionString})`,
  );
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const OLD = (day: number) => new Date(Date.UTC(2025, 5, day, 12));

const customers = [
  ...Array.from({ length: 25 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      name: `Customer ${n}`,
      email: `customer${n}@${i % 2 === 0 ? 'example.com' : 'example.org'}`,
      phone: i % 3 === 0 ? null : `+1 555 0100 ${n}`,
      createdAt: OLD(i + 1),
    };
  }),
  { name: 'Ada Lovelace', email: 'ada@example.org', phone: null, createdAt: OLD(26) },
  { name: 'Alan Turing', email: 'alan@example.com', phone: null, createdAt: OLD(27) },
  { name: 'Grace Hopper', email: 'grace.hopper@example.org', phone: null, createdAt: OLD(28) },
  { name: 'Taken Email', email: 'taken@example.com', phone: null, createdAt: OLD(29) },
  { name: 'Bulk Target A', email: 'bulk.a@example.net', phone: null, createdAt: OLD(30) },
  { name: 'Bulk Target B', email: 'bulk.b@example.net', phone: null, createdAt: OLD(30) },
  { name: 'Bulk Target C', email: 'bulk.c@example.net', phone: null, createdAt: OLD(30) },
  // Created "now": the only rows in today's date range.
  {
    name: 'Recent One',
    email: 'recent.one@example.com',
    phone: '+1 555 0199',
    createdAt: new Date(),
  },
  { name: 'Recent Two', email: 'recent.two@example.com', phone: null, createdAt: new Date() },
];

await prisma.$executeRawUnsafe(
  'TRUNCATE TABLE "OrderItem", "Order", "Product", "Customer", "User" RESTART IDENTITY CASCADE',
);
await prisma.customer.createMany({ data: customers });
console.log(`Seeded ${customers.length} customers into fila_test`);
await prisma.$disconnect();
