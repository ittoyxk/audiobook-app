import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const pnpm = isWin ? "pnpm.cmd" : "pnpm";
const frontendDir = path.join(root, "frontend");
const backendDir = path.join(root, "backend");
const packDir = path.join(root, "audiobook");
const serverDir = path.join(packDir, "app", "server");

function run(cmd, args, cwd = root) {
  const result = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: isWin });
  if (result.status !== 0) {
    console.error(`命令执行失败：${cmd} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
}

function requireFile(file, hint) {
  if (!fs.existsSync(file)) {
    console.error(`缺少必要文件：${file}\n${hint}`);
    process.exit(1);
  }
}

console.log("[1/4] 构建前端（TypeScript 检查 + Vite 打包）");
run(pnpm, ["--filter", "audiobook-frontend", "run", "build"]);

console.log("[2/4] 构建后端（TypeScript 编译）");
run(pnpm, ["--filter", "audiobook-backend", "run", "build"]);

console.log("[3/4] 组装应用包运行目录 audiobook/app/server");
requireFile(path.join(packDir, "manifest"), "请检查应用包目录是否完整。");
requireFile(path.join(packDir, "ICON.PNG"), "缺少 64px 图标 ICON.PNG。");
requireFile(path.join(packDir, "ICON_256.PNG"), "缺少 256px 图标 ICON_256.PNG。");
requireFile(path.join(packDir, "app", "ui", "images", "icon_64.png"), "缺少桌面入口图标 icon_64.png。");
requireFile(path.join(packDir, "app", "ui", "images", "icon_256.png"), "缺少桌面入口图标 icon_256.png。");
requireFile(path.join(packDir, "cmd", "main"), "缺少生命周期脚本 cmd/main。");

fs.rmSync(serverDir, { recursive: true, force: true });
fs.mkdirSync(serverDir, { recursive: true });

// 后端编译产物（无第三方运行时依赖，无需拷贝 node_modules）
for (const entry of fs.readdirSync(path.join(backendDir, "dist"))) {
  if (entry.endsWith(".js")) {
    fs.copyFileSync(path.join(backendDir, "dist", entry), path.join(serverDir, entry));
  }
}
requireFile(path.join(serverDir, "server.js"), "后端编译未产出 server.js。");

// 前端静态资源
fs.cpSync(path.join(frontendDir, "dist"), path.join(serverDir, "public"), { recursive: true });

const backendPkg = JSON.parse(fs.readFileSync(path.join(backendDir, "package.json"), "utf8"));
fs.writeFileSync(
  path.join(serverDir, "package.json"),
  JSON.stringify(
    {
      name: "audiobook-server",
      version: backendPkg.version || "1.0.0",
      private: true,
      main: "server.js",
      type: "commonjs",
    },
    null,
    2,
  ) + "\n",
  "utf8",
);

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}
console.log(`      运行目录大小：${(dirSize(serverDir) / 1024).toFixed(1)} KB`);

console.log("[4/4] 使用 fnpack 生成 .fpk 安装包");
const fnpackBin = process.env.FNPACK_BIN || path.join(root, "tools", isWin ? "fnpack.exe" : "fnpack");
if (!fs.existsSync(fnpackBin)) {
  console.error(
    `未找到 fnpack：${fnpackBin}\n请从 https://developer.fnnas.com/docs/cli/fnpack/ 下载后放到 tools/ 目录，或设置环境变量 FNPACK_BIN。`,
  );
  process.exit(1);
}

const signed = process.env.FNPACK_SIGN === "1";
const args = ["build", "--directory", packDir];
if (!signed) {
  args.push("--nosign");
  console.log("      当前为本地调试包（--nosign），不能提交上架；正式发布请先配置开发者证书并设置 FNPACK_SIGN=1。");
}
run(fnpackBin, args, root);

const candidates = [
  path.join(root, "audiobook.fpk"),
  path.join(packDir, "audiobook.fpk"),
  path.join(root, "dist", "audiobook.fpk"),
];
const produced = candidates.find((file) => fs.existsSync(file));
if (produced) {
  console.log(`\n打包完成：${produced}（${(fs.statSync(produced).size / 1024).toFixed(1)} KB）`);
} else {
  console.log("\nfnpack 已执行完成，但未在默认位置找到 audiobook.fpk，请查看上方输出。");
}
