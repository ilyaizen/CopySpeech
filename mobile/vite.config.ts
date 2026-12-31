import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  build: {
    target: "es2022",
    // Kale and onnxruntime-web live in public/ and load at runtime, not through the bundler.
    chunkSizeWarningLimit: 1024,
  },
  server: {
    port: 5180,
    strictPort: false,
  },
  test: {
    environment: "node",
    include: ["src/**/__tests__/**/*.test.ts"],
  },
});
