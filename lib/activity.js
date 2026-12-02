/**
 * 每日活动账本：今天哪个目录动了、动了多少、动了几次。
 *
 * 为什么单独做一份，而不是写进项目的 daily.md：
 *   1. daily.md 是**给 AI 看的**（提示词 / 规划 / 流水），它属于「某个导入过的项目」。
 *      但真实情况是人在一堆没导入的目录里干活，那些目录没有 id，也就没有地方写。
 *   2. 用户要的字段很窄：项目、文件数、MB、时间、当天第几次。这东西是用来**看**的，
 *      不是给 agent 读的，塞进 markdown 反而两头不讨好。
 *   3. 账本要能回答「今天一共动了几次」，这是个**累计计数**，写成 markdown 行再解析回来
 *      很脆（用户手改一行就全乱了）。
 *
 * 存哪：DEMONOTES_HOME/activity.json，按天分桶。
 *
 * 保留策略：**永久保留，不按天数裁剪**（build 38 改的，原来只留 60 天）。
 * 理由：这是「我哪天干了活」的唯一记录，裁掉就真没了——版本快照能重建，
 * 文件改动历史不能。体积也算过：一天约 5~9KB（十几个目录），一年不到 3MB，
 * 十年也就几十 MB，不值得为它丢数据。
 *
 * 但**整份文件每次都要重写**，所以记账走 `recordMany()`：一轮扫描只落盘一次。
 * 一次扫描十几个目录、每个都 `read + 埋 + write` 的话，等到文件涨到几 MB，
 * 每半小时就要写几十 MB 的盘，纯属自找。
 *
 * 计数规则（这是整个模块唯一需要动脑的地方）：
 *   - 每次扫描算出 (文件数, 总字节) 作为指纹；
 *   - **指纹变了**才认为「又更新了一次」→ count++、lastAt 刷新；
 *   - 指纹没变就只更新扫描时间（scannedAt），**不动 lastAt**。
 *     否则每隔十分钟扫一次，界面上「最近更新」会永远显示「刚刚」，等于撒谎。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

let FILE = null;
let cache = null;

function setFile(f) {
  FILE = f;
  cache = null;
}

function file() {
  return FILE;
}

const pad = (n) => String(n).padStart(2, '0');

function dayKey(d) {
  const t = d instanceof Date ? d : new Date(d);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function read() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
  } catch (_) {
    cache = {};
  }
  if (typeof cache !== 'object' || Array.isArray(cache)) cache = {};
  return cache;
}

function write(data) {
  // **不按天数裁剪**（build 38）：账本是「我哪天干了活」的唯一记录，
  // 版本快照能重建，文件改动记录不能。
  // 只清掉不成日期的键（手改文件、早期格式留下的脏数据）和空桶——这些留着没意义，
  // 还会让 days() 输出一堆空对象。
  for (const k of Object.keys(data)) {
    if (!DAY_RE.test(k)) { delete data[k]; continue; }
    const bucket = data[k];
    if (!bucket || typeof bucket !== 'object' || !Object.keys(bucket).length) delete data[k];
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
  cache = data;
}

/**
 * 批量记账：一次 read、一次 write。
 *
 * 为什么要有这个：一轮扫描要记十几个目录，逐个调 `record()` 就是十几次
 * 「整份文件读进来 + 序列化写出去」。以前只留 60 天、文件 8KB，无所谓；
 * 现在永久保留，几年后文件到几 MB，每半小时几十次全量写盘就纯属自找。
 *
 * 每个 item：`{ path, name, files, bytes, level, parent }`。
 * 返回与输入同序的 `[{ path, entry, changed }]`。
 */
