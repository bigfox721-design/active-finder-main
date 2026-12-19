import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  tanstackStart: {
    server: { entry: "server" },
  },

  // ✅ ADD THIS BLOCK
  vite: {
    preview: {
      host: true,
      allowedHosts: true,
    },
    // Allow the dev server to be reached through the sandbox preview host.
    server: {
      host: true,
      allowedHosts: true,
    },
  },
});
