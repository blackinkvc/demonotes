/**
 * 笔记区：日记、快速捕获、模板、数据视图（frontmatter 查询）
 *
 * 为什么单独一层：这四件事都围绕「一个 markdown 文件」打转，和版本线（projects/
 * versions）没有语义关系。放在 store.js 里会把「版本」这个概念搅浑，而版本线是
 * 这个工具的主线，不该被动摇。
 *
 * 落盘位置：DEMONOTES_HOME/notes（默认 ~/.demonotes/notes）
 *   notes/
 *     ├── 日记/2026-10-18.md     ← 日历里点某天写的东西
 *     ├── 捕获/2026-10-18.md     ← 快速捕获按时间追加
 *     ├── 模板/*.md              ← 读书笔记 / 会议记录 / 周复盘 + 自建
 *     └── 任意 .md               ← 自己建的笔记，数据视图会扫到
 *
 * 一条硬规矩：**绝不往被监听的工作目录里写东西**。笔记只活在数据目录下。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const HOME = store.HOME;

const DAY_DIR = '日记';
const CAP_DIR = '捕获';
const TPL_DIR = '模板';

// 自动工作记录块的标记。用户手写区域永远在这个块之外，
// 每次读取都重新生成块内容 —— 这样「工作记录自动堆进来」不会覆盖用户的字。
const WL_START = '<!-- demonotes:worklog:start -->';
const WL_END = '<!-- demonotes:worklog:end -->';
const WL_TITLE = '### 工作记录（自动，来自版本线）';

const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];

/** 笔记根目录。config.notesDir 可以改，但必须落在 HOME 下（免得用户误指到工作目录） */
function notesRoot() {
  let custom = '';
  try { custom = (store.readConfig().notesDir || '').trim(); } catch (_) { custom = ''; }
  if (custom) {
    const abs = path.resolve(custom);
    if (abs.startsWith(HOME + path.sep)) return abs;
  }
  return path.join(HOME, 'notes');
}

function dayDir() { return path.join(notesRoot(), DAY_DIR); }
function capDir() { return path.join(notesRoot(), CAP_DIR); }
function tplDir() { return path.join(notesRoot(), TPL_DIR); }

function pad(n) { return String(n).padStart(2, '0'); }

