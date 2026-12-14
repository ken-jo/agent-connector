import { copyFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { build } from "esbuild";

await build({
  entryPoints: ["extension.mjs"],
  outfile: "dist/extension.cjs",
  platform: "node",
  format: "cjs",
  target: "node18",
  bundle: true,
  external: ["vscode"],
  define: { "import.meta.url": "__filename" },
  // The SDK barrel also exports the adapter registry. Only bundle the modules
  // this UI uses, without pulling every host's parser into the extension.
  plugins: [{
    name: "tree-shake-sdk",
    setup(build) {
      const root = resolve("../../dist") + sep;
      build.onResolve({ filter: /^\.\.?\// }, args => {
        const path = resolve(args.resolveDir, args.path);
        if (path.startsWith(root)) return { path, sideEffects: false };
      });
    },
  }],
  logLevel: "info",
  logOverride: { "ignored-bare-import": "silent" },
});

for (const file of ["LICENSE", "NOTICE"]) copyFileSync("../../" + file, file);
