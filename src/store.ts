import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UserError } from './types.ts';

export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      create table memories (
        id integer primary key autoincrement,
        origin text not null default 'shared',
        agent text not null,
        project text,
        kind text not null,
        title text not null,
        body text not null,
        files text not null default '[]',
        norm text not null,
        created_at text not null,
        updated_at text not null
      );
      create index memories_by_time on memories (created_at desc, id desc);
      create index memories_by_project on memories (project, created_at desc, id desc);
      create virtual table memories_fts using fts5 (content);
      insert into memories_fts (memories_fts, rank) values ('secure-delete', 1);
      create table exclusions (
        type text not null check (type in ('agent', 'project')),
        value text not null,
        primary key (type, value)
      );
      create table connections (
        agent text primary key,
        last_seen_at text not null
      );
    `,
  },
];

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 几个 agent 同时首次启动时，切换日志模式可能立即报“已锁定”，所以在 5 秒内重试。 */
function retryWhileLocked<T>(run: () => T): T {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return run();
    } catch (error) {
      const locked = /database is (locked|busy)/i.test(String((error as Error).message));
      if (!locked || Date.now() > deadline) throw error;
      sleep(25 + Math.random() * 50);
    }
  }
}

function versionOf(db: DatabaseSync): number {
  return (db.prepare('pragma user_version').get() as { user_version: number }).user_version;
}

function migrate(db: DatabaseSync, dir: string, migrations: Migration[]): void {
  const latest = Math.max(...migrations.map((m) => m.version));
  const current = versionOf(db);
  if (current > latest) {
    throw new UserError('记忆数据来自更新版本的 agenttalking，请重新运行安装。');
  }
  if (current === latest) return;
  if (current > 0) {
    const backups = path.join(dir, 'backups');
    fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
    const file = path.join(backups, `agenttalking-v${current}-${Date.now()}-${process.pid}.db`);
    db.prepare('vacuum into ?').run(file);
    fs.chmodSync(file, 0o600);
  }
  db.exec('begin immediate');
  try {
    const from = versionOf(db);
    for (const migration of migrations.toSorted((a, b) => a.version - b.version)) {
      if (migration.version <= from) continue;
      db.exec(migration.sql);
      db.exec(`pragma user_version = ${migration.version}`);
    }
    db.exec('commit');
  } catch (error) {
    db.exec('rollback');
    throw error;
  }
}

/** 打开数据库。文件夹和文件只有当前系统账号能读取。 */
export function openStore(dir: string, migrations: Migration[] = MIGRATIONS): DatabaseSync {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, 'agenttalking.db');
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  fs.chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  try {
    db.exec('pragma busy_timeout = 5000; pragma secure_delete = on;');
    retryWhileLocked(() => db.exec('pragma journal_mode = wal'));
    retryWhileLocked(() => migrate(db, dir, migrations));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
