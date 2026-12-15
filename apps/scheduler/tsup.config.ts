import { defineConfig } from "tsup";

/**
 * One ESM bundle per entrypoint: `node dist/main.js` (the scheduler) and
 * `node dist/converter.js` (the course document converter). The workspace packages (@recx/*)
 * ship TypeScript source, so they are bundled in; @prisma/client stays
 * external because it loads the generated client and its native query engine
 * from node_modules at runtime. Every other dependency resolves from
 * node_modules as usual.
 */
export default defineConfig({
  // December 2026: the document converter is a second entry, its own
  // service (dist/converter.js), from the image's `converter` stage.
  entry: { main: "src/main.ts", converter: "src/converter/main.ts" },
  format: ["esm"],
  target: "node22",
  platform: "node",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  noExternal: [/^@recx\//],
  external: ["@prisma/client"],
});
