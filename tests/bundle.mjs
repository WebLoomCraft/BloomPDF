// Shared test helper: compile a TypeScript module from src/ with esbuild so node:test can import it.
// Not a test file itself (the runner only picks up *.test.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "node_modules/.cache/bloompdf-tests");

/**
 * Bundle `entry` (a path relative to the repo root, or raw TS source via `{ source }`) and import it.
 * `stubs` maps an import specifier such as "./pdfjs" to replacement module source, for code that
 * needs a browser. npm packages stay external and load from node_modules.
 */
export async function importTs(name, entry, stubs = {}) {
  fs.mkdirSync(outDir, { recursive: true });

  let entryPoint;
  if (typeof entry === "string") entryPoint = path.join(root, entry);
  else {
    entryPoint = path.join(outDir, `${name}-entry.ts`);
    fs.writeFileSync(entryPoint, entry.source);
  }

  const stubFiles = Object.entries(stubs).map(([specifier, source], i) => {
    const file = path.join(outDir, `${name}-stub-${i}.mjs`);
    fs.writeFileSync(file, source);
    return { specifier, file };
  });

  const outfile = path.join(outDir, `${name}.mjs`);
  await build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    logLevel: "silent",
    plugins: [
      {
        name: "stubs",
        setup(b) {
          for (const { specifier, file } of stubFiles) {
            const filter = new RegExp(`^${specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`);
            b.onResolve({ filter }, () => ({ path: file }));
          }
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href + "?t=" + Date.now());
}