function recordMany(items, now) {
  const list = Array.isArray(items) ? items.filter((x) => x && x.path) : [];
  if (!list.length) return [];

  const when = now instanceof Date ? now : new Date();
  const data = read();
  const key = dayKey(when);
  const bucket = data[key] || (data[key] = {});
  const iso = when.toISOString();
  const out = [];

  for (const item of list) {
    const abs = path.resolve(item.path);
    const sig = `${item.files}:${item.bytes}`;
    const lvl = item.level === 2 ? 2 : 1;
    const par = item.parent ? path.resolve(item.parent) : '';
    const prev = bucket[abs];

    if (!prev) {
      bucket[abs] = {
        name: item.name || path.basename(abs),
        files: item.files, bytes: item.bytes, count: 1,
        firstAt: iso, lastAt: iso, scannedAt: iso, sig,
        level: lvl, parent: par,
      };
      out.push({ path: abs, entry: bucket[abs], changed: true });
      continue;
    }

    prev.name = item.name || prev.name;
    prev.scannedAt = iso;
    prev.level = lvl;
    prev.parent = par;
    const changed = prev.sig !== sig;
    if (changed) {
      prev.files = item.files;
      prev.bytes = item.bytes;
      prev.count = (prev.count || 0) + 1;
      prev.lastAt = iso;
      prev.sig = sig;
    }
    out.push({ path: abs, entry: prev, changed });
  }

  write(data);
  return out;
}

/**
 * 记一笔。返回 { entry, changed }。
 * changed=true 表示指纹变了、次数 +1（调用方可以据此决定要不要打扰用户）。
 *
 * 实现直接转给 `recordMany`，免得两处各写一遍「什么算变、count 怎么加」——
 * 这种规则复制两份，迟早会漏改一边。
 */
function record(dir, { name, files, bytes, level, parent }, now) {
  const r = recordMany([{ path: dir, name, files, bytes, level, parent }], now)[0];
  return r ? { entry: r.entry, changed: r.changed } : { entry: null, changed: false };
}

/** 某天（默认今天）的列表，按已更新字节数从大到小。 */
function list(day) {
  const key = day || dayKey(new Date());
  const bucket = read()[key] || {};
  return Object.entries(bucket)
    .map(([p, v]) => ({ path: p, ...v }))
    .sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || (b.files || 0) - (a.files || 0));
}

/** 某天某个目录的记录（没有就 null） */
function get(dir, day) {
  const key = day || dayKey(new Date());
  const bucket = read()[key] || {};
  return bucket[path.resolve(dir)] || null;
}

/**
 * 把某棵子树的历史记录**整段改写到新路径**（文件夹改名 / 归档 / 搬盘之后用）。
 *
 * 为什么必须有这个：账本的键是绝对路径。目录一搬，老路径永远不再出现，
 * 新路径从零开始 —— 界面上就是「这个项目的历史没了，又冒出一个新项目」。
 * 用户看到的是「工作日志丢了」，而文件一个都没少，只是账本不认识它了。
 *
 * 合并规则（同一个目录两处都有记录时，只会发生在「搬回来 / 分叉后又合并」）：
 *   - files / bytes 取 lastAt 更新的那份（同一批文件的快照，新的才是现状）
 *   - count 相加（这一天确实动了这么多次，不能只留一边）
 *   - firstAt 取最早、lastAt 取最晚（区间要包住两头）
 * 只做前缀替换，不做任何重新统计 —— 重新扫一遍树去「修正」历史，
 * 只会把当时记下的数字改小（文件后来又被改过），那是倒退不是修正。
 *
 * `skip` 是「没搬走的那些」（合并时撞名的文件）：它们还在老位置，
 * 历史跟着走就变成了撒谎。调用方把冲突路径传进来，这里原样留着。
 *
 * 返回被改写的条目数。
 */
