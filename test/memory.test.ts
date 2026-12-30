import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryService } from '../src/memory.ts';
import type { RememberInput } from '../src/memory.ts';
import { openStore } from '../src/store.ts';

function setup(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-'));
  const memory = new MemoryService(openStore(dir));
  t.after(() => {
    memory.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const add = (body: string, extra: Partial<RememberInput> = {}) =>
    memory.remember({ agent: 'codex', project: '/work/app', kind: 'fact', title: '标题', body, ...extra });
  return { dir, memory, add };
}

const BODY =
  '登录接口改用 refresh_token，端口 8080，用 C++ 重写了 src/auth/login.ts，AuthenticationService 由 GPT4模型 检查，' +
  'ログイン画面も修正，로그인 수정，v1.2.3 上线 🚀 a@b.com';

test('原文里出现过的任何词都能搜到', (t) => {
  const { memory, add } = setup(t);
  for (let i = 0; i < 300; i++) add(`无关内容 ${i}：整理文档 the quick build`);
  const target = add(BODY);
  for (const query of [
    '登录', '登', '口', '登录接口', 'refresh', 'REFRESH', 'refresh_token', 'token', '8080', 'C++', 'login.ts',
    'src/auth', 'Authentication', 'Service', 'GPT4模型', '模型', 'ログイン', '画面', '로그인', 'v1.2.3', '🚀',
    'a@b.com', 'Ｃ＋＋', '登录 8080', '登录 🚀',
  ]) {
    const hits = memory.recall({ query });
    assert.equal(hits[0]?.memory.id, target.id, `没有搜到：${query}`);
  }
  assert.deepEqual(memory.recall({ query: '不存在的词' }), []);
});

test('没有同时包含所有词的内容时，返回包含任意一个的', (t) => {
  const { memory, add } = setup(t);
  const target = add('登录页改版');
  add('无关');
  assert.deepEqual(memory.recall({ query: '登录 数据库' }).map((h) => h.memory.id), [target.id]);
});

test('当前项目排在前面，也可以只看当前项目', (t) => {
  const { memory, add } = setup(t);
  const other = add('登录 登录 登录', { project: '/work/other' });
  const shared = add('登录规范', { project: null });
  const here = add('这里很长的一段内容，最后才提到登录');
  const ids = memory.recall({ query: '登录', currentProject: '/work/app' }).map((h) => h.memory.id);
  assert.deepEqual(ids, [here.id, shared.id, other.id]);
  assert.deepEqual(memory.recall({ query: '登录', project: '/work/app' }).map((h) => h.memory.id), [here.id]);
});

test('最近进展按时间倒序，只看指定项目', (t) => {
  const { memory, add } = setup(t);
  const first = add('一');
  add('二', { project: '/work/other' });
  const third = add('三', { agent: 'antigravity' });
  assert.deepEqual(memory.recent({ project: '/work/app' }).map((m) => m.id), [third.id, first.id]);
  assert.deepEqual(memory.recent({ project: '/work/app', before: third.id }).map((m) => m.id), [first.id]);
});

test('排除后不再返回，取消排除后恢复', (t) => {
  const { memory, add } = setup(t);
  const saved = add('登录');
  for (const exclusion of [{ type: 'project', value: '/work/app' }, { type: 'agent', value: 'codex' }] as const) {
    memory.setExcluded(exclusion, true);
    assert.deepEqual(memory.exclusions(), [exclusion]);
    assert.equal(memory.recall({ query: '登录' }).length, 0);
    assert.equal(memory.recent().length, 0);
    assert.equal(memory.get(saved.id), null);
    assert.equal(memory.get(saved.id, { includeExcluded: true })?.id, saved.id);
    memory.setExcluded(exclusion, false);
    assert.equal(memory.get(saved.id)?.id, saved.id);
  }
});

test('密钥不会写进数据库，删除后不留内容', (t) => {
  const { dir, memory, add } = setup(t);
  const saved = add('zebraunicorn DB_PASSWORD=correct-horse-battery', { files: ['/tmp/a.ts'] });
  const raw = () => fs.readdirSync(dir).filter((f) => f.startsWith('agenttalking.db')).map((f) => fs.readFileSync(path.join(dir, f), 'latin1')).join('');
  assert.ok(raw().includes('zebraunicorn'));
  assert.ok(!raw().includes('correct-horse'));
  assert.equal(memory.remove(saved.id), true);
  assert.equal(memory.remove(saved.id), false);
  assert.ok(!raw().includes('zebraunicorn'));
});

test('拒绝空内容和过长内容', (t) => {
  const { add, memory } = setup(t);
  assert.throws(() => add('  '), /不能为空/);
  assert.throws(() => add('字'.repeat(20_001)), /20,000/);
  assert.throws(() => memory.recall({ query: '  ' }), /请输入/);
});
