/**
 * 文件级「改过几次」的账。用来回答一个问题：**这个项目是不是在来回改**。
 *
 * 为什么单开一份，不在 activity.json 里凑：
 *   activity.json 是按「目录 × 天」聚合的，一个文件被改了三遍还是五遍，聚合之后
 *   只剩一个「目录里的文件数」，来回改这件事被平均掉了。要看清「改得勤」还是
 *   「改得多」，必须落到文件粒度。
 *
 * 存哪：DEMONOTES_HOME/touches.json —— `{ "<文件绝对路径>": [轮次, mtimeMs, 大小] }`
 *   轮次 = 我们**看见它变了**的次数。同一轮扫描里同一个文件只算一次，
 *   所以「轮次 > 1」就是「这文件真的被改回去又改过来了」。
 *
 * 两个刻意的取舍：
 *   1. **只留最近 21 天动过的文件**。更早的条目对「现在这个项目是不是在反复捣鼓」
 *      没有解释力，留着只会让文件越滚越大（几万个文件 × 每个几百字节）。
 *   2. **轮次只增不减**。文件改完又改回原样，mtime 会刷新、大小可能正好相等——
 *      靠「指纹没变就不算」会把这个来回吞掉。这里只看 `mtime` 有没有动过：
 *      改回去也是一次改。
 *
 * 这份账**不参与任何统计口径**（热力图、日历、合计都还是 activity.json 说了算），
 * 它只在「文件夹视图」里给每个项目补一句「其中 N 个文件被反复改过」。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const KEEP_DAYS = 21;
// 条目上限。一次 `backfillRecent(7)` 会把整棵树里最近七天的文件都记一遍，
// 碰上「下载了一万九千个文件」那种目录，条目数直接上万（实测 21k 条 ≈ 4MB）。
// 这个数本身还能接受，但它没有上界——用户再来两次批量下载就是几十 MB。
// 超了就按 mtime 砍掉最老的那批：它们对「现在是不是在反复捣鼓」没有解释力。
const MAX_ENTRIES = 40000;
const DAY_MS = 86400000;

let FILE = null;
let cache = null;
let dirty = false;

function setFile(f) {
  FILE = f;
  cache = null;
  dirty = false;
}

/** `{ absPath: [rounds, mtimeMs, size] }` —— 用数组而不是对象，省一半体积 */
function read() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (_) {
    cache = {};
  }
  return cache;
}

function write(nowMs) {
  if (!dirty) return 0;
  const data = read();
  const floor = (nowMs || Date.now()) - KEEP_DAYS * DAY_MS;
  let n = 0;
  for (const k of Object.keys(data)) {
    const v = data[k];
    // 结构不对（手改过 / 早期格式）或者太老，一律丢掉
    if (!Array.isArray(v) || v.length < 3 || !(v[1] >= floor)) { delete data[k]; continue; }
    n += 1;
  }
  if (n > MAX_ENTRIES) {
    const keep = Object.keys(data)
      .sort((a, b) => (data[b][1] || 0) - (data[a][1] || 0))
      .slice(0, MAX_ENTRIES);
    const kept = new Set(keep);
    for (const k of Object.keys(data)) if (!kept.has(k)) delete data[k];
    n = MAX_ENTRIES;
  }
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(data));
    dirty = false;
  } catch (_) { /* 写不进去不影响主流程，下一轮再试 */ }
  return n;
}

/**
 * 批量观察一轮扫描看到的文件。**一轮只调一次**，和 `recordMany` 一个道理：
 * 每半小时一次巡检，逐条落盘的话就是几千次全量写。
 *
 * `list` 的每一项：`{ path, size, mtimeMs }`。
 * 返回 `{ seen, bumped }`：bumped 是这一轮里「确认又改了一次」的文件数。
 */
