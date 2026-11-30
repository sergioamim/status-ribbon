import { defineConfig } from "vite";

export default defineConfig({
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    lib: {
      entry: "src/client.tsx",
      formats: ["es"],
      fileName: () => "status-client.js",
    },
  },
});
