import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MIGRATIONS, openStore } from '../src/store.ts';

function tempDir(t: { after(fn: () => void): void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('数据文件只有自己能读取', (t) => {
  const dir = path.join(tempDir(t), 'data');
  openStore(dir).close();
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, 'agenttalking.db')).mode & 0o777, 0o600);
});

test('升级前自动备份，失败时保持原样', (t) => {
  const dir = tempDir(t);
  openStore(dir).close();
  const broken = [...MIGRATIONS, { version: 2, sql: 'create table extra (id); insert into missing values (1);' }];
  assert.throws(() => openStore(dir, broken), /missing/);
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1);
  const db = openStore(dir);
  assert.equal(db.prepare("select count(*) as n from sqlite_master where name = 'extra'").get()?.n, 0);
  db.close();
});

test('拒绝打开更新版本的数据', (t) => {
  const dir = tempDir(t);
  openStore(dir, [...MIGRATIONS, { version: 2, sql: 'create table extra (id);' }]).close();
  assert.throws(() => openStore(dir), /更新版本/);
});