function observeMany(list, nowMs) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return { seen: 0, bumped: 0 };
  const data = read();
  let seen = 0;
  let bumped = 0;
  for (const it of arr) {
    if (!it || !it.path) continue;
    const abs = path.resolve(it.path);
    const m = Number(it.mtimeMs) || 0;
    const s = Number(it.size) || 0;
    const prev = data[abs];
    seen += 1;
    if (!Array.isArray(prev) || prev.length < 3) {
      data[abs] = [1, m, s];
      dirty = true;
      continue;
    }
    // mtime 变了就是又写了一版。大小相同不影响判断：改写同样长度也是改。
    // 用 `!==` 而不是 `>`：从备份里恢复会让 mtime 往回走，那也是「动过」。
    if (prev[1] !== m) {
      prev[0] = (prev[0] || 0) + 1;
      prev[1] = m;
      prev[2] = s;
      bumped += 1;
      dirty = true;
      continue;
    }
    // mtime 没动但大小变了（少见：同一秒内写完，或者文件系统只更新了 size）
    if (prev[2] !== s) {
      prev[0] = (prev[0] || 0) + 1;
      prev[2] = s;
      bumped += 1;
      dirty = true;
    }
  }
  write(nowMs);
  return { seen, bumped };
}

/** 单个文件的轮次（没记录就是 0） */
function rounds(absPath) {
  const v = read()[path.resolve(absPath)];
  return Array.isArray(v) && v.length >= 3 ? (v[0] || 0) : 0;
}

/**
 * 某个目录子树下的来回改汇总：`{ files, rounds, churned, maxRounds }`
 *   files    有记录的文件数
 *   rounds   轮次总和（平均每个文件改了几次 = rounds / files）
 *   churned  轮次 > 1 的文件数，即「反复改过」的那些
 */
function summary(dirAbs) {
  const data = read();
  const base = path.resolve(dirAbs);
  const pre = base + path.sep;
  let files = 0, roundsSum = 0, churned = 0, maxRounds = 0;
  for (const k of Object.keys(data)) {
    if (k !== base && !k.startsWith(pre)) continue;
    const v = data[k];
    if (!Array.isArray(v) || v.length < 3) continue;
    const r = v[0] || 0;
    files += 1;
    roundsSum += r;
    if (r > 1) churned += 1;
    if (r > maxRounds) maxRounds = r;
  }
  return { files, rounds: roundsSum, churned, maxRounds };
}

/**
 * 路径整段改写（文件夹改名 / 归档 / 搬盘之后）。
 *
 * 和 `activity.remap` 一个道理：键是绝对路径，一搬就全不认识。不重写的话，
 * 那个项目「有几个文件被反复改过」第二天全部归零 —— 数字没报错，只是全变成 0，
 * 比报错更难发现。
 *
 * 两边都有记录时留轮次多的那份：轮次是「来回改」的证据，取小等于把它抹掉。
 */
function remap(from, to, skip) {
  const a = path.resolve(from);
  const b = path.resolve(to);
  if (!a || !b || a === b) return 0;
  const pre = a + path.sep;
  // 「没搬走的那几个文件」还躺在老位置，历史跟着走就是撒谎
  const skips = (Array.isArray(skip) ? skip : []).map((p) => path.resolve(String(p))).filter(Boolean);
  const isSkip = (k) => skips.some((s) => k === s || k.startsWith(s + path.sep));
  const data = read();
  const next = {};
  let n = 0;
  for (const k of Object.keys(data)) {
    const v = data[k];
    const hit = (k === a || k.startsWith(pre)) && !isSkip(k);
    const nk = hit ? b + k.slice(a.length) : k;
    if (hit) n += 1;
    const prev = next[nk];
    const rv = Array.isArray(v) ? (v[0] || 0) : -1;
    const rp = Array.isArray(prev) ? (prev[0] || 0) : -1;
    if (!prev || rv > rp) next[nk] = v;
  }
  if (!n) return 0;
  for (const k of Object.keys(data)) delete data[k];
  Object.assign(data, next);
  dirty = true;
  write(Date.now());
  return n;
}

/** 测试用：丢缓存强制重读 */
function reload() {
  cache = null;
  dirty = false;
  return read();
}

module.exports = { setFile, file: () => FILE, observeMany, rounds, summary, read, remap, reload };
