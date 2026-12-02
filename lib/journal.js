/**
 * 统一日志（journal）——「发生过什么」的唯一答案。
 *
 * 为什么要这一层：
 *   以前同一件事散在四处各记一份：版本线记版本、活动账本记文件量、projdocs 记
 *   流水、tidy.json 记搬移。结果就是「日历说这天干了活、开发日志里却查不到」，
 *   更要命的是**项目被删或搬走之后**，除了版本快照（还在数据目录里，但没人认领）
 *   什么都不剩 —— 「以前的工作」和「什么时候删的」都断在这一刀上。
 *
 *   所以定一条规矩：凡是**发生在某个项目目录下的动作**，一律写进这里；
 *   其它页面（开发日志 / 日历 / 项目日程 / 数据视图）都来问它，不许自己另算一套。
 *
 * 存哪（**双保险，两份都写**）：
 *   1. 主账：`DEMONOTES_HOME/journal/YYYY-MM.jsonl`
 *      按月分文件，一行一个 JSON。**只追加，不删不改** —— 日志改了就不叫日志了。
 *   2. 镜像：`<项目目录>/.demonotes/journal.jsonl` + 同目录的 `工作日志.md`
 *      项目在自己朋友圈里随身带一份。万一数据目录被清 / 换机器只拷了项目，
 *      用 `repairFromMirrors()` 能把主账捞回来。
 *
 *   为什么要写进项目目录：以前有「绝不往被监听的工作目录写东西」的规矩，那条规矩
 *   针对的是「写出来会触发收版」的文件。`.demonotes` 是点开头的目录，store 的
 *   IGNORE_DIRS 和 watcher 的 hasDotSegment 都会跳过它 —— 写它不会引起收版、
 *   不会污染版本线，也不影响 `git status` 之外的观感（本来就是隐藏目录）。
 *
 * 幂等：每条事件可以带 `key`（比如 `version:<项目 id>:<版本号>`），同 key 只写一次。
 *   回填历史（启动时把已有版本线补进来）就靠它 —— 重启一百次也不会多出一百条。
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

// ---------------------------------------------------------------- 类型字典
// 界面上显示中文、导出时也要人读得懂，所以字典放这里，别在各处写死字符串。
const TYPES = {
  import: '导入',
  version: '版本',
  delete: '删除',
  move: '移动',
  rollback: '回滚',
  note: '记录',
};
const typeName = (t) => TYPES[t] || t || '其它';

// 镜像目录与文件名。改这里要连 store.IGNORE_DIRS 一起改（那边已含 `.demonotes`）。
const MIRROR_DIR = '.demonotes';
const MIRROR_JSONL = 'journal.jsonl';
const MIRROR_MD = '工作日志.md';

// 人读那份只保留最近的条数：它是给人翻的，不是档案馆。
// 机器那份（jsonl）永远全量，找回日志时以它为准。
const MD_KEEP = 400;

let ROOT = null;

function setRoot(dir) { ROOT = dir; }
function root() { return ROOT || path.join(require('os').homedir(), '.demonotes', 'journal'); }

const pad = (n) => String(n).padStart(2, '0');

/** 本地日期 YYYY-MM-DD。**不能用 toISOString().slice(0,10)** —— 那是 UTC，东八区凌晨会算成前一天。 */
function dayKey(d) {
  const t = d instanceof Date ? d : new Date(d);
  if (isNaN(t.getTime())) return '';
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function monthKey(day) { return String(day || '').slice(0, 7); }

function localHM(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function monthFile(ym) { return path.join(root(), `${ym}.jsonl`); }

function ensureRoot() {
  try { fs.mkdirSync(root(), { recursive: true }); } catch (_) { /* 只读就算了，写的时候会再报 */ }
  return root();
}

// ---------------------------------------------------------------- 按月读
const monthCache = new Map();   // ym -> { rows, ids:Set, mtimeMs, size }

function loadMonth(ym) {
  const f = monthFile(ym);
  let st = null;
  try { st = fs.statSync(f); } catch (_) { return { rows: [], ids: new Set(), mtimeMs: 0, size: 0 }; }
  const hit = monthCache.get(ym);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;

  const rows = [];
  const ids = new Set();
  try {
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      let o = null;
      try { o = JSON.parse(s); } catch (_) { continue; }   // 手改坏的一行不该让整月读不出来
      if (!o || !o.id) continue;
      rows.push(o);
      ids.add(o.id);
    }
  } catch (_) { /* 读不到就是这个月没有 */ }
  const rec = { rows, ids, mtimeMs: st.mtimeMs, size: st.size };
  monthCache.set(ym, rec);
  return rec;
}

function statNow(f) {
  try { const st = fs.statSync(f); return { mtimeMs: st.mtimeMs, size: st.size }; } catch (_) { return null; }
}

/** 按顺序取一串月份，不存在的月份跳过（不做无谓的 IO 之外的错误） */
function monthsFileList() {
  let files = [];
  try { files = fs.readdirSync(root()).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort(); } catch (_) { files = []; }
  return files.map((f) => f.slice(0, 7));
}

// ---------------------------------------------------------------- 写
function hashId(key) {
  return crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 16);
}

