/**
 * 整理：把一整片文件换个位置（改名 / 归档 / 并进别的目录 / 搬到移动硬盘）。
 *
 * 为什么这得单独做一层，而不是「让用户自己 mv 一下」：
 *
 *   1. **账本是按绝对路径记的**（activity.json / touches.json / projects.json）。
 *      目录一搬，老路径永远不再出现，新路径从零开始 —— 界面上就是「那个项目的
 *      历史没了，又冒出一个新项目」。文件一个都没少，是账本不认识它了。
 *      用户管这个叫「工作日志丢了」。
 *   2. **一片文件换位置，不是 N 个项目各更新了一次**。如果有人按项目逐条记，
 *      那天会冒出几十条「更新」，每条都是「几千个文件」—— 那些文件一个字节都没改。
 *      所以这里只在 `tidy.json` 里记**一条**：从哪搬到哪、多少文件、多大、改写了多少历史。
 *   3. 搬到扫描根之外（比如移动硬盘）之后，`workspaceRoots()` 里没有它，
 *      应用会**彻底看不见**那片文件。所以搬完要顺手把目标记成额外扫描位置。
 *
 * 三条硬规矩：
 *   - **先量再搬**：文件数 / 字节数先算出来，跨卷复制后逐个比对，对不上就报错并
 *     把原目录**留在原地**（绝不在没校验的情况下删东西）。
 *   - **不覆盖**：合并进已有目录时，同名文件算冲突，跳过并列出来，不假装搬好了。
 *   - **原目录进废纸篓**，不 `rm`。跨卷时废纸篓也移不进去（rename 会 EXDEV），
 *     这种情况就老实说「原目录还在」，让用户自己确认后再删。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const activityLib = require('./activity');
const touchesLib = require('./touches');
const store = require('./store');

const DAY_MS = 86400000;

// 这些目录**不许当整理源**：一次手滑就能把整个家目录搬走，而且它们本来就不是「项目」。
const FORBIDDEN = [
  os.homedir(),
  path.join(os.homedir(), 'Documents'),
  path.join(os.homedir(), 'Desktop'),
  path.join(os.homedir(), 'Downloads'),
  path.join(os.homedir(), 'Library'),
  path.sep,
];

const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

/** 数一棵树：多少个文件、多少字节。软链只算 1 个、不计大小（跟不进去，也不该跟）。 */
function measure(root) {
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      // `._xxx` 是 macOS 往 ExFAT/U 盘上写元数据时自动生成的配对文件，不是内容。
      // 不排掉的话，往移动硬盘搬完一校验就是「原来 4 个，目标 9 个」——
      // 明明搬对了却被判成没搬对，这种假警报比不校验还糟。
      if (e.name.startsWith('._')) continue;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) { files += 1; continue; }
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile()) continue;
      try { bytes += fs.statSync(p).size; files += 1; } catch (_) { /* 途中被删了，不算 */ }
    }
  };
  walk(root);
  return { files, bytes };
}

