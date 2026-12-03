/**
 * 两份「给 AI 看的文件」：长期记忆 / 工作日志。
 *
 * 放在哪：**数据目录，不是项目里**（`DEMONOTES_HOME/docs/<项目 id>/`）。
 *
 *   早期是直接躺在项目根目录的（`_demonotes_memory.md`），理由是「agent 只看得见
 *   工作目录」。但代价很实在：每个项目的主文件夹里都多两个文件，访达里一排项目
 *   下面各挂两份档案，看着像被污染了。用户明确要求「主文件夹不要乱」。
 *
 *   改成集中存放后，「AI 能看见」这一头改用**明说**来保障——交给 AI 的那段说明
 *   （promptFor）和每一轮的反馈交接单里都写**绝对路径**，它照着路径去读就行，
 *   不需要文件躺在工作目录里。想找也能找：设置页和「项目档案」面板都显示真实路径。
 *
 * 目录名用项目 id（12 位十六进制），不用项目名 —— projects.json 里真的有两个都叫
 * fictech-archive 的项目，用名字会撞在一起。
 *
 * 旧文件名的常量保留着，只为了干两件事：迁移老文件、继续把它们挡在版本快照之外。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// 旧位置（项目根目录）的文件名。只用于迁移 + 挡在版本快照之外，别再拿来写文件。
const MEMORY_FILE = '_demonotes_memory.md';
const DAILY_FILE = '_demonotes_daily.md';

// 新位置（DOCS_ROOT/<项目 id>/）里的文件名。两个文件同一目录，所以
// 模板里互相指路用「同目录的 daily.md」就够了，不用写长长的绝对路径。
const MEMORY_BASENAME = 'memory.md';
const DAILY_BASENAME = 'daily.md';

const AUTO_START = '<!-- demonotes:auto:start -->';
const AUTO_END = '<!-- demonotes:auto:end -->';

// ---------------------------------------------------------------- 小工具

const pad = (n) => String(n).padStart(2, '0');

/** 本地时间的 YYYY-MM-DD。**不能用 toISOString().slice(0,10)**：
 *  那是 UTC，东八区凌晨 0-8 点会算成前一天（日历那边已经踩过一次）。 */
