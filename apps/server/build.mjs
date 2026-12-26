// Bundles the server (and the source-only @twiggy/contracts package) into dist/main.js.
// npm dependencies stay external and are installed in the runtime image.
import { build } from "esbuild";
import { cp } from "node:fs/promises";

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  packages: "external",
  alias: { "@twiggy/contracts": "../../packages/contracts/src/index.ts" },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "info",
});
await cp("drizzle", "dist/drizzle", { recursive: true });
