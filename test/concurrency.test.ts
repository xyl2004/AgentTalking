import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/store.ts';

test('8 个进程同时首次打开并写入，不丢内容', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenttalking-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.dirname(fileURLToPath(import.meta.resolve('../src/store.ts')));
  const script = `
    import { openStore } from ${JSON.stringify(path.join(src, 'store.ts'))};
    import { MemoryService } from ${JSON.stringify(path.join(src, 'memory.ts'))};
    const memory = new MemoryService(openStore(${JSON.stringify(dir)}));
    for (let i = 0; i < 20; i++) memory.remember({ agent: 'codex', project: '/p', kind: 'fact', title: process.pid + '-' + i, body: '内容' });
  `;
  const codes = await Promise.all(
    Array.from({ length: 8 }, () => new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit'] });
      child.on('close', resolve);
    })),
  );
  assert.deepEqual(codes, Array(8).fill(0));
  const db = openStore(dir);
  assert.equal(db.prepare('select count(*) as n from memories').get()?.n, 160);
  assert.equal(db.prepare('select count(*) as n from memories_fts').get()?.n, 160);
  db.close();
});
