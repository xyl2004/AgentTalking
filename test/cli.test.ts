import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const ARGS = ['--disable-warning=ExperimentalWarning', CLI];

function tempHome(t: { after(fn: () => void): void }): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(home: string, ...args: string[]) {
  return spawnSync(process.execPath, [...ARGS, ...args], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
}

/** 像真实的 agent 一样，通过标准输入输出连接。 */
async function talk(home: string, agent: string, calls: { name: string; arguments: object }[]): Promise<string[]> {
  const child = spawn(process.execPath, [...ARGS, 'mcp', '--agent', agent], { cwd: home, env: { ...process.env, HOME: home } });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (id: number, method: string, params: object): Promise<any> => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return JSON.parse(String((await lines.next()).value));
  };
  await ask(0, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const out: string[] = [];
  for (const [i, call] of calls.entries()) out.push((await ask(i + 1, 'tools/call', call)).result.content[0].text);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.stdin.end();
  await exited;
  return out;
}

test('两个 agent 的进程共用记忆，连接断开后自动退出', { timeout: 20_000 }, async (t) => {
  const home = tempHome(t);
  await talk(home, 'claude-code', [{ name: 'remember', arguments: { kind: 'progress', title: '登录改版', body: '还剩测试', project_dir: home } }]);
  const [found] = await talk(home, 'antigravity', [{ name: 'recall', arguments: { query: '登录', project_dir: home } }]);
  assert.match(found ?? '', /Claude Code/);
  assert.match(run(home, 'search', '登录').stdout, /登录改版/);
  assert.match(run(home, 'recent').stdout, /登录改版/);
});

test('不加 --apply 时只显示，不修改任何文件', (t) => {
  const home = tempHome(t);
  const result = run(home, 'setup');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /还没有修改任何内容/);
  assert.equal(run(home, 'uninstall').status, 0);
  assert.deepEqual(fs.readdirSync(home), []);
});

test('不在终端里时不能用命令删除', (t) => {
  const result = run(tempHome(t), 'delete', '1');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /手动确认/);
});

test('参数不对时给出说明', (t) => {
  const home = tempHome(t);
  assert.match(run(home, 'mcp').stderr, /--agent/);
  assert.match(run(home, 'setup', '--only', 'nobody').stderr, /不认识的 agent/);
  assert.match(run(home).stdout, /setup/);
});

test('排除项目时会换算成同一个项目，写错时不会假装成功', async (t) => {
  const home = tempHome(t);
  const project = path.join(home, 'app');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  fs.mkdirSync(path.join(project, 'src'));
  const recall = () => talk(home, 'codex', [{ name: 'recall', arguments: { query: '登录', project_dir: project } }]);
  await talk(home, 'claude-code', [{ name: 'remember', arguments: { kind: 'fact', title: '登录', body: '内容', project_dir: project } }]);
  assert.match((await recall())[0] ?? '', /内容/);
  for (const value of [`${project}/`, path.join(project, 'src')]) {
    assert.ok(run(home, 'exclude', value).stdout.includes(project));
    assert.match((await recall())[0] ?? '', /没有找到/);
    run(home, 'exclude', value, '--remove');
    assert.match((await recall())[0] ?? '', /内容/);
  }
  const typo = run(home, 'exclude', 'claude');
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /claude-code/);
  assert.equal(run(home, 'exclude', '(未选项目)').status, 0);
});
