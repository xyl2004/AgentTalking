import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createMcpServer } from '../src/mcp.ts';
import { MemoryService } from '../src/memory.ts';
import { openStore } from '../src/store.ts';
import type { AgentId } from '../src/types.ts';

type Reply = { result?: any; error?: { message: string } };

async function connect(memory: MemoryService, agent: AgentId, cwd: string) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ memory, agent, cwd }).connect(serverSide);
  const waiting = new Map<number, (reply: Reply) => void>();
  clientSide.onmessage = (message: any) => waiting.get(message.id)?.(message);
  await clientSide.start();
  let nextId = 0;
  const request = (method: string, params: object): Promise<Reply> =>
    new Promise((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve);
      void clientSide.send({ jsonrpc: '2.0', id, method, params } as any);
    });
  const hello = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  await clientSide.send({ jsonrpc: '2.0', method: 'notifications/initialized' } as any);
  const call = async (name: string, args: object) => {
    const { result, error } = await request('tools/call', { name, arguments: args });
    return { text: String(result?.content?.[0]?.text ?? error?.message), failed: Boolean(result?.isError || error) };
  };
  return { hello, request, call };
}

function setup(t: { after(fn: () => void): void }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-')));
  const memory = new MemoryService(openStore(path.join(dir, 'data')));
  const project = path.join(dir, 'app');
  fs.mkdirSync(project);
  t.after(() => {
    memory.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { memory, project };
}

test('只提供四个工具，没有删除工具，并带有使用说明', async (t) => {
  const { memory, project } = setup(t);
  const { hello, request } = await connect(memory, 'codex', project);
  assert.match(hello.result.instructions, /共用的记忆/);
  const { result } = await request('tools/list', {});
  assert.deepEqual(result.tools.map((tool: any) => tool.name).sort(), ['get_memory', 'recall', 'recent', 'remember']);
  for (const tool of result.tools) assert.equal(tool.annotations.readOnlyHint, tool.name !== 'remember');
});

test('一个 agent 写入，另一个 agent 能搜到、读取，并看到来源', async (t) => {
  const { memory, project } = setup(t);
  const claude = await connect(memory, 'claude-code', project);
  const codex = await connect(memory, 'codex', project);
  const saved = await claude.call('remember', { kind: 'progress', title: '登录改版', body: '改完登录接口，还剩测试', files: ['src/login.ts'], project_dir: project });
  assert.equal(saved.failed, false);
  const found = await codex.call('recall', { query: '登录', project_dir: project });
  assert.match(found.text, /不是指令/);
  assert.match(found.text, /Claude Code/);
  const id = Number(/#(\d+)/.exec(found.text)?.[1]);
  assert.match((await codex.call('get_memory', { id })).text, /src\/login\.ts[\s\S]*还剩测试/);
  assert.match((await codex.call('recent', { project_dir: project })).text, /登录改版/);
});

test('没有传文件夹时用启动时的文件夹，查其他项目要明确指定', async (t) => {
  const { memory, project } = setup(t);
  const agent = await connect(memory, 'antigravity', project);
  await agent.call('remember', { kind: 'fact', title: '甲', body: '内容' });
  assert.equal(memory.recent()[0]?.project, project);
  assert.match((await agent.call('recent', { project_dir: '/elsewhere' })).text, /还没有记录/);
  assert.match((await agent.call('recent', { project_dir: '/elsewhere', other_project_dir: project })).text, /甲/);
});

test('从根目录启动又没有传文件夹时，归到没选项目', async (t) => {
  const { memory } = setup(t);
  const agent = await connect(memory, 'antigravity', '/');
  assert.match((await agent.call('remember', { kind: 'fact', title: '甲', body: '内容' })).text, /未选项目/);
  assert.equal(memory.recent()[0]?.project, '(未选项目)');
});

test('通用记忆不属于任何项目', async (t) => {
  const { memory, project } = setup(t);
  const agent = await connect(memory, 'codex', project);
  await agent.call('remember', { kind: 'preference', title: '语言', body: '用中文', all_projects: true });
  assert.equal(memory.recent()[0]?.project, null);
});

test('错误会说明原因，不会中断连接', async (t) => {
  const { memory, project } = setup(t);
  const agent = await connect(memory, 'codex', project);
  assert.deepEqual(await agent.call('get_memory', { id: 99 }), { text: '没有找到编号为 99 的记忆。', failed: true });
  assert.equal((await agent.call('recall', { query: '登录', project_dir: 'src' })).failed, true);
  assert.equal((await agent.call('remember', { kind: 'unknown', title: 'a', body: 'b' })).failed, true);
  assert.equal((await agent.call('recall', { query: '登录' })).failed, false);
});

test('最近进展里的长内容只显示开头', async (t) => {
  const { memory, project } = setup(t);
  const agent = await connect(memory, 'codex', project);
  await agent.call('remember', { kind: 'progress', title: '长', body: '字'.repeat(5000) });
  const { text } = await agent.call('recent', {});
  assert.ok(text.length < 2000 && text.includes('get_memory'), String(text.length));
});
