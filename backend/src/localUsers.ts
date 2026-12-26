import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ValidationError } from "./validation";

const scryptAsync = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options?: crypto.ScryptOptions,
) => Promise<Buffer>;

const USERNAME_PATTERN = /^[A-Za-z0-9_\-\u4e00-\u9fa5]{2,24}$/;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 72;
const MAX_DISPLAY_NAME_LENGTH = 24;
const MAX_USERS = 200;
const FIRST_UID = 100001;
const ID_PATTERN = /^u-[0-9a-f]{12}$/;
const HASH_PATTERN = /^[0-9a-f]{128}$/;
const SALT_PATTERN = /^[0-9a-f]{32}$/;

export interface LocalUserRecord {
  id: string;
  /** 应用内数字 uid（从 100001 起分配），用于数据目录与进度隔离。 */
  uid: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  passwordHash: string;
  passwordSalt: string;
  /** 书库来源：创建者当时的身份（NAS 授权 / 本地开发），自定义账号共享该身份可见的书库。 */
  ownerMode: "fnos" | "local";
  ownerUid: number;
  createdAt: number;
  updatedAt: number;
}

export interface PublicLocalUser {
  id: string;
  uid: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  ownerMode: "fnos" | "local";
  ownerUid: number;
  createdAt: number;
  updatedAt: number;
}

interface LocalUsersFile {
  version: 1;
  nextUid: number;
  users: LocalUserRecord[];
}

/** 自定义用户的存储目录键，例如 custom-100001；与 NAS 纯数字 uid 目录互不冲突。 */
export function customUidText(uid: number): string {
  return `custom-${uid}`;
}

