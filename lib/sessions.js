/**
 * 「这一版的活是谁干的」—— 本机 agent 会话账本。
 *
 * lib/agent.js 只认目录里的痕迹文件（CLAUDE.md / AGENTS.md / .codex 之类），
 * 这对代码项目好使，对**资料目录**（移动硬盘上的一堆研报、一个素材库）全是空——
 * 那些活是在别的工作目录里干的，产出被拷到了这里，根目录下什么招牌都不会留。
 *
 * 所以要有第二层来源：**各家的会话日志**。每一条对话记录里都写着：
 *   cwd —— 这次会话站在哪个目录里干活；
 *   model —— 这条消息用的哪个模型（WorkBuddy 在 providerData.model 里）；
 *   正文里的绝对路径 —— 这次会话读写过哪些地方。
 * 三者合起来就能回答「这个项目是谁用什么模型做出来的」。这是**账本**，不是猜测。
 *
 * 匹配两档，轻重合情：
 *   强证据 cwd  —— 会话就站在项目目录里干活（站着干的活，铁证）；
 *   弱证据 path —— 会话正文提到了这个项目的路径（读写过它，也算经手）。
 *
 * 索引里存两样东西：
 *   files —— 每个会话文件的 {size, mtime, agent, cwd, 全部模型计数, lastAt}；
 *   hits  —— 每个「项目根路径」对应的 [{file, via, 本次提及涉及的模型计数}]。
 * 为什么要分开：模型统计按文件全量算一次就够（省得重复 parse），
 * 而「哪些会话碰过哪个项目」需要知道项目路径才问得出来，所以按项目键单独存。
 *
 * 三条规矩：
 *   1. **只读**。任何一个 agent 的日志文件都不写不改。
 *   2. **不碰外置盘**。路径匹配是字符串比对，绝不跟着会话里提到的 /Volumes/...
 *      去磁盘上读东西（挂着盘睡着会把整个服务拖死，踩过）。
 *   3. **能增量**。日志是追加写的，扫过的文件记下 size+mtime，下次只重读变了的那几个。
 *      首建全量约 1 秒（215MB / 36 个文件），之后通常只有当前会话那一个文件在变。
 */

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = os.homedir();

// 各家把会话日志放在哪。没装的目录不存在就跳过，不用写判断。
const SOURCES = [
  { id: 'WorkBuddy', dir: path.join(HOME, '.workbuddy', 'projects') },
  { id: 'Claude Code', dir: path.join(HOME, '.claude', 'projects') },
  { id: 'Codex', dir: path.join(HOME, '.codex', 'sessions') },
];

const INDEX_VERSION = 2;
const SCAN_DEPTH = 3;        // 日志目录最多往下钻几层
const MAX_FILE_MB = 512;     // 单个日志超过这个就不读了（异常大小）
const MAX_ROOTS = 300;       // 索引里最多记多少个项目路径，超了丢最久没用过的
const CHUNK = 1 << 20;

function dataDir() {
  return process.env.DEMONOTES_HOME || path.join(HOME, '.demonotes');
}

function indexPath() {
  return path.join(dataDir(), 'session-index.json');
}

/** 找出某家目录下的全部 .jsonl 会话文件 */
function jsonlFiles(dir) {
  const out = [];
  if (!dir) return out;
  const walk = (d, depth) => {
    let es;
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < SCAN_DEPTH) walk(p, depth + 1); continue; }
      if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

function allFiles() {
  const out = [];
  for (const s of SOURCES) {
    let list = [];
    try { list = jsonlFiles(s.dir); } catch (_) { list = []; }
    for (const abs of list) out.push({ abs, agent: s.id });
  }
  return out;
}

/** 从一行日志里取 model / cwd / timestamp。各家字段名不一样，都试一遍 */
function lineFields(o) {
  const model = (o.providerData && o.providerData.model)
    || (o.message && o.message.model)
    || (o.payload && o.payload.model)
    || o.model || '';
  const cwd = o.cwd || (o.data && o.data.cwd) || '';
  const ts = o.timestamp || (o.payload && o.payload.timestamp) || 0;
  return { model: typeof model === 'string' ? model : '', cwd: typeof cwd === 'string' ? cwd : '', ts: ts || 0 };
}

