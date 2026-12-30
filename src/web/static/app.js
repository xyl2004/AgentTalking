const main = document.querySelector('#main');
const tabs = [...document.querySelectorAll('nav button')];
const state = { page: 'feed', agent: '', project: '', kind: '', q: '' };
let overview;
let visit = 0;

// 所有内容都用文本方式放进页面，记忆里的代码不会被执行。
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

async function call(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'X-Agenttalking-Session': sessionStorage.getItem('session') ?? '',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('agenttalking 已经自动关闭，请重新双击图标打开。');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

const shortName = (project) => project?.split('/').filter(Boolean).at(-1) ?? '所有项目通用';
const day = (iso) => new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
const time = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

function askDelete(memory) {
  const dialog = document.querySelector('#confirm');
  document.querySelector('#confirm-text').textContent = `永久删除“${memory.title}”？删除后不能恢复。`;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

function card(memory) {
  const remove = async (event) => {
    if (!(await askDelete(memory))) return;
    const target = event.target.closest('details');
    try {
      await call('/api/delete', { id: memory.id });
      target.remove();
    } catch (error) {
      target.append(el('p', { className: 'error' }, error.message));
    }
  };
  return el(
    'details',
    { className: 'card' },
    el(
      'summary',
      {},
      el('span', { className: `agent ${memory.agent}` }, overview.agentLabels[memory.agent]),
      el('strong', {}, memory.title),
      el('span', { className: 'meta' }, `${overview.kindLabels[memory.kind]} · ${shortName(memory.project)} · ${day(memory.createdAt)} ${time(memory.createdAt)}`),
      memory.snippet ? el('span', { className: 'snippet' }, memory.snippet) : null,
    ),
    el('pre', {}, memory.body),
    memory.files.length ? el('p', { className: 'meta' }, `相关文件：${memory.files.join('、')}`) : null,
    el('p', { className: 'meta' }, `项目：${memory.project ?? '所有项目通用'} · 编号 ${memory.id}`),
    el('button', { type: 'button', className: 'danger', onclick: remove }, '永久删除'),
  );
}

function select(name, label, options) {
  const node = el('select', { 'aria-label': label, onchange: () => { state[name] = node.value; show(); } },
    el('option', { value: '' }, label),
    ...options.map(([value, text]) => el('option', { value, title: value }, text)));
  node.value = state[name];
  return node;
}

function filters() {
  return [
    select('agent', '全部 agent', Object.entries(overview.agentLabels)),
    select('project', '全部项目', overview.projects.map((project) => [project, shortName(project)])),
  ];
}

async function list(query, empty) {
  const box = el('div', { className: 'list' });
  const more = el('button', { type: 'button', hidden: true, onclick: () => load() }, '显示更早的');
  let before;
  let lastDay;
  async function load() {
    const params = new URLSearchParams(Object.entries({ ...query, before }).filter(([, value]) => value));
    const { items, more: hasMore } = await call(`/api/memories?${params}`);
    for (const memory of items) {
      if (!query.q && day(memory.createdAt) !== lastDay) box.append(el('h2', {}, (lastDay = day(memory.createdAt))));
      box.append(card(memory));
      before = memory.id;
    }
    if (!box.childElementCount) box.append(el('p', { className: 'empty' }, empty));
    more.hidden = !hasMore;
  }
  await load();
  return [box, more];
}

const pages = {
  async feed() {
    const query = { agent: state.agent, project: state.project, kind: 'progress' };
    return [
      el('div', { className: 'bar' }, ...filters()),
      ...(await list(query, '还没有进展。让任意一个 agent 完成任务后写一条，就会出现在这里。')),
    ];
  },
  async memories() {
    const input = el('input', { type: 'search', value: state.q, placeholder: '搜索任意词，多个词用空格分开', 'aria-label': '搜索记忆' });
    const form = el('form', { className: 'bar', onsubmit: (event) => { event.preventDefault(); state.q = input.value.trim(); show(); } },
      input, el('button', {}, '搜索'), ...filters(), select('kind', '全部类型', Object.entries(overview.kindLabels)));
    const query = { q: state.q, agent: state.agent, project: state.project, kind: state.kind };
    return [form, ...(await list(query, state.q ? '没有找到，换个说法试试。' : '还没有记忆。'))];
  },
  async settings() {
    const isExcluded = (type, value) => overview.exclusions.some((item) => item.type === type && item.value === value);
    const toggle = (type, value, label) => {
      const box = el('input', { type: 'checkbox', checked: !isExcluded(type, value) });
      const row = el('label', { className: 'row' }, box, el('span', { title: value }, label));
      box.addEventListener('change', async () => {
        try {
          await call('/api/exclude', { type, value, excluded: !box.checked });
        } catch (error) {
          box.checked = !box.checked;
          row.append(el('span', { className: 'error' }, error.message));
        }
      });
      return row;
    };
    return [
      el('h2', {}, '连接状态'),
      ...overview.connections.map((item) =>
        el('p', { className: 'row' },
          el('span', { className: `dot ${item.connected ? 'on' : ''}` }),
          el('strong', {}, item.label),
          el('span', { className: 'meta' }, item.connected
            ? item.lastSeen ? `已连接，最近使用：${day(item.lastSeen)} ${time(item.lastSeen)}` : '已连接，还没有使用过'
            : '没有连接'))),
      el('h2', {}, '允许 agent 看到的来源'),
      el('p', { className: 'meta' }, '取消勾选后，内容还在这里，但不会再返回给任何 agent。'),
      ...Object.entries(overview.agentLabels).map(([id, label]) => toggle('agent', id, label)),
      el('h2', {}, '允许 agent 看到的项目'),
      ...(overview.projects.length ? overview.projects.map((project) => toggle('project', project, project)) : [el('p', { className: 'empty' }, '还没有项目。')]),
    ];
  },
};

async function show() {
  const current = ++visit;
  for (const tab of tabs) tab.setAttribute('aria-current', tab.dataset.page === state.page ? 'page' : 'false');
  try {
    overview = await call('/api/overview');
    const content = await pages[state.page]();
    if (current === visit) main.replaceChildren(...content);
  } catch (error) {
    if (current === visit) main.replaceChildren(el('p', { className: 'error', role: 'alert' }, error.message));
  }
}

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    state.page = tab.dataset.page;
    show();
  });
}

const key = new URLSearchParams(location.hash.slice(1)).get('key');
if (key) {
  history.replaceState(null, '', '/');
  try {
    sessionStorage.setItem('session', (await call('/api/session', { key })).session);
  } catch {
    // 刷新页面时凭证已经用过，继续使用现有的登录状态。
  }
}
show();
