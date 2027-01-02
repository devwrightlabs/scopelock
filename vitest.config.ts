import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./test/helpers/sessionCache.ts"],
    include: ["test/**/*.test.ts"]
  }
});
