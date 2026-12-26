/**
 * 本地预览（不依赖飞牛 fnOS）：生成示例书库并以“本地开发模式”启动后端 + 已构建的前端。
 * 用法：pnpm run preview:local
 * 环境变量：PORT（默认 5001）、DEMO_LIBRARY（默认项目下 demo-library）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDemoLibrary } from "./make-demo-library.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "backend", "dist", "server.js");
const frontendDist = path.join(root, "frontend", "dist");
const libraryDir = path.resolve(process.env.DEMO_LIBRARY || path.join(root, "demo-library"));
const dataDir = process.env.DATA_DIR || path.join(root, ".local-data");
const port = Number(process.env.PORT || 5001);

if (!fs.existsSync(serverEntry) || !fs.existsSync(path.join(frontendDist, "index.html"))) {
  console.error("尚未构建：请先运行 pnpm run build（或 pnpm run build:backend && pnpm run build:frontend）。");
  process.exit(1);
}

const demo = createDemoLibrary(libraryDir);
console.log(demo.created ? `已生成示例书库：${demo.dir}` : `使用已有示例书库：${demo.dir}`);

const env = {
  ...process.env,
  PORT: String(port),
  GATEWAY_PREFIX: "/app/audiobook",
  DATA_DIR: dataDir,
  FRONTEND_DIST: frontendDist,
  AUDIOBOOK_DEV_DIRS: libraryDir,
  AUDIOBOOK_DEV_UID: process.env.AUDIOBOOK_DEV_UID || "1000",
  SOCKET_PATH: "",
};

const child = spawn(process.execPath, [serverEntry], { cwd: root, env, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

console.log(`\n本地预览地址：http://localhost:${port}/app/audiobook/`);
console.log(`数据目录：${dataDir}（进度与设置按用户保存在 users/<uid>/ 下）\n`);