/** 最近的、真实存在的祖先目录（目标还不存在时要靠它判断在哪个卷上） */
function nearestDir(p) {
  let cur = p;
  for (let i = 0; i < 40; i++) {
    try { if (fs.statSync(cur).isDirectory()) return cur; } catch (_) { /* 往上找 */ }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return os.homedir();
}

/** 可用空间（字节）。拿不到就回 null —— 不要用一个猜的数字去拦用户。 */
function freeSpace(dir) {
  try {
    const fsx = fs.statfsSync(dir);
    return Number(fsx.bavail) * Number(fsx.bsize);
  } catch (_) {
    return null;
  }
}

/**
 * 预演：搬之前先把「要搬多少、跨不跨卷、装不装得下、会不会撞名」全算出来。
 * 纯读，不动任何东西。
 */
function plan(from, to, opts) {
  const merge = !!(opts && opts.merge);
  const a = from ? path.resolve(String(from)) : '';
  const b = to ? path.resolve(String(to)) : '';
  const errors = [];
  const warns = [];

  if (!a || !b) errors.push('源和目标都要填');
  if (a && b && a === b) errors.push('源和目标是一样的');
  if (a && FORBIDDEN.includes(a)) errors.push('这个目录不能整个搬走（家目录 / 文稿 / 桌面 / 下载 / 资源库 / 根目录）');
  if (a && b && b.startsWith(a + path.sep)) errors.push('目标在源里面，搬进去会把自己套住');
  if (b && path.dirname(b) === b) errors.push('目标不能是根目录');

  const srcOk = !!a && fs.existsSync(a);
  if (a && !srcOk) errors.push('源目录不存在');
  let srcIsDir = false;
  if (srcOk) {
    try { srcIsDir = fs.statSync(a).isDirectory(); } catch (_) { /* 下面统一报 */ }
    if (!srcIsDir) errors.push('源不是目录');
  }

  const toExists = !!b && fs.existsSync(b);
  let toIsDir = false;
  if (toExists) {
    try { toIsDir = fs.statSync(b).isDirectory(); } catch (_) { /* 同上 */ }
    if (!toIsDir) errors.push('目标已存在但不是目录');
    if (toIsDir && !merge) errors.push('目标目录已经存在；要并进去得勾上「合并」');
  }

  let files = 0;
  let bytes = 0;
  if (srcOk && srcIsDir) ({ files, bytes } = measure(a));

  let sameDev = true;
  let free = null;
  if (b) {
    const base = nearestDir(toExists ? b : path.dirname(b));
    free = freeSpace(base);
    try {
      sameDev = fs.statSync(a).dev === fs.statSync(base).dev;
    } catch (_) {
      sameDev = false;
    }
  }
  if (!sameDev && free != null && bytes > free) {
    errors.push(`目标盘装不下：要 ${fmtBytes(bytes)}，只剩 ${fmtBytes(free)}`);
  }
  if (!sameDev) {
    warns.push('跨卷：会先复制、逐个核对文件数和字节数，对上了再动原目录');
    warns.push('移动硬盘上的时间戳精度和本机不同，个别文件「最近更新」可能差几秒');
  }
  if (toIsDir && merge) warns.push('目标已存在：同名文件**不覆盖**，会跳过并单独列出来');

  return {
    from: a, to: b, merge,
    srcExists: srcOk, srcIsDir, toExists, toIsDir,
    files, bytes, sameDev, free, errors, warns,
    ok: !errors.length,
  };
}

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`;
  return `${(b / 1073741824).toFixed(1)} GB`;
}

/**
 * 搬一个（源/目标都不存在同名的情况下）。
 *
 * 同卷用 `rename` —— 瞬间完成，时间戳一个字节都不会变。
 * 跨卷只能真的复制：`preserveTimestamps` 是**必须**的，否则「最近更新」全变成今天，
 * 用户一打开日历会发现「今天改了两万个文件」，那才是真正的灾难。
 */
function moveOne(src, dst) {
  try {
    fs.renameSync(src, dst);
    return 'renamed';
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
  }
  const a = measure(src);
  fs.cpSync(src, dst, {
    recursive: true,
    preserveTimestamps: true,
    verbatimSymlinks: true,
    dereference: false,
    errorOnExist: false,
    force: true,
  });
  const b = measure(dst);
  if (a.files !== b.files || a.bytes !== b.bytes) {
    throw new Error(`复制对不上（原来 ${a.files} 个 / ${a.bytes} 字节，目标 ${b.files} 个 / ${b.bytes} 字节）。`
      + '原目录一个字节都没动；目标那边留了一份不完整的副本，确认后自己删掉再来一次。');
  }
  return 'copied';
}

/** 并进已有目录：同名目录往下合，同名文件跳过并记账 */
function mergeInto(src, dst, out) {
  if (!fs.existsSync(dst)) {
    moveOne(src, dst);
    return;
  }
  let s = null;
  let d = null;
  try { s = fs.lstatSync(src); d = fs.lstatSync(dst); } catch (_) { return; }
  if (s.isDirectory() && d.isDirectory()) {
    for (const name of fs.readdirSync(src)) mergeInto(path.join(src, name), path.join(dst, name), out);
    try { fs.rmdirSync(src); } catch (_) { /* 还有冲突留下的东西，那就留着 */ }
    return;
  }
  out.conflicts.push(src);
}

/** 移到废纸篓（跨卷 rename 会 EXDEV，这时回 ''，由调用方老实说「还在原地」） */
function trashPath(p) {
  const trash = path.join(os.homedir(), '.Trash');
  const base = path.basename(p);
  let dst = path.join(trash, base);
  for (let i = 2; fs.existsSync(dst) && i < 100; i++) dst = path.join(trash, `${base} ${i}`);
  try {
    fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(p, dst);
    return dst;
  } catch (_) {
    return '';
  }
}

/**
 * 真的搬。
 *
 * `deleteSource=false`（默认）时，跨卷复制成功后**原目录留在原地**：让用户自己看一眼
 * 目标那份对不对，再决定删。同卷是 rename，源目录自然就没了，不存在这个问题。
 */
function doMove(from, to, opts) {
  const o = opts || {};
  const p = plan(from, to, { merge: o.merge });
  if (!p.ok) {
    const e = new Error(p.errors[0]);
    e.code = 'TIDY_INVALID';
    e.plan = p;
    throw e;
  }
  const started = Date.now();
  const out = { conflicts: [], mode: '' };

  if (!p.toExists) {
    out.mode = moveOne(p.from, p.to);
  } else {
    out.mode = 'merged';
    for (const name of fs.readdirSync(p.from)) {
      mergeInto(path.join(p.from, name), path.join(p.to, name), out);
    }
    try { fs.rmdirSync(p.from); } catch (_) { /* 有冲突，源目录非空，留着 */ }
  }

  // 跨卷复制：源还在。要不要清掉由调用方明确说，绝不默认删。
  // 合并（`merged`）时源目录可能因为撞名还留着 —— 那种情况**绝不清**，
  // 里面剩的正是没搬走的那几个文件，清掉就是把它们删了。
  let trashed = '';
  if (out.mode === 'copied' && o.deleteSource && fs.existsSync(p.from)) {
    trashed = trashPath(p.from);
  }
  out.trashed = trashed;
  // sourceGone 是「原位置真的空了」，调用方据此决定要不要改历史：
  // 复制过去但把原目录留着，是两个完整副本，这时候把历史写过去就成了
  // 「同一批文件两边都算」，比历史少几天更难解释。
  out.sourceGone = !fs.existsSync(p.from);
  out.leftInPlace = !out.sourceGone;
  out.ms = Date.now() - started;
  out.plan = p;
  return out;
}

/**
 * 把历史改写到新路径：活动账本 / 文件轮次 / 项目导入 / 配置里的路径。
 *
 * 这是一个**独立动作**：用户可以只改历史（他在访达里已经搬完了，只是没告诉应用），
 * 也可以搬完顺手改（doMove 之后由 server 调它）。两件事分开，因为都可能单独出错。
 */
function remapAll(from, to, skip) {
  const a = path.resolve(String(from));
  const b = path.resolve(String(to));
  const skips = (Array.isArray(skip) ? skip : []).filter(Boolean);
  const activity = activityLib.remap(a, b, skips);
  const touches = touchesLib.remap(a, b, skips);
  const projects = store.remapProjects(a, b);

  // 配置里的路径（收件箱、导出目录、右栏选中的文件夹、隐藏项…）也一起改。
  // 只动「整值落在这棵子树里」的字符串，不做模糊匹配。
  let config = 0;
  try {
    const cur = store.readConfig();
    const patch = {};
    for (const [k, v] of Object.entries(cur)) {
      if (typeof v !== 'string') continue;
      if (v === a || v.startsWith(a + path.sep)) { patch[k] = b + v.slice(a.length); config += 1; }
    }
    if (config) store.writeConfig(patch);
  } catch (_) { /* 配置读不了不影响主流程 */ }

  return { activity, touches, projects, config };
}

// ------------------------------------------------------------------ 整理记录

const tidyFile = () => path.join(store.HOME, 'tidy.json');

/** 全部整理记录，新的在前 */
function list(limit) {
  let arr = [];
  try {
    const raw = JSON.parse(fs.readFileSync(tidyFile(), 'utf8'));
    if (Array.isArray(raw)) arr = raw;
    else if (raw && Array.isArray(raw.items)) arr = raw.items;
  } catch (_) { arr = []; }
  arr = arr.filter((x) => x && x.at && x.from && x.to).sort((x, y) => String(y.at).localeCompare(String(x.at)));
  return limit ? arr.slice(0, limit) : arr;
}

function add(entry) {
  const arr = list();
  const at = entry.at || new Date().toISOString();
  const rec = {
    id: String(Date.now()) + '-' + Math.random().toString(16).slice(2, 6),
    at,
    day: activityLib.dayKey(new Date(at)),
    kind: entry.kind === 'remap' ? 'remap' : 'move',
    from: entry.from,
    to: entry.to,
    files: Number(entry.files) || 0,
    bytes: Number(entry.bytes) || 0,
    sameDev: entry.sameDev !== false,
    mode: entry.mode || '',
    merge: !!entry.merge,
    conflicts: Number(entry.conflicts) || 0,
    leftInPlace: !!entry.leftInPlace,
    trashed: entry.trashed || '',
    remap: entry.remap || null,
    ms: Number(entry.ms) || 0,
    note: String(entry.note || ''),
  };
  arr.unshift(rec);
  // 上限 500 条：整理不是高频动作，一年几十次；留个上限防止手滑循环调用写爆盘。
  try {
    fs.mkdirSync(store.HOME, { recursive: true });
    fs.writeFileSync(tidyFile(), JSON.stringify(arr.slice(0, 500), null, 2));
  } catch (e) {
    console.error(`[demonotes] 整理记录写不进去：${e.message}`);
  }
  return rec;
}

/** 某一天的整理记录（中台「今日」要用） */
function onDay(day) {
  return list().filter((x) => x.day === day);
}

/**
 * 整理完之后，目标如果不在扫描根里，就把它记成「额外扫描位置」。
 *
 * 不加这一步，搬到移动硬盘那一刻，应用就再也看不见那片文件了 —— 界面不会报错，
 * 就是从此什么都不动，用户以为「软件坏了」。
 */
function ensureVisible(target, roots) {
  const t = path.resolve(String(target));
  if (!t) return null;
  const seen = (roots || []).some((r) => inside(t, r));
  if (seen) return null;
  try {
    const cur = store.readConfig();
    const extra = Array.isArray(cur.extraRoots) ? cur.extraRoots.slice() : [];
    if (extra.includes(t)) return null;
    extra.push(t);
    store.writeConfig({ extraRoots: extra });
    return extra;
  } catch (_) {
    return null;
  }
}

module.exports = {
  measure, plan, doMove, remapAll, list, add, onDay, ensureVisible,
  trashPath, fmtBytes, DAY_MS,
};
