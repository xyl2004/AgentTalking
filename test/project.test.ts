import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveProject } from '../src/project.ts';
import { NO_PROJECT } from '../src/types.ts';

function tempHome(t: { after(fn: () => void): void }): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'ignore' });
}

test('子文件夹和 worktree 都算同一个项目', (t) => {
  const home = tempHome(t);
  const repo = path.join(home, 'repo');
  fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', path.join(home, 'elsewhere', 'tree'));
  assert.equal(resolveProject(path.join(repo, 'src', 'deep'), home), repo);
  assert.equal(resolveProject(path.join(home, 'elsewhere', 'tree'), home), repo);
});

test('不在 Git 里时用真实路径', (t) => {
  const home = tempHome(t);
  const plain = path.join(home, 'plain');
  fs.mkdirSync(plain);
  fs.symlinkSync(plain, path.join(home, 'link'));
  assert.equal(resolveProject(path.join(home, 'link'), home), plain);
});

test('没选项目的对话归到同一组', (t) => {
  const home = tempHome(t);
  const codex = path.join(home, 'Documents', 'Codex', '2026-12-30', 'chat');
  const claude = path.join(home, 'Library', 'Application Support', 'Claude', 'scratch-workspaces', 'a', 'b');
  fs.mkdirSync(codex, { recursive: true });
  assert.equal(resolveProject(codex, home), NO_PROJECT);
  assert.equal(resolveProject(claude, home), NO_PROJECT);
});

test('Antigravity 没选项目时的位置不算项目，里面的文件夹仍然算', (t) => {
  const home = tempHome(t);
  const scratch = path.join(home, '.gemini', 'antigravity', 'scratch');
  fs.mkdirSync(path.join(scratch, 'site'), { recursive: true });
  assert.equal(resolveProject('/', home), NO_PROJECT);
  assert.equal(resolveProject(scratch, home), NO_PROJECT);
  assert.equal(resolveProject(path.join(scratch, 'site'), home), path.join(scratch, 'site'));
});

test('文件夹已经不存在时保留原路径', (t) => {
  const home = tempHome(t);
  assert.equal(resolveProject(path.join(home, 'gone', 'app'), home), path.join(home, 'gone', 'app'));
});

test('拒绝不完整的路径', () => {
  assert.throws(() => resolveProject('src'), /完整路径/);
});