/**
 * 规范化一条事件。
 * `key` 是去重键：同一个 key 只写一次（回填历史、重复触发的动作都靠它）。
 * 没给 key 的用时间 + 随机数，天然不重复。
 */
function normalize(raw) {
  const now = new Date();
  const ts = raw.ts || now.toISOString();
  const day = raw.day || dayKey(ts);
  const type = String(raw.type || 'note');
  const id = raw.key ? hashId(type + '|' + raw.key) : (hashId(ts + '|' + Math.random()) );
  return {
    id,
    ts,
    day,
    type,
    pid: raw.pid || '',
    name: raw.name || '',
    dir: raw.dir ? path.resolve(raw.dir) : '',
    title: String(raw.title || '').replace(/\s+/g, ' ').trim(),
    data: raw.data && typeof raw.data === 'object' ? raw.data : {},
  };
}

/**
 * 追加一条。**返回 null 表示这条已经记过**（同 key），调用方据此决定要不要做事。
 *
 * 写盘顺序：先主账，后镜像。主账写失败要抛（那是真坏了，静默吞掉会让用户以为记上了）；
 * 镜像写失败一律忽略（外置盘没挂、只读、目录被删都是常态，不该因为它记不上就报错）。
 */
function add(raw) {
  const evt = normalize(raw);
  const ym = monthKey(evt.day);
  const rec = loadMonth(ym);
  if (rec.ids.has(evt.id)) return null;

  ensureRoot();
  fs.appendFileSync(monthFile(ym), JSON.stringify(evt) + '\n', 'utf8');
  const st = statNow(monthFile(ym));
  rec.rows.push(evt);
  rec.ids.add(evt.id);
  if (st) { rec.mtimeMs = st.mtimeMs; rec.size = st.size; }

  if (evt.dir) mirrorAppend(evt);
  return evt;
}

function addMany(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const e = add(raw);
    if (e) out.push(e);
  }
  return out;
}

// ---------------------------------------------------------------- 项目里的镜子
function mirrorDir(abs) { return path.join(abs, MIRROR_DIR); }

function mirrorAppend(evt) {
  const dir = mirrorDir(evt.dir);
  try {
    fs.mkdirSync(dir, { recursive: true });
    // `.demonotes` 也会被 git 忽略吗？不一定，但借用项目自己的 .gitignore 不是我们能管的事。
    // 顺手写一份 .gitignore 让它别进版本库——对这个项目的版本线没影响（点开头已忽略），
    // 但对用户自己 git 提交时少一片噪声有帮助。写失败就算了。
    fs.appendFileSync(path.join(dir, MIRROR_JSONL), JSON.stringify(evt) + '\n', 'utf8');
    rebuildMirrorMd(evt.dir);
  } catch (_) { /* 项目在只读卷 / 外置盘没挂 / 目录被删：主账已经有了，不致命 */ }
}

function readMirror(dir) {
  const f = path.join(mirrorDir(path.resolve(dir)), MIRROR_JSONL);
  const out = [];
  try {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try { const o = JSON.parse(s); if (o && o.id) out.push(o); } catch (_) { continue; }
    }
  } catch (_) { /* 没有就是空 */ }
  return out;
}

/** 一行给人读的样子。-shift: 版本 / 导入这类的名词在前，细节在后。 */
function mdLine(e) {
  const t = localHM(e.ts);
  const detail = String((e.data && e.data.detail) || '').trim();
  const tail = detail ? `　${detail}` : '';
  const who = e.name ? `${e.name}：` : '';
  return `- ${e.day} ${t} · [${typeName(e.type)}] ${who}${e.title}${tail}`;
}

