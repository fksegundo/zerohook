import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Worker / Durable Object tests run inside real workerd instances.
// The Node.js unit/integration suite remains on `node --test` (npm test).
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./tests/worker/wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["tests/worker/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
