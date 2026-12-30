import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createMcpServer } from './mcp.ts';
import { MemoryService } from './memory.ts';
import { resolveProject } from './project.ts';
import { connect, disconnect, findProgram, hasRules, isConnected, targets } from './setup/agents.ts';
import { commandFor, findNode, installApp, installLauncher, launcherPath } from './setup/install.ts';
import { RULES } from './setup/rules.ts';
import { openStore } from './store.ts';
import { AGENTS, AGENT_LABELS, KIND_LABELS, NO_PROJECT, UserError, isAgentId } from './types.ts';
import type { AgentId, Memory } from './types.ts';
import { startWeb } from './web/server.ts';
import type { ConnectionStatus } from './web/server.ts';

const HELP = `agenttalking：让几个 agent 共用记忆

  setup [--apply] [--only <agent>]      连接 agent。不加 --apply 时只显示将要改什么
  uninstall [--apply] [--only <agent>]  移除连接和规则，保留记忆
  ui                                    打开网页
  doctor                                检查连接状态
  recent                                查看最近进展
  search <词>                           搜索记忆
  delete <编号>                         永久删除一条记忆
  exclude <agent 或项目路径> [--remove]  不让 agent 看到某个来源或项目

agent 的名称：${AGENTS.join('、')}`;

const home = os.homedir();
const dataDir = path.join(home, '.agenttalking');
const print = (text: string): void => void process.stdout.write(`${text}\n`);

function openMemory(): MemoryService {
  return new MemoryService(openStore(dataDir));
}

function line(memory: Memory): string {
  return `#${memory.id} [${KIND_LABELS[memory.kind]}] ${memory.title}  (${AGENT_LABELS[memory.agent]}，${memory.project ?? '所有项目通用'}，${new Date(memory.createdAt).toLocaleString('zh-CN')})`;
}

function connections(memory: MemoryService): ConnectionStatus[] {
  return targets(home).map((target) => ({
    id: target.id,
    label: target.label,
    connected: isConnected(target),
    lastSeen: memory.lastSeen(target.id),
  }));
}

function chosen(only: string | undefined) {
  if (only !== undefined && !isAgentId(only)) throw new UserError(`不认识的 agent：${only}`);
  return targets(home).filter((target) => only === undefined || target.id === only);
}

function setup(apply: boolean, only: string | undefined): void {
  const node = findNode(home);
  const list = chosen(only);
  const installed = path.join(dataDir, 'app', 'src', 'cli.ts');
  if (!apply) {
    print(`只显示将要改什么，还没有修改任何内容。\n\n使用的 Node：${node}\n程序会复制到：${path.dirname(path.dirname(installed))}\n网页图标：${launcherPath(home)}`);
    for (const target of list) {
      const program = findProgram(target);
      print(`\n== ${target.label} ==`);
      if (!program) {
        print('没有找到它的命令行程序，会跳过。');
        continue;
      }
      const command = commandFor(node, installed, 'mcp', '--agent', target.id);
      print(`运行：${program} ${target.addArgs(command).join(' ')}\n会修改：${target.configFile}\n在 ${target.rulesFile} ${hasRules(target) ? '更新' : '末尾加上'}下面的规则`);
    }
    print(`\n规则内容：\n\n${RULES}`);
    return;
  }
  const cli = installApp(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dataDir);
  openStore(dataDir).close();
  print(`程序已安装，网页图标：${installLauncher(home, commandFor(node, cli, 'ui'))}`);
  const backupDir = path.join(dataDir, 'backups', `setup-${Date.now()}`);
  let failed = false;
  for (const target of list) {
    try {
      connect(target, commandFor(node, cli, 'mcp', '--agent', target.id), home, backupDir);
      print(`${target.label}：已连接，请重启它的桌面版。`);
    } catch (error) {
      failed = true;
      print(`${target.label}：没有连接。${(error as Error).message}`);
    }
  }
  print(`改动前的文件备份在：${backupDir}`);
  if (failed) process.exitCode = 1;
}

