/**
 * 生成用于本地预览 / 测试的示例有声书目录（真实的 WAV 音频，柔和钟琴音色）。
 * 用法：node scripts/make-demo-library.mjs [输出目录]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 生成 8kHz 16bit 单声道 WAV：把几个音符串成带衰减包络的旋律，便于听出播放、快进与跳过片头片尾。 */
export function writeToneWav(filePath, seconds, notes = [440, 554.37, 659.25, 523.25]) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sampleRate = 8000;
  const samples = Math.floor(sampleRate * seconds);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  const noteLength = 1.6;
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const noteIndex = Math.floor(t / noteLength) % notes.length;
    const local = t - Math.floor(t / noteLength) * noteLength;
    const freq = notes[noteIndex];
    const envelope = Math.exp(-3.2 * local) * (1 - Math.exp(-60 * local));
    const fadeOut = Math.min(1, (seconds - t) / 0.4);
    const value = Math.sin(2 * Math.PI * freq * t) * 0.7 + Math.sin(2 * Math.PI * freq * 2 * t) * 0.18 + Math.sin(2 * Math.PI * freq * 3 * t) * 0.06;
    buffer.writeInt16LE(Math.round(value * envelope * fadeOut * 9000), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buffer);
  return buffer.length;
}

export const DEMO_BOOKS = [
  {
    dir: "山间邮局",
    group: "",
    tracks: [
      ["第01集 清晨的邮差", 22, [392, 493.88, 587.33]],
      ["第02集 雨天的信", 18, [440, 523.25, 659.25]],
      ["第03集 山那边的回音", 26, [349.23, 440, 523.25]],
      ["第04集 冬雪与炉火", 20, [329.63, 415.3, 493.88]],
      ["第05集 寄往春天", 24, [392, 523.25, 622.25]],
    ],
  },
  {
    dir: "旧城茶馆",
    group: "",
    tracks: [
      ["第一回 开门迎客", 28, [293.66, 369.99, 440]],
      ["第二回 一壶碧螺春", 20, [329.63, 392, 493.88]],
      ["第三回 说书人", 32, [349.23, 440, 587.33]],
      ["第四回 打烊之后", 18, [261.63, 329.63, 392]],
    ],
  },
  {
    dir: "星河夜话",
    group: "",
    tracks: [
      ["01 仰望星空", 24, [440, 554.37, 659.25]],
      ["02 银河的渡口", 21, [392, 493.88, 587.33]],
      ["03 流星许愿", 19, [523.25, 659.25, 783.99]],
      // 书内子目录只用于存放音频，不改变书名（扫描时忽略子目录层级）。
      ["下卷/04 夜航船", 27, [349.23, 440, 523.25]],
      ["下卷/05 黎明之前", 23, [329.63, 415.3, 493.88]],
      ["下卷/06 晨光", 17, [392, 523.25, 659.25]],
    ],
  },
  {
    dir: "晨读散文集",
    group: "",
    tracks: [
      ["01 春草", 18, [523.25, 659.25, 587.33]],
      ["02 夏蝉", 16, [587.33, 698.46, 659.25]],
      ["03 秋叶", 20, [493.88, 587.33, 523.25]],
    ],
  },
  {
    dir: "单篇 · 小站夜灯",
    group: "",
    tracks: [["单篇 · 小站夜灯", 19, [349.23, 440, 523.25]]],
  },
];

export function createDemoLibrary(targetDir, { force = false } = {}) {
  const existed = fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0;
  if (existed && !force) return { dir: targetDir, created: false };
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  for (const book of DEMO_BOOKS) {
    for (const [title, seconds, notes] of book.tracks) {
      // 授权根目录下的第一级文件夹即书名；`title` 中可含 `/` 表示书内子目录，仍归入同一本书。
      writeToneWav(path.join(targetDir, book.dir, `${title}.wav`), seconds, notes);
    }
  }
  fs.writeFileSync(path.join(targetDir, "说明.txt"), "示例书库由 scripts/make-demo-library.mjs 生成，音频为程序合成的 WAV 提示音，仅用于预览界面与播放流程。\n", "utf8");
  return { dir: targetDir, created: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = path.resolve(process.argv[2] || path.join(root, "demo-library"));
  const result = createDemoLibrary(target);
  console.log(result.created ? `已生成示例书库：${result.dir}` : `示例书库已存在：${result.dir}`);
}