/** 只认 YYYY-MM-DD，别的一律拒绝 —— 这个值会拼进文件路径 */
function normDay(d) {
  const s = String(d || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('日期格式不对，应该是 YYYY-MM-DD');
  return s;
}

function weekdayOf(d) {
  const [y, m, dd] = d.split('-').map(Number);
  return WEEK_CN[new Date(y, m - 1, dd).getDay()];
}

function dayFile(d) { return path.join(dayDir(), normDay(d) + '.md'); }
function capFile(d) { return path.join(capDir(), normDay(d) + '.md'); }

// ---------------------------------------------------------------- 模板种子
const SEED_TEMPLATES = [
  {
    name: '读书笔记',
    body: `---
title: {{title}}
type: 读书笔记
status: 在读
tags: [读书]
date: {{date}}
---

## 这本书讲什么

## 三个我记住的点

1.
2.
3.

## 让我改变想法的地方

## 摘抄

> 

## 读完想做的一件事
`,
  },
  {
    name: '会议记录',
    body: `---
title: {{title}}
type: 会议记录
status: 进行中
tags: [会议]
date: {{date}}
---

## 议题

## 结论

## 谁在什么时候做什么

- [ ] 
- [ ] 

## 待确认
`,
  },
  {
    name: '周复盘',
    body: `---
title: {{title}}
type: 周复盘
status: 完成
tags: [复盘]
date: {{date}}
---

## 这周真正推进了什么

## 卡住的地方

## 下周只做三件事

1.
2.
3.

## 学到的一件事
`,
  },
];

function ensure() {
  fs.mkdirSync(dayDir(), { recursive: true });
  fs.mkdirSync(capDir(), { recursive: true });
  fs.mkdirSync(tplDir(), { recursive: true });
  // 只在模板目录为空时种默认模板：用户删掉不想要的，不能每次启动又长回来
  let existing = [];
  try { existing = fs.readdirSync(tplDir()).filter((f) => f.endsWith('.md')); } catch (_) { existing = []; }
  if (!existing.length) {
    for (const t of SEED_TEMPLATES) {
      try { fs.writeFileSync(path.join(tplDir(), t.name + '.md'), t.body, 'utf8'); } catch (_) { /* 只读目录就算了 */ }
    }
  }
}

// ---------------------------------------------------------------- frontmatter
/**
 * 极简 YAML 头解析。只认 `key: value` 和 `key: [a, b]`，
 * 故意不做完整 YAML —— 数据视图要的是稳定的几个字段，不是通用解析器。
 */
function parseFront(text) {
  const s = String(text || '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(s);
  if (!m) return { meta: {}, body: s, hasFront: false };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    if (!k) continue;
    let v = line.slice(i + 1).trim();
    if (!v) { meta[k] = ''; continue; }
    if (v.startsWith('[') && v.endsWith(']')) {
      meta[k] = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else {
      meta[k] = v.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body: s.slice(m[0].length), hasFront: true };
}

function tagList(meta) {
  const raw = meta.tags !== undefined ? meta.tags : meta.tag;
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

// ---------------------------------------------------------------- 工作记录聚合
/**
 * 版本线的 manifest.time 存的是 UTC ISO 字符串。
 * 直接 slice(0,10) 取出来是 UTC 的日期 —— 东八区凌晨 2 点收的版，
 * UTC 还停在前一天，会被算到昨天去。必须按本地时区换回日期。
 */
function localDay(iso) {
  const s = String(iso || '');
  const d = new Date(s);
  if (!s || isNaN(d.getTime())) return s.slice(0, 10);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 版本时间在库里是 UTC 的 ISO 串（`2026-10-14T05:17:17.433Z`）。
 * `slice(11, 16)` 取的是 **UTC** 的小时——东八区写出来差 8 小时，
 * 13:17 收的版会写成 05:17。写进 daily.md 的那行「几点做了什么」必须转本地。
 */
function hmLocal(iso) {
  const s = String(iso || '');
  const d = new Date(s);
  if (!s || isNaN(d.getTime())) return s.slice(11, 16);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 某一天，各项目一共产生了哪些版本。
 * 数据来源是版本线的 manifest.time —— 不需要另建索引，版本线本来就是真源。
 */
function dayWork(d) {
  const day = normDay(d);
  const out = [];
  let projects = [];
  try { projects = store.listProjects(); } catch (_) { projects = []; }
  for (const p of projects) {
    let list = [];
    try { list = store.listVersions(p.id); } catch (_) { continue; }
    for (const v of list) {
      const t = v.time ? String(v.time) : '';
      if (localDay(t) !== day) continue;
      const ch = v.changed && v.changed.counts ? v.changed.counts : null;
      out.push({
        projectId: p.id,
        projectName: p.name || p.id,
        // 路径要带上：右栏选了某个文件夹之后，版本行也得跟着筛。
        // 只给 id 的话前端还得再查一遍「这个 id 在哪个目录」，多一次往返。
        projectPath: p.path || '',
        version: v.version,
        time: t,
        note: v.note || '',
        source: v.source || 'auto',
        files: Array.isArray(v.files) ? v.files.length : 0,
        counts: ch,
      });
    }
  }
  out.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  return out;
}

function worklogText(d) {
  const rows = dayWork(d);
  if (!rows.length) return `${WL_TITLE}\n\n_这一天还没有产生版本。_\n`;
  const lines = rows.map((r) => {
    const hm = hmLocal(r.time);
    const c = r.counts;
    const delta = c ? `新增 ${c.added} · 改动 ${c.modified} · 删除 ${c.removed}` : `共 ${r.files} 个文件`;
    const who = r.source === 'manual' ? '手动' : r.source === 'import' ? '导入' : '自动';
    const note = r.note ? `　「${r.note}」` : '';
    return `- **${hm}** ${r.projectName} → ${r.version}（${who}）${delta}${note}`;
  });
  return `${WL_TITLE}\n\n${lines.join('\n')}\n`;
}

/** 从整天文件里切出「用户写的部分」（砍掉自动块） */
function splitDay(text) {
  const s = String(text || '');
  const i = s.indexOf(WL_START);
  if (i < 0) return { user: s, hadBlock: false };
  return { user: s.slice(0, i).trimEnd() + '\n', hadBlock: true };
}

function readDay(d) {
  const day = normDay(d);
  let raw = '';
  try { raw = fs.readFileSync(dayFile(day), 'utf8'); } catch (_) { raw = ''; }
  const { user } = splitDay(raw);
  // 用户区去掉 frontmatter 和顶部那个自动生成的 H1 —— 它由 buildDayText 负责，
  // 不剥掉的话每存一次就会多出一行标题（编辑框里也会看到重复的日期头）。
  const body = user
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .replace(/^#\s+\d{4}-\d{2}-\d{2}[^\n]*\n+/, '');
  return {
    day,
    weekday: weekdayOf(day),
    text: body,
    raw: buildDayText(day, body),
    exists: !!raw,
    updated: raw ? fileMtime(dayFile(day)) : null,
    work: dayWork(day),
  };
}

function buildDayText(day, userBody) {
  const head = `# ${day} 星期${weekdayOf(day)}\n\n`;
  const body = String(userBody || '').replace(/\s+$/, '');
  return `${head}${body}\n\n${WL_START}\n${worklogText(day)}${WL_END}\n`;
}

function fileMtime(p) {
  try { return fs.statSync(p).mtime.toISOString(); } catch (_) { return null; }
}

function writeDay(d, text) {
  const day = normDay(d);
  ensure();
  const body = String(text == null ? '' : text);
  const full = buildDayText(day, body);
  fs.writeFileSync(dayFile(day), full, 'utf8');
  return { day, updated: fileMtime(dayFile(day)) };
}

/** 某月的概览：哪天有字、哪天有捕获、哪天有版本 */
function monthSummary(ym) {
  const m = String(ym || '').trim();
  if (!/^\d{4}-\d{2}$/.test(m)) throw new Error('月份格式不对，应该是 YYYY-MM');
  ensure();
  const days = {};
  const put = (d, patch) => { (days[d] = days[d] || {}); Object.assign(days[d], patch); };

  try {
    for (const f of fs.readdirSync(dayDir())) {
      const mm = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(f);
      if (!mm || !mm[1].startsWith(m)) continue;
      let raw = '';
      try { raw = fs.readFileSync(path.join(dayDir(), f), 'utf8'); } catch (_) { continue; }
      const { user } = splitDay(raw);
      const chars = user.replace(/^---[\s\S]*?---/, '').replace(/^#\s.*$/m, '').replace(/\s/g, '').length;
      put(mm[1], { hasDay: true, chars });
    }
  } catch (_) { /* 没有目录就是空的 */ }

  try {
    for (const f of fs.readdirSync(capDir())) {
      const mm = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(f);
      if (!mm || !mm[1].startsWith(m)) continue;
      let n = 0;
      try { n = (fs.readFileSync(path.join(capDir(), f), 'utf8').match(/^- /gm) || []).length; } catch (_) { n = 0; }
      put(mm[1], { captures: n });
    }
  } catch (_) { /* 同上 */ }

  // 版本线：只扫 manifest 的 time，逐个项目读一遍
  let projects = [];
  try { projects = store.listProjects(); } catch (_) { projects = []; }
  for (const p of projects) {
    let list = [];
    try { list = store.listVersions(p.id); } catch (_) { continue; }
    for (const v of list) {
      const d = localDay(v.time);
      if (!d.startsWith(m)) continue;
      put(d, { versions: (days[d] && days[d].versions ? days[d].versions : 0) + 1 });
    }
  }
  return { days };
}

// ---------------------------------------------------------------- 快速捕获
const CAP_KINDS = ['想法', '待办', '笔记', '问题'];

function appendCapture(text, kind) {
  const body = String(text || '').trim();
  if (!body) throw new Error('没写内容');
  ensure();
  const now = new Date();
  const d = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const k = CAP_KINDS.includes(kind) ? kind : '想法';
  const f = capFile(d);
  let head = '';
  if (!fs.existsSync(f)) head = `# ${d} 捕获\n\n`;
  // 多行内容后续行缩进，保证仍然是同一个列表项
  const line = `- ${hm} · [${k}] ${body.split(/\r?\n/).map((s, i) => (i ? '  ' + s : s)).join('\n')}\n`;
  fs.appendFileSync(f, head + line, 'utf8');
  return { day: d, time: hm, kind: k, file: path.relative(notesRoot(), f) };
}

function readCaptures(d) {
  const day = normDay(d);
  try { return fs.readFileSync(capFile(day), 'utf8'); } catch (_) { return ''; }
}

/**
 * 某一天的捕获条目（结构化）。日历右栏靠它把「今天记了什么」翻出来。
 *
 * 这里必须返回结构化条目而不是整段文本：捕获文件是给人看的 markdown，
 * 前端要按「时间 · 类型」上色，还得能单条跳转看清是哪一条。
 *
 * 解析容错：手改文件、空行、多行内容的续行（缩进两格）都算同一条，
 * 续行并入 text，不会因为用户手动排版就丢字。
 */
function readCaptureItems(d) {
  const day = normDay(d);
  const raw = readCaptures(day);
  const out = [];
  if (!raw) return { day, items: out };
  for (const line of raw.split(/\r?\n/)) {
    const m = /^- (\d{2}:\d{2}) · \[(.+?)\] (.*)$/.exec(line);
    if (m) {
      out.push({ time: m[1], kind: m[2], text: m[3] });
      continue;
    }
    // 续行：以空白开头、且不是列表项/标题，就接到上一条后面
    if (out.length && /^\s+\S/.test(line) && !/^\s*[-*#]/.test(line)) {
      out[out.length - 1].text += '\n' + line.trim();
    }
  }
  return { day, items: out };
}

/** 最近的捕获，跨天倒序 —— 给日历右栏和启动时扫一眼用 */
function recentCaptures(limit = 20) {
  ensure();
  const out = [];
  let files = [];
  try { files = fs.readdirSync(capDir()).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse(); } catch (_) { return out; }
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(capDir(), f), 'utf8'); } catch (_) { continue; }
    const day = f.slice(0, 10);
    for (const line of text.split(/\r?\n/)) {
      const m = /^- (\d{2}:\d{2}) · \[(.+?)\] (.*)$/.exec(line);
      if (!m) continue;
      out.push({ day, time: m[1], kind: m[2], text: m[3] });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 模板
function listTemplates() {
  ensure();
  const out = [];
  let files = [];
  try { files = fs.readdirSync(tplDir()).filter((f) => f.endsWith('.md')); } catch (_) { return out; }
  for (const f of files.sort()) {
    const name = f.slice(0, -3);
    let text = '';
    try { text = fs.readFileSync(path.join(tplDir(), f), 'utf8'); } catch (_) { continue; }
    const { meta, body } = parseFront(text);
    const firstLine = (body.split(/\r?\n/).find((l) => l.trim().startsWith('#')) || '').replace(/^#\s*/, '').trim();
    out.push({
      name,
      title: meta.type || name,
      desc: firstLine || '',
      vars: (text.match(/\{\{\s*([a-zA-Z]+)\s*\}\}/g) || []).map((x) => x.replace(/[{}]/g, '').trim())
        .filter((v, i, a) => a.indexOf(v) === i),
      body: text,
    });
  }
  return out;
}

function readTemplate(name) {
  const safe = String(name || '').replace(/[\\/:*?"<>|]/g, '').trim();
  if (!safe) throw new Error('模板名不能为空');
  const p = path.join(tplDir(), safe + '.md');
  if (!fs.existsSync(p)) throw new Error('模板不存在：' + safe);
  return fs.readFileSync(p, 'utf8');
}

function saveTemplate(name, body) {
  const safe = String(name || '').replace(/[\\/:*?"<>|]/g, '').trim();
  if (!safe) throw new Error('模板名不能为空');
  ensure();
  fs.writeFileSync(path.join(tplDir(), safe + '.md'), String(body || ''), 'utf8');
  return { name: safe };
}

function removeTemplate(name) {
  const safe = String(name || '').replace(/[\\/:*?"<>|]/g, '').trim();
  const p = path.join(tplDir(), safe + '.md');
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
}

function fillTemplate(body, vars) {
  return String(body || '').replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (all, k) => {
    const v = vars && vars[k] != null ? String(vars[k]) : '';
    return v || all;
  });
}

/** 按模板新建一篇笔记，落在 notes/ 根下（不进 日记/捕获/模板） */
function createFromTemplate(name, title, dirRel) {
  const tpl = readTemplate(name);
  const now = new Date();
  const d = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const t = String(title || '').trim() || (name + ' ' + d);
  const text = fillTemplate(tpl, { title: t, date: d, time: `${pad(now.getHours())}:${pad(now.getMinutes())}`, template: name });

  const base = dirRel ? path.resolve(notesRoot(), dirRel) : notesRoot();
  // 不允许逃出笔记根
  if (!(base === notesRoot() || base.startsWith(notesRoot() + path.sep))) throw new Error('目标目录不在笔记区里');
  fs.mkdirSync(base, { recursive: true });

  let file = path.join(base, t.replace(/[\\/:*?"<>|]/g, '').trim() + '.md');
  let n = 2;
  while (fs.existsSync(file)) { file = path.join(base, `${t.replace(/[\\/:*?"<>|]/g, '').trim()} ${n++}.md`); }
  fs.writeFileSync(file, text, 'utf8');
  return { path: path.relative(notesRoot(), file).split(path.sep).join('/'), title: t, text };
}

// ---------------------------------------------------------------- 笔记文件读写
function safeRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(notesRoot(), s);
  if (!abs.startsWith(notesRoot() + path.sep)) throw new Error('路径不在笔记区里');
  if (!/\.(md|markdown|txt)$/i.test(abs)) throw new Error('只能编辑 markdown / 文本');
  return abs;
}

function readNote(rel) {
  const abs = safeRel(rel);
  if (!fs.existsSync(abs)) throw new Error('文件不存在：' + rel);
  const text = fs.readFileSync(abs, 'utf8');
  return { rel: String(rel).replace(/\\/g, '/'), text, updated: fileMtime(abs), ...parseFront(text) };
}

function writeNote(rel, text) {
  const abs = safeRel(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, String(text == null ? '' : text), 'utf8');
  return { rel: String(rel).replace(/\\/g, '/'), updated: fileMtime(abs) };
}

function deleteNote(rel) {
  const abs = safeRel(rel);
  if (!fs.existsSync(abs)) return false;
  fs.unlinkSync(abs);
  return true;
}

// ---------------------------------------------------------------- 数据视图
/** 递归收集笔记区里的 md（跳过 模板/ 和点开头的东西） */
function walkNotes(dir, out, relBase) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = path.join(dir, e.name);
    const rel = relBase ? relBase + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (relBase === '' && e.name === TPL_DIR) continue;   // 模板不参与汇总
      walkNotes(abs, out, rel);
      continue;
    }
    if (!/\.(md|markdown)$/i.test(e.name)) continue;
    out.push({ abs, rel });
  }
}

function collect() {
  ensure();
  const files = [];
  walkNotes(notesRoot(), files, '');
  const out = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f.abs, 'utf8'); } catch (_) { continue; }
    const { meta } = parseFront(text);
    // 日记和捕获是「按天」的东西，不进数据视图的条目列表，否则一天一条太吵
    const isDay = f.rel.startsWith(DAY_DIR + '/');
    const isCap = f.rel.startsWith(CAP_DIR + '/');
    const h1 = (text.split(/\r?\n/).find((l) => /^#\s+/.test(l)) || '').replace(/^#\s+/, '').trim();
    const title = String(meta.title || h1 || path.basename(f.rel).replace(/\.md$/i, ''));
    out.push({
      rel: f.rel,
      title,
      type: meta.type || '',
      status: meta.status || '',
      tags: tagList(meta),
      date: meta.date || '',
      updated: fileMtime(f.abs),
      day: isDay ? path.basename(f.rel).slice(0, 10) : '',
      capture: isCap,
      chars: text.replace(/\s/g, '').length,
    });
  }
  return out;
}

/**
 * 查询。cond 里每一项目都是"同时满足"：
 *   { tag, status, type, text, dir }
 */
function query(cond = {}) {
  const all = collect();
  const tag = String(cond.tag || '').trim();
  const status = String(cond.status || '').trim();
  const type = String(cond.type || '').trim();
  const text = String(cond.text || '').trim().toLowerCase();
  const dir = String(cond.dir || '').trim();
  const includeDays = !!cond.includeDays;

  const hits = all.filter((n) => {
    if (!includeDays && (n.day || n.capture)) return false;
    if (tag && !n.tags.includes(tag)) return false;
    if (status && n.status !== status) return false;
    if (type && n.type !== type) return false;
    if (dir && !n.rel.startsWith(dir.replace(/\/$/, '') + '/')) return false;
    if (text && !(n.title + ' ' + n.rel + ' ' + n.tags.join(' ')).toLowerCase().includes(text)) return false;
    return true;
  });
  hits.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));

  // 顺便把可选的筛选项汇总回去，前端不用再跑一次
  const tags = new Set();
  const statuses = new Set();
  const types = new Set();
  for (const n of all) {
    n.tags.forEach((t) => tags.add(t));
    if (n.status) statuses.add(n.status);
    if (n.type) types.add(n.type);
  }
  return {
    total: all.length,
    count: hits.length,
    items: hits,
    facets: {
      tags: Array.from(tags).sort(),
      statuses: Array.from(statuses).sort(),
      types: Array.from(types).sort(),
    },
  };
}

/** 给前端算唯一标识用（笔记相对路径已经唯一，这里只是留个口子） */
function noteId(rel) {
  return crypto.createHash('sha1').update(String(rel)).digest('hex').slice(0, 8);
}

module.exports = {
  NOTES_DAY_DIR: DAY_DIR,
  NOTES_CAP_DIR: CAP_DIR,
  NOTES_TPL_DIR: TPL_DIR,
  CAP_KINDS,
  notesRoot, dayDir, capDir, tplDir, ensure,
  normDay, dayFile, capFile,
  readDay, writeDay, monthSummary, dayWork,
  appendCapture, readCaptures, readCaptureItems, recentCaptures,
  listTemplates, readTemplate, saveTemplate, removeTemplate, createFromTemplate, fillTemplate,
  readNote, writeNote, deleteNote,
  parseFront, tagList, collect, query, noteId,
};