/**
 * 扫一个会话文件：cwd（出现最多的那个）+ 全量模型计数 + 最后活跃时间。
 * 先用字符串粗筛掉绝大多数行，再 JSON.parse —— 这是 215MB 能在一秒内扫完的原因。
 */
function scanFileHead(abs, agent) {
  let st;
  try { st = fs.statSync(abs); } catch (_) { return null; }
  if (!st.isFile() || st.size > MAX_FILE_MB * 1048576) return null;

  const models = new Map();
  const cwds = new Map();
  let lastAt = 0;

  const handle = (line) => {
    if (!line) return;
    if (line.indexOf('"model"') < 0 && line.indexOf('"cwd"') < 0) return;
    let o;
    try { o = JSON.parse(line); } catch (_) { return; }
    const f = lineFields(o);
    if (f.model) models.set(f.model, (models.get(f.model) || 0) + 1);
    if (f.cwd) cwds.set(f.cwd, (cwds.get(f.cwd) || 0) + 1);
    if (f.ts > lastAt) lastAt = f.ts;
  };

  let fd;
  try { fd = fs.openSync(abs, 'r'); } catch (_) { return null; }
  try {
    const buf = Buffer.alloc(CHUNK);
    let rest = '';
    let n;
    while ((n = fs.readSync(fd, buf, 0, CHUNK, null)) > 0) {
      const s = rest + buf.toString('utf8', 0, n);
      rest = '';
      let i, from = 0;
      while ((i = s.indexOf('\n', from)) >= 0) { handle(s.slice(from, i)); from = i + 1; }
      rest = s.slice(from);
    }
    handle(rest);
  } catch (_) { /* 读到一半坏了就用已经读到的部分 */ } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }

  let mainCwd = '';
  let best = 0;
  for (const [c, k] of cwds) { if (k > best) { best = k; mainCwd = c; } }

  return {
    agent,
    size: st.size,
    mtimeMs: Math.round(st.mtimeMs),
    cwd: mainCwd,
    models: [...models.entries()].sort((a, b) => b[1] - a[1]).map(([model, count]) => ({ model, count })),
    lastAt,
  };
}

/**
 * 对一个文件做「这些项目路径有没有被提到」的行级判定。
 * 返回的 models 只统计**提到该项目时**附近消息用的模型 —— 不是整个会话的模型。
 * 理由：一个长会话里可能在最后顺手 ls 了某个项目一次，把整个会话几千条模型计数
 * 都算给它，会严重高估（实测会把 `glm×3000` 安到一个只出现 3 次的项目头上）。
 */
function scanFileHits(abs, roots) {
  const out = new Map();  // root -> { models:Map, lastAt, hits }
  let fd;
  try { fd = fs.openSync(abs, 'r'); } catch (_) { return out; }
  try {
    const buf = Buffer.alloc(CHUNK);
    let rest = '';
    let n;
    const handle = (line) => {
      if (!line || line.indexOf('/') < 0) return;
      // 一条命令常常同时列到好几个项目（批量整理时的脚本就是这样），
      // 所以每个提到的项目都要记一笔，不能命中第一个就收工。
      const hitRoots = [];
      for (const r of roots) { if (line.indexOf(r) >= 0) hitRoots.push(r); }
      if (!hitRoots.length) return;
      let model = '';
      let ts = 0;
      if (line.indexOf('"model"') >= 0) {
        try {
          const f = lineFields(JSON.parse(line));
          model = f.model;
          ts = f.ts;
        } catch (_) { /* 半行 JSON 就算了 */ }
      }
      for (const hitRoot of hitRoots) {
        let e = out.get(hitRoot);
        if (!e) { e = { models: new Map(), lastAt: 0, hits: 0 }; out.set(hitRoot, e); }
        e.hits++;
        if (model) e.models.set(model, (e.models.get(model) || 0) + 1);
        if (ts > e.lastAt) e.lastAt = ts;
      }
    };
    while ((n = fs.readSync(fd, buf, 0, CHUNK, null)) > 0) {
      const s = rest + buf.toString('utf8', 0, n);
      rest = '';
      let i, from = 0;
      while ((i = s.indexOf('\n', from)) >= 0) { handle(s.slice(from, i)); from = i + 1; }
      rest = s.slice(from);
    }
    handle(rest);
  } catch (_) { /* ignore */ } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
  return out;
}

