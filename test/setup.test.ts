import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { connect, disconnect, hasRules, isConnected, targets } from '../src/setup/agents.ts';
import { commandFor, findNode, installApp, installLauncher } from '../src/setup/install.ts';
import { END, RULES, START, addRules, removeRules } from '../src/setup/rules.ts';

function tempHome(t: { after(fn: () => void): void }): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function executable(file: string, script: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

test('规则可以重复加入和移除，不影响原有内容', () => {
  const original = '# 我的说明\n\n用中文回答。\n';
  const once = addRules(original);
  assert.ok(once.startsWith(original.trimEnd()) && once.includes(RULES));
  assert.equal(addRules(once), once);
  assert.equal(removeRules(once), original);
  assert.equal(removeRules(addRules('')), '');
  assert.equal(removeRules(`前面\n\n${RULES}\n\n后面\n`), '前面\n\n后面\n');
  assert.equal(removeRules(original), original);
});

test('标记不完整时停止，不乱改文件', () => {
  for (const text of [START, END, `${END}\n${START}`, `${RULES}\n${RULES}`]) {
    assert.throws(() => addRules(text), /不完整/);
    assert.throws(() => removeRules(text), /不完整/);
  }
});

// 假的 agent 程序：按收到的参数修改连接配置。
const FAKE = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const file = path.join(process.env.HOME, process.env.FAKE_CONFIG);
const args = process.argv.slice(2);
// 和真实的程序一样，写新文件再替换，所以权限会变成新文件的权限。
const save = (text) => { fs.writeFileSync(file + '.new', text, { mode: 0o600 }); fs.renameSync(file + '.new', file); };
if (process.env.FAKE_FAIL) { console.error('登录已过期'); process.exit(1); }
if (file.endsWith('.toml')) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const rest = text.replace(/\\n?\\[mcp_servers\\.agenttalking\\][\\s\\S]*$/, '');
  save(args[1] === 'add' ? rest + '\\n[mcp_servers.agenttalking]\\ncommand = "x"\\n' : rest);
} else {
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  data.mcpServers ??= {};
  if (args[1] === 'add') data.mcpServers.agenttalking = { command: args.slice(args.indexOf('--') + 1) };
  else delete data.mcpServers.agenttalking;
  save(JSON.stringify(data));
}
`;

for (const id of ['claude-code', 'codex', 'antigravity'] as const) {
  test(`连接和移除 ${id}：先备份，其他设置不变`, (t) => {
    const home = tempHome(t);
    const target = targets(home).find((item) => item.id === id)!;
    target.programs = [executable(path.join(home, 'fake'), FAKE)];
    process.env.FAKE_CONFIG = path.relative(home, target.configFile);
    t.after(() => delete process.env.FAKE_CONFIG);
    const original = target.configFile.endsWith('.toml') ? 'model = "x"\n' : '{"other":1,"mcpServers":{"keep":{}}}';
    fs.mkdirSync(path.dirname(target.configFile), { recursive: true });
    fs.writeFileSync(target.configFile, original, { mode: 0o644 });
    fs.mkdirSync(path.dirname(target.rulesFile), { recursive: true });
    fs.writeFileSync(target.rulesFile, '原有说明\n', { mode: 0o644 });

    const backups = path.join(home, 'backups');
    connect(target, ['node', 'cli.ts'], home, backups);
    connect(target, ['node', 'cli.ts'], home, backups);
    assert.ok(isConnected(target) && hasRules(target));
    assert.equal(fs.readFileSync(target.rulesFile, 'utf8').split(START).length, 2);
    assert.equal(fs.statSync(target.rulesFile).mode & 0o777, 0o644);
    assert.equal(fs.statSync(target.configFile).mode & 0o777, 0o644);
    assert.equal(fs.readdirSync(backups).length, 2);

    disconnect(target, home, path.join(home, 'backups-2'));
    assert.ok(!isConnected(target));
    assert.equal(fs.statSync(target.configFile).mode & 0o777, 0o644);
    assert.equal(fs.readFileSync(target.rulesFile, 'utf8'), '原有说明\n');
    assert.match(fs.readFileSync(target.configFile, 'utf8'), id === 'codex' ? /model = "x"/ : /"keep"/);
  });
}

test('原来没有全局说明时，移除后不留下空文件', (t) => {
  const home = tempHome(t);
  const target = targets(home)[0]!;
  target.programs = [executable(path.join(home, 'fake'), FAKE)];
  process.env.FAKE_CONFIG = '.claude.json';
  t.after(() => delete process.env.FAKE_CONFIG);
  connect(target, ['node'], home, path.join(home, 'b1'));
  disconnect(target, home, path.join(home, 'b2'));
  assert.equal(fs.existsSync(target.rulesFile), false);
});

test('agent 程序报错时说明原因，不写入规则', (t) => {
  const home = tempHome(t);
  const target = targets(home)[0]!;
  target.programs = [executable(path.join(home, 'fake'), FAKE)];
  Object.assign(process.env, { FAKE_CONFIG: '.claude.json', FAKE_FAIL: '1' });
  t.after(() => { delete process.env.FAKE_CONFIG; delete process.env.FAKE_FAIL; });
  assert.throws(() => connect(target, ['node'], home, path.join(home, 'b')), /登录已过期/);
  assert.equal(fs.existsSync(target.rulesFile), false);
});

test('不使用 agent 自带的或太旧的 Node', (t) => {
  const home = tempHome(t);
  const fake = (file: string, version: string) => executable(path.join(home, file), `#!/bin/sh\necho ${version}\n`);
  const bundled = fake('.hermes/node/bin/node', '24.0.0');
  const linked = path.join(home, 'linked-node');
  fs.symlinkSync(bundled, linked);
  const old = fake('old/node', '22.14.0');
  const good = fake('good/node', '22.18.0');
  assert.equal(findNode(home, [bundled, linked, old, path.join(home, 'missing'), good]), good);
  assert.throws(() => findNode(home, [bundled, linked, old]), /没有找到合适的 Node/);
});

test('安装的程序不包含开发工具，可以覆盖安装', (t) => {
  const home = tempHome(t);
  const source = path.join(home, 'source');
  for (const file of ['src/cli.ts', 'package.json', 'node_modules/zod/index.js', 'node_modules/typescript/index.js', 'node_modules/@types/node/index.d.ts']) {
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.writeFileSync(path.join(source, file), 'v1');
  }
  const data = path.join(home, 'data');
  installApp(source, data);
  fs.writeFileSync(path.join(source, 'src/cli.ts'), 'v2');
  const cli = installApp(source, data);
  assert.equal(fs.readFileSync(cli, 'utf8'), 'v2');
  assert.deepEqual(fs.readdirSync(path.join(data, 'app/node_modules')), ['zod']);
  assert.deepEqual(fs.readdirSync(data), ['app']);
  assert.equal(installApp(path.join(data, 'app'), data), cli);
  assert.equal(fs.readFileSync(cli, 'utf8'), 'v2');
});

test('图标里的路径可以包含空格和引号', (t) => {
  const home = tempHome(t);
  const app = installLauncher(home, commandFor("/a b/it's/node", '/c d/cli.ts', 'ui'));
  const script = fs.readFileSync(path.join(app, 'Contents/MacOS/agenttalking'), 'utf8');
  assert.ok(script.includes(`'/a b/it'\\''s/node'`), script);
  assert.equal(fs.statSync(path.join(app, 'Contents/MacOS/agenttalking')).mode & 0o100, 0o100);
});
