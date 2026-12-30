export const AGENTS = ['claude-code', 'codex', 'antigravity'] as const;
export type AgentId = (typeof AGENTS)[number];

export const AGENT_LABELS: Record<AgentId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

export const KINDS = ['progress', 'decision', 'fact', 'preference'] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABELS: Record<Kind, string> = {
  progress: '进展',
  decision: '决定',
  fact: '事实',
  preference: '偏好',
};

/** 桌面版里没有选项目文件夹的对话，统一归到这一组。 */
export const NO_PROJECT = '(未选项目)';

export interface Memory {
  id: number;
  agent: AgentId;
  /** null 表示所有项目通用。 */
  project: string | null;
  kind: Kind;
  title: string;
  body: string;
  files: string[];
  createdAt: string;
  updatedAt: string;
}

/** 可以直接显示给用户或 agent 的错误。 */
export class UserError extends Error {}

export function isAgentId(value: string): value is AgentId {
  return (AGENTS as readonly string[]).includes(value);
}