/** 从 jsonl 重建人读的那份 md（幂等：内容完全由 jsonl 决定） */
function rebuildMirrorMd(dir) {
  try {
    const rows = readMirror(dir).sort((a, b) => String(a.ts).localeCompare(String(b.ts))).slice(-MD_KEEP);
    const head = `# 工作日志 · ${path.basename(path.resolve(dir))}

> 这份文件由 Demonotes 自动维护，**两条件旁证**：项目文件夹里一份，软件数据目录里还有一份。
> 每一行是「这个目录里发生过的一件事」：导入、收版、改名搬走、删除、手写记录。
> 同目录的 \`${MIRROR_JSONL}\` 是完整的机器读版本（这份只留最近 ${MD_KEEP} 条），
> 两边内容一致。**不要手改这份文件** —— 下一次记录会把它整份重写回去。

`;
    const body = rows.map(mdLine).join('\n');
    fs.writeFileSync(path.join(mirrorDir(path.resolve(dir)), MIRROR_MD), head + body + '\n', 'utf8');
  } catch (_) { /* 同上：写不上就算了 */ }
}

// ---------------------------------------------------------------- 查
function readRange(from, to) {
  const out = [];
  const months = monthsFileList().filter((ym) => {
    if (from && ym < monthKey(from)) return false;
    if (to && ym > monthKey(to)) return false;
    return true;
  });
  for (const ym of months) {
    for (const e of loadMonth(ym).rows) {
      if (from && e.day < from) continue;
      if (to && e.day > to) continue;
      out.push(e);
    }
  }
  return out;
}

/**
 * 统一查询。所有页面（日志页 / 开发日志 / 日历 / 日程）都走这一个口子，
 * 免得各处自己各写一份过滤条件、各漏一半。
 *
 * 参数：`{ from, to, day, dir, type, pid, q, limit, order }`
 *   dir  —— 精确路径或它的子树都会命中（选了某个文件夹看它下面的事）
 *   type —— 逗号分隔，空表示全部
 *   q    —— 全文匹配（标题 / 项目名 / 路径 / 细节）
 */