function remap(from, to, skip) {
  const a = path.resolve(from);
  const b = path.resolve(to);
  if (!a || !b || a === b) return 0;
  const pre = a + path.sep;
  const skips = (Array.isArray(skip) ? skip : []).map((p) => path.resolve(String(p))).filter(Boolean);
  const isSkip = (k) => skips.some((s) => k === s || k.startsWith(s + path.sep));
  const data = read();
  let n = 0;
  for (const day of Object.keys(data)) {
    const bucket = data[day];
    if (!bucket || typeof bucket !== 'object') continue;
    const next = {};
    for (const k of Object.keys(bucket)) {
      const v = bucket[k];
      const hit = (k === a || k.startsWith(pre)) && !isSkip(k);
      const nk = hit ? b + k.slice(a.length) : k;
      if (hit) n += 1;
      if (v && typeof v === 'object' && v.parent && (v.parent === a || v.parent.startsWith(pre))) {
        v.parent = b + v.parent.slice(a.length);
      }
      const prev = next[nk];
      if (!prev) { next[nk] = v; continue; }
      const newer = String((v && v.lastAt) || '') >= String(prev.lastAt || '') ? v : prev;
      next[nk] = {
        // files/bytes/sig/name/scannedAt 全用新的那份（同一批文件的现状）
        ...newer,
        count: (prev.count || 0) + ((v && v.count) || 0),
        firstAt: [prev.firstAt, v && v.firstAt].filter(Boolean).sort()[0] || newer.firstAt,
        lastAt: [prev.lastAt, v && v.lastAt].filter(Boolean).sort().slice(-1)[0] || newer.lastAt,
      };
    }
    data[day] = next;
  }
  if (n) write(data);
  return n;
}

/**
 * 账本里出现过的所有目录路径（最新的在前）。
 *
 * 唯一用途：主日志（journal）被清掉时，拿这份清单当「上哪儿去找项目里那份副本」的
 * 候选。为什么比 projects.json 靠谱：项目被移出之后就不在索引里了，而账本不删条 ——
 * 恰恰是那些已经不在索引里的目录，最需要被捞回来。
 */
function allPaths(limit) {
  const data = read();
  const seen = new Map();
  for (const day of Object.keys(data)) {
    if (!DAY_RE.test(day)) continue;
    const bucket = data[day] || {};
    for (const [p, v] of Object.entries(bucket)) {
      const at = String((v && v.lastAt) || '');
      const prev = seen.get(p);
      if (!prev || String(prev) < at) seen.set(p, at);
    }
  }
  const out = [...seen.entries()]
    .sort((a, b) => String(b[1]).localeCompare(String(a[1])))
    .map(([p]) => p);
  const n = Number(limit);
  return n > 0 ? out.slice(0, n) : out;
}

/**
 * 逐日概要，给热力图用：`{ 'YYYY-MM-DD': { dirs, files, bytes } }`。
 *
 * **只数最外层的目录**：里面的层级是外层的明细，一起加会把总量算成两倍。
 * 这个口径必须和 `/api/activity` 表头那个「共 X GB」完全一致，否则同一天的数字
 * 在两处对不上，用户会以为算错了——他没法知道哪一处才是对的。
 *
 * 判「外层」不看 `level` 字段：那是记录时写进去的，老账本（按导入项目的 group
 * 一个子树一个子树扫的那个版本）压根没有 parent，全是 1，同一棵子树会被算成好几笔。
 * 实测 10-23 这天能报成 41845 个文件，真实是 20932。按路径包含关系判才靠得住。
 *
 * 为什么要这个函数：热力图原来只认「收了几版」，一天没点收版就是空白格。
 * 可人明明改了一整天文件。把账本按天一摊，空白格就能显示成「有改动、没收版」。
 */
function days() {
  const data = read();
  const out = {};
  const sep = path.sep;
  for (const day of Object.keys(data)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const bucket = data[day] || {};
    const paths = Object.keys(bucket);
    let dirs = 0;
    let files = 0;
    let bytes = 0;
    for (const p of paths) {
      if (paths.some((o) => o !== p && p.startsWith(o + sep))) continue;   // 里面那层，跳过
      const v = bucket[p];
      if (!v) continue;
      dirs += 1;
      files += v.files || 0;
      bytes += v.bytes || 0;
    }
    if (dirs) out[day] = { dirs, files, bytes };
  }
  return out;
}

/** 测试用：把内存缓存丢掉，强制从磁盘重读 */
function reload() {
  cache = null;
  return read();
}

module.exports = { setFile, file, dayKey, record, recordMany, list, get, days, remap, reload, allPaths };
