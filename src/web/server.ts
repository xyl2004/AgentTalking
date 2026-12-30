import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { MemoryService } from '../memory.ts';
import { AGENT_LABELS, KIND_LABELS, UserError } from '../types.ts';

export interface ConnectionStatus {
  id: string;
  label: string;
  connected: boolean;
  lastSeen: string | null;
}

export interface WebOptions {
  memory: MemoryService;
  connections: () => ConnectionStatus[];
  idleMs?: number;
}

export interface WebServer {
  /** 带一次性凭证的打开地址。 */
  url: string;
  close(): Promise<void>;
  closed: Promise<void>;
}

const STATIC: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readJson(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/.test(request.headers['content-type'] ?? '')) throw new HttpError(415, '请求格式不对。');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > 64_000) throw new HttpError(413, '请求内容太长。');
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object') return value as Record<string, unknown>;
  } catch {
    // 统一在下面报错。
  }
  throw new HttpError(400, '请求格式不对。');
}

export async function startWeb({ memory, connections, idleMs = 30 * 60_000 }: WebOptions): Promise<WebServer> {
  let openKey: string | null = randomBytes(32).toString('base64url');
  const session = randomBytes(32).toString('base64url');
  let origin = '';
  let timer: NodeJS.Timeout | undefined;

  const api = async (request: http.IncomingMessage, url: URL): Promise<unknown> => {
    const route = `${request.method} ${url.pathname}`;
    if (route === 'POST /api/session') {
      const { key } = await readJson(request);
      if (typeof key !== 'string' || !openKey || !same(key, openKey)) {
        throw new HttpError(401, '这个链接已经用过了，请重新双击 agenttalking 图标。');
      }
      openKey = null;
      return { session };
    }
    if (!same(String(request.headers['x-agenttalking-session'] ?? ''), session)) {
      throw new HttpError(401, '请重新双击 agenttalking 图标打开。');
    }
    timer?.refresh();

    const param = (name: string): string | undefined => url.searchParams.get(name) || undefined;
    const filter = { agent: param('agent'), project: param('project'), kind: param('kind'), includeExcluded: true };
    if (route === 'GET /api/memories') {
      const query = param('q');
      if (query) {
        return { items: memory.recall({ ...filter, query, limit: 50 }).map((hit) => ({ ...hit.memory, snippet: hit.snippet })), more: false };
      }
      const before = param('before') ? Number(param('before')) : undefined;
      if (before !== undefined && !Number.isSafeInteger(before)) throw new HttpError(400, '请求格式不对。');
      const items = memory.recent({ ...filter, before, limit: 30 });
      return { items, more: items.length === 30 };
    }
    if (route === 'GET /api/overview') {
      return {
        ...memory.facets(),
        agentLabels: AGENT_LABELS,
        kindLabels: KIND_LABELS,
        connections: connections(),
        exclusions: memory.exclusions(),
      };
    }
    if (route === 'POST /api/delete') {
      const { id } = await readJson(request);
      if (!Number.isSafeInteger(id)) throw new HttpError(400, '请求格式不对。');
      if (!memory.remove(id as number)) throw new HttpError(404, '这条记忆已经不存在了。');
      return { ok: true };
    }
    if (route === 'POST /api/exclude') {
      const { type, value, excluded } = await readJson(request);
      if ((type !== 'agent' && type !== 'project') || typeof value !== 'string' || typeof excluded !== 'boolean') {
        throw new HttpError(400, '请求格式不对。');
      }
      memory.setExcluded({ type, value }, excluded);
      return { ok: true };
    }
    throw new HttpError(404, '没有这个页面。');
  };

  const server = http.createServer(async (request, response) => {
    const send = (status: number, type: string, body: string | Buffer): void => {
      response.writeHead(status, { ...HEADERS, 'Content-Type': type });
      response.end(body);
    };
    const json = (status: number, value: unknown): void => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    try {
      // 核对访问地址和请求来源，拒绝其他网站借浏览器发来的请求。
      if (`http://${request.headers.host}` !== origin) throw new HttpError(403, '拒绝访问。');
      const from = request.headers.origin;
      if (from !== undefined ? from !== origin : request.method !== 'GET') throw new HttpError(403, '拒绝访问。');
      const url = new URL(request.url ?? '/', origin);
      if (url.pathname.startsWith('/api/')) return json(200, await api(request, url));
      const asset = request.method === 'GET' ? STATIC[url.pathname] : undefined;
      if (!asset) throw new HttpError(404, '没有这个页面。');
      send(200, asset[1], fs.readFileSync(fileURLToPath(new URL(`./static/${asset[0]}`, import.meta.url))));
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      if (error instanceof UserError) return json(400, { error: error.message });
      console.error('[agenttalking]', error);
      json(500, { error: 'agenttalking 出错了，这次操作没有完成。' });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const closed = new Promise<void>((resolve) => server.once('close', resolve));
  const close = (): Promise<void> => {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    return closed;
  };
  timer = setTimeout(() => void close(), idleMs);
  return { url: `${origin}/#key=${openKey}`, close, closed };
}
