import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from '../types.ts';

const MIN_NODE = [22, 18] as const;
const DEV_ONLY = new Set(['typescript', '@typescript', '@types', 'undici-types', '.bin', '.package-lock.json']);

function nodeCandidates(home: string): string[] {
  const nvm = path.join(home, '.nvm', 'versions', 'node');
  const versions = fs.existsSync(nvm) ? fs.readdirSync(nvm) : [];
  const newestFirst = versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  return ['/opt/homebrew/bin/node', '/usr/local/bin/node', ...newestFirst.map((v) => path.join(nvm, v, 'bin', 'node'))];
}

/** 装在某个 agent 或应用里的 Node，会随它一起被删掉。 */
function belongsToAgent(file: string, home: string): boolean {
  const real = fs.realpathSync(file);
  const owned = ['.hermes', '.codex', '.claude', '.gemini', '.cursor', '.openclaw', 'Library/Application Support'];
  return real.includes('.app/') || owned.some((dir) => real.startsWith(path.join(home, dir) + path.sep));
}

/** 找一个不依赖任何 agent、版本符合要求的 Node。 */
export function findNode(home: string, candidates: string[] = nodeCandidates(home)): string {
  for (const file of candidates) {
    if (!fs.existsSync(file) || belongsToAgent(file, home)) continue;
    try {
      const version = execFileSync(file, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 10_000 });
      const [major = 0, minor = 0] = version.trim().split('.').map(Number);
      if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return file;
    } catch {
      // 这个 Node 不能运行，继续找下一个。
    }
  }
  throw new UserError(`没有找到合适的 Node。需要用 Homebrew 或 nvm 安装 ${MIN_NODE.join('.')} 或更高版本。`);
}

/** 把程序复制到数据文件夹，之后修改或移动开发文件夹都不影响使用。返回入口文件。 */
export function installApp(sourceDir: string, dataDir: string): string {
  const app = path.join(dataDir, 'app');
  const next = path.join(dataDir, `app.new-${process.pid}`);
  const old = path.join(dataDir, `app.old-${process.pid}`);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.rmSync(next, { recursive: true, force: true });
  if (fs.realpathSync(sourceDir) !== (fs.existsSync(app) ? fs.realpathSync(app) : '')) {
    const modules = path.join(sourceDir, 'node_modules');
    fs.cpSync(path.join(sourceDir, 'src'), path.join(next, 'src'), { recursive: true });
    fs.copyFileSync(path.join(sourceDir, 'package.json'), path.join(next, 'package.json'));
    fs.cpSync(modules, path.join(next, 'node_modules'), {
      recursive: true,
      filter: (file) => !DEV_ONLY.has(path.relative(modules, file).split(path.sep)[0] ?? ''),
    });
    if (fs.existsSync(app)) fs.renameSync(app, old);
    fs.renameSync(next, app);
    fs.rmSync(old, { recursive: true, force: true });
  }
  return path.join(app, 'src', 'cli.ts');
}

export function commandFor(node: string, cli: string, ...args: string[]): string[] {
  return [node, '--disable-warning=ExperimentalWarning', cli, ...args];
}

export function launcherPath(home: string): string {
  return path.join(home, 'Applications', 'agenttalking.app');
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** 生成双击就能打开网页的图标。 */
export function installLauncher(home: string, command: string[]): string {
  const app = launcherPath(home);
  const node = command[0] ?? '';
  const script = `#!/bin/sh
if [ ! -x ${shellQuote(node)} ]; then
  /usr/bin/osascript -e 'display alert "agenttalking 打不开" message "它使用的 Node 已被移动或删除。请让任意一个 agent 重新运行 agenttalking 的安装。"'
  exit 1
fi
${command.map(shellQuote).join(' ')} >/dev/null 2>&1 &
`;
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>agenttalking</string>
  <key>CFBundleIdentifier</key><string>local.agenttalking.launcher</string>
  <key>CFBundleExecutable</key><string>agenttalking</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`;
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), plist);
  fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'agenttalking'), script, { mode: 0o755 });
  return app;
}
