import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryService } from '../src/memory.ts';
import { openStore } from '../src/store.ts';
import { startWeb } from '../src/web/server.ts';

type Headers = Record<string, string>;

async function setup(t: { after(fn: () => unknown): void }, idleMs?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-'));
  const memory = new MemoryService(openStore(dir));
  const web = await startWeb({ memory, connections: () => [], idleMs });
  t.after(async () => {
    await web.close();
    memory.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { origin, port, hash } = new URL(web.url);
  const key = hash.replace('#key=', '');
  const send = (method: string, route: string, headers: Headers = {}, body?: unknown) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port, path: route, method, headers }, (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk) => (text += chunk)).on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
      });
      request.on('error', reject).end(body === undefined ? undefined : JSON.stringify(body));
    });
  const json = { Origin: origin, 'Content-Type': 'application/json' };
  const login = async (): Promise<Headers> => {
    const reply = await send('POST', '/api/session', json, { key });
    return { ...json, 'X-Agenttalking-Session': JSON.parse(reply.body).session };
  };
  return { memory, web, origin, key, send, json, login };
}

test('打开凭证只能用一次，没有登录不能读取内容', async (t) => {
  const { send, json, key, login } = await setup(t);
  assert.equal((await send('GET', '/api/memories')).status, 401);
  assert.equal((await send('POST', '/api/session', json, { key: 'wrong' })).status, 401);
  const auth = await login();
  assert.equal((await send('GET', '/api/memories', auth)).status, 200);
  assert.equal((await send('POST', '/api/session', json, { key })).status, 401);
});

test('拒绝其他网站和其他访问地址', async (t) => {
  const { send, login } = await setup(t);
  const auth = await login();
  assert.equal((await send('GET', '/', { Host: 'evil.example' })).status, 403);
  assert.equal((await send('GET', '/api/memories', { ...auth, Origin: 'https://evil.example' })).status, 403);
  const { Origin: _, ...withoutOrigin } = auth;
  assert.equal((await send('POST', '/api/delete', withoutOrigin, { id: 1 })).status, 403);
});

test('只提供三个页面文件，并限制网页能加载的内容', async (t) => {
  const { send } = await setup(t);
  for (const route of ['/', '/app.js', '/style.css']) {
    const reply = await send('GET', route);
    assert.equal(reply.status, 200);
    assert.match(String(reply.headers['content-security-policy']), /default-src 'none'/);
  }
  assert.equal((await send('GET', '/../server.ts')).status, 404);
  assert.equal((await send('GET', '/%2e%2e/server.ts')).status, 404);
});

test('页面代码不会把记忆当成网页内容执行', () => {
  const code = fs.readFileSync(new URL('../src/web/static/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
});

test('可以搜索、翻页、删除和排除', async (t) => {
  const { memory, send, login } = await setup(t);
  for (let i = 0; i < 31; i++) memory.remember({ agent: 'codex', project: '/work/app', kind: 'progress', title: `第 ${i} 条`, body: i === 7 ? '登录接口' : '其他' });
  const auth = await login();
  const get = async (route: string) => JSON.parse((await send('GET', route, auth)).body);
  const first = await get('/api/memories?kind=progress');
  assert.equal(first.items.length, 30);
  assert.equal(first.more, true);
  assert.equal((await get(`/api/memories?before=${first.items.at(-1).id}`)).items.length, 1);
  const [hit] = (await get(`/api/memories?q=${encodeURIComponent('登录')}`)).items;
  assert.equal(hit.title, '第 7 条');
  assert.equal((await send('POST', '/api/delete', auth, { id: hit.id })).status, 200);
  assert.equal((await send('POST', '/api/delete', auth, { id: hit.id })).status, 404);
  assert.equal((await send('POST', '/api/exclude', auth, { type: 'project', value: '/work/app', excluded: true })).status, 200);
  assert.equal(memory.recent().length, 0);
  assert.equal((await get('/api/memories')).items.length, 30);
  assert.deepEqual((await get('/api/overview')).exclusions, [{ type: 'project', value: '/work/app' }]);
});

test('格式不对的请求会被拒绝', async (t) => {
  const { send, login } = await setup(t);
  const auth = await login();
  assert.equal((await send('POST', '/api/delete', auth, { id: 'all' })).status, 400);
  assert.equal((await send('POST', '/api/exclude', auth, { type: 'kind', value: 'x', excluded: true })).status, 400);
  assert.equal((await send('POST', '/api/delete', { ...auth, 'Content-Type': 'text/plain' }, { id: 1 })).status, 415);
  assert.equal((await send('POST', '/api/delete', auth, { id: 1, pad: 'x'.repeat(70_000) })).status, 413);
});

test('没有操作时自动关闭', async (t) => {
  const { web } = await setup(t, 50);
  await web.closed;
});