function localDay(d) {
  const t = d instanceof Date ? d : new Date(d);
  if (isNaN(t.getTime())) return '';
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function localStamp(d) {
  const t = d instanceof Date ? d : new Date(d);
  if (isNaN(t.getTime())) return '';
  return `${localDay(t)} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
}

/** 直接写，不做「临时文件 + rename」——那个套路会在目录里留下中间文件，
 *  工作目录正被监听，多一个临时文件就多一次收版。 */
function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// ---------------------------------------------------------------- 存放位置

// store 初始化时会用真实的数据目录覆盖它（DEMONOTES_HOME 可以是别的路径）。
let DOCS_ROOT = path.join(os.homedir(), '.demonotes', 'docs');

function setDocsRoot(dir) {
  if (dir) DOCS_ROOT = dir;
}

function docsRoot() {
  return DOCS_ROOT;
}

/** 一个项目的档案目录名：`<项目名>-<id 前 6 位>`。
 *
 *  为什么不再是纯 id：档案已经搬到**工作根目录**下的「记录」里，用户要在访达里
 *  一眼看出哪个文件夹是谁的；纯十六进制等于让人猜。又必须带一段 id——
 *  projects.json 里真的有两个都叫 fictech-archive 的项目，只留名字会撞在一起。
 *  名字里的 / 和 : 之类在文件系统上是非法字符，一律换成下划线。 */
function docKey(p) {
  const id = String((p && p.id) || '');
  const raw = String((p && p.name) || '');
  const safe = raw.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().slice(0, 60);
  const tail = id.slice(0, 6);
  if (safe && tail) return `${safe}-${tail}`;
  if (safe) return safe;
  return id || path.basename(String((p && p.path) || 'unknown'));
}

/** 一个项目的档案目录。 */
function docDir(p) {
  return path.join(DOCS_ROOT, docKey(p));
}

const memoryPath = (p) => path.join(docDir(p), MEMORY_BASENAME);
const dailyPath = (p) => path.join(docDir(p), DAILY_BASENAME);

/**
 * 把项目根目录里的老文件搬到新位置（幂等，随时可调）。
 *
 * 三条规矩：
 *   1. 新位置已经有文件就**不动老的**——宁可留一个待清理的旧文件，也不能覆盖
 *      AI 已经写进新文件里的内容；
 *   2. 先 rename（同一卷上原子、瞬间），跨卷失败才退化成 copy + 删；
 *   3. 整个函数吞异常：搬不动不能挡着读写，大不了继续用旧的读不到（会显示成空模板）。
 */
function migrateLegacy(p) {
  if (!p || !p.path) return [];
  const moved = [];
  const pairs = [[MEMORY_FILE, memoryPath(p)], [DAILY_FILE, dailyPath(p)]];
  for (const [legacyName, target] of pairs) {
    const old = path.join(p.path, legacyName);
    if (!fs.existsSync(old)) continue;
    if (fs.existsSync(target)) continue;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.renameSync(old, target);
      } catch (_) {
        fs.copyFileSync(old, target);
        fs.unlinkSync(old);
      }
      moved.push({ from: old, to: target });
    } catch (_) { /* 搬不动就算了 */ }
  }
  return moved;
}

// ---------------------------------------------------------------- 记忆文件

function memoryTemplate(name) {
  return `# 项目记忆 · ${name}

> 这份文件是给 AI 读的，也由 AI 来写。
> 只写「下次接手还会用到」的信息：这个项目是什么、有哪些约定、踩过什么坑、已经定了什么方案。
> **别写过程流水**（今天改了哪个类），那些去同目录的 \`${DAILY_BASENAME}\` 里看。
> 文件末尾的自动区由 Demonotes 维护，会自动更新；自动区以外的内容不会被覆盖。

## 这是什么

（一句话说清这个项目是干什么的，给谁用）

## 约定与坑

（技术栈、目录约定、不能动的地方、必须保持一致的写法）

## 已定的方案

（做过的关键决定和理由，免得下一个人推翻重来）

## 下一步

（还没做完的、想改的）

${AUTO_START}
${AUTO_END}
`;
}

/** 记忆文件在不在？顺手把自动区上次记录的版本读出来。 */
function readMemory(p) {
  migrateLegacy(p);
  const f = memoryPath(p);
  const text = readText(f);
  return { exists: text !== null, path: f, file: MEMORY_BASENAME, text: text || '' };
}

/** 只在文件不存在时创建。**绝不覆盖**——那里面是 AI 一轮轮攒下来的东西。 */
function ensureMemory(p) {
  migrateLegacy(p);
  const f = memoryPath(p);
  if (fs.existsSync(f)) return { created: false, path: f, file: MEMORY_BASENAME };
  writeText(f, memoryTemplate(p.name || path.basename(p.path)));
  return { created: true, path: f, file: MEMORY_BASENAME };
}

function writeMemory(p, text) {
  migrateLegacy(p);
  writeText(memoryPath(p), String(text == null ? '' : text));
  return { path: memoryPath(p), file: MEMORY_BASENAME };
}

/** 把自动区里那一行换成最新的。没有自动区就补一个（只在末尾追加，不动用户正文）。 */
function touchMemoryAuto(p, line) {
  migrateLegacy(p);
  const f = memoryPath(p);
  const text = readText(f);
  if (text === null) return null;                    // 没开这个文件就别替用户造
  const block = `${AUTO_START}\n${line}\n${AUTO_END}`;
  let next;
  if (text.includes(AUTO_START) && text.includes(AUTO_END)) {
    // 只保留最近 5 条，免得自动区长成第二条流水账
    const inner = text.slice(text.indexOf(AUTO_START) + AUTO_START.length, text.indexOf(AUTO_END));
    const old = inner.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('- '));
    const keep = old.concat(['- ' + line]).slice(-5);
    next = text.slice(0, text.indexOf(AUTO_START)) + AUTO_START + '\n' + keep.join('\n') + '\n' + AUTO_END
      + text.slice(text.indexOf(AUTO_END) + AUTO_END.length);
  } else {
    next = text.replace(/\s*$/, '\n\n') + block + '\n';
  }
  writeText(f, next);
  return { path: f, file: MEMORY_BASENAME };
}

// ---------------------------------------------------------------- 工作日志