function query(opt) {
  const o = opt || {};
  let rows = o.day ? readRange(o.day, o.day) : readRange(o.from, o.to);
  const types = String(o.type || '').split(',').map((s) => s.trim()).filter(Boolean);
  const dir = o.dir ? path.resolve(o.dir) : '';
  const q = String(o.q || '').trim().toLowerCase();

  rows = rows.filter((e) => {
    if (types.length && !types.includes(e.type)) return false;
    if (o.pid && e.pid !== o.pid) return false;
    if (dir && !(e.dir === dir || e.dir.startsWith(dir + path.sep))) return false;
    if (q) {
      const hay = `${e.title} ${e.name} ${e.dir} ${JSON.stringify(e.data || {})}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => (o.order === 'asc' ? 1 : -1) * String(a.ts).localeCompare(String(b.ts))
    || (o.order === 'asc' ? 1 : -1) * String(a.id).localeCompare(String(b.id)));

  const limit = Number(o.limit) > 0 ? Number(o.limit) : 0;
  return limit ? rows.slice(0, limit) : rows;
}

/** 某个目录（含子目录）的全部历史，给「这个项目以前做过什么」用 */
function forDir(dir, opt) {
  return query(Object.assign({}, opt, { dir }));
}

/** 按天汇总：{ day: { total, byType:{}, files, versions } }。给日历热力用。 */
function summarize(from, to, opt) {
  const rows = query(Object.assign({ from, to }, opt));
  const out = {};
  for (const e of rows) {
    const b = out[e.day] || (out[e.day] = { day: e.day, total: 0, byType: {}, dirs: new Set(), files: 0 });
    b.total += 1;
    b.byType[e.type] = (b.byType[e.type] || 0) + 1;
    if (e.dir) b.dirs.add(e.dir);
    if (e.data) {
      if (e.data.total) b.files += Number(e.data.total) || 0;
      if (e.data.added) b.files += Number(e.data.added) || 0;
    }
  }
  for (const d of Object.keys(out)) out[d].dirs = out[d].dirs.size;
  return out;
}

/** 主账里出现过的所有目录（去重、最新在前）。找回日志时拿它当候选清单。 */
function knownDirs(limit = 300) {
  const seen = new Map();
  for (const ym of monthsFileList()) {
    for (const e of loadMonth(ym).rows) {
      if (!e.dir) continue;
      const prev = seen.get(e.dir);
      if (!prev || String(prev) < String(e.ts)) seen.set(e.dir, e.ts);
    }
  }
  return [...seen.entries()]
    .sort((a, b) => String(b[1]).localeCompare(String(a[1])))
    .slice(0, limit)
    .map(([d]) => d);
}

// ---------------------------------------------------------------- 双保险：从镜像捞回来
/**
 * 主账丢了 / 换机器没带过来时，从各个项目自带的 `.demonotes/journal.jsonl` 捞。
 *
 * `dirs` 是要去翻的目录清单（已导入的项目路径、扫描根、账本里出现过的路径）。
 * 按 id 去重，已有一律跳过，所以**反复调用是安全的**，启动时自动调一次也没事。
 *
 * 返回 `{ scanned, files, found, added }`。
 */
function repairFromMirrors(dirs) {
  const list = Array.isArray(dirs) ? dirs : [];
  let files = 0;
  let found = 0;
  let added = 0;

  for (const dir of list) {
    if (!dir) continue;
    const abs = path.resolve(dir);
    let rows = [];
    try { rows = readMirror(abs); } catch (_) { continue; }
    if (!rows.length) continue;
    files += 1;
    ensureRoot();
    for (const e of rows) {
      found += 1;
      const ym = monthKey(e.day);
      const rec = loadMonth(ym);
      if (rec.ids.has(e.id)) continue;
      // 直接按原样写回去：事件的 day 决定它落在哪个月，历史不会错位
      try {
        fs.appendFileSync(monthFile(ym), JSON.stringify(e) + '\n', 'utf8');
      } catch (_) { continue; }
      const st = statNow(monthFile(ym));
      if (st) { rec.mtimeMs = st.mtimeMs; rec.size = st.size; }
      rec.rows.push(e);
      rec.ids.add(e.id);
      added += 1;
    }
  }
  return { scanned: list.length, files, found, added };
}

/**
 * repairFromMirrors 的异步版。
 *
 * 为什么必须有它：候选名单来自历史活动账（activity.allPaths，近 2000 个目录），
 * 里面混着云盘挂载点（~/Nutstore Files）、已拔掉的移动硬盘路径这类「一 open
 * 就不知道什么时候回来」的地方。同步版逐个 readFileSync，卡在云盘的 open 上
 * 会把整个事件循环摁死 —— 界面、API、静态页全部无响应（14:17 实测卡死 3 分钟）。
 * 异步版把磁盘等待交给线程池，主循环照常转，云盘再慢也只是这一步慢慢走。
 */
async function repairFromMirrorsAsync(dirs) {
  const list = (Array.isArray(dirs) ? dirs : []).filter(Boolean).map((d) => path.resolve(d));
  const LIM = 4;
  const foundRows = [];
  let idx = 0;
  const worker = async () => {
    while (idx < list.length) {
      const abs = list[idx++];
      const rows = await readMirrorAsync(abs);
      if (rows.length) foundRows.push(...rows);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LIM, list.length) || 1 }, worker));

  let files = foundRows.length; // 有镜像的目录数
  let found = 0;
  let added = 0;
  for (const e of foundRows) {
    if (!e || !e.id) continue;
    found += 1;
    ensureRoot();
    const ym = monthKey(e.day);
    const rec = loadMonth(ym);
    if (rec.ids.has(e.id)) continue;
    try {
      fs.appendFileSync(monthFile(ym), JSON.stringify(e) + '\n', 'utf8');
    } catch (_) { continue; }
    const st = statNow(monthFile(ym));
    if (st) { rec.mtimeMs = st.mtimeMs; rec.size = st.size; }
    rec.rows.push(e);
    rec.ids.add(e.id);
    added += 1;
  }
  return { scanned: list.length, files, found, added };
}

/** readMirror 的异步版：文件不存在/读不到返回空，磁盘卡住也只占用线程池 */
async function readMirrorAsync(dir) {
  const f = path.join(mirrorDir(path.resolve(dir)), MIRROR_JSONL);
  const out = [];
  try {
    const txt = await fsp.readFile(f, 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try { const o = JSON.parse(s); if (o && o.id) out.push(o); } catch (_) { continue; }
    }
  } catch (_) { /* 没有就是空 */ }
  return out;
}

/** 主账概况，给界面上「日志存在哪、记了多少」那块用 */
function stats() {
  const months = [];
  let total = 0;
  let first = '';
  let last = '';
  const byType = {};
  for (const ym of monthsFileList()) {
    const rows = loadMonth(ym).rows;
    if (!rows.length) continue;
    months.push({ ym, count: rows.length });
    total += rows.length;
    for (const e of rows) {
      byType[e.type] = (byType[e.type] || 0) + 1;
      if (!first || e.day < first) first = e.day;
      if (!last || e.day > last) last = e.day;
    }
  }
  return { root: root(), months, total, first, last, byType };
}

/** 测试用：丢掉内存缓存 */
function reload() { monthCache.clear(); }

module.exports = {
  TYPES, typeName, MIRROR_DIR, MIRROR_JSONL, MIRROR_MD,
  setRoot, root, dayKey, monthKey, ensureRoot,
  add, addMany, normalize, mdLine, localHM,
  readRange, query, forDir, summarize, knownDirs, readMirror,
  repairFromMirrors, repairFromMirrorsAsync, stats, reload, mountFileForDay: (day) => monthFile(monthKey(day)),
};
