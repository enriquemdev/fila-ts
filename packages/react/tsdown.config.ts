import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  platform: 'neutral',
  dts: true,
  sourcemap: true,
  clean: true,
  // Required: one output file per module. In bundle mode rolldown drops "use client" directives.
  unbundle: true,
  inputOptions: {
    onLog(level, log, handler) {
      // False positive: in unbundle mode module-level directives are preserved.
      if (log.code === 'MODULE_LEVEL_DIRECTIVE') return;
      handler(level, log);
    },
  },
});
