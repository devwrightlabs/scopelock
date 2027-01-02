import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    env: { SESSION_REVOCATION: "off" },
    setupFiles: ["./test/helpers/sessionCache.ts"],
    include: ["test/**/*.test.ts"]
  }
});
