import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    exclude: ["node_modules/**", ".next/**"],
    env: {
      NEXT_PUBLIC_API_URL: "http://localhost:4000",
    },
  },
});