function dailyTemplate(name) {
  return `# 工作日志 · ${name}

> 上面是「提示词」和「规划」，下面是「流水」。
> **提示词**是你（或人）这轮要 AI 做的事，一条一个方框；AI 做完把 \`[ ]\` 改成 \`[x]\`。
> **已经勾掉的不要删**——效果不好时还要翻回去重发。
> 规划由你或 AI 改（\`- [ ]\` / \`- [x]\`）；流水由 Demonotes 每次收版自动追加一行，也可以自己补。
> 中台看板的「今日进度」读的就是这份文件。

## 规划

- [ ] 第一件事
- [ ] 第二件事

## 提示词

## 日志
`;
}

/** 「提示词」段的解析。格式和规划同源（checkbox），但每条前面带时间戳，
 *  这样界面能回答「这条是什么时候提的、之后有没有新版本」。 */
const PROMPT_LINE = /^\s*[-*]\s*\[( |x|X)\]\s*(?:(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*[·:]?\s*)?(.*)$/;

/**
 * 读一个段落的正文。返回 { head, body, start, end }，start/end 是段在全文里的位置。
 * 段首那行 `## xxx` 也算在段里，方便整段替换。
 */
function sectionOf(text, name) {
  const re = new RegExp('^##\\s+' + name + '\\s*$', 'm');
  const m = re.exec(text);
  if (!m) return null;
  const start = m.index;
  const after = text.slice(start + 1);
  const nextRe = /^##\s+/m;
  const nm = nextRe.exec(after);
  const end = nm ? start + 1 + nm.index : text.length;
  const nl = text.indexOf('\n', start);
  const body = text.slice(nl < 0 ? text.length : nl + 1, end);
  return { start, end, body };
}

function readDaily(p) {
  migrateLegacy(p);
  const f = dailyPath(p);
  const text = readText(f);
  if (text === null) return { exists: false, path: f, file: DAILY_BASENAME, plan: [], log: [], prompts: [] };

  // 按二级标题切段。只认「规划」「提示词」「日志」三个段名，其它段落原样忽略。
  const parts = String(text).split(/^##\s+/m);
  let plan = [];
  let log = [];
  let prompts = [];
  for (const seg of parts) {
    const nl = seg.indexOf('\n');
    const head = (nl < 0 ? seg : seg.slice(0, nl)).trim();
    const body = nl < 0 ? '' : seg.slice(nl + 1);
    if (/^规划/.test(head)) {
      plan = body.split('\n')
        .map((l) => l.match(/^\s*[-*]\s*\[( |x|X)\]\s*(.+?)\s*$/))
        .filter(Boolean)
        .map((m) => ({ done: m[1].toLowerCase() === 'x', text: m[2] }));
    } else if (/^日志/.test(head)) {
      log = body.split('\n')
        .map((l) => l.match(/^\s*[-*]\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*[·:]?\s*(.*)$/))
        .filter(Boolean)
        .map((m) => ({ day: m[1], time: m[2] || '', text: m[3] || '' }));
    } else if (/^提示词/.test(head)) {
      prompts = body.split('\n')
        .map((l) => l.match(PROMPT_LINE))
        .filter(Boolean)
        .map((m) => ({
          done: m[1].toLowerCase() === 'x',
          day: m[2] || '',
          time: m[3] || '',
          stamp: m[2] ? `${m[2]} ${m[3]}` : '',
          text: (m[4] || '').trim(),
        }))
        .filter((x) => x.text);
    }
  }
  return { exists: true, path: f, file: DAILY_BASENAME, plan, log, prompts, text };
}

function ensureDaily(p) {
  migrateLegacy(p);
  const f = dailyPath(p);
  if (fs.existsSync(f)) return { created: false, path: f, file: DAILY_BASENAME };
  writeText(f, dailyTemplate(p.name || path.basename(p.path)));
  return { created: true, path: f, file: DAILY_BASENAME };
}

/** 往「日志」段末尾追加一行。段落不存在就补在文件末尾。 */
function appendDaily(p, line, when) {
  migrateLegacy(p);
  const f = dailyPath(p);
  let text = readText(f);
  if (text === null) {
    text = dailyTemplate(p.name || path.basename(p.path));
    writeText(f, text);
  }
  const stamp = localStamp(when || new Date());
  const entry = `- ${stamp} · ${String(line).replace(/\s+/g, ' ').trim()}`;

  const idx = text.search(/^##\s+日志/m);
  if (idx < 0) {
    text = text.replace(/\s*$/, '\n\n## 日志\n\n') + entry + '\n';
  } else {
    // 插到「日志」段里最后一个非空行的后面，别把后面的段落挤乱
    const after = text.slice(idx);
    const nextSec = after.slice(1).search(/^##\s+/m);
    const end = nextSec < 0 ? text.length : idx + 1 + nextSec;
    const headPart = text.slice(0, end).replace(/\s*$/, '\n');
    const tailPart = text.slice(end);
    text = headPart + entry + '\n' + (tailPart ? '\n' + tailPart.replace(/^\s+/, '') : '');
  }
  writeText(f, text);
  return { entry, path: f };
}

/**
 * 写「今天的巡检记录」——同一天只留一条，重复点只会刷新那一条。
 *
 * 和 appendDaily 分开是因为用途不同：appendDaily 记的是「收了哪一版」（一个动作一次，
 * 一天可能几十条），这里记的是「今天这个项目一共在动」（同一事实反复确认，只该有一条）。
 * 混在一起的话，连点五下按钮就会在日志里刷出五行一样的字。
 *
 * 靠行首的 `今日更新` 认自己写的那条，用户手写的日志不会被动。
 * **不要在这里要求冒号**：早先的格式是「今日更新：3 个文件」，后来加了次数变成
 * 「今日更新 第 2 次 · …」，两种都得认出来，否则每扫一次就多一行。
 */
function upsertTodayLog(p, text, when) {
  migrateLegacy(p);
  const f = dailyPath(p);
  const stamp = localStamp(when || new Date());
  const day = stamp.slice(0, 10);
  const cur = readText(f);
  if (cur !== null) {
    const re = new RegExp('^- ' + day + ' \\d{2}:\\d{2} · 今日更新.*(?:\\n|$)', 'gm');
    const cleaned = cur.replace(re, '');
    if (cleaned !== cur) writeText(f, cleaned);
  }
  return appendDaily(p, text, when || new Date());
}

/** 改规划：整段重写，条目顺序按传进来的顺序。 */
function writePlan(p, items) {
  migrateLegacy(p);   // 漏了这句会在新位置造一份空模板，把老文件晾在原地
  const f = dailyPath(p);
  let text = readText(f);
  if (text === null) {
    text = dailyTemplate(p.name || path.basename(p.path));
  }
  const body = (Array.isArray(items) ? items : [])
    .map((it) => `- [${it && it.done ? 'x' : ' '}] ${String((it && it.text) || '').trim()}`)
    .filter((l) => !/^- \[[ x]\]\s*$/.test(l))
    .join('\n');

  const sec = `## 规划\n\n${body}\n`;
  if (/^##\s+规划/m.test(text)) {
    const start = text.search(/^##\s+规划/m);
    const rest = text.slice(start + 1);
    const nextSec = rest.search(/^##\s+/m);
    const end = nextSec < 0 ? text.length : start + 1 + nextSec;
    text = text.slice(0, start) + sec + (end < text.length ? '\n' + text.slice(end).replace(/^\s+/, '') : '');
  } else {
    text = text.replace(/\s*$/, '\n\n') + sec;
  }
  writeText(f, text);
  return { path: f, plan: items || [] };
}

// ---------------------------------------------------------------- 提示词
//
// 提示词是「这一轮要 AI 做什么」，一条一个 checkbox，**和工作日志同在一个文件里**
// （数据目录 `docs/<项目 id>/daily.md`，不在项目目录）。
// 为什么不做成后端接口 + 数据库：需求原话是「其实不用接口，直接 ai agent 读文件就好了」。
// 文件就是接口——agent 打开那份 daily.md 就能看见待办，不需要任何协议。
//
// 两条铁律：
//   1. **只允许勾掉，不允许删掉。** 一条提示词效果不好时要能翻回去重发，
//      删了就等于把「上次怎么提的」这个最有用的信息扔了。
//   2. 勾掉 = AI 已经读过并动过手（由 AI 自己改 `[ ]` → `[x]`）。
//      界面另外会显示「之后收了 v7」这种旁证，但**不替 AI 勾**——猜错了比不猜更糟。

/** 整段重写「提示词」。勾选/取消勾选/新增都走这一条路，只有一种写入口。 */
function writePrompts(p, items) {
  migrateLegacy(p);
  const f = dailyPath(p);
  let text = readText(f);
  if (text === null) text = dailyTemplate(p.name || path.basename(p.path));

  const lines = (Array.isArray(items) ? items : [])
    .map((it) => {
      const t = String((it && it.text) || '').replace(/\s+/g, ' ').trim();
      if (!t) return '';
      const stamp = String((it && it.stamp) || '').trim();
      return `- [${it && it.done ? 'x' : ' '}]${stamp ? ' ' + stamp + ' ·' : ''} ${t}`;
    })
    .filter(Boolean);

  const sec = `## 提示词\n\n${lines.length ? lines.join('\n') : ''}\n`;
  const found = sectionOf(text, '提示词');
  if (found) {
    text = text.slice(0, found.start) + sec
      + (found.end < text.length ? '\n' + text.slice(found.end).replace(/^\s+/, '') : '');
  } else {
    // 老文件没有这一段：插在「## 日志」前面，让「要做的事」都聚在流水上面。
    const logSec = sectionOf(text, '日志');
    text = logSec
      ? text.slice(0, logSec.start) + sec + '\n' + text.slice(logSec.start)
      : text.replace(/\s*$/, '\n\n') + sec;
  }
  writeText(f, text);
  return { path: f, prompts: Array.isArray(items) ? items : [] };
}

/** 追加一条或多条提示词（新的排在最下面，和日志的时间顺序一致）。 */
function addPrompts(p, texts, when) {
  const stamp = localStamp(when || new Date());
  const list = (Array.isArray(texts) ? texts : [texts])
    .map((t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((t) => ({ done: false, stamp, text: t }));
  if (!list.length) return { added: 0, prompts: [] };

  const cur = readDaily(p).prompts || [];
  writePrompts(p, cur.concat(list));
  return { added: list.length, stamp, prompts: list };
}

/** 把这一轮的提示词整理成一段可以直接粘给 AI 的话（剪贴板用）。 */
function promptsToText(p, items) {
  const list = Array.isArray(items) ? items : [];
  const body = list.map((it, i) => `${i + 1}. ${it.text}`).join('\n');
  return `继续做「${(p && p.name) || '这个项目'}」，这一轮的提示词：\n\n${body}\n\n`
    + `都写在 \`${dailyPath(p)}\` 的「## 提示词」一段里（没勾的就是要做的）。`
    + `做完请把对应的 \`- [ ]\` 改成 \`- [x]\`，并在「## 日志」末尾追加一行。不用删掉已勾的，留着下次翻。`;
}

/**
 * 一段可以直接粘给任何 AI 的说明。
 * 为什么要现成一段：光有文件没用——agent 不知道要看它。
 */
function promptFor(p) {
  const name = (p && p.name) || '这个项目';
  return `你现在接手的是「${name}」。动手前先读这两份文件——**它们不在工作目录里**，
在 Demonotes 的数据目录下，按下面的绝对路径找（读不到就跳过，别去工作目录里找同名文件）：

1. ${memoryPath(p)} —— 长期记忆。**只写以后还会用到的东西**：项目是什么、有哪些约定、
   踩过什么坑、已经定了什么方案。不要写过程流水，不要按时间罗列。写完请顺手压缩过时内容，
   别让它无限长。
2. ${dailyPath(p)} —— 工作日志。里面有三段：
   - 「## 提示词」：**这一轮要做的事**，一条一个 \`- [ ]\`，没勾的就是待办。
     做完了把对应的方框改成 \`[x]\`；**已经勾掉的不要删**，效果不好时要翻回去重发。
   - 「## 规划」：更粗的待办清单，同样用 \`- [ ]\` / \`- [x]\`。
   - 「## 日志」：流水。你这轮做完之后在末尾追加一行 \`- YYYY-MM-DD HH:MM · 这次做了什么\`。

两份文件都是给下一个接手的 AI 看的，请用短句、写结论和理由，别写"我思考了一下"这类过程。
文件末尾 \`demonotes:auto\` 之间的自动区由 Demonotes 维护，不要手改。
改完直接写回上面那两个绝对路径，**不要往工作目录里复制一份**。`;
}

module.exports = {
  MEMORY_FILE, DAILY_FILE, MEMORY_BASENAME, DAILY_BASENAME, AUTO_START, AUTO_END,
  setDocsRoot, docsRoot, docDir, docKey, migrateLegacy,
  memoryPath, dailyPath, localDay, localStamp,
  memoryTemplate, dailyTemplate,
  readMemory, ensureMemory, writeMemory, touchMemoryAuto,
  readDaily, ensureDaily, appendDaily, upsertTodayLog, writePlan,
  writePrompts, addPrompts, promptsToText,
  promptFor,
};
