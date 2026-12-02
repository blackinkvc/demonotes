/**
 * 「这个项目每天干了些啥」—— 工作进程时间线。
 *
 * lib/sessions.js 回答的是「总的来说谁用什么模型做的」，一个项目一个结论。
 * 但一个真实项目往往是：今天用 glm 改代码、明天用 deepseek 查资料，
 * 后天又换 claude 来重构，甚至同一天里来回切好几个模型。
 * 这个模块回答的就是这种**按天、按模型摊开**的账。
 *
 * 判定两条线（沿用了 sessions.js 的口径，轻重分开）：
 *   cwd   —— 这条消息的 cwd 就在项目目录里 = 站着干的活，算工作量；
 *   提及  —— 正文里提到过这个项目的路径 = 经手，只记提及次数，不算工作量。
 *
 * 每行日志都有 cwd / name / timestamp，所以三种东西都拿得到：
 *   模型 —— providerData.model；
 *   动作 —— type=function_call 的 name（Bash / Read / Edit / Write …）；
 *   工作量 —— 文本长度换算的估算 token + 回合数 + 工具调用数。
 *
 * 三条规矩跟 sessions.js 一样：只读日志、不碰外置盘（纯字符串比对）、能缓存。
 * 结果按项目存一份 json，索引没重建就直接用旧的 —— 免得每点一次都重扫上百 MB。
 */

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const sessionsLib = require('./sessions');

const HOME = os.homedir();
const CHUNK = 1 << 20;
const MSG_TEXT_CAP = 8000;      // 单条文本最多算这么多字符，免得一条巨型工具输出把整天吞掉
const FILES_PER_DAY = 8;        // 每天最多记几个涉及的文件
const DAYS_DEFAULT = 14;

function dataDir() {
  return process.env.DEMONOTES_HOME || path.join(HOME, '.demonotes');
}

function cacheDir() {
  return path.join(dataDir(), 'timeline');
}

function cachePath(pid) {
  return path.join(cacheDir(), `${String(pid).replace(/[^\w.-]+/g, '_')}.json`);
}

/** 工具名 → 一句人话。认不出来的就原样显示 */
const TOOL_LABEL = {
  Bash: '跑命令',
  Read: '读文件',
  Edit: '改文件',
  Write: '写文件',
  Grep: '搜索',
  Glob: '列文件',
  Task: '派子任务',
  Agent: '派子任务',
  WebFetch: '抓网页',
  WebSearch: '联网查',
  TodoWrite: '记待办',
  Skill: '调技能',
  present_files: '交付文件',
  show_widget: '画图表',
  ImageGen: '生成图',
  VideoGen: '生成视频',
  view_image: '看图',
  view_screenshot: '看截图',
  update_memory: '写记忆',
  list_dir: '列目录',
  file_search: '找文件',
  code_search: '搜代码',
  replace_in_file: '改文件',
  write_to_file: '写文件',
  read_file: '读文件',
  delete_file: '删文件',
  run_terminal_cmd: '跑命令',
  ConversationSearch: '翻旧对话',
  BrowserUse: '操作浏览器',
  SendMessage: '协作',
};

const PATH_RE = /[\w.()（）一-龥&+%'~[\]-]+(?:\/[\w.()（）一-龥&+%'~[\]-]+)+/g;

/**
 * 文本长度换算成「大约多少 token」。
 * 中文一字接近一个 token，英文四五个字符才一个 —— 粗略按这个比例估，
 * 不追求精确（日志里也没记真实用量），只为了能在界面上比出「今天干得多不多」。
 */
function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  let ascii = 0;
  for (const ch of text) {
    if (ch.codePointAt(0) > 0x2000) cjk++;
    else ascii++;
  }
  return Math.round(cjk * 0.65 + ascii * 0.26) + 1;
}

function dayKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 把一行里的文本内容取出来（长短两种都算，够用即可） */
function pickText(o) {
  let text = '';
  const c = o.content;
  if (Array.isArray(c)) {
    for (const b of c) {
      if (!b) continue;
      if (typeof b.text === 'string') text += b.text;
      else if (typeof b.content === 'string') text += b.content;
    }
  } else if (typeof c === 'string') {
    text = c;
  }
  if (o.rawContent && Array.isArray(o.rawContent) && !text) {
    for (const b of o.rawContent) {
      if (b && typeof b.text === 'string') text += b.text;
    }
  }
  if (typeof o.arguments === 'string') text += o.arguments;
  return text.length > MSG_TEXT_CAP ? text.slice(0, MSG_TEXT_CAP) : text;
}

/** 从一段文本里摘出属于该项目的相对路径（看起来像文件的那种） */
function pickFiles(text, root) {
  const out = new Set();
  if (!text) return out;
  PATH_RE.lastIndex = 0;
  let m;
  let guard = 0;
  while ((m = PATH_RE.exec(text)) !== null && guard++ < 400) {
    const abs = '/' + String(m[0]).replace(/^\/+/, '');
    const rel = relPath(abs, root);
    if (!rel) continue;
    if (rel.indexOf('/') < 0 && rel.indexOf('.') < 0) continue;  // 光秃秃一个目录名就别记了
    out.add(rel);
    if (out.size >= FILES_PER_DAY * 3) break;
  }
  return out;
}

function relPath(abs, root) {
  if (abs === root) return null;
  if (abs.indexOf(root + '/') !== 0) return null;
  const rel = abs.slice(root.length + 1);
  if (!rel) return null;
  // 太深的路径截成「…/最后两级」，界面上放得下
  const parts = rel.split('/');
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : rel;
}

/**
 * 扫一个会话文件，往按天的桶里累加。
 * whole=true 说明这个会话的 cwd 就在项目里 —— 那就不看正文提没提，整份都算。
 */
function scanFileDays(abs, root, days, agentName, cwdWhole) {
  let fd;
  try { fd = fs.openSync(abs, 'r'); } catch (_) { return; }
  const rootSlash = root + '/';
  try {
    const buf = Buffer.alloc(CHUNK);
    let rest = '';
    let n;
    const handle = (line) => {
      if (!line || line.length < 20) return;
      // 粗筛：整份都算的会话可以省掉 mentions 判断，但 cwd 判断还得靠 parse
      if (!cwdWhole && line.indexOf(root) < 0) return;
      let o;
      try { o = JSON.parse(line); } catch (_) { return; }
      const t = o.type || '';
      if (t !== 'message' && t !== 'function_call' && t !== 'function_call_result' && t !== 'reasoning') return;

      const cwd = typeof o.cwd === 'string' ? o.cwd.replace(/\/+$/, '') : '';
      const matchCwd = cwd && (cwd === root || cwd.indexOf(rootSlash) === 0);
      const text = pickText(o);
      const mentioned = cwdWhole || matchCwd || line.indexOf(root) >= 0;
      if (!mentioned) return;

      const ts = o.timestamp || 0;
      if (!ts) return;
      const d = bucket(days, dayKey(ts));
      const model = modelOf(o);
      const tokens = estimateTokens(text);

      // 站着干的活和「提了一嘴」分开记：前者是实打实的产出，后者大多是把它当素材处理
      if (cwdWhole || matchCwd) d.work++;
      else d.mentions++;
      d.tokens += tokens;
      if (t === 'function_call') d.calls++;
      if (t === 'message' && o.role === 'assistant') d.turns++;
      if (t === 'message' && o.role === 'user') d.prompts++;
      if (t === 'reasoning') d.turns++;
      if (agentName) d.agents.add(agentName);
      if (model) {
        const prev = d.models.get(model) || { count: 0, tokens: 0 };
        prev.count++;
        prev.tokens += tokens;
        d.models.set(model, prev);
      }
      if (t === 'function_call' && typeof o.name === 'string' && o.name) {
        d.tools.set(o.name, (d.tools.get(o.name) || 0) + 1);
      }
      if (d.files.size < FILES_PER_DAY * 3) {
        for (const rel of pickFiles(text, root)) d.files.add(rel);
      }
      if (ts > d.lastAt) d.lastAt = ts;
      if (ts < d.firstAt || !d.firstAt) d.firstAt = ts;
    };
    while ((n = fs.readSync(fd, buf, 0, CHUNK, null)) > 0) {
      const s = rest + buf.toString('utf8', 0, n);
      rest = '';
      let i, from = 0;
      while ((i = s.indexOf('\n', from)) >= 0) { handle(s.slice(from, i)); from = i + 1; }
      rest = s.slice(from);
    }
    handle(rest);
  } catch (_) { /* 读到一半坏了用已经读到的部分 */ } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
}

