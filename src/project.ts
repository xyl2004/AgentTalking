import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NO_PROJECT, UserError } from './types.ts';

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** 桌面版为“没选项目”的对话自动建的文件夹。 */
function unselectedRoots(home: string): string[] {
  return [
    path.join(home, 'Documents', 'Codex'),
    path.join(home, 'Library', 'Application Support', 'Claude', 'scratch-workspaces'),
  ];
}

/**
 * 本身不是项目的文件夹，里面的子文件夹仍然算项目。
 * Antigravity 从根目录启动所有连接；没选项目时，agent 也可能填它的 scratch 文件夹。
 */
function isNotProject(dir: string, home: string): boolean {
  return dir === path.parse(dir).root || dir === path.join(home, '.gemini', 'antigravity', 'scratch');
}

/** 向上查找 Git 仓库。worktree 会返回主仓库的文件夹。 */
function gitRoot(start: string): string | null {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const stat = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return dir;
    if (stat?.isFile()) {
      const target = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1];
      if (!target) return dir;
      const gitDir = path.resolve(dir, target);
      const commonFile = path.join(gitDir, 'commondir');
      if (!fs.existsSync(commonFile)) return dir;
      const common = path.resolve(gitDir, fs.readFileSync(commonFile, 'utf8').trim());
      return path.basename(common) === '.git' ? fs.realpathSync(path.dirname(common)) : dir;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** 把对话所在的文件夹换算成项目。 */
export function resolveProject(dir: string, home: string = os.homedir()): string {
  if (!path.isAbsolute(dir)) {
    throw new UserError(`project_dir 必须是完整路径，收到的是：${dir}`);
  }
  const normal = path.resolve(dir);
  const real = fs.existsSync(normal) ? fs.realpathSync(normal) : normal;
  const roots = unselectedRoots(home).flatMap((root) =>
    fs.existsSync(root) ? [root, fs.realpathSync(root)] : [root],
  );
  if (isNotProject(normal, home) || isNotProject(real, home)) return NO_PROJECT;
  if (roots.some((root) => isInside(normal, root) || isInside(real, root))) return NO_PROJECT;
  return (fs.existsSync(real) && gitRoot(real)) || real;
}
