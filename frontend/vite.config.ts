import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 应用通过统一网关挂载在 /app/audiobook 下，前端所有资源与接口都使用同一前缀。
export default defineConfig({
  base: "/app/audiobook/",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        callback: path.resolve(__dirname, "callback.html"),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/app/audiobook": "http://localhost:5001",
    },
  },
});