function modelOf(o) {
  const m = (o.providerData && o.providerData.model) || o.model || '';
  return typeof m === 'string' ? m : '';
}

function bucket(days, key) {
  let d = days.get(key);
  if (!d) {
    d = {
      day: key,
      models: new Map(),
      mentionModels: new Map(),
      tools: new Map(),
      files: new Set(),
      agents: new Set(),
      tokens: 0,
      work: 0,
      calls: 0,
      turns: 0,
      prompts: 0,
      mentions: 0,
      firstAt: 0,
      lastAt: 0,
    };
    days.set(key, d);
  }
  return d;
}

function topN(map, n) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

function topModels(map, n) {
  return [...map.entries()]
    .map(([model, v]) => ({ model, count: v.count, tokens: v.tokens }))
    .sort((a, b) => b.tokens - a.tokens || b.count - a.count)
    .slice(0, n);
}

/**
 * 组装一个项目的时间线。
 * pid/path 二选一都行；cached=true 时先看有没有缓存。
 */
function buildTimeline(p, opts = {}) {
  const t0 = Date.now();
  const root = String(p.path || '').replace(/\/+$/, '');
  if (!root) return { days: [], sessions: 0, ms: 0, fromCache: false };

  const idx = sessionsLib.readIndex();
  const entries = (idx.hits[root] || []).filter((e) => idx.files[e.file]);
  const sessions = entries.map((e) => ({ file: e.file, cwdWhole: e.via === 'cwd', agent: idx.files[e.file].agent }));

  const days = new Map();
  let scanned = 0;
  for (const s of sessions) {
    scanFileDays(s.file, root, days, s.agent, s.cwdWhole);
    scanned++;
  }

  const list = [...days.values()].map((d) => ({
    day: d.day,
    models: topModels(d.models, 8),
    tools: topN(d.tools, 6).map(([name, count]) => ({ name, label: TOOL_LABEL[name] || name, count })),
    files: [...d.files].slice(0, FILES_PER_DAY),
    fileCount: d.files.size,
    agents: [...d.agents],
    tokens: d.tokens,
    work: d.work,
    calls: d.calls,
    turns: d.turns,
    prompts: d.prompts,
    mentions: d.mentions,
    firstAt: d.firstAt,
    lastAt: d.lastAt,
  })).sort((a, b) => (a.day < b.day ? 1 : -1));

  const out = {
    days: list,
    sessions: scanned,
    fromCache: false,
    ms: Date.now() - t0,
    indexBuiltAt: idx.builtAt || '',
  };
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.writeFileSync(cachePath(opts.pid || p.id), JSON.stringify(out));
  } catch (_) { /* 缓存写不进去就算了，下次重算 */ }
  return out;
}

function readCache(pid) {
  try {
    const j = JSON.parse(fs.readFileSync(cachePath(pid), 'utf8'));
    if (j && Array.isArray(j.days)) return j;
  } catch (_) { return null; }
  return null;
}

/**
 * 对外主入口。
 * 会话索引没变就用缓存（毫秒级），变了才重扫。force=true 强制重扫。
 */
function timeline(p, opts = {}) {
  const pid = opts.pid || p.id;
  const cached = readCache(pid);
  const idx = sessionsLib.readIndex();
  if (cached && !opts.force && cached.indexBuiltAt && cached.indexBuiltAt === (idx.builtAt || '')) {
    return { ...cached, fromCache: true, ms: 0 };
  }
  return buildTimeline(p, { pid });
}

module.exports = {
  timeline,
  buildTimeline,
  estimateTokens,
  TOOL_LABEL,
};