function readIndex() {
  try {
    const j = JSON.parse(fs.readFileSync(indexPath(), 'utf8'));
    if (j && j.indexVersion === INDEX_VERSION && j.files) {
      return { indexVersion: j.indexVersion, builtAt: j.builtAt, files: j.files || {}, hits: j.hits || {} };
    }
  } catch (_) { /* 没有/坏了/版本旧了都当没有，下面会重建 */ }
  return { indexVersion: INDEX_VERSION, builtAt: '', files: {}, hits: {} };
}

function writeIndex(idx) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(indexPath(), JSON.stringify(idx));
  } catch (_) { /* 索引写不进去不影响主流程 */ }
}

/**
 * 增量更新「有哪些会话文件、它们用的什么模型」，返回**内容有变**的文件列表。
 */
function refreshFileEntries(idx) {
  const changed = [];
  for (const { abs, agent } of allFiles()) {
    let st;
    try { st = fs.statSync(abs); } catch (_) { continue; }
    const prev = idx.files[abs];
    if (prev && prev.size === st.size && prev.mtimeMs === Math.round(st.mtimeMs)) continue;
    const info = scanFileHead(abs, agent);
    if (!info) continue;
    idx.files[abs] = info;
    changed.push(abs);
  }
  // 磁盘上已经没有的日志（卸载 agent / 清缓存）要从索引里摘掉，别留残影
  for (const abs of Object.keys(idx.files)) {
    let ok = false;
    try { ok = fs.existsSync(abs); } catch (_) { ok = false; }
    if (!ok) { delete idx.files[abs]; changed.push(abs); }
  }
  return changed;
}

/**
 * 更新「哪些项目被哪些会话碰过」。
 * touched = 数组 → 只重判这几个文件；null → 全部重判；[]（没变）→ 一个都不重判。
 * 重判某个文件时，先把它在 hits 里的旧记录抹掉，免得越攒越多。
 */
function refreshHits(idx, roots, touchedIn) {
  const known = Object.keys(idx.hits);
  // 去重时统一都用「去掉末尾斜杠」的形式，防止同一个项目被记成两个 key
  const rootsAll = [...new Set([...roots, ...known])].filter(Boolean);
  if (!rootsAll.length) return;

  const list = allFiles().map((f) => f.abs);
  const touched = Array.isArray(touchedIn) ? touchedIn : null;
  const targets = touched || list;

  // 抹掉待重判文件的旧记录，免得同一条越攒越多
  for (const abs of touched || []) {
    for (const r of rootsAll) {
      const arr = idx.hits[r];
      if (!arr) continue;
      const keep = arr.filter((x) => x.file !== abs);
      if (keep.length !== arr.length) idx.hits[r] = keep;
    }
  }

  for (const abs of targets) {
    const exists = idx.files[abs];
    if (!exists) continue;   // 文件已经被删了
    const found = scanFileHits(abs, rootsAll);
    for (const [root, info] of found) {
      const arr = idx.hits[root] || [];
      arr.push({
        file: abs,
        hits: info.hits,
        lastAt: info.lastAt || exists.lastAt || 0,
        models: [...info.models.entries()].sort((a, b) => b[1] - a[1]).map(([model, count]) => ({ model, count })),
      });
      idx.hits[root] = arr;
    }
  }

  // cwd 命中的记一笔：这一档不看正文，只看会话站在哪
  for (const abs of Object.keys(idx.files)) {
    const v = idx.files[abs];
    if (!v.cwd) continue;
    const cwd = v.cwd.replace(/\/+$/, '');
    for (const r of rootsAll) {
      if (cwd !== r && cwd.indexOf(r + '/') !== 0) continue;
      const arr = idx.hits[r] || [];
      if (arr.some((x) => x.file === abs && x.via === 'cwd')) continue;
      arr.push({ file: abs, via: 'cwd', hits: 0, lastAt: v.lastAt || 0, models: v.models || [] });
      idx.hits[r] = arr;
    }
  }

  trimRoots(idx, roots);
}