export function publicLocalUser(record: LocalUserRecord): PublicLocalUser {
  return {
    id: record.id,
    uid: record.uid,
    username: record.username,
    displayName: record.displayName,
    isAdmin: record.isAdmin,
    ownerMode: record.ownerMode,
    ownerUid: record.ownerUid,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = (await scryptAsync(password, salt, 64)).toString("hex");
  return { hash, salt };
}

async function verifyPassword(password: string, salt: string, expectedHex: string): Promise<boolean> {
  try {
    const expected = Buffer.from(expectedHex, "hex");
    const actual = await scryptAsync(password, salt, 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function normalizeUsername(input: unknown): string {
  if (typeof input !== "string") throw new ValidationError("请填写用户名");
  const value = input.trim();
  if (!USERNAME_PATTERN.test(value)) {
    throw new ValidationError("用户名需为 2–24 位字母、数字、下划线、短横线或中文");
  }
  return value;
}

function normalizeDisplayName(input: unknown, fallback: string): string {
  if (input === undefined || input === null) return fallback;
  if (typeof input !== "string") throw new ValidationError("显示名称不合法");
  const value = input.trim();
  if (!value) return fallback;
  if (Array.from(value).length > MAX_DISPLAY_NAME_LENGTH) {
    throw new ValidationError(`显示名称最多 ${MAX_DISPLAY_NAME_LENGTH} 个字符`);
  }
  return value;
}

function validatePassword(input: unknown): string {
  if (typeof input !== "string" || input.length < MIN_PASSWORD_LENGTH || input.length > MAX_PASSWORD_LENGTH) {
    throw new ValidationError(`密码长度需为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 位`);
  }
  if (input.trim().length === 0) throw new ValidationError("密码不能全为空格");
  return input;
}

function isValidRecord(value: unknown): value is LocalUserRecord {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<LocalUserRecord>;
  return (
    typeof item.id === "string" &&
    ID_PATTERN.test(item.id) &&
    typeof item.uid === "number" &&
    Number.isInteger(item.uid) &&
    item.uid >= FIRST_UID &&
    typeof item.username === "string" &&
    USERNAME_PATTERN.test(item.username) &&
    typeof item.displayName === "string" &&
    item.displayName.length > 0 &&
    typeof item.isAdmin === "boolean" &&
    typeof item.passwordHash === "string" &&
    HASH_PATTERN.test(item.passwordHash) &&
    typeof item.passwordSalt === "string" &&
    SALT_PATTERN.test(item.passwordSalt) &&
    (item.ownerMode === "fnos" || item.ownerMode === "local") &&
    typeof item.ownerUid === "number" &&
    Number.isInteger(item.ownerUid) &&
    item.ownerUid >= 0 &&
    typeof item.createdAt === "number" &&
    typeof item.updatedAt === "number"
  );
}

/**
 * 应用自定义账号存储（${DATA_DIR}/local-users.json，权限 0600，原子写）。
 * - 登录密码使用 scrypt + 每用户随机盐，只保存哈希；
 * - 书库来源记录创建者的身份（ownerMode / ownerUid），自定义账号自身的进度、设置、
 *   按书跳过设置保存在 users/custom-<uid>/ 下，与 NAS 账号数据完全隔离。
 */
export class LocalUserStore {
  private readonly file: string;
  private readonly dir: string;
  private users: Map<string, LocalUserRecord> | null = null;
  private nextUid = FIRST_UID;
  private loading: Promise<void> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataRoot: string) {
    this.dir = dataRoot;
    this.file = path.join(dataRoot, "local-users.json");
  }

  private async load(): Promise<Map<string, LocalUserRecord>> {
    if (this.users) return this.users;
    if (!this.loading) {
      this.loading = (async () => {
        const map = new Map<string, LocalUserRecord>();
        let nextUid = FIRST_UID;
        try {
          const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<LocalUsersFile>;
          if (raw && raw.version === 1 && Array.isArray(raw.users)) {
            for (const entry of raw.users) {
              if (!isValidRecord(entry)) continue;
              if (map.has(entry.id)) continue;
              map.set(entry.id, {
                id: entry.id,
                uid: entry.uid,
                username: entry.username,
                displayName: entry.displayName,
                isAdmin: entry.isAdmin,
                passwordHash: entry.passwordHash,
                passwordSalt: entry.passwordSalt,
                ownerMode: entry.ownerMode,
                ownerUid: entry.ownerUid,
                createdAt: entry.createdAt,
                updatedAt: entry.updatedAt,
              });
              if (entry.uid + 1 > nextUid) nextUid = entry.uid + 1;
            }
          }
          if (typeof raw?.nextUid === "number" && Number.isInteger(raw.nextUid) && raw.nextUid > nextUid) {
            nextUid = raw.nextUid;
          }
        } catch {
          // 文件不存在或损坏：视为还没有自定义用户。
        }
        // 防止历史数据导致 uid 冲突
        for (const record of map.values()) {
          if (record.uid >= nextUid) nextUid = record.uid + 1;
        }
        this.nextUid = nextUid;
        this.users = map;
      })().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
    if (!this.users) throw new Error("自定义用户存储初始化失败");
    return this.users;
  }

  private persist(map: Map<string, LocalUserRecord>): Promise<void> {
    const snapshot: LocalUsersFile = {
      version: 1,
      nextUid: this.nextUid,
      users: [...map.values()].sort((a, b) => a.createdAt - b.createdAt || a.uid - b.uid),
    };
    const text = JSON.stringify(snapshot, null, 2);
    const task = this.writeChain.then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
      await fs.rename(tmp, this.file);
    });
    this.writeChain = task.catch(() => undefined);
    return task;
  }

  async list(): Promise<PublicLocalUser[]> {
    const map = await this.load();
    return [...map.values()]
      .sort((a, b) => a.createdAt - b.createdAt || a.uid - b.uid)
      .map(publicLocalUser);
  }

  async findById(id: string): Promise<LocalUserRecord | null> {
    const map = await this.load();
    return map.get(id) ?? null;
  }

  async findByUid(uid: number): Promise<LocalUserRecord | null> {
    if (!Number.isInteger(uid)) return null;
    const map = await this.load();
    for (const record of map.values()) {
      if (record.uid === uid) return record;
    }
    return null;
  }

  async findByUsername(username: string): Promise<LocalUserRecord | null> {
    const key = username.trim().toLowerCase();
    if (!key) return null;
    const map = await this.load();
    for (const record of map.values()) {
      if (record.username.toLowerCase() === key) return record;
    }
    return null;
  }

  /** 校验用户名与密码；用户不存在时也执行一次 scrypt，降低通过响应时间枚举用户名的风险。 */
  async authenticate(usernameInput: unknown, passwordInput: unknown): Promise<LocalUserRecord | null> {
    if (typeof usernameInput !== "string" || typeof passwordInput !== "string") return null;
    const username = usernameInput.trim();
    if (!username || username.length > 64 || !passwordInput || passwordInput.length > 1024) return null;
    const record = await this.findByUsername(username);
    if (!record) {
      await hashPassword(passwordInput).catch(() => undefined);
      return null;
    }
    const ok = await verifyPassword(passwordInput, record.passwordSalt, record.passwordHash);
    return ok ? record : null;
  }

  async create(input: unknown, actor: { mode: "fnos" | "local"; uid: number }): Promise<PublicLocalUser> {
    const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const username = normalizeUsername(source.username);
    const displayName = normalizeDisplayName(source.displayName, username);
    const password = validatePassword(source.password);
    if (source.isAdmin !== undefined && typeof source.isAdmin !== "boolean") {
      throw new ValidationError("角色不合法");
    }
    const isAdmin = source.isAdmin === true;

    const map = await this.load();
    if (map.size >= MAX_USERS) throw new ValidationError(`自定义用户数量已达上限（${MAX_USERS}）`);
    const lower = username.toLowerCase();
    for (const record of map.values()) {
      if (record.username.toLowerCase() === lower) throw new ValidationError("用户名已存在，请换一个");
    }

    const { hash, salt } = await hashPassword(password);
    const now = Date.now();
    let id = `u-${crypto.randomBytes(6).toString("hex")}`;
    while (map.has(id)) id = `u-${crypto.randomBytes(6).toString("hex")}`;
    const record: LocalUserRecord = {
      id,
      uid: this.nextUid,
      username,
      displayName,
      isAdmin,
      passwordHash: hash,
      passwordSalt: salt,
      ownerMode: actor.mode === "fnos" ? "fnos" : "local",
      ownerUid: actor.uid,
      createdAt: now,
      updatedAt: now,
    };
    this.nextUid += 1;
    map.set(id, record);
    await this.persist(map);
    return publicLocalUser(record);
  }

  /** 修改自定义用户：用户名 / 显示名称 / 角色 / 密码（密码留空表示不修改）。 */
  async update(id: string, input: unknown): Promise<{ user: PublicLocalUser; passwordChanged: boolean } | null> {
    const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const map = await this.load();
    const record = map.get(id);
    if (!record) return null;

    const username = "username" in source && source.username !== undefined ? normalizeUsername(source.username) : record.username;
    const lower = username.toLowerCase();
    for (const other of map.values()) {
      if (other.id !== id && other.username.toLowerCase() === lower) {
        throw new ValidationError("用户名已存在，请换一个");
      }
    }
    const displayName = "displayName" in source ? normalizeDisplayName(source.displayName, username) : record.displayName;

    let isAdmin = record.isAdmin;
    if ("isAdmin" in source && source.isAdmin !== undefined) {
      if (typeof source.isAdmin !== "boolean") throw new ValidationError("角色不合法");
      isAdmin = source.isAdmin;
    }

    let passwordHash = record.passwordHash;
    let passwordSalt = record.passwordSalt;
    let passwordChanged = false;
    if (source.password !== undefined && source.password !== null && source.password !== "") {
      const password = validatePassword(source.password);
      const hashed = await hashPassword(password);
      passwordHash = hashed.hash;
      passwordSalt = hashed.salt;
      passwordChanged = true;
    }

    const next: LocalUserRecord = {
      ...record,
      username,
      displayName: displayName || username,
      isAdmin,
      passwordHash,
      passwordSalt,
      updatedAt: Date.now(),
    };
    map.set(id, next);
    await this.persist(map);
    return { user: publicLocalUser(next), passwordChanged };
  }

  async remove(id: string): Promise<LocalUserRecord | null> {
    const map = await this.load();
    const record = map.get(id);
    if (!record) return null;
    map.delete(id);
    await this.persist(map);
    return record;
  }
}
