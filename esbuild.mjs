//@ts-check
import * as esbuild from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const watch = process.argv.includes("--watch");
const minify = process.argv.includes("--minify");

const success = watch ? "Watch build succeeded" : "Build succeeded";

function getTime() {
  const date = new Date();
  return `[${`${padZeroes(date.getHours())}:${padZeroes(date.getMinutes())}:${padZeroes(date.getSeconds())}`}] `;
}

function padZeroes(i) {
  return i.toString().padStart(2, "0");
}

async function copyAsset(src, dst) {
  await mkdir(dirname(dst), { recursive: true });
  await copyFile(src, dst);
}

async function writeOutCjsMarker() {
  // The repo's top-level package.json declares "type": "module", which would
  // make Node treat every .js file in out/ as ESM. esbuild emits CJS bundles,
  // so plant a marker package.json inside each CJS output directory to flip
  // the module type back to commonjs for that subtree.
  for (const dir of ["out/extension", "out/extension/workers", "out/language"]) {
    await mkdir(dir, { recursive: true });
    await import("node:fs/promises").then((fs) =>
      fs.writeFile(`${dir}/package.json`, '{"type":"commonjs"}\n', "utf8"),
    );
  }
}

async function copyVendorAssets() {
  // Asciidoctor.js (Opal-compiled) needs to be loaded as native ESM in the
  // webview; bundling via esbuild breaks Opal's runtime module loader (TypeError
  // "r2 is not a function" inside Opal.modules.parser). Webview controllers
  // load these via dynamic import() against the copied vendor URIs at runtime.
  // Plurimath is not copied: no webview loads it. Math is converted on the
  // host by src/extension/workers/plurimath-worker.ts, which require()s
  // @plurimath/plurimath from node_modules.
  const assets = [
    ["node_modules/@asciidoctor/core/build/browser/index.js", "out/webview/vendor/asciidoctor.js"],
    ["node_modules/@asciidoctor/core/data/asciidoctor-default.css", "out/webview/vendor/asciidoctor.css"],
    ["node_modules/dompurify/dist/purify.es.mjs", "out/webview/vendor/dompurify.mjs"],
  ];
  for (const [src, dst] of assets) {
    await copyAsset(src, dst);
  }
  console.log(getTime() + `Copied ${assets.length} vendor assets to out/webview/vendor/`);
}

const watchPlugin = {
  name: "watch-plugin",
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length === 0) {
        console.log(getTime() + success);
      }
    });
  },
};

// Extension host bundles (Node CJS, vscode + math renderers external).
// - mathjax v4 uses runtime path resolution for dynamic component loading;
//   bundling breaks that.
// - @plurimath/plurimath (1.x, plurimath-ts) reads its grammar artifacts
//   (JSON files of @plurimath/amath-ts, latexmath-ts and umath-ts) and the
//   parsanol WASM parser through require() at runtime; bundling would also
//   add several MB to the host bundle.
// Both are loaded from node_modules at runtime — works in dev host and in
// packaged .vsix because vsce includes node_modules of declared dependencies.
const hostCtx = await esbuild.context({
  entryPoints: [
    "src/extension/main.ts",
    "src/language/main.ts",
    "src/extension/workers/plurimath-worker.ts",
  ],
  outdir: "out",
  bundle: true,
  target: "ES2017",
  format: "cjs",
  loader: { ".ts": "ts" },
  external: ["vscode", "mathjax", "@plurimath/plurimath"],
  platform: "node",
  sourcemap: !minify,
  minify,
  plugins: [watchPlugin],
});

// Webview controllers (browser ESM). Vendors are NOT bundled — they're loaded
// via dynamic import() against webview-vendor URIs at runtime. esbuild leaves
// runtime-string import() expressions as-is, so the browser fetches the ESM.
const webviewCtx = await esbuild.context({
  entryPoints: [
    "src/webview/description-preview.ts",
    "src/webview/expressg-preview.ts",
    "src/webview/math-playground.ts",
  ],
  outdir: "out/webview",
  bundle: true,
  target: "ES2020",
  format: "esm",
  loader: { ".ts": "ts" },
  platform: "browser",
  sourcemap: !minify,
  minify,
  plugins: [watchPlugin],
});

await copyVendorAssets();
await writeOutCjsMarker();

if (watch) {
  await Promise.all([hostCtx.watch(), webviewCtx.watch()]);
} else {
  await Promise.all([hostCtx.rebuild(), webviewCtx.rebuild()]);
  hostCtx.dispose();
  webviewCtx.dispose();
}
