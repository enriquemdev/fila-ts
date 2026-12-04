#!/usr/bin/env node
// fila-ts Prisma generator (`provider = "fila-prisma-generator"`). Kept outside dist/ so package
// managers can link the bin before the package is built; the generator itself lives in dist/.
try {
  await import('../dist/prisma-generator.js');
} catch (error) {
  if (
    error?.code === 'ERR_MODULE_NOT_FOUND' &&
    String(error.message).includes('prisma-generator')
  ) {
    console.error('fila-prisma-generator: @fila-ts/nest is not built (dist/ is missing).');
    process.exit(1);
  }
  throw error;
}
