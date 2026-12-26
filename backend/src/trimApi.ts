import http from "node:http";
import fs from "node:fs";

/** 飞牛 fnOS 开放 API 的本机 Unix Socket 与接口路径（见《调用方式》文档）。 */
export const TRIM_API_SOCKET = "/var/run/trim_open_gateway_apiscope.socket";
const TRIM_API_PATH = "/api/v1/trimapp";
const TRIM_API_TIMEOUT_MS = 8000;

export class TrimApiError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "TrimApiError";
  }
}

interface TrimEnvelope<T> {
  reqId?: string;
  code?: number;
  msg?: string;
  data?: T;
}

let requestSeq = 0;

/**
 * 当前进程是否运行在飞牛 fnOS 宿主中（存在开放 API Socket 且注入了 token）。
 * token 每次调用时都从 process.env.TRIM_API_TOKEN 读取，不持久化、不下发前端。
 */
export function isTrimHostAvailable(): boolean {
  return Boolean(process.env.TRIM_API_TOKEN) && fs.existsSync(TRIM_API_SOCKET);
}

/** 通过 Unix Socket 调用后端开放 API：POST /api/v1/trimapp。 */
export function callTrimApi<T>(req: string, data: Record<string, unknown>, appName: string): Promise<T> {
  const token = process.env.TRIM_API_TOKEN;
  if (!token) {
    return Promise.reject(new TrimApiError(-1, "缺少 TRIM_API_TOKEN，无法调用开放 API"));
  }

  const payload = JSON.stringify({
    reqId: `${Date.now()}-${++requestSeq}`,
    req,
    appName,
    data,
  });

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const request = http.request(
      {
        socketPath: TRIM_API_SOCKET,
        path: TRIM_API_PATH,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          Authorization: `Bearer ${token}`,
        },
        timeout: TRIM_API_TIMEOUT_MS,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > 2 * 1024 * 1024) {
            request.destroy(new TrimApiError(-1, "开放 API 响应过大"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: TrimEnvelope<T>;
          try {
            body = JSON.parse(text) as TrimEnvelope<T>;
          } catch {
            finish(() =>
              reject(new TrimApiError(-1, `开放 API 返回了无法解析的内容（HTTP ${response.statusCode ?? 0}）`)),
            );
            return;
          }
          if (!body || body.code !== 0) {
            finish(() =>
              reject(
                new TrimApiError(
                  typeof body?.code === "number" ? body.code : -1,
                  body?.msg || `开放 API 调用失败（HTTP ${response.statusCode ?? 0}）`,
                ),
              ),
            );
            return;
          }
          finish(() => resolve((body.data ?? {}) as T));
        });
        response.on("error", (error) => {
          finish(() => reject(new TrimApiError(-1, `读取开放 API 响应失败：${error.message}`)));
        });
      },
    );

    request.on("timeout", () => {
      request.destroy(new TrimApiError(-2, "开放 API 调用超时"));
    });
    request.on("error", (error) => {
      finish(() =>
        reject(error instanceof TrimApiError ? error : new TrimApiError(-1, `无法连接飞牛 fnOS 开放 API：${error.message}`)),
      );
    });
    request.end(payload);
  });
}

/** 查询当前用户授权给应用的目录路径（仅目录授权结果）。 */
export async function getUserAccessibleFolders(uid: number, appName: string): Promise<string[]> {
  const data = await callTrimApi<{ paths?: unknown }>("trim.file.getUserAccessibleFolders", { uid }, appName);
  if (!Array.isArray(data.paths)) return [];
  return data.paths.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** 批量检查某个用户对若干路径是否可读。返回可读路径集合；调用失败时抛出异常，由上层拒绝返回内容。 */
export async function getReadablePaths(uid: number, paths: string[], appName: string): Promise<Set<string>> {
  const readable = new Set<string>();
  const CHUNK = 200;
  for (let offset = 0; offset < paths.length; offset += CHUNK) {
    const chunk = paths.slice(offset, offset + CHUNK);
    const data = await callTrimApi<unknown>("trim.file.checkUserACL", { uid, path: chunk }, appName);
    if (!Array.isArray(data)) continue;
    for (const item of data) {
      if (item && typeof item === "object" && (item as { readable?: unknown }).readable === true) {
        const itemPath = (item as { path?: unknown }).path;
        if (typeof itemPath === "string") readable.add(itemPath);
      }
    }
  }
  return readable;
}

/** 把 /vol1/... 内部路径转换成可展示的语义化路径。失败时返回空映射，由调用方降级处理。 */
export async function convertPaths(
  paths: string[],
  language: string,
  appName: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (paths.length === 0) return result;
  try {
    const data = await callTrimApi<{ result?: Array<{ path?: unknown; semanticPath?: unknown }> }>(
      "trim.file.convertPath",
      { path: paths, language },
      appName,
    );
    if (Array.isArray(data.result)) {
      for (const item of data.result) {
        if (item && typeof item.path === "string" && typeof item.semanticPath === "string") {
          result.set(item.path, item.semanticPath);
        }
      }
    }
  } catch {
    // 展示路径转换失败不影响核心功能，调用方会用目录名兜底。
  }
  return result;
}

/** 删除当前用户对某个目录的授权。 */
export async function delUserAccessibleFolder(uid: number, folderPath: string, appName: string): Promise<boolean> {
  const data = await callTrimApi<{ suc?: unknown }>(
    "trim.file.delUserAccessibleFolder",
    { uid, path: folderPath },
    appName,
  );
  return data.suc === true;
}