function uninstall(apply: boolean, only: string | undefined): void {
  const list = chosen(only);
  if (!apply) {
    print('只显示将要改什么，还没有修改任何内容。');
    for (const target of list) {
      print(`${target.label}：${isConnected(target) ? `从 ${target.configFile} 移除连接` : '没有连接'}；${hasRules(target) ? `从 ${target.rulesFile} 移除规则` : '没有规则'}`);
    }
    if (!only) print(`移除 ${launcherPath(home)} 和 ${path.join(dataDir, 'app')}，保留记忆。`);
    return;
  }
  const backupDir = path.join(dataDir, 'backups', `uninstall-${Date.now()}`);
  for (const target of list) {
    disconnect(target, home, backupDir);
    print(`${target.label}：已移除。`);
  }
  if (only) return;
  fs.rmSync(launcherPath(home), { recursive: true, force: true });
  fs.rmSync(path.join(dataDir, 'app'), { recursive: true, force: true });
  print(`记忆保留在 ${dataDir}。`);
}

async function ui(openBrowser: boolean): Promise<void> {
  const memory = openMemory();
  const web = await startWeb({ memory, connections: () => connections(memory) });
  if (openBrowser) execFile('/usr/bin/open', [web.url]);
  else print(web.url);
  await web.closed;
  memory.db.close();
}

async function remove(id: number): Promise<void> {
  if (!process.stdin.isTTY) throw new UserError('删除需要你在终端里手动确认，也可以在网页里删除。');
  const memory = openMemory();
  const found = memory.get(id, { includeExcluded: true });
  if (!found) throw new UserError(`没有找到编号为 ${id} 的记忆。`);
  print(line(found));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`永久删除后不能恢复。输入 ${id} 确认：`);
  prompt.close();
  print(answer.trim() === String(id) && memory.remove(id) ? '已删除。' : '没有删除。');
}

function exclude(value: string, excluded: boolean): void {
  const isProject = value === NO_PROJECT || path.isAbsolute(value);
  if (!isProject && !isAgentId(value)) {
    throw new UserError(`请填写 agent 的名称（${AGENTS.join('、')}）或项目的完整路径。`);
  }
  const target = path.isAbsolute(value) ? resolveProject(value, home) : value;
  openMemory().setExcluded({ type: isProject ? 'project' : 'agent', value: target }, excluded);
  print(excluded ? `已排除 ${target}，agent 不会再看到这部分内容。` : `已取消排除 ${target}。`);
}

function doctor(): void {
  const memory = openMemory();
  print(`Node：${findNode(home)}\n数据：${dataDir}`);
  for (const target of targets(home)) {
    const seen = memory.lastSeen(target.id);
    print(`${target.label}：${isConnected(target) ? '已连接' : '没有连接'}，${hasRules(target) ? '有规则' : '没有规则'}，${seen ? `最近使用 ${new Date(seen).toLocaleString('zh-CN')}` : '还没有使用过'}`);
  }
}

async function main(): Promise<void> {
  process.umask(0o077);
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      apply: { type: 'boolean', default: false },
      only: { type: 'string' },
      remove: { type: 'boolean', default: false },
      'no-open': { type: 'boolean', default: false },
    },
  });
  const [command, ...rest] = positionals;
  switch (command) {
    case 'mcp': {
      if (!values.agent || !isAgentId(values.agent)) throw new UserError('缺少 --agent。');
      const agent: AgentId = values.agent;
      const memory = openMemory();
      memory.markSeen(agent);
      void serveStdio(() => createMcpServer({ memory, agent, cwd: process.cwd() }));
      return;
    }
    case 'setup':
      return setup(values.apply, values.only);
    case 'uninstall':
      return uninstall(values.apply, values.only);
    case 'ui':
      return ui(!values['no-open']);
    case 'doctor':
      return doctor();
    case 'recent':
      return print(openMemory().recent({ includeExcluded: true, limit: 20 }).map(line).join('\n') || '还没有记忆。');
    case 'search':
      return print(
        openMemory()
          .recall({ query: rest.join(' '), includeExcluded: true, limit: 20 })
          .map((hit) => `${line(hit.memory)}\n    ${hit.snippet}`)
          .join('\n') || '没有找到。',
      );
    case 'delete':
      return remove(Number(rest[0]));
    case 'exclude':
      return exclude(rest[0] ?? '', !values.remove);
    default:
      print(HELP);
  }
}

main().catch((error: Error) => {
  process.stderr.write(`${error instanceof UserError ? error.message : (error.stack ?? error.message)}\n`);
  process.exitCode = 1;
});