/** root 太多就丢掉最久没用过的 */
function trimRoots(idx, keep) {
  const keys = Object.keys(idx.hits);
  if (keys.length <= MAX_ROOTS) return;
  const keepSet = new Set(keep);
  const withAge = keys.map((k) => {
    const arr = idx.hits[k] || [];
    const last = arr.reduce((m, x) => Math.max(m, x.lastAt || 0), 0);
    return { k, last, keep: keepSet.has(k) };
  });
  withAge.sort((a, b) => Number(a.keep) - Number(b.keep) || a.last - b.last);
  for (let i = 0; i < withAge.length - MAX_ROOTS; i++) delete idx.hits[withAge[i].k];
}

/**
 * 把索引里某个项目路径的命中记录汇总成一句话。
 * idx 必须是已经建好的；不想读盘就用 lookupQuick，不要单独调这个。
 */
function summarize(idx, projects) {
  const out = new Map();
  for (const p of projects) {
    const root = String(p.path || '').replace(/\/+$/, '');
    if (!root) continue;
    const entries = idx.hits[root] || [];
    if (!entries.length) continue;
    const models = new Map();
    const sessions = new Set();
    const agents = new Set();
    let lastAt = 0;
    let viaCwd = false;
    let mentions = 0;
    for (const e of entries) {
      const f = idx.files[e.file];
      if (!f) continue;
      sessions.add(path.basename(e.file, '.jsonl').slice(0, 8));
      agents.add(f.agent);
      mentions += e.hits || 0;
      if (e.lastAt > lastAt) lastAt = e.lastAt;
      if (e.via === 'cwd') viaCwd = true;
      for (const m of (e.models || [])) models.set(m.model, (models.get(m.model) || 0) + m.count);
    }
    if (!sessions.size) continue;
    const rank = [...models.entries()].sort((a, b) => b[1] - a[1]);
    out.set(p.id, {
      agent: [...agents].join('+'),
      model: rank.length ? rank[0][0] : '',
      models: rank.map(([model, count]) => ({ model, count })),
      sessions: [...sessions],
      sessionCount: sessions.size,
      mentions,
      lastAt,
      via: viaCwd ? 'cwd' : 'path',
    });
  }
  return out;
}

/**
 * 只查不扫：用磁盘上已有的索引回答，一步磁盘日志都不读。
 * 导入新项目、画界面时用这个（毫秒级），重活用 sync。
 */
function lookupQuick(projects) {
  const idx = readIndex();
  return summarize(idx, projects);
}

/**
 * 对外主入口：先把索引增量刷新到最新，再回答。
 * projects: [{ id, path }] → { map, builtAt, ms, files }
 * force=true 是全量重建（界面上的「全部重新查找」用）。
 */
function sync(projects, opts = {}) {
  const t0 = Date.now();
  const idx = readIndex();
  const roots = projects.map((p) => String(p.path || '').replace(/\/+$/, '')).filter(Boolean);
  if (opts.force) {
    idx.files = {};
    idx.hits = {};
    refreshFileEntries(idx);
    refreshHits(idx, roots, null);
  } else {
    const touched = refreshFileEntries(idx);
    refreshHits(idx, roots, touched);
  }
  idx.builtAt = new Date().toISOString();
  writeIndex(idx);
  return {
    map: summarize(idx, projects),
    builtAt: idx.builtAt,
    ms: Date.now() - t0,
    files: Object.keys(idx.files).length,
  };
}

module.exports = {
  sync,
  lookupQuick,
  readIndex,
  indexPath,
  SOURCES,
};
