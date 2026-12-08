-- Soft deletes and unique keys (docs/protocol.md §18.4, review WP2.6 M4): a customer in the trash
-- no longer holds its email. The unique index only covers active rows, so a new customer can reuse
-- the email of a trashed one, and restoring that trashed one then fails with P2002 (422 on
-- `email`). Prisma's schema cannot express the predicate: `schema.prisma` keeps `email @unique`
-- and this index keeps the name Prisma gives it, so `prisma migrate dev` sees no drift and the
-- fila metadata still maps the constraint to `email`. Never look a customer up with
-- `findUnique({ where: { email } })`: a trashed duplicate may exist.
DROP INDEX "Customer_email_key";
CREATE UNIQUE INDEX "Customer_email_key" ON "Customer"("email") WHERE "deletedAt" IS NULL;
