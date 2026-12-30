import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { ftsQuery, indexText, normalize, redact, snippet, splitTerms } from './text.ts';
import { KINDS, UserError, isAgentId } from './types.ts';
import type { AgentId, Kind, Memory } from './types.ts';

export const MAX_BODY = 20_000;
export const MAX_TITLE = 200;
const POOL = 200;

export interface RememberInput {
  agent: AgentId;
  project: string | null;
  kind: Kind;
  title: string;
  body: string;
  files?: string[];
}

export interface Filter {
  project?: string;
  agent?: string;
  kind?: string;
  /** 网页要能看到被排除的内容；agent 永远不传这一项。 */
  includeExcluded?: boolean;
}

export interface RecallInput extends Filter {
  query: string;
  /** 这个项目的结果排在前面，但不限制范围。 */
  currentProject?: string;
  limit?: number;
}

export interface RecallHit {
  memory: Memory;
  snippet: string;
}

export interface Exclusion {
  type: 'agent' | 'project';
  value: string;
}

type Row = Record<string, SQLInputValue>;

function toMemory(row: Row): Memory {
  return {
    id: Number(row.id),
    agent: String(row.agent) as AgentId,
    project: row.project === null ? null : String(row.project),
    kind: String(row.kind) as Kind,
    title: String(row.title),
    body: String(row.body),
    files: JSON.parse(String(row.files)) as string[],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function clampLimit(limit: number | undefined): number {
  return Math.min(50, Math.max(1, Math.trunc(limit ?? 10)));
}

function where(filter: Filter): { sql: string; params: SQLInputValue[] } {
  const parts = ['1 = 1'];
  const params: SQLInputValue[] = [];
  for (const [column, value] of [
    ['m.project', filter.project],
    ['m.agent', filter.agent],
    ['m.kind', filter.kind],
  ] as const) {
    if (value === undefined) continue;
    parts.push(`${column} = ?`);
    params.push(value);
  }
  if (!filter.includeExcluded) {
    parts.push(`not exists (select 1 from exclusions e
      where (e.type = 'agent' and e.value = m.agent) or (e.type = 'project' and e.value = m.project))`);
  }
  return { sql: parts.join(' and '), params };
}

export class MemoryService {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  remember(input: RememberInput): Memory {
    const title = redact(input.title.trim());
    const body = redact(input.body.trim());
    const files = (input.files ?? []).map((file) => redact(file.trim())).filter(Boolean);
    if (!isAgentId(input.agent)) throw new UserError(`不认识的 agent：${input.agent}`);
    if (!KINDS.includes(input.kind)) throw new UserError(`不认识的类型：${input.kind}`);
    if (!title || !body) throw new UserError('标题和正文都不能为空。');
    if (title.length > MAX_TITLE) throw new UserError(`标题不能超过 ${MAX_TITLE} 个字符。`);
    if (body.length > MAX_BODY) throw new UserError('正文不能超过 20,000 个字符，请分成几条。');
    if (files.length > 100) throw new UserError('相关文件不能超过 100 个。');

    const text = [title, body, ...files].join('\n');
    const now = new Date().toISOString();
    this.db.exec('begin immediate');
    try {
      const { lastInsertRowid: id } = this.db
        .prepare(
          `insert into memories (agent, project, kind, title, body, files, norm, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.agent, input.project, input.kind, title, body, JSON.stringify(files), normalize(text), now, now);
      this.db.prepare('insert into memories_fts (rowid, content) values (?, ?)').run(id, indexText(text));
      this.db.exec('commit');
      return { id: Number(id), agent: input.agent, project: input.project, kind: input.kind, title, body, files, createdAt: now, updatedAt: now };
    } catch (error) {
      this.db.exec('rollback');
      throw error;
    }
  }

  get(id: number, filter: Pick<Filter, 'includeExcluded'> = {}): Memory | null {
    const { sql, params } = where(filter);
    const row = this.db.prepare(`select m.* from memories m where m.id = ? and ${sql}`).get(id, ...params);
    return row ? toMemory(row as Row) : null;
  }

  recent(filter: Filter & { limit?: number; before?: number } = {}): Memory[] {
    const { sql, params } = where(filter);
    return this.db
      .prepare(`select m.* from memories m where ${sql} and m.id < ? order by m.id desc limit ?`)
      .all(...params, filter.before ?? Number.MAX_SAFE_INTEGER, clampLimit(filter.limit))
      .map((row) => toMemory(row as Row));
  }

  recall(input: RecallInput): RecallHit[] {
    const terms = splitTerms(input.query);
    if (terms.length === 0) throw new UserError('请输入要搜索的词。');
    let found = this.search(terms, 'AND', input);
    if (found.length === 0 && terms.length > 1) found = this.search(terms, 'OR', input);
    const nearness = (memory: Memory): number =>
      memory.project === input.currentProject ? 0 : memory.project === null ? 1 : 2;
    const ordered =
      input.currentProject === undefined ? found : found.toSorted((a, b) => nearness(a) - nearness(b));
    return ordered
      .slice(0, clampLimit(input.limit))
      .map((memory) => ({ memory, snippet: snippet(memory.body, terms) }));
  }

  /** 先用索引，再直接匹配文字，合并后去重。 */
  private search(terms: string[], join: 'AND' | 'OR', filter: Filter): Memory[] {
    const { sql, params } = where(filter);
    const found = new Map<number, Memory>();
    const add = (rows: unknown[]): void => {
      for (const row of rows) {
        const memory = toMemory(row as Row);
        if (!found.has(memory.id)) found.set(memory.id, memory);
      }
    };
    const match = ftsQuery(terms, join);
    // 有的词只有符号，索引里没有。这时“同时包含所有词”只能靠直接匹配文字判断。
    const indexable = terms.every((term) => /[\p{L}\p{N}]/u.test(term));
    if (match && (join === 'OR' || indexable)) {
      add(
        this.db
          .prepare(
            `select m.* from memories_fts join memories m on m.id = memories_fts.rowid
             where memories_fts match ? and ${sql} order by memories_fts.rank limit ${POOL}`,
          )
          .all(match, ...params),
      );
    }
    const contains = terms.map(() => 'instr(m.norm, ?) > 0').join(` ${join.toLowerCase()} `);
    add(
      this.db
        .prepare(`select m.* from memories m where (${contains}) and ${sql} order by m.id desc limit ${POOL}`)
        .all(...terms, ...params),
    );
    return [...found.values()];
  }

  /** 永久删除，并把日志里的残留一起清掉。 */
  remove(id: number): boolean {
    this.db.exec('begin immediate');
    let removed = false;
    try {
      this.db.prepare('delete from memories_fts where rowid = ?').run(id);
      removed = Number(this.db.prepare('delete from memories where id = ?').run(id).changes) > 0;
      this.db.exec('commit');
    } catch (error) {
      this.db.exec('rollback');
      throw error;
    }
    this.db.exec('pragma wal_checkpoint(truncate)');
    return removed;
  }

  facets(): { agents: string[]; projects: string[] } {
    const list = (column: 'agent' | 'project'): string[] =>
      this.db
        .prepare(`select distinct ${column} as value from memories where ${column} is not null order by 1`)
        .all()
        .map((row) => String((row as Row).value));
    return { agents: list('agent'), projects: list('project') };
  }

  exclusions(): Exclusion[] {
    return this.db
      .prepare('select type, value from exclusions order by type, value')
      .all()
      .map((row) => ({ type: String((row as Row).type) as Exclusion['type'], value: String((row as Row).value) }));
  }

  setExcluded({ type, value }: Exclusion, excluded: boolean): void {
    if (type === 'agent' && !isAgentId(value)) throw new UserError(`不认识的 agent：${value}`);
    if (!value) throw new UserError('请指定要排除的来源或项目。');
    this.db
      .prepare(
        excluded
          ? 'insert or ignore into exclusions (type, value) values (?, ?)'
          : 'delete from exclusions where type = ? and value = ?',
      )
      .run(type, value);
  }

  markSeen(agent: AgentId): void {
    this.db
      .prepare(
        `insert into connections (agent, last_seen_at) values (?, ?)
         on conflict (agent) do update set last_seen_at = excluded.last_seen_at`,
      )
      .run(agent, new Date().toISOString());
  }

  lastSeen(agent: AgentId): string | null {
    const row = this.db.prepare('select last_seen_at from connections where agent = ?').get(agent);
    return row ? String((row as Row).last_seen_at) : null;
  }
}
