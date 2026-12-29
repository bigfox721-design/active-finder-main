import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const srcRoot = new URL("../src/", import.meta.url);

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const relative = specifier.slice(2);
    const candidates = [`${relative}.ts`, `${relative}.tsx`, `${relative}/index.ts`];
    for (const candidate of candidates) {
      const url = new URL(candidate, srcRoot);
      if (existsSync(fileURLToPath(url))) {
        return nextResolve(url.href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}
