import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_LABELS, UserError } from '../types.ts';
import type { AgentId } from '../types.ts';
import { START, addRules, removeRules } from './rules.ts';

const NAME = 'agenttalking';

export interface Target {
  id: AgentId;
  label: string;
  /** 保存连接配置的文件。 */
  configFile: string;
  /** 全局说明文件。 */
  rulesFile: string;
  /** agent 自带的命令行程序，按顺序尝试。 */
  programs: string[];
  addArgs(command: string[]): string[];
  removeArgs: string[];
}

export function targets(home: string): Target[] {
  return [
    {
      id: 'claude-code',
      label: AGENT_LABELS['claude-code'],
      configFile: path.join(home, '.claude.json'),
      rulesFile: path.join(home, '.claude', 'CLAUDE.md'),
      programs: [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'],
      addArgs: (command) => ['mcp', 'add', '--scope', 'user', NAME, '--', ...command],
      removeArgs: ['mcp', 'remove', '--scope', 'user', NAME],
    },
    {
      id: 'codex',
      label: AGENT_LABELS.codex,
      configFile: path.join(home, '.codex', 'config.toml'),
      rulesFile: path.join(home, '.codex', 'AGENTS.md'),
      programs: ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'],
      addArgs: (command) => ['mcp', 'add', NAME, '--', ...command],
      removeArgs: ['mcp', 'remove', NAME],
    },
    {
      id: 'antigravity',
      label: AGENT_LABELS.antigravity,
      configFile: path.join(home, '.gemini', 'config', 'mcp_config.json'),
      rulesFile: path.join(home, '.gemini', 'GEMINI.md'),
      programs: [path.join(home, '.local/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'],
      addArgs: (command) => ['mcp', 'add', NAME, '--', ...command],
      removeArgs: ['mcp', 'remove', NAME],
    },
  ];
}

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

export function isConnected(target: Target): boolean {
  const text = read(target.configFile);
  if (target.configFile.endsWith('.toml')) return /^\[mcp_servers\.(agenttalking|"agenttalking")\]\s*$/m.test(text);
  if (!text.trim()) return false;
  try {
    return Boolean(JSON.parse(text).mcpServers?.[NAME]);
  } catch {
    return false;
  }
}

export function hasRules(target: Target): boolean {
  return read(target.rulesFile).includes(START);
}

export function findProgram(target: Target): string | null {
  return target.programs.find((file) => fs.existsSync(file)) ?? null;
}

/** 运行 agent 自己的程序来修改连接配置。它可能会换成新文件，所以要恢复原来的权限。 */
function run(program: string, args: string[], home: string, configFile: string): void {
  const mode = fs.existsSync(configFile) ? fs.statSync(configFile).mode & 0o777 : null;
  try {
    execFileSync(program, args, {
      cwd: home,
      env: { ...process.env, HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: Buffer };
    throw new UserError(`命令没有成功：${path.basename(program)} ${args.join(' ')}\n${String(stderr ?? '').trim() || message}`);
  } finally {
    if (mode !== null && fs.existsSync(configFile)) fs.chmodSync(configFile, mode);
  }
}

function backup(file: string, backupDir: string): void {
  if (!fs.existsSync(file)) return;
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const copy = path.join(backupDir, file.replaceAll(path.sep, '_'));
  fs.copyFileSync(file, copy);
  fs.chmodSync(copy, 0o600);
}

/** 先写临时文件再替换，中途出错不会留下半个文件。保留符号链接和原来的权限。 */
function write(file: string, text: string): void {
  const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const mode = fs.existsSync(real) ? fs.statSync(real).mode & 0o777 : 0o600;
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const temp = `${real}.agenttalking-${process.pid}`;
  fs.writeFileSync(temp, text);
  fs.chmodSync(temp, mode);
  fs.renameSync(temp, real);
}

export function connect(target: Target, command: string[], home: string, backupDir: string): void {
  const program = findProgram(target);
  if (!program) throw new UserError(`没有找到 ${target.label} 的命令行程序，无法自动连接。`);
  const rules = addRules(read(target.rulesFile));
  backup(target.configFile, backupDir);
  backup(target.rulesFile, backupDir);
  if (isConnected(target)) run(program, target.removeArgs, home, target.configFile);
  run(program, target.addArgs(command), home, target.configFile);
  if (!isConnected(target)) throw new UserError(`${target.label} 的连接没有写入 ${target.configFile}。`);
  write(target.rulesFile, rules);
}

export function disconnect(target: Target, home: string, backupDir: string): void {
  const rules = removeRules(read(target.rulesFile));
  backup(target.configFile, backupDir);
  backup(target.rulesFile, backupDir);
  if (isConnected(target)) {
    const program = findProgram(target);
    if (!program) throw new UserError(`没有找到 ${target.label} 的命令行程序，无法自动移除连接。`);
    run(program, target.removeArgs, home, target.configFile);
  }
  if (!hasRules(target)) return;
  if (rules.trim()) write(target.rulesFile, rules);
  else fs.rmSync(target.rulesFile);
}
