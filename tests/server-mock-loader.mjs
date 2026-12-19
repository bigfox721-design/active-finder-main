// Test-only module loader for the Incoming PO server-function tests.
// Resolves the project's `@/` alias and substitutes the framework / Supabase
// modules that would otherwise require a running TanStack Start server, real
// environment variables, or a network connection.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const srcRoot = new URL("../src/", import.meta.url);
const mockUrls = {
  tanstack: new URL("./mocks/tanstack-react-start.mjs", import.meta.url).href,
  tanstackServer: new URL("./mocks/tanstack-react-start-server.mjs", import.meta.url).href,
  supabaseJs: new URL("./mocks/supabase-js.mjs", import.meta.url).href,
  supabaseAdmin: new URL("./mocks/supabase-admin.mjs", import.meta.url).href,
};

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@tanstack/react-start") {
    return { url: mockUrls.tanstack, shortCircuit: true };
  }
  if (specifier === "@tanstack/react-start/server") {
    return { url: mockUrls.tanstackServer, shortCircuit: true };
  }
  if (specifier === "@supabase/supabase-js") {
    return { url: mockUrls.supabaseJs, shortCircuit: true };
  }

  if (specifier.startsWith("@/")) {
    const relative = specifier.slice(2);
    if (relative === "integrations/supabase/client.server") {
      return { url: mockUrls.supabaseAdmin, shortCircuit: true };
    }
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
