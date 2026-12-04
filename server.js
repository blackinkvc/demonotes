/**
 * Demonotes —— AI 产出物的版本主线
 *
 *   node server.js
 *
 * 两个端口，故意不同源：
 *   7700  主界面 + API
 *   7701  预览服务（快照静态站点 + 注入定位脚本）
 *
 * 为什么必须不同端口：iframe 需要 allow-scripts + allow-same-origin
 * 才能让页面里的 localStorage / 相对路径 fetch 正常工作，
 * 而这两个权限同时给的前提是 iframe 与父页面不同源。同端口 = 沙箱失效。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const store = require('./lib/store');
const notesLib = require('./lib/notes');
const activityLib = require('./lib/activity');
const touchesLib = require('./lib/touches');
const migrate = require('./lib/migrate');
const agentLib = require('./lib/agent');
const sessionsLib = require('./lib/sessions'); // 本机 agent 会话账本，见 lib/sessions.js
const whodoc = require('./lib/whodoc');        // 项目自带的「谁做的」档案，见 lib/whodoc.js
const timelineLib = require('./lib/timeline'); // 项目的工作进程时间线，见 lib/timeline.js
const analyzeLib = require('./lib/analyze'); // 完整度分析（本地 / 线上 API 路），见 lib/analyze.js
const journalLib = require('./lib/journal');  // 统一日志（全站唯一的「发生过什么」），见 lib/journal.js
const { WatcherManager } = require('./lib/watcher');
const render = require('./lib/render');
const publish = require('./lib/publish');
const themesLib = require('./lib/themes');
const tplLib = require('./lib/templates');   // 新建 HTML 项目的 10 个模板，见 lib/templates.js
const equityLib = require('./lib/equity');   // 股权投资项目：一整个工作目录，不只是个页面
const officeLib = require('./lib/office');   // docx / pptx / xlsx 抽文字（零依赖）
const { makeZip } = require('./lib/zip');
const { execFile, execFileSync } = require('child_process');

// 「整理」是重活：可能几十 GB、可能跨卷复制好几分钟。同时只允许一个在跑 ——
// 两个整理叠在一起，第二个的「源目录还在不在」判断会基于第一个的中间状态。
let tidyBusy = false;

const VERSION = (() => {
  try { return require('./package.json').version; } catch (_) { return '0.0.0'; }
})();

store.ensureHome();
const cfg = store.readConfig();
// 每日活动账本也是数据目录的一部分，跟着 DEMONOTES_HOME 走（隔离实例别写到真身上）
activityLib.setFile(path.join(store.HOME, 'activity.json'));
// 文件级「改过几次」的账，同样跟着数据目录走（文件夹视图用它回答「来回改」）
touchesLib.setFile(path.join(store.HOME, 'touches.json'));
// 统一日志：主账在数据目录；每个项目目录下还有一份镜像（双保险，见 lib/journal.js）
journalLib.setRoot(path.join(store.HOME, 'journal'));
journalLib.ensureRoot();
// 收件箱要在一开始就存在：它是「把文件拖进来」的落点，第一次见它是个空文件夹
// 会让人以为软件坏了。位置可以在设置里改，改完这次 invoked 也会被 ensureInbox 认出来。
store.ensureInbox();
// 「这一版是谁写的」是后加的功能，早先导入的项目没有这两个字段。
// 启动时补认一次（只认还没认过的），不补的话它们永远显示「未识别」。
try {
  const n = store.backfillAgent();
  if (n) console.log(`[demonotes] 补认了 ${n} 个老项目的 agent / 基模`);
} catch (e) {
  console.error('[demonotes] 补认 agent 失败（不影响使用）：' + e.message);
}
// 环境变量一律「新名优先、旧名兜底」：改名不该让命令行里已有的用法突然失灵。
// 旧名（VIBELENS_*）保留读取，不对外宣传，等到确认没人用再摘。
const envNum = (n, d) => Number(process.env[`DEMONOTES_${n}`] || process.env[`VIBELENS_${n}`] || d);
const APP_PORT = envNum('APP_PORT', cfg.appPort || 7700);
const PREVIEW_PORT = envNum('PREVIEW_PORT', cfg.previewPort || 7701);

const PUBLIC = path.join(__dirname, 'public');
const INJECT = fs.readFileSync(path.join(__dirname, 'lib', 'inject.js'), 'utf8');

/** 正在进行的拖入导入：token -> 目标目录。只存在于内存，重启即作废 */
const pendingImports = new Map();

// ---------------------------------------------------------------- 免费额度提醒
//
// 立场先说清：这是一个**清单**，不是余额面板。各家都没有公开的「还剩多少免费额度」
// 接口，硬要自动查就只能抓网页、存凭据，既脆又会坏。所以这里只做一件事——
// 今天领过了没有，点一下记下来，明天自然重置。
const TOKENS_FILE = path.join(store.HOME, 'tokens.json');
const TOKEN_DEFAULTS = [
  // 默认这四项是「用户实际在用的几家」。url 只是**网页入口**（回退用），
  // `app` 才是「点开」时真正去的地方：本机那个桌面软件的名字 / bundle id / 本地地址。
  // 为什么要分开：这几家都有桌面端，丢给系统浏览器打开官网，人还得再点两下才进得去，
  // 而「今天领没领」这件事本来就在软件里做。
  // rule 留空 = 用注入脚本里那串默认字样（领取 / 签到 / 打卡 / Claim…）。
  { id: 'qwen', name: '千问', url: 'https://tongyi.aliyun.com/zhiwen/home',
    app: 'QwenWorkCN', cycle: 'daily', unit: '次' },
  // OpenClaw 的桌面壳在本机叫 LobsterAI（它监听的就是 OpenClaw 默认的 18789）。
  // 想直接开它的本地 Control UI，把 app 填成 http://127.0.0.1:18789 也行。
  { id: 'openclaw', name: 'OpenClaw', url: 'https://openclaw.ai',
    app: 'LobsterAI', cycle: 'daily', unit: 'token' },
  { id: 'trae', name: 'trae', url: 'https://www.trae.com.cn',
    app: 'Trae CN', cycle: 'daily', unit: '积分' },
  { id: 'workbuddy', name: 'WorkBuddy', url: 'https://www.workbuddy.cn',
    app: 'WorkBuddy', cycle: 'daily', unit: 'token' },
];

/**
 * 「长期任务」专用 prompt 的模板。
 *
 * 这类任务的共同点是：**额度有限、不紧急、一次做不完**——每天开一次 agent，
 * 用掉当天那点免费额度，推进一小步就收工。所以模板里必须写死三件事，
 * 少一件 agent 就会自作主张一口气做完（然后额度没了、产出还是半成品）：
 *   1. 先读进度文件，接着上次的做；
 *   2. 只做下一步里最小的一块，做完就停；
 *   3. 做完把「做到哪 / 下一步」写回进度文件。
 * 占位符在前端替换：{{任务}} {{agent}} {{额度}} {{日期}} {{进度文件}}。
 */
const LTASK_TPL_DEFAULT = [
  '这是一个**长期任务**：不紧急，也不要求一次做完。你每次开工只推进一小步就够了。',
  '',
  '任务：{{任务}}',
  '执行者：{{agent}}（每日约 {{额度}} 的量，用完即停）',
  '今天：{{日期}}',
  '',
  '开工前',
  '1. 先看当前目录里的 `{{进度文件}}`：上一次做到哪里、下一步是什么。没有这个文件就新建一个。',
  '2. 只挑下一步里**最小的一块**做 —— 大约半小时能做完、并且能自己验证的那一块。',
  '',
  '要求',
  '- 不重构、不铺开全局、不追求一次做完。做完这一块就停，剩下的明天接着做。',
  '- 做完把「今天做到哪 / 下一步是什么」写回 `{{进度文件}}`，末尾标上当天的日期。',
  '- 卡住或不确定的地方记到 `{{进度文件}}` 的「待确认」里，不要自己猜着往下做。',
  '- 产出物直接落在当前目录，别另起文件夹。用中文。',
  '',
  '收工前',
  '用两三句话总结今天做了什么、下次接着做什么，写进 `{{进度文件}}` 再结束这一轮。',
].join('\n');

const LTASK_PROGRESS_FILE = '进度.md';

/** tokens.json 里除了 items，还存着长期任务的 prompt 模板（tpl）。 */
function readTokens() {
  let tpl = '';
  try {
    const d = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
    tpl = String(d.tpl || '').slice(0, 8000);
    if (Array.isArray(d.items) && d.items.length) return { items: d.items, tpl };
  } catch (_) { /* 没建过 / 坏了都走默认 */ }
  return { items: TOKEN_DEFAULTS.map((x) => ({ ...x, last: '' })), tpl };
}

/**
 * 写入。`tpl` 不传 = 保住文件里原来那份：
 * 调用方多半只改了一条任务记录，没理由顺手把模板抹掉。
 */
function writeTokens(items, tpl) {
  store.ensureHome();
  const keep = tpl === undefined ? readTokens().tpl : String(tpl || '').slice(0, 8000);
  fs.writeFileSync(TOKENS_FILE, JSON.stringify({ items, tpl: keep }, null, 2));
}

/** 一项额度记录的规范形。老数据只有 id/name/url/cycle/last，缺的字段在这里补默认值。 */
function normToken(it, i) {
  const s = it && typeof it === 'object' ? it : {};
  return {
    id: String(s.id || 'tk' + Date.now().toString(36) + (i || 0)).slice(0, 40),
    name: String(s.name || '未命名').slice(0, 40),
    url: String(s.url || '').slice(0, 500),
    cycle: s.cycle === 'monthly' ? 'monthly' : 'daily',
    // quota = 这一次能领多少（你说的「每天 100 token」）。0 表示「不记数，只管领没领」。
    quota: Math.max(0, Math.min(1000000000, Math.round(Number(s.quota) || 0))),
    unit: String(s.unit || 'token').slice(0, 12),
    // rule = 「领取按钮怎么找」。选择器优先，找不到再按字样找（见外壳里那段注入脚本）。
    rule: String(s.rule || '').slice(0, 300),
    // app = 「点开」时去的地方：本机桌面软件的名字 / bundle id / scheme / 本地地址。
    // 空着就退回 url，在浏览器里打开官网。
    app: String(s.app || '').slice(0, 200),
    auto: s.auto !== false,          // 默认参与自动领取
    last: String(s.last || '').slice(0, 10),
    amount: Math.max(0, Math.round(Number(s.amount) || 0)),
    // ---- 长期任务：这一个 agent 正在慢慢推的那件事 ----
    // task = 一句话任务名；taskText = 详细要求（生成 prompt 时用）；
    // taskPrompt = 上次生成的那份，第二天接着用同样的口径继续。
    task: String(s.task || '').slice(0, 120),
    taskText: String(s.taskText || '').slice(0, 4000),
    taskPrompt: String(s.taskPrompt || '').slice(0, 8000),
    taskAt: String(s.taskAt || '').slice(0, 10),
    // used = 今天（或本月，看 cycle）领到的这笔额度用掉了多少：'' 没记 / 'part' 用了些 / 'full' 用完
    used: s.used === 'full' || s.used === 'part' ? s.used : '',
    usedAt: String(s.usedAt || '').slice(0, 10),
    // log = 「每天更新一点」的流水，一条一天（最多留 30 天）
    log: Array.isArray(s.log)
      ? s.log.filter((x) => x && typeof x === 'object').slice(-30).map((x) => ({
        day: String(x.day || '').slice(0, 10),
        text: String(x.text || '').slice(0, 300),
      }))
      : [],
  };
}

/** monthly 的看成「这个月领过了」；daily 的看成「今天领过了」 */
function decorateTokens(items, today) {
  const ym = today.slice(0, 7);
  const list = items.map((raw) => {
    const it = normToken(raw);
    const last = String(it.last || '');
    const done = it.cycle === 'monthly' ? last.slice(0, 7) === ym : last === today;
    // 「用完没用完」跟着同一个周期走：跨了周期（今天/本月没领），上次的 used 就作废。
    // 不这么做的话，昨天标了「用完」，今天还没领也显示「用完」，看着像不用领了。
    const fresh = it.cycle === 'monthly' ? it.usedAt.slice(0, 7) === ym : it.usedAt === today;
    const usedNow = fresh ? it.used : '';
    // 没领过就没有「今天领到多少」这回事，0 和「未领」要能分开
    return { ...it, done, usedNow, got: done ? (it.amount || it.quota || 0) : 0 };
  });
  const doneList = list.filter((x) => x.done);
  const sumQ = (arr, k) => arr.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  return {
    today,
    items: list,
    sum: {
      n: list.length,
      done: doneList.length,
      quota: sumQ(list, 'quota'),      // 全部加起来的目标
      got: sumQ(doneList, 'got'),      // 今天实际领到的
      doneQuota: sumQ(doneList, 'quota'),
      used: list.filter((x) => x.usedNow === 'full').length,
      tasked: list.filter((x) => x.task).length,
    },
  };
}

/** 导出落点必须是「导出目录」本身或它的子目录，否则拒绝 */
function resolveExportDest(raw) {
  const base = path.resolve(store.exportDir());
  if (!raw) return base;
  const target = path.resolve(raw);
  if (!within(target, base)) throw new Error('导出目录只允许在设置指定的导出目录内');
  return target;
}

// ---------------------------------------------------------------- 开机（登录）自启
//
// 落在 macOS 的 LaunchAgent 上：`~/Library/LaunchAgents/com.demonotes.app.plist`。
//
// 为什么不用 SMAppService（Apple 现在推荐的那个）：它要 macOS 13+，而本应用最低支持 12.0。
// 一个 LaunchAgent 在 12 和 15 上行为一样，也不用处理「被用户在系统设置里停用」的半状态。
//
// 为什么**启用时不 launchctl load**：`RunAtLoad=true` 会被 launchd 立刻执行一次 ——
// 等于当着用户的面又开一个 Demonotes（端口还会撞一下）。写文件就够了，下次登录由 launchd 自己扫。
// 关掉时反过来要 unload 一次，否则本次登录里它还是「已导入」的状态。
const AUTOSTART_LABEL = 'com.demonotes.app';

/** 从 server.js 自己往上找 `.app`。打包后是 `<X>.app/Contents/Resources/<dir>/server.js` */
function appBundle() {
  // 显式指定（调试用 / 装在非标准位置）：让「开机自启」在源码实例里也能验一遍，
  // 否则这段逻辑只有装完才知道对不对。指向的东西必须真的存在。
  const forced = process.env.DEMONOTES_APP_BUNDLE;
  if (forced && fs.existsSync(forced)) return forced;
  let p = __dirname;
  for (let i = 0; i < 8; i++) {
    if (p.endsWith('.app')) return p;
    const up = path.dirname(p);
    if (up === p) break;
    p = up;
  }
  return '';
}

function autostartPlistPath() {
  return path.join(require('os').homedir(), 'Library', 'LaunchAgents', AUTOSTART_LABEL + '.plist');
}

/** 当前这套东西「能不能开机自启」，以及为什么不能 */
function autostartState() {
  const plist = autostartPlistPath();
  const bundle = appBundle();
  const base = { plist, bundle, enabled: fs.existsSync(plist), supported: false, reason: '' };
  if (process.platform !== 'darwin') {
    base.reason = '「开机自动启动」只有 macOS 应用有这一项。';
    return base;
  }
  if (!bundle) {
    // 网页版：`node server.js` 跑在源码目录里，没有 .app 可以登录时拉起
    base.reason = '这是网页版，没有「应用」能在登录时被拉起；装了 macOS 应用之后这里才有开关。';
    return base;
  }
  // 可执行文件就是「.app 减掉后缀」那个名字（Info.plist 的 CFBundleExecutable 与它一致）
  const exe = path.join(bundle, 'Contents', 'MacOS', path.basename(bundle, '.app'));
  base.exe = exe;
  if (!fs.existsSync(exe)) {
    base.reason = '找不到应用本体：' + exe;
    return base;
  }
  base.supported = true;
  // 登录项记的是「当时那个路径」。应用挪了位置/改了名之后它会照旧指着旧路径，
  // 那种「开关是开的、但其实拉不起来」的状态必须说出来，否则用户只会觉得「这功能没用」。
  if (base.enabled) {
    try {
      const old = fs.readFileSync(plist, 'utf8');
      base.stale = !old.includes('<string>' + exe + '</string>');
    } catch (_) { /* 读不了就当它不 stale，别自己吓自己 */ }
  }
  return base;
}

function autostartXml(exe) {
  // 路径里可能有 & < >（虽然 macOS 上少见），进 XML 前必须转义
  const esc = String(exe).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AUTOSTART_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${esc}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>ProcessType</key><string>Interactive</string>
  <!-- Aqua：只在这个图形登录会话里加载。不加这一条，ssh 登进来也会被拉一次 -->
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
`;
}

// ---------------------------------------------------------------- 工具

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function body(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 5e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { resolve({}); }
    });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// ---------------------------------------------------------------- 路径归属

/**
 * 实时预览的根路径用 base64url 带在 URL 里。
 * 为什么不直接把路径放 URL：中文/空格/斜杠都要转义，多层嵌套时很容易转错，
 * 而 base64url 只有 [A-Za-z0-9_-]，放进路径段里绝对安全。
 */
function b64url(s) {
  return Buffer.from(String(s), 'utf8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

/**
 * 允许被浏览/预览的根：所有已导入项目的路径，以及它们所属的工作区目录。
 * 预览服务是独立端口、听 0.0.0.0，所以**必须**有这道闸——
 * 没有它，/live/ 就变成一个可以读任意本地文件的服务。
 */
/** 发布预览的产物临时目录：唯一的例外情况，它不属于任何已导入的项目 */
const PUBLISH_PREVIEW = path.join(store.HOME, 'publish-preview');

function allowedRoots() {
  const out = new Set();
  for (const p of store.readProjects().projects) {
    if (p.path) out.add(path.resolve(p.path));
    if (p.group) out.add(path.resolve(p.group));
  }
  return [...out];
}

/** 某个绝对路径落在哪个允许的根里？不在任何根里则返回 null */
function rootFor(abs) {
  const a = path.resolve(abs);
  return allowedRoots().find((r) => a === r || a.startsWith(r + path.sep)) || null;
}

/**
 * /live/ 能不能读这个根目录。
 * 除了已导入的项目/工作区，额外放行发布预览目录的直接子目录（名字是十六进制 token）——
 * 否则「发布前预览效果」就没法用现有的 live 路由来 serve 了。
 */
function isLiveAllowed(root) {
  const r = path.resolve(root);
  if (allowedRoots().includes(r)) return true;
  const pre = path.resolve(PUBLISH_PREVIEW);
  if (r === pre) return true;
  return path.dirname(r) === pre && /^[a-f0-9]{8,32}$/.test(path.basename(r));
}

/** 确保 p 留在 root 之内（防 ../ 穿越） */
function within(p, root) {
  const r = path.resolve(root);
  const a = path.resolve(p);
  return a === r || a.startsWith(r + path.sep);
}

// ---------------------------------------------------------------- 新建空文件的模板
//
// 「新建 HTML / Markdown / SQLite」三个按钮各给一份**能直接用**的初始内容，
// 而不是建个 0 字节的空壳——空壳双击打开是个白屏，用户还得先想「这里面该写什么」。

function htmlSkeleton(title) {
  const t = String(title || 'Hello').replace(/[<>&]/g, '');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title>
<style>
  body{margin:0;font:16px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
       color:#1c1c1e;background:#fafafa;padding:48px 24px}
  h1{font-size:28px;margin:0 0 12px}
  p{color:#6b6b70;margin:0}
</style>
</head>
<body>
  <h1>${t}</h1>
  <p>这个文件由 Demonotes 新建，改完保存即自动收一版。</p>
</body>
</html>
`;
}

function markdownSkeleton(title) {
  const t = String(title || '未命名');
  return `# ${t}

新建于 ${new Date().toISOString().slice(0, 10)}。

## 待办

- [ ] 第一件事
`;
}

/**
 * 一个「合法的空 SQLite 库」= 4096 字节的一页，头部按 SQLite 3 格式写满。
 *
 * 不写 0 字节：`file` 命令、各种 GUI 都会把它当成「损坏的数据库」而不是「空库」。
 * 也不依赖 node:sqlite（22 上还是实验特性，打外壳时要额外带 flag），
 * 所以这里手写一页 —— 格式固定，写死一次永不变化。
 */
function emptySqliteBytes() {
  const PAGE = 4096;
  const b = Buffer.alloc(PAGE);
  b.write('SQLite format 3\u0000', 0, 'latin1');   // 0..15 魔数
  b.writeUInt16BE(PAGE, 16);          // 页大小
  b[18] = 1;                          // 写版本（legacy）
  b[19] = 1;                          // 读版本
  b[20] = 0;                          // 每页保留字节
  b[21] = 64; b[22] = 32; b[23] = 32; // 载荷比例
  b.writeUInt32BE(1, 24);             // 文件变更计数
  b.writeUInt32BE(1, 28);             // 数据库页数
  b.writeUInt32BE(0, 32);             // 首个空闲页
  b.writeUInt32BE(0, 36);             // 空闲页总数
  b.writeUInt32BE(0, 40);             // schema cookie
  b.writeUInt32BE(4, 44);             // schema 格式号
  b.writeUInt32BE(0, 48);             // 默认页缓存
  b.writeUInt32BE(0, 52);             // 最大根页
  b.writeUInt32BE(1, 56);             // 文本编码 1 = UTF-8
  b.writeUInt32BE(0, 60);             // user_version
  b.writeUInt32BE(0, 64);             // 增量 vacuum
  b.writeUInt32BE(0, 68);             // application_id
  b.writeUInt32BE(1, 92);             // version-valid-for
  b.writeUInt32BE(3045000, 96);       // 写它的 sqlite 版本号
  // 第 1 页的 b-tree 头：0x0D = 叶子表页，0 个单元，内容区从页尾开始
  b[100] = 0x0d;
  b.writeUInt16BE(0, 101);
  b.writeUInt16BE(0, 103);
  b.writeUInt16BE(PAGE, 105);
  b[108] = 0;
  return b;
}

// ---------------------------------------------------------------- 删除 / 隐藏
//
// 这是全软件唯一会**动用户真实文件**的地方，所以门槛设得死一点：
//   1. 必须在已导入的工作区里（rootFor）——否则一个 HTTP 请求就能删任意目录；
//   2. 不许删工作区根本身，也不许删磁盘根；
//   3. 客户端必须把「它看到的目录内容」一起传上来（expectFiles），服务端此刻读到的不一样
//      就拒绝。防的是「界面上的列表是几分钟前的，用户照着它点了删除」；
//   4. **一律移进废纸篓，绝不 rm**。这里删的多半是 agent 的产出，想找回来的场景太常见了。

/** 侧栏里被「只从侧栏隐藏」屏蔽掉的路径集合 */
function hiddenSet() {
  try {
    const c = store.readConfig();
    const list = Array.isArray(c.hiddenPaths) ? c.hiddenPaths : [];
    return new Set(list.map((x) => path.resolve(String(x))));
  } catch (_) { return new Set(); }
}

/**
 * 移到废纸篓。返回落点描述。
 *
 * macOS：rename 进 ~/.Trash。为什么不用别的办法：rename 在同卷里是原子的、
 * 瞬时的，也不需要复制一份几百 MB 的目录。跨卷会抛 EXDEV —— 这时**宁可拒绝**
 * 也不去 copy+delete：那等于把「可逆」变成「不可逆」，正好和用废纸篓的初衷相反。
 *
 * Windows：没有 ~/.Trash 这种东西。$Recycle.Bin 里是一堆带 $I/$R 前缀的私有
 * 文件，rename 进去资源管理器根本不认，等于删了又找不回。所以交给系统的
 * Microsoft.VisualBasic 接口，由它把「删 + 记进回收站」一起做掉。
 */
function moveToTrash(abs) {
  if (process.platform === 'win32') return moveToRecycleBin(abs);

  // Android 上没有 ~/.Trash 这种桌面概念，但「删除必须可逆」这条不能松：
  // 移到数据目录下的 trash/，用户还能自己翻回来。卸载时才跟着数据一起走。
  if (process.platform === 'android') {
    const bin = path.join(store.HOME, 'trash');
    fs.mkdirSync(bin, { recursive: true });
    const base = path.basename(abs);
    let target = path.join(bin, base);
    for (let i = 2; fs.existsSync(target) && i < 999; i++) target = path.join(bin, `${base} ${i}`);
    try {
      fs.renameSync(abs, target);
    } catch (e) {
      throw new Error('移到回收站失败：' + e.message);
    }
    return target;
  }

  const trash = path.join(os.homedir(), '.Trash');
  if (!fs.existsSync(trash)) throw new Error('本机不存在 ~/.Trash，无法安全移除（可通过 Finder 删除）');
  const base = path.basename(abs);
  let target = path.join(trash, base);
  for (let i = 2; fs.existsSync(target) && i < 999; i++) target = path.join(trash, `${base} ${i}`);
  try {
    fs.renameSync(abs, target);
  } catch (e) {
    if (e.code === 'EXDEV') throw new Error('它和废纸篓不在同一个磁盘上，没法安全地移过去（请用 Finder 删除）');
    throw new Error('移到废纸篓失败：' + e.message);
  }
  return target;
}

/**
 * Windows：送到回收站。
 *
 * 用 UIOption.OnlyErrorDialogs 是为了「失败时能看见原因」，代价是万一弹了对话框
 * 会把这次请求卡住 —— 所以加上超时兜底：宁可报一句超时，也不能让服务僵在那儿。
 * 路径里的单引号要按 PowerShell 的规矩翻倍，否则带撇号的目录名会截断脚本。
 */
function moveToRecycleBin(abs) {
  let isDir = false;
  try { isDir = fs.statSync(abs).isDirectory(); } catch (e) { throw new Error('读不到它：' + e.message); }

  const fn = isDir ? 'DeleteDirectory' : 'DeleteFile';
  const lit = abs.replace(/'/g, "''");
  const script =
    `Add-Type -AssemblyName Microsoft.VisualBasic; ` +
    `[Microsoft.VisualBasic.FileIO.FileSystem]::${fn}('${lit}','OnlyErrorDialogs','SendToRecycleBin')`;

  try {
    execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true });
  } catch (e) {
    const detail = (e.stderr && String(e.stderr).trim()) || e.message;
    if (e.killed || e.signal) throw new Error('移到回收站超时（可能有文件被占用），没有改动任何东西');
    throw new Error('移到回收站失败：' + detail);
  }
  return '回收站';
}

/** 目录下的前几个名字，给确认弹窗列「这里面有什么」用 */
function peekDir(abs, max = 12) {
  try {
    return fs.readdirSync(abs).slice(0, max);
  } catch (_) { return []; }
}

// ---------------------------------------------------------------- 事件推送

/**
 * SSE：agent 一写出新版本，服务端立刻推给所有开着的界面。
 *
 * 为什么不用轮询：防抖 3s + 轮询间隔，改完到界面看到新内容要 4–7 秒。
 * 推送把这个滞后压到接近零，而且空闲时完全不再产生请求。
 * 用 SSE 而不是 WebSocket：单向通知，浏览器原生 EventSource 自带断线重连，
 * 不需要握手协议，也不需要任何依赖。
 */
const sseClients = new Set();

function broadcast(event, data) {
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(line); } catch (_) {
      // 对端已经走了，由 req 的 close 处理器负责清理，这里不重复删
    }
  }
}

function openSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    // 万一前面挂了反代，禁掉它的响应缓冲，否则事件会被攒着攒着才发
    'X-Accel-Buffering': 'no',
  });
  // 先冲一次注释行，让浏览器尽快判定连接已建立
  res.write(': connected\n\n');
  // 长连接期间不要有任何 socket 空闲超时
  try { req.socket.setTimeout(0); } catch (_) {}

  sseClients.add(res);

  // 心跳：空闲连接会被中间设备和浏览器当超时掐断
  const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch (_) {} }, 25000);

  const cleanup = () => { clearInterval(hb); sseClients.delete(res); };
  req.on('close', cleanup);
  req.on('error', cleanup);
  // 故意不 end()：这条连接要一直挂着，直到对方主动关闭
}

// ---------------------------------------------------------------- 统一日志
//
// 全站只认这一份「发生过什么」。以前同一件事散在四处：版本线记版本、活动账本记
// 文件量、projdocs 记流水、tidy.json 记搬移 —— 项目一删/一搬，除了留在数据目录里的
// 快照，什么都不剩，「以前的工作」和「什么时候删的」一起断掉。
//
// 所以：凡是发生在某个项目目录下的动作都写进来，其它页面来问它，不许自己另算一套。
// 每个事件同时写两处（数据目录主账 + 项目里 `.demonotes/`），丢哪一边都能捞回来。
//
// 幂等靠 `key`：回填历史版本、重复扫描都不会写出第二条。

/** 一个项目的历史摘要：多少版、首末时间、最新一版多少文件。删项目时写进 delete 事件。 */
function projectSummary(p) {
  let vs = [];
  try { vs = store.listVersions(p.id); } catch (_) { vs = []; }
  const times = vs.map((v) => v.time).filter(Boolean).sort();
  const filesMax = vs.reduce((n, v) => Math.max(n,
    Array.isArray(v.files) ? v.files.length : (v.fileCount || 0)), 0);
  return {
    versions: vs.length,
    first: times[0] || '',
    last: times[times.length - 1] || '',
    days: new Set(times.map((t) => activityLib.dayKey(new Date(t)))).size,
    maxFiles: filesMax,
  };
}

function journalVersion(pid, ver) {
  if (!ver) return null;
  const p = store.getProject(pid);
  if (!p) return null;
  const n = Array.isArray(ver.files) ? ver.files.length : (ver.fileCount || 0);
  const srcMap = { auto: '自动', manual: '手动', init: '导入首版', import: '导入首版', rollback: '回滚', 'before-rollback': '回滚前' };
  const src = srcMap[ver.source] || ver.source || '自动';
  const detail = [`${n} 个文件`, ver.partial ? '部分超大文件只记账' : '', ver.note ? `说明：${ver.note}` : '']
    .filter(Boolean).join(' · ');
  return journalLib.add({
    key: `version:${pid}:${ver.version}`,
    type: 'version',
    pid, name: p.name, dir: p.path, ts: ver.time || new Date().toISOString(),
    title: `${ver.version}（${src}）`,
    data: { version: ver.version, source: ver.source || 'auto', files: n, partial: !!ver.partial, note: ver.note || '', detail },
  });
}

/**
 * 收版 + 记账。**所有收版都改走这个**，别再直接调 store.createSnapshot：
 * watcher 的自动收版也走这里，漏一个就等于 agent 自己跑出来的版本永远不进日志 ——
 * 而这个工具里，绝大多数版本正是 agent 自己写出来的。
 */
function takeSnapshot(id, opts) {
  const r = store.createSnapshot(id, opts);
  if (r) { try { journalVersion(id, r); } catch (_) { /* 记账失败不能把收版也搭进去 */ } }
  return r;
}

function journalImport(p, extra) {
  if (!p) return null;
  return journalLib.add({
    key: `import:${p.id}`,
    type: 'import',
    pid: p.id, name: p.name, dir: p.path, ts: p.createdAt || new Date().toISOString(),
    title: '导入了这个项目',
    data: Object.assign({ group: p.group || '', agent: p.agent || '', model: p.model || '' }, extra || {}),
  });
}

/** 删除必须留痕：项目从索引里消失之后，这行字是它存在过的唯一凭据。 */
function journalDelete(p, extra) {
  if (!p) return null;
  const s = projectSummary(p);
  const purged = !!(extra && extra.purged);
  const detail = s.versions
    ? `共 ${s.versions} 版，最后一次收版 ${String(s.last).slice(0, 10)}，最多 ${s.maxFiles} 个文件`
    : '没有收过版本';
  return journalLib.add({
    key: `delete:${p.id}:${Date.now()}`,
    type: 'delete',
    pid: p.id, name: p.name, dir: p.path,
    // 两种删除要能分得出来：一种是「只是不在编辑器里显示」，档案还在；
    // 另一种是把档案移进废纸篓。日志里混成一句的话，事后根本查不出档案去哪了。
    title: purged
      ? '删除项目档案（已移入废纸篓）'
      : '从 Demonotes 里移出（档案仍留在数据目录）',
    data: Object.assign({ summary: s, recoverable: !purged }, extra || {}, { detail }),
  });
}

function journalMove(from, to, extra) {
  const name = path.basename(path.resolve(to));
  return journalLib.add({
    key: `move:${Date.now()}:${from}->${to}`,
    type: 'move',
    name, dir: to,
    title: `从 ${from} 搬到 ${to}`,
    data: Object.assign({ from: path.resolve(from), to: path.resolve(to) }, extra || {}),
  });
}

/**
 * 启动时回填：给还没有日志的项目补上「导入」和「历史版本」两条线。
 *
 * 为什么必须做：journal 是后加的，早先导入的项目一条都没有。不回填的话，
 * 用户打开日志页会看到「只有今天」，而那些项目的版本线明明已经攒了上百版。
 * 幂等 key = `version:<id>:<v>`，所以跑多少次都只会补缺的那几条。
 */
function backfillJournal() {
  let pv = 0;
  let pi = 0;
  try {
    for (const p of store.listProjects()) {
      if (journalImport(p)) pi += 1;
      let vs = [];
      try { vs = store.listVersions(p.id); } catch (_) { vs = []; }
      for (const v of vs) if (journalVersion(p.id, v)) pv += 1;
    }
  } catch (e) {
    console.error('[demonotes] 回填日志失败（不影响使用）：' + e.message);
  }
  if (pv || pi) console.log(`[demonotes] 日志回填：补了 ${pi} 条导入、${pv} 条版本`);
  return { imports: pi, versions: pv };
}

/**
 * 从项目里的镜像捞回主账。
 *
 * 什么时候会用到：换机器只拷了项目文件夹、数据目录被清、或者误删了 journal/。
 * 候选目录取三处并集 —— 已导入的项目、扫描根、以及主账里出现过（但现在已经
 * 不再是项目）的路径。第三项是关键：**被删掉的项目也得能捞回来**，
 * 否则这份日志对「项目已经不在了」这种情况毫无帮助，恰好是它最该顶用的时候。
 */
function journalCandidateDirs() {
  const set = new Set();
  const push = (d) => { if (d) { try { set.add(path.resolve(d)); } catch (_) { /* 空路径 */ } } };
  for (const p of store.listProjects()) push(p.path);
  for (const r of workspaceRoots()) push(r);
  for (const d of journalLib.knownDirs(600)) push(d);
  // 活动账本里出现过、但现在可能已经不是项目的路径。这一项最关键：
  // 项目被移出之后主账里就查不到它了，而它的日志副本还躺在自己的 .demonotes 里。
  for (const d of activityLib.allPaths(2000)) push(d);
  return [...set];
}

// ---------------------------------------------------------------- 监听

const watcher = new WatcherManager({
  onSnapshot: (id, opts) => {
    // 自动收版的总开关。注意这里的读写是「每次触发都重读配置」：
    // 用户在设置里关掉之后不用重启就能生效。
    const cfgNow = store.readConfig();
    if (opts.source === 'auto' && cfgNow.autoSnapshot === false) return null;
    const r = takeSnapshot(id, opts);
    // 只有真收到版才广播（返回 null = 与上一版无差异，前端不需要动）
    if (r) broadcast('snapshot', { projectId: id, version: r.version, files: r.files.length });
    return r;
  },
  getDebounceMs: () => store.readConfig().debounceMs || 3000,
  // 监听深度单独一档，不再复用 maxDepth。
  //
  // 为什么不能共用：maxDepth 管的是「收版时扫多深」（readdirSync 全量、要 12 层
  // 才能收进 8 层深的文件），而这里管的是 chokidar / fsevents **注册**时遍历多深
  // —— 注册是 native 调用，会阻塞事件循环。20 个项目里有一个上万文件的大目录，
  // 12 层就能把启动卡死几分钟到几十分钟（实测 13:42 三次重启全部卡死，
  // maxDepth 调回 6 立刻正常）。监听只需要知道「有没有变化」，6 层足够；
  // 收版的完整性由 snapshot 那条路径自己的 maxDepth 保证，不受影响。
  getMaxDepth: () => store.readConfig().watchDepth || 6,
});

// 监听注册的策略：**懒注册**。
//
// watcher 现在唯一的职责是「自动收版」的触发信号——用户已把 autoSnapshot 关掉
// 之后它什么正事都不干，却仍要在启动时对每个项目根做 fsevents 全量注册：
// 构造要 stat/readdir 各项目根，外置盘冷唤醒时一次能卡几十秒到几分钟，
// 界面白屏 + API 全超时（14:11–14:15 连续三次重启实测都卡死在这）。
// 所以默认一个监听都不开；哪天把自动收版打开，再逐个补注册。
function ensureWatchers() {
  try {
    for (const p of store.readProjects().projects) {
      if (!watcher.isWatching(p.id)) watcher.watch(p);
    }
  } catch (e) { console.error('[watch] 注册失败:', e.message); }
}
if (store.readConfig().autoSnapshot !== false) {
  setTimeout(ensureWatchers, 300);   // 仍推到 listen 之后，端口先起来
} else {
  console.log('[watch] 自动收版已关闭，启动不注册文件监听（打开自动收版时再挂上）');
}

// 桌面外壳（Demonotes.app）会把自己的 pid 通过这个环境变量传进来。
//
// 为什么需要：外壳被强退或崩溃时，applicationWillTerminate 不会执行，
// 内置的 node 就会变成孤儿——用户看着 app 已经关了，7700/7701 却被一直占着，
// 下次打开还会被自己的上一世挡在门外。这里靠自己盯着父进程来兜底。
//
// 只在桌面模式下激活：命令行直接 `node server.js` 时这个变量不存在，行为完全不变。
const PARENT_PID = Number(process.env.DEMONOTES_PARENT_PID || process.env.VIBELENS_PARENT_PID || 0);
const DESKTOP = !!(process.env.DEMONOTES_DESKTOP || process.env.VIBELENS_DESKTOP);
if (PARENT_PID > 0) {
  console.log(`[demonotes] 看门狗已装上，盯着父进程 ${PARENT_PID}`);
  const watchdog = setInterval(() => {
    try {
      process.kill(PARENT_PID, 0); // 信号 0 = 只探测存在性，不真的发信号
    } catch (e) {
      // ESRCH 才是「进程不在了」；EPERM 说明还在，只是没权限动它
      if (e.code !== 'ESRCH') return;
      console.log('[demonotes] 外壳已退出，跟着关闭');
      clearInterval(watchdog);
      watcher.closeAll();
      process.exit(0);
    }
  }, 2000);
} else if (DESKTOP) {
  // 桌面模式却没拿到 pid = 看门狗形同虚设，外壳被强退/崩溃时会留下占着 7700/7701 的
  // 孤儿进程，下次打开还会被自己的上一世挡在门外。静默失效的安全网比没有更糟，所以喊出来。
  console.error('[demonotes] 警告：桌面模式但未拿到父进程 pid，孤儿进程看门狗未启动');
}

// ---------------------------------------------------------------- API

// -------------------------------------------------- 外观（界面 / 预览 / 导出 共用）
//
// 一套风格贯穿三处：
//   ui      界面自己用什么风格（深色 + 四套导出风格）
//   preview 'ui' 跟随界面 | 'own' 保持源文件（不套主题）| 具体主题 = 单独指定
//   export  'ui' 跟随界面 | 具体主题 = 单独指定
// 旧配置没有 appearance 时，按老的 preview.theme / publish.theme 推算，
// 不写数据迁移——读的时候换算，永远不怕旧配置。
//
// 必须放在**顶层**：主接口 handleApi 和预览服务 handlePreview 都要用它，
// 之前写在 handleApi 里面，预览侧一调用就是 `previewThemeId is not defined`（500）。
function appearanceOf(cfg) {
    const a = cfg.appearance || {};
    const ui = themesLib.getTheme(a.ui || 'dark').id;
    const oldPv = (cfg.preview || {}).theme;
    const oldEx = (cfg.publish || {}).theme;
    const preview = a.preview !== undefined
      ? a.preview
      : (oldPv === 'app' ? 'ui' : (oldPv || 'ui'));
    const exportT = a.export !== undefined ? a.export : (oldEx || 'ui');
    return {
      ui, preview, export: exportT,
      previewHtml: a.previewHtml === 'theme' ? 'theme' : 'own',
      accent: normAccent(a.accent),
    };
  }

  /**
   * 界面强调色：空串 = 跟随风格（主题自带那个）。
   * 只认 `#rrggbb`——存进来的一律是前端取色器给的规范值，别的一概当没设，
   * 免得一条脏字符串直接写进 CSS 变量把整个界面的颜色带歪。
   */
  function normAccent(v) {
    const s = String(v == null ? '' : v).trim();
    return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : '';
  }

  /** 预览该套哪套主题；null = 保持源文件（不套主题，用应用自己的 markdown 样式） */
  function previewThemeId(cfg) {
    const a = appearanceOf(cfg);
    if (a.preview === 'own') return null;
    return a.preview === 'ui' ? a.ui : themesLib.getTheme(a.preview).id;
  }

  /** 导出该套哪套主题（没有「保持源文件」这档——导出的产物必须由我们来定样子） */
  function exportThemeId(cfg) {
    const a = appearanceOf(cfg);
    return a.export === 'ui' ? a.ui : themesLib.getTheme(a.export).id;
  }

  /**
   * 预览 html **产出物**时要不要把主题盖上去。
   *
   * 默认不要：html 是 agent 自己设计过的页面，自带 CSS，硬套一层风格只会把它弄坏。
   * 但用户明确抱怨过「预览的多个风格没有实装」——因为产出物绝大多数就是 html，
   * 而这里原来对 html 一个字的主题都不注入，换成复古/赛博自然毫无变化。
   * 所以留一个开关：想套的打开，主题 CSS 插在 </head> 前（和页面自己的 <style>
   * 同级，靠「后出现者胜」压过它），页面自己指定了颜色的地方仍旧是它自己的颜色。
   */
  function htmlPreviewThemed(cfgNow) {
    try {
      const c = cfgNow || store.readConfig();
      return ((c.appearance || {}).previewHtml || 'own') === 'theme';
    } catch (_) { return false; }
  }

  /** 把一段 CSS 塞进 </head> 之前；没有 head 就塞到 <body> 里 */
  function injectHeadStyle(html, css) {
    const style = `<style data-demonotes="theme">${css}</style>`;
    const i = html.toLowerCase().lastIndexOf('</head>');
    if (i >= 0) return html.slice(0, i) + style + html.slice(i);
    const m = html.match(/<body[^>]*>/i);
    if (m) return html.replace(m[0], style + m[0]);
    return style + html;
  }

/**
 * 把这一轮的提示词写成 `_demonotes_feedback.md`（本轮的「交接单」）。
 *
 * 提示词的**账本**是 `docs/<项目>/daily.md`（带勾选状态、可归档、不删），
 * 这份文件是从账本派生出来的。为什么还要多写一份：
 *   1. 看板的「反馈 / 闭环率」是拿这份文件的 mtime 和最新版本时间比的，
 *      没有它，新流程在看板上就是隐形的；
 *   2. agent 的老习惯就是先读它，多写一份不增加它的负担。
 * 删掉这个文件不会丢任何提示词，只是那一轮不再显示成「等 agent 改」。
 */
function writePromptHandoff(p, items) {
  const list = (Array.isArray(items) ? items : []).filter((it) => it && it.text);
  if (!list.length) return null;
  const lines = [];
  lines.push('# Demonotes 这一轮要改的东西（提示词）');
  lines.push('');
  lines.push(`- 项目：${p.name}`);
  lines.push(`- 工作目录：${p.path}`);
  lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN')}`);
  lines.push(`- 项目档案（不在工作目录里）：${store.projdocs.docDir(p)}`);
  lines.push('');
  lines.push('## 提示词');
  lines.push('');
  list.forEach((it, i) => lines.push(`${i + 1}. ${it.text}`));
  lines.push('');
  lines.push('## 做完之后');
  lines.push('');
  lines.push(`- 把 \`${store.projdocs.dailyPath(p)}\`「## 提示词」里对应的 \`- [ ]\` 改成 \`- [x]\`。`);
  lines.push('- **已勾掉的不要删**——效果不好时要翻回去重发。');
  lines.push('- 在「## 日志」末尾追加一行 `- YYYY-MM-DD HH:MM · 这次做了什么`。');
  lines.push('');
  lines.push('## 约束');
  lines.push('');
  lines.push('- 只做上面这几件事，其余部分（布局、配色、文案）保持原样，不做额外重构。');
  lines.push('- 改完直接覆盖写回原文件，不要新建副本文件。');
  const file = path.join(p.path, store.FEEDBACK_FILE);
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return file;
}

// ---------------------------------------------------------------- 每日活动
//
// 「今天哪个目录动了、动了多少、动了几次」——这是软件自带的功能，不靠人也不靠 AI 补。
// 启动时自动跑一次，之后用「更新工作记录」按钮随时补。
//
// 为什么不按「已导入项目」扫：真正在干活的地方常常没导入（或者根本不该导入——
// 一个 8GB 的原料堆导入成项目，自动收版会把它整个抄一份）。所以这里扫的是**工作区目录**，
// 和项目导入完全解耦：导入的项目只是「多了档案、能收版」，活动记录一视同仁。

/**
 * 扫哪些根目录。
 *
 * 以前只取「已导入项目所在的 group」——导入一个项目就多一个根，项目删光了就几乎不扫。
 * 这跟本文件开头那句「不按已导入项目扫」是矛盾的，后果也很直白：只剩一个项目的机器上，
 * Documents 里 42 个一级目录只有一个子树被扫到，用户看到的就是「大量遗漏」。
 *
 * 现在的规则（绝对路径去重，互相嵌套的只留外层）：
 *   1. ~/Documents —— 产出物绝大多数在这儿；
 *   2. ~/Desktop   —— 顺手扔桌面的东西也算干活；
 *   3. 每个已导入项目的 group / 父目录（项目也可能在外接盘上）。
 *
 * 代价算过：整棵 Documents 走一遍（2.4 万个文件、3500 个目录）约 0.3 秒，
 * 比原来「一级目录走一遍 + 每个二级目录再各走一遍」还快。
 */
function workspaceRoots() {
  const cand = [];
  const push = (d) => {
    if (!d) return;
    let abs;
    try { abs = path.resolve(d); } catch (_) { return; }
    if (cand.includes(abs)) return;
    try { if (!fs.statSync(abs).isDirectory()) return; } catch (_) { return; }
    cand.push(abs);
  };
  push(path.join(os.homedir(), 'Documents'));
  push(path.join(os.homedir(), 'Desktop'));
  // 「额外扫描位置」：整理时搬到扫描根之外（移动硬盘、另一个卷）的目标会记在这里。
  // 不认它的话，搬走那一刻应用就彻底看不见那片文件了 —— 不报错，就是从此一直空着。
  // 盘没插的时候 `push` 里的 statSync 会失败、自然跳过，不会因为电脑上少个盘就报一堆错。
  for (const r of store.readConfig().extraRoots || []) push(r);
  for (const p of store.listProjects()) {
    push(p.group);
    push(path.dirname(p.path));
  }
  const inside = (a, b) => a === b || a.startsWith(b + path.sep);
  return cand.filter((r) => !cand.some((o) => o !== r && inside(r, o)));
}

/** 体积给人看：小项目别显示成「0.0 MB」 */
function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`;
  return `${(b / 1073741824).toFixed(1)} GB`;
}

const DAY_MS = 86400000;
/** 本地日期的零点（和 activityLib.dayKey 用同一套本地时区） */
const dayStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * 一次遍历，把「最近 days 天改过的文件」按 **天 × 目录** 聚合。
 *
 * 为什么不再一层层调 `store.todayActivity`：那个函数每调一次就把子树整走一遍，
 * 一级目录走一次、每个二级目录再各走一次——同一批文件被 stat 两遍。
 * 根目录一多（Documents 有 42 个一级目录），扫描时间就成倍涨。
 * 这里只走一遍，把「一级归属 / 二级归属」在递归参数里带下去。
 *
 * 返回 `{ buckets, scanned }`：buckets 是 `Map<'YYYY-MM-DD', Map<目录绝对路径, {files,bytes,lastMs}>>`，
 * 只包含**确实有改动**的天和目录，没改动的不出现在结果里。
 *
 * `onFile(abs, size, mtimeMs)` 是可选的：传了就把每个「窗口内的真文件」也交出去一次。
 * 文件级账本（lib/touches.js）靠它喂数据——不然同一个文件被改了几遍，
 * 聚合到目录这一层就永远看不出来了。
 */
async function scanTree(roots, days, onFile) {
  const from = dayStart() - (Math.max(1, days) - 1) * DAY_MS;
  const buckets = new Map();
  let scanned = 0;

  const bump = (day, dir, size, mtime) => {
    let m = buckets.get(day);
    if (!m) buckets.set(day, (m = new Map()));
    const v = m.get(dir) || { files: 0, bytes: 0, lastMs: 0 };
    v.files += 1;
    v.bytes += size;
    if (mtime > v.lastMs) v.lastMs = mtime;
    m.set(dir, v);
  };

  // 曾经是同步 readdirSync 递归。在外置盘（exfat / fskit）上，单次 opendir 就可能
  // 被排在几十万个异步请求后面，主线程一卡就是几十分钟起——界面、API 全部没响应。
  // 改成异步 readdir + 少量并发：慢可以，但**绝不能再占着主线程等磁盘**。
  const LIM = 8;
  const fsp = fs.promises;

  for (const root of roots) {
    let queue = [{ dir: root, depth: 0, rel: '', l1: '', l2: '' }];
    const worker = async () => {
      while (queue.length) {
        const { dir, depth, rel, l1, l2 } = queue.pop();
        if (depth > 8) continue;
        let ents;
        try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
        scanned += 1;
        // 每处理一个目录让出事件循环一轮，HTTP / 预览请求随时能插进来
        await new Promise((r) => setImmediate(r));
        const childDirs = [];
        for (const e of ents) {
          // 软链/替身一律不跟：跟进去要么成环，要么直接跑出工作区
          if (e.isSymbolicLink()) continue;
          const abs = path.join(dir, e.name);
          const r = rel ? rel + path.sep + e.name : e.name;
          if (store.isIgnored(r)) continue;
          if (e.isDirectory()) {
            childDirs.push({ dir: abs, depth: depth + 1, rel: r, l1: l1 || abs, l2: l2 || (l1 ? abs : '') });
            continue;
          }
          if (!e.isFile()) continue;
          let st;
          try { st = await fsp.stat(abs); } catch (_) { continue; }
          if (!st.size || st.mtimeMs < from) continue;   // 空文件不算干活
          if (onFile) onFile(abs, st.size, st.mtimeMs);
          const day = activityLib.dayKey(new Date(st.mtimeMs));
          if (l1) bump(day, l1, st.size, st.mtimeMs);    // 一级：含它下面所有层级
          if (l2) bump(day, l2, st.size, st.mtimeMs);    // 二级：含它下面所有层级
        }
        if (childDirs.length) queue.push(...childDirs.reverse());
      }
    };
    await Promise.all(Array.from({ length: LIM }, worker));
  }
  return { buckets, scanned };
}

/**
 * 把某天的聚合结果整理成「一级一行，它的二级缩进跟在后面」。
 *
 * 一级 = 父目录是某个扫描根的目录；二级 = 父目录是一级的目录。
 * 二级**不再按体积过滤**：用户嘴里的「项目」经常就是几个 md 的小目录，
 * 以前「<5 个文件且 <1MB 就不单列」会把这些整个吃掉，看起来就是漏记。
 * 现在只按体积排序取前 8 个，碎目录自己排在最后。
 */
function itemsForDay(buckets, roots) {
  const rootSet = new Set(roots);
  const dirs = [...buckets.keys()];
  const out = [];
  for (const p of dirs.filter((d) => rootSet.has(path.dirname(d))).sort((a, b) => buckets.get(b).bytes - buckets.get(a).bytes)) {
    const a = buckets.get(p);
    out.push({ path: p, name: path.basename(p), files: a.files, bytes: a.bytes, level: 1, parent: '' });
    const kids = dirs.filter((d) => path.dirname(d) === p).sort((x, y) => buckets.get(y).bytes - buckets.get(x).bytes);
    for (const k of kids.slice(0, 8)) {
      const av = buckets.get(k);
      out.push({ path: k, name: path.basename(k), files: av.files, bytes: av.bytes, level: 2, parent: p });
    }
  }
  return out;
}

/**
 * 扫出「今天有活动的目录」。
 *
 * 粒度还是两层（一级 = 项目，二级 = 项目里的子产出），只是归属改为在
 * **一次遍历**里算出来，规则见 itemsForDay。已导入的项目如果落在扫描根之外，
 * 下面单独补一遍，保证「导入了却不出现在今日进度」这种事不发生。
 */
async function collectToday() {
  const roots = workspaceRoots();
  // 顺手把「今天动过的每个文件」交给文件级账本：巡检本来就要 stat 一遍，
  // 再单独为了记轮次走一遍目录纯属白烧 IO。它只写一个很小的 json（见 lib/touches.js）。
  const seenFiles = [];
  const { buckets } = await scanTree(roots, 1, (abs, size, mtimeMs) => {
    seenFiles.push({ path: abs, size, mtimeMs });
  });
  if (seenFiles.length) {
    try { touchesLib.observeMany(seenFiles); } catch (_) { /* 记不上不影响账本 */ }
  }
  const day = activityLib.dayKey(new Date());
  const out = itemsForDay(buckets.get(day) || new Map(), roots);

  // 已导入的项目**一定要出现**，哪怕它今天只动了一个小文件。
  // 「导入」这个动作本身就是用户说「这是个项目」，不该被任何阈值顺手抹掉。
  const seen = new Set(out.map((x) => path.resolve(x.path)));
  for (const p of store.listProjects()) {
    const abs = path.resolve(p.path);
    if (seen.has(abs)) continue;
    if (!fs.existsSync(abs)) continue;
    // 它的父目录当根来扫，才能拿到「项目顶层那几个文件」的归属
    const { buckets: one } = await scanTree([path.dirname(abs)], 1);
    const v = (one.get(day) || new Map()).get(abs);
    if (!v) continue;
    out.push({ path: p.path, name: p.name, files: v.files, bytes: v.bytes, level: 1, parent: '' });
    seen.add(abs);
  }

  return out.slice(0, 80);
}

/**
 * 补记最近 N 天：账本只记「当天扫描那一刻」，软件没开的那几天就是空的。
 * 文件 mtime 不会骗人——它能证明「10 月 17 号动过哪几个文件」，
 * 所以这里反过来用 mtime 把缺的日子补上。
 *
 * 只补**账本里还没有的**（按 天 + 目录 判断），已经记过的绝不改写：
 * 老记录是当时扫的，比事后重算更准——同一个文件后来又改过，mtime 就跑到今天去了，
 * 重算只会让那天的数字变小，那是倒退，不是修正。
 */
async function backfillRecent(days = 7) {
  const roots = workspaceRoots();
  // 顺手补一遍文件级轮次的「底账」：这些文件以前没被记录过，第一次看见就是 1 轮。
  // 不补的话，卸载重装 / 换机器之后所有项目都显示「0 轮」，
  // 而界面上明明有一堆文件在动——看着像指标坏了。
  const seenFiles = [];
  const { buckets } = await scanTree(roots, days, (abs, size, mtimeMs) => {
    seenFiles.push({ path: abs, size, mtimeMs });
  });
  if (seenFiles.length) {
    try { touchesLib.observeMany(seenFiles); } catch (_) { /* 记不上不影响账本 */ }
  }
  let filled = 0;
  const daysDone = [];
  for (const [day, m] of buckets) {
    const have = new Set(activityLib.list(day).map((x) => path.resolve(x.path)));
    const items = itemsForDay(m, roots).filter((it) => !have.has(path.resolve(it.path)));
    if (!items.length) continue;
    const lastMs = items.reduce((mx, it) => Math.max(mx, (m.get(path.resolve(it.path)) || {}).lastMs || 0), 0);
    const at = new Date(lastMs || Date.now());
    if (activityLib.dayKey(at) !== day) continue;   // 账本按 at 那天入桶，别串天
    activityLib.recordMany(
      items.map((it) => ({ path: it.path, name: it.name, files: it.files, bytes: it.bytes, level: it.level, parent: it.parent })),
      at,
    );
    filled += items.length;
    daysDone.push(day);
  }
  return { days, filled, daysDone };
}

/**
 * 月历用的「项目根」索引（60 秒缓存）。
 *
 * 为什么月历不能直接用账本的目录名：账本记的是「扫描根下面第一、二层」，
 * 而 `~/Documents/AI项目` 是**分类夹**，不是项目。它一占就是十三格，
 * 整个月的横条全叫「AI项目」，这一屏也就答不了「这个月干了哪些项目」。
 * 认根的判据和右栏是同一套（`resolveProjectRoots`），两屏看到的必须是同一把尺子。
 *
 * 已导入项目也塞进来：它们可能在扫描根之外，也可能比认出来的根更深一档。
 * 这里**不删被包住的**——归属要的是「最深的那个根」。
 *
 * `deep` = 1 / 2 时再往里展开一层（见 `expandCalRoots`）：`行业研究` 这种大分类底下
 * 才是个个项目，按「大类」看永远只有一根横条，答不了「这天是里面的哪个项目在动」。
 *
 * **1 和 2 用的是同一套根**，差别只在标签（`deep=2` 时每行多带一个 `up` 上级名字）：
 * 两级都看得见，但一格仍然只算一个项目 —— 上级和下级各占一条会把同一批文件算两遍。
 */
let calBaseCache = null;               // { at, roots }  没展开的大类
const calRootsCache = new Map();       // deep(1/2) → { at, roots }
function calBaseRoots() {
  if (calBaseCache && Date.now() - calBaseCache.at < 60000) return calBaseCache.roots;
  const cand = [];
  for (const b of workspaceRoots()) {
    try { cand.push(...projectRootsOf(b)); } catch (_) { /* 这个根读不了就跳过 */ }
  }
  for (const p of store.listProjects()) {
    if (!p.path) continue;
    try { if (!fs.statSync(p.path).isDirectory()) continue; } catch (_) { continue; }
    cand.push(path.resolve(p.path));
  }
  const roots = [...new Set(cand)];
  calBaseCache = { at: Date.now(), roots };
  return roots;
}

/**
 * 「哪些文件夹各自算一格横条」这条规则的当前取值。
 *
 * 为什么要有这个：`~/Documents` 下面是「分类夹 → 项目夹 → 真项目」的套法，
 * 而真实目录里**中间那两层往往一个项目标记文件都没有**（`AI项目` 里没有
 * `package.json`，痕迹都在孙子那一层）。判据只能靠「里面有没有东西在动」，
 * 而「几个子目录才算一个分类夹」这件事没有唯一正确答案 —— 所以交给人调。
 *
 *   rounds        往下展开几层（1 = 只拆开自己，3 = `Documents → AI项目 → 行业研究`）
 *   minKids       至少几个有内容的子目录才拆（2 最松；调大就是「别拆得太碎」）
 *   noSplitMarked 带 `package.json`/`.git` 的不拆 —— 真项目拆开就是它自己的零件
 */
function calRule() {
  let c = {};
  try { c = store.readConfig() || {}; } catch (_) { c = {}; }
  const r = (c && c.calRule) || {};
  const int = (v, lo, hi, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= lo && n <= hi ? n : def;
  };
  return {
    rounds: int(r.rounds, 1, 4, 3),
    minKids: int(r.minKids, 2, 6, 2),
    noSplitMarked: r.noSplitMarked !== false,
    max: 400,
  };
}

const calRuleSig = (R) => [R.rounds, R.minKids, R.noSplitMarked ? 1 : 0].join(':');

function calProjectRoots(deep) {
  const base = calBaseRoots();
  if (!deep) return base;
  // 1 和 2 的根一模一样，共用一份缓存；标签在 merge 那层加。
  // key 里必须带规则签名：改了层数还命中旧缓存，人会以为「点了没反应」。
  const R = calRule();
  const key = '1|' + calRuleSig(R);
  const hit = calRootsCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.roots;
  const out = expandCalRoots(base, R);
  calRootsCache.set(key, { at: Date.now(), roots: out });
  return out;
}

/**
 * 这个根属于哪个「大类」——`deep=2` 那行前面的小字。
 *
 * 取**最长的那个大类根**（`行业研究` 之于 `行业研究/某投放项目…`）。
 * 自己就是大类（`生活区`、`灰产数据研究`）时回空 —— 再往上写就是
 * `AI项目`、`Documents` 这种分类夹，那不是「哪个方向」，是路径噪声。
 */
function calUpOf(rootAbs, deep) {
  const p = path.resolve(rootAbs);
  // 从**展开后**的根里找最长的祖先：只认 `calBaseRoots` 的话，`某投放项目` 的
  // 上级会被算成 `Documents` —— 那不是「哪个方向」，是路径噪声。
  const roots = calProjectRoots(deep || 1);
  let best = '';
  for (const b of roots) {
    if (p === b || !p.startsWith(b + path.sep)) continue;
    if (b.length > best.length) best = b;
  }
  if (!best) return '';
  // 爬到扫描根本身就别写了：`~/Documents` 不是分类，它是「全部」
  try {
    if (workspaceRoots().some((w) => path.resolve(w) === best)) return '';
  } catch (_) { /* 读不到根列表就照常回名字 */ }
  return path.basename(best);
}

/**
 * 把「大类」一层层展开到真项目：`Documents → AI项目 → 行业研究 → 某投放项目…`。
 *
 * 三条规矩，都是为了让「别太细」这条线站得住：
 *   1. **带项目标记的不拆**（`demonotes` 拆开就是 `public`、`lib`、`macos`，那是零件）。
 *   2. **父目录留着**。直接躺在它里面的文件（`行业研究/总览.md`）还是归它 ——
 *      只加子目录、不删父目录，`ownerOf` 取最深的那个根，天然就分对了。
 *   3. **几轮由人定**（`calRule().rounds`）。轮数就是「隔几层算一个项目」：
 *      1 轮停在 `AI项目` 那一层，3 轮才到 `行业研究/某投放项目…`。
 *
 * 判据比 `resolveProjectRoots` 松（不要求子目录本身是「项目」）：这里要的是
 * 「里面有哪些**文件夹**在动」，而研究资料、文档归档这些目录本来就没有标记文件。
 * 松归松，它**不能改数字**：展开只加根，归属仍取最深根，一格里不会出现两条同样的文件。
 */
function expandCalRoots(roots, rule) {
  const R = rule || calRule();
  const out = new Set(roots.map((r) => path.resolve(r)));
  let cur = [...out];
  for (let round = 0; round < R.rounds; round++) {
    const next = [];
    for (const r of cur) {
      if (R.noSplitMarked && hasProjMarker(r)) continue;   // 真项目，别拆成零件
      let kids = [];
      try { kids = childDirsOf(r).filter((k) => dirHasFiles(k.path, 0)); } catch (_) { continue; }
      // 只有一个子目录在动 = 那就是它自己的内容，展不展都一样，别多造一层
      if (kids.length < R.minKids || kids.length > 60) continue;
      for (const k of kids) {
        if (out.has(k.path)) continue;
        out.add(k.path);
        next.push(k.path);
      }
    }
    // 这一轮一个都没加（已经拆到底）就停，省掉剩下的空转
    if (!next.length || out.size >= R.max) break;
    cur = next;
  }
  const arr = [...out];
  return arr.length > R.max ? arr.slice(0, R.max) : arr;
}

/** 这个目录里（往下两层内）有文件吗。用来把空壳目录挡在粒度切换之外。 */
function dirHasFiles(dir, depth) {
  let ents;
  try { ents = dirents(dir); } catch (_) { return false; }
  for (const e of ents) {
    if (e.isFile() && !store.isIgnored(e.name)) return true;
  }
  if (depth >= 2) return false;
  for (const e of ents) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.')) continue;
    if (dirHasFiles(path.join(dir, e.name), depth + 1)) return true;
  }
  return false;
}

/**
 * 某个文件夹自己的项目根（项目日程选了文件夹时用）。
 *
 * **复用全局那套根再过滤，不要从 dir 重新认一遍**：从 `AI项目` 重新认会和
 * 从 `~/Documents` 认出来的不一样——同一个 `工具项目`，全局扫出来叫「工具项目」，
 * 从这里扫就成了「demonotes」。同一批文件换名字，比数字对不上更难解释。
 */
function scopedProjectRoots(dirAbs, deep) {
  const inside = calProjectRoots(deep).filter((r) => r === dirAbs || r.startsWith(dirAbs + path.sep));
  if (inside.length) return inside;
  // 这个目录本身不在根集合里。**要「具体到里面的项目」时现认一遍**：
  // 选了 `行业研究` 却因为它自己不是根而整块显示成一根横条，
  // 正好是这个开关要解决的那种情况。
  if (deep) {
    try {
      const self = path.resolve(dirAbs);
      const kids = projectRootsOf(self).map((x) => path.resolve(x)).filter((x) => x !== self);
      if (kids.length >= 2) return kids;
    } catch (_) { /* 读不了就退回它自己 */ }
  }
  // 目录本身就是个项目（或者根本没被认成任何项目的外层）时，把它自己当成一格
  return [dirAbs];
}

/**
 * 越界判断的统一口径：家目录，或任何**扫描根**（`workspaceRoots()`：
 * Documents/Desktop + 已导入项目的 group/父目录 + extraRoots——后两者常在外接盘上）。
 *
 * 为什么不能只认家目录：右栏那个「总文件夹」下拉的选项就是按 workspaceRoots 给的
 * （`folderChoices`），里面本来就有移动硬盘上的目录；下拉能选、接口拒收，
 * 用户看到的就是一条看不懂的 400。
 * 安全边界没有丢：扫描根是用户自己导入/配置出来的，不是「任意路径」；
 * 盘没插时 statSync 失败自然不算在界内。
 */
function inScanScope(abs) {
  const home = path.resolve(os.homedir());
  if (abs === home || abs.startsWith(home + path.sep)) return true;
  for (const r of workspaceRoots()) {
    if (abs === r || abs.startsWith(r + path.sep)) return true;
  }
  return false;
}

/**
 * 把 `?dir=` 夹成「扫描范围内的绝对路径」。
 *
 * 返回：`null` = 没指定（全部扫描根）/ 字符串 = 绝对路径 /
 *       `false` = 越界（不在家目录、也不在任何扫描根里）/ `'missing'` = 目录不在了。
 * 后两种要分开报：一个已导入项目被人改名或删掉之后，报「只能看扫描范围内的文件夹」
 * 会把人引到完全错误的方向（那里根本没有权限问题）。
 * 这个工具监听着 0.0.0.0（手机同 WiFi 要能连），不划边界等于把整块盘交出去。
 */
function scopeDirParam(v) {
  if (!v) return null;
  let abs;
  try { abs = path.resolve(v); } catch (_) { return false; }
  if (!inScanScope(abs)) return false;
  try { if (!fs.statSync(abs).isDirectory()) return 'missing'; } catch (_) { return 'missing'; }
  return abs;
}

/**
 * 整月扫一遍文件树，按「项目根」归日归项目。
 *
 * 为什么不拿账本凑：账本记的是「当时扫到的」，右栏（`/api/folder`）用的是
 * **现在扫到的**。同一件事两个数，用户只会得出「统计坏了」——他没法知道哪边对。
 * 10-23 实测：账本说 `行业研究` 160、树里是 146，`工具项目` 9 对 2。
 * 所以这一屏直接扫树，和右栏同一套 `ownerOf`，同一天的数字必然一致。
 *
 * 成本：一次遍历，和右栏请求同价（冷 0.9s / 热 0.2s）。整月只扫一遍——
 * 按天各扫一次要三十倍时间，那才是不能接受的。结果按 40 秒缓。
 *
 * `dir` 非空 = 只看那个文件夹（右栏上面那个「总文件夹」选择器）。
 */
function scanMonthTree(month, dir, deep) {
  const [y, mo] = String(month || '').split('-').map(Number);
  if (!y || !mo) return new Map();
  const from = new Date(y, mo - 1, 1).getTime();
  const to = new Date(y, mo, 1).getTime();
  const bases = dir ? [dir] : workspaceRoots();
  const roots = dir ? scopedProjectRoots(dir, deep) : calProjectRoots(deep);
  const rootSet = new Set(roots);

  // 归属按目录记账：一个目录下几百个文件只查一次（和 folderReport 同一手法）
  const ownerCache = new Map();
  const ownerOf = (fileAbs) => {
    const d = path.dirname(fileAbs);
    if (ownerCache.has(d)) return ownerCache.get(d);
    let best = '';
    for (const r of rootSet) {
      if (fileAbs !== r && !fileAbs.startsWith(r + path.sep)) continue;
      if (r.length > best.length) best = r;
    }
    ownerCache.set(d, best);
    return best;
  };

  const days = new Map();                      // day → Map(key → {files, bytes, mt[]})
  const bump = (day, key, size, mtime) => {
    let m = days.get(day);
    if (!m) days.set(day, (m = new Map()));
    const v = m.get(key) || { files: 0, bytes: 0, mt: [] };
    v.files += 1;
    v.bytes += size;
    // 文件的修改时刻也留一份：「这天换过 AI」时要靠它把当天切成几段（见 /api/ai）。
    // 已经 stat 过了，顺手存下不要钱；上限 2000 条，再多对分段也没意义。
    if (v.mt.length < 2000) v.mt.push(mtime);
    m.set(key, v);
  };

  const walk = (base, dir, depth) => {
    if (depth > 9) return;
    for (const e of dirents(dir)) {
      if (e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      const rel = abs.slice(base.length + 1);
      if (store.isIgnored(rel)) continue;
      if (e.isDirectory()) { walk(base, abs, depth + 1); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = fs.statSync(abs); } catch (_) { continue; }
      if (!st.size || st.mtimeMs < from || st.mtimeMs >= to) continue;   // 空文件不算干活

      const dk = activityLib.dayKey(new Date(st.mtimeMs));
      const owner = ownerOf(abs);
      // 没归到任何项目的文件，按「扫描根下第一层目录」兜底 —— 和以前同一个粒度。
      // 直接躺在扫描根里的文件（`~/Desktop/截屏.png`）归到根自己，
      // 否则 `rel.split(sep)[0]` 就是**文件名**，界面上会出现一条叫
      // 「截屏2026-10-23 14.43.35.png」的目录。
      const seg = rel.split(path.sep);
      const topDir = seg.length > 1 ? path.join(base, seg[0]) : base;
      const key = owner || ('loose:' + topDir);
      bump(dk, key, st.size, st.mtimeMs);
    }
  };
  for (const b of bases) {
    try { if (fs.statSync(b).isDirectory()) walk(b, b, 0); } catch (_) { /* 卷掉了，跳过 */ }
  }
  return days;
}

const monthScanCache = new Map();
function monthScanCached(month, dir, deep) {
  const key = month + '|' + (dir || '') + (deep ? '|deep' : '');
  const hit = monthScanCache.get(key);
  if (hit && Date.now() - hit.at < 40000) return hit.days;
  const days = scanMonthTree(month, dir, deep);
  monthScanCache.set(key, { at: Date.now(), days });
  if (monthScanCache.size > 12) monthScanCache.clear();
  return days;
}

/**
 * 把「这个月每天每个项目改了多少文件」并进「项目日历」。
 *
 * `store.monthCalendar` 只认**版本**：改了一整天文件、一个版都不收的那天，在日历上是空白。
 * 于是会出现「热力图二十多天有动静，项目日历只有一格」——看着像项目日历没修好，
 * 其实是它根本没接账本。日历那一屏（右栏）早就改成按文件说话了，这里跟上。
 *
 * 合并规则（不造任何假数字）：
 *   1. 文件按**项目根**归属（和右栏同一套 `ownerOf`），不再取「最外层目录」：
 *      层层包含的数字（`AI项目` ⊃ `灰产数据研究` ⊃ `下载缓存`）摊进格子就是
 *      三个「一万多」，而它们是同一批文件；
 *   2. 一个文件只归**最深的那个项目根**，所以每月每格的数字互不包含，加起来才对；
 *   3. 那天**已经有版本行**的项目不动它——版本带 +/~/- 明细，比只数文件更准；
 *   4. 认不出来是项目的目录单独一档 `kind:'dir'`，前端给中性色，
 *      **不算进「N 个项目」**——那不是项目，是还没认出来的工作目录。
 */
function mergeActivityIntoCalendar(cal, dir, deep) {
  const m = String(cal.month || '');
  const [y, mo] = m.split('-').map(Number);
  if (!y || !mo) return cal;
  const projects = store.listProjects();
  const known = new Map(projects.map((p) => [path.resolve(p.path), p]));
  const idRoot = new Map(projects.map((p) => [p.id, path.resolve(p.path)]));
  const days = cal.days || (cal.days = {});
  const loose = new Map();
  const pending = new Map();
  const scanned = monthScanCached(m, dir, deep);

  for (const [day, m2] of scanned) {
    const list = days[day] || (days[day] = []);
    const have = new Set(list.map((x) => x.id));       // 版本行优先
    for (const [key, v] of m2) {
      if (key.startsWith('loose:')) {
        const p = key.slice(6);
        const id = 'dir:' + p;
        if (have.has(id)) continue;
        const name = path.basename(p);
        list.push({
          id, path: p, name, files: v.files, versions: 0,
          added: 0, modified: 0, removed: 0, act: 1, kind: 'dir',
        });
        const o = loose.get(id) || { id, name, files: 0 };
        o.files += v.files;
        loose.set(id, o);
        continue;
      }
      const p = known.get(key);
      if (p) {
        if (have.has(p.id)) continue;
        list.push({
          id: p.id, name: p.name, files: v.files, versions: 0,
          added: 0, modified: 0, removed: 0, act: 1, kind: 'proj',
        });
        continue;
      }
      const id = 'proj:' + key;
      if (have.has(id)) continue;
      const up = deep >= 2 ? calUpOf(key, deep) : '';
      const row = {
        id, path: key, root: key, name: path.basename(key), files: v.files, versions: 0,
        added: 0, modified: 0, removed: 0, act: 1, kind: 'proj',
      };
      if (up) row.up = up;
      list.push(row);
      const o = pending.get(id) || { id, name: path.basename(key), root: key, files: 0, up };
      o.files += v.files;
      pending.set(id, o);
    }
    // 和 store.monthCalendar 同一个排法：按当天改动量降序
    list.sort((a, b) => (b.files - a.files) || String(a.name).localeCompare(String(b.name)));
  }

  // 图例要分两档：认出来但没导入的**项目**，和压根没认成项目的目录。
  // 都按月合计排序：图例只放得下几条，得先放这个月真干活的，不能按天序碰运气。
  cal.pending = [...pending.values()].sort((a, b) => b.files - a.files);
  cal.dirs = [...loose.values()].sort((a, b) => b.files - a.files);

  // 选了文件夹 = 只留它里面的东西。
  // `store.monthCalendar` 给的是**全部**已导入项目的版本行，它不知道「范围」这回事，
  // 不在这里滤掉的话，选了个小文件夹，格里还会冒出别处的项目。
  const inside = (p) => p === dir || p.startsWith(dir + path.sep);
  for (const day of Object.keys(days)) {
    let list = days[day];
    if (dir) {
      list = list.filter((x) => {
        if (x.path) return inside(x.path);
        const r = idRoot.get(x.id);
        return r ? inside(r) : false;
      });
    }
    // 每一行都补上「它的目录」：右栏要拿这个去查「这天具体改了哪些文件」。
    // 版本行原来没有路径（只有 id），少了这一步，悬停已导入项目的横条就是空的。
    for (const x of list) {
      if (!x.root) {
        const r = x.path || idRoot.get(x.id);
        if (r) x.root = r;
      }
      // 两级都看得见：每行挂上「它属于哪个大类」，前端画成 `行业研究 / 某投放项目…`。
      // **只加标签、不动数字**：上级和下级各占一条，同一批文件会被算两遍，
      // 那正是这套归属规则一开始要躲开的事。
      if (deep >= 2 && x.root && !x.up) {
        const up = calUpOf(x.root, deep);
        if (up) x.up = up;
      }
    }
    if (list.length) days[day] = list;
    else delete days[day];
  }
  if (dir) {
    cal.projects = (cal.projects || []).filter((p) => {
      const r = idRoot.get(p.id);
      return r ? inside(r) : false;
    });
  }
  return cal;
}

/**
 * 某天、某个目录里，具体改了哪些文件 —— 项目日程右栏那个「改动简介」。
 *
 * 只回答一件事：**这天这里动了什么**。给文件名、大小、时间、改了几轮，不给 diff：
 * diff 回答的是「这一版改了什么」，那是版本线的活；这里要的是「一眼看个大概」。
 *
 * 排序按「改了几轮」再按时间：同一个文件被反复改的排前面，那才叫工作量大。
 * 只走这一棵子树（一个项目通常几十到几千个文件），比整月扫树便宜得多，所以按天缓存。
 */
const detailCache = new Map();
function detailReport(dirAbs, day) {
  const wanted = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : activityLib.dayKey(new Date());
  const from = parseDayMs(wanted);
  const to = from + DAY_MS;
  const touched = touchesLib.read();
  const files = [];
  let total = 0;
  let bytes = 0;

  const walk = (d, depth) => {
    if (depth > 8) return;
    for (const e of dirents(d)) {
      if (e.isSymbolicLink()) continue;
      const abs = path.join(d, e.name);
      const rel = abs.slice(dirAbs.length + 1);
      if (store.isIgnored(rel)) continue;
      if (e.isDirectory()) { walk(abs, depth + 1); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = fs.statSync(abs); } catch (_) { continue; }
      if (!st.size || st.mtimeMs < from || st.mtimeMs >= to) continue;   // 空文件不算干活
      total += 1;
      bytes += st.size;
      const t = touched[abs];
      files.push({
        rel: path.relative(dirAbs, abs).split(path.sep).join('/'),
        size: st.size,
        mtime: st.mtimeMs,
        rounds: Array.isArray(t) ? (t[0] || 0) : 0,
      });
    }
  };
  walk(dirAbs, 0);
  files.sort((a, b) => (b.rounds - a.rounds) || (b.mtime - a.mtime));

  const p = store.listProjects().find((x) => path.resolve(x.path) === dirAbs);
  let versions = [];
  if (p) {
    try {
      versions = store.listVersions(p.id)
        .filter((v) => {
          if (!v.time) return false;
          const d = new Date(v.time);
          return !isNaN(d) && activityLib.dayKey(d) === wanted;
        })
        .map((v) => ({
          version: v.version,
          note: v.note || '',
          time: v.time,
          files: v.fileCount || (v.files || []).length,
          // 版本自带「相对上一版改了什么」，比按 mtime 数一遍准得多：
          // 老版本的文件 mtime 早就不是那天了，光看时间戳会得出「这天什么都没动」。
          counts: v.changed ? v.changed.counts : null,
          changes: v.changed ? v.changed.changes.slice(0, 40) : [],
          changeTotal: v.changed ? v.changed.changes.length : 0,
          who: v.who || null,
        }));
    } catch (_) { /* 版本读不出来不影响文件清单 */ }
  }

  // ---------------------------------------------------------------- 按 AI 切段
  //
  // 同一天里换过 AI 是常事（上午 Claude 写、下午 Cursor 改）。横条上那一行
  // **照旧只画一条、数字按总和给**（那回答的是「这天这个项目动了多少」），
  // 拆开看是点进当天之后的事 —— 所以这里算好分段，由前端那个开关决定要不要摊开。
  //
  // 切法：以当天的收版时刻为界。第 k 段 = (上一版时刻, 第 k 版时刻] 这段时间里
  // 改过的文件，归到第 k 版记录下的那个口径；最后一版之后的改动算在最后一段
  // （那一段一直延续到收工）。相邻两版口径相同就并成一段——一天收五版都是同一个
  // AI，分段却排出五行，那是噪音不是信息。
  //
  // 这样切出来的各段**加起来正好等于当天合计**：每个文件按 mtime 落进唯一一段。
  // 一天一个版都没收（只改文件没收版）就整段归到项目的当前口径，并标 nosnap。
  const segs = [];
  {
    const vs = versions.slice().sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    const keyOf = (v) => {
      const wa = (v.who && v.who.agent) || '';
      const wm = (v.who && v.who.model) || '';
      return wa + '\u0001' + wm;
    };
    const push = (who, from, to) => {
      const last = segs[segs.length - 1];
      const k = (who.agent || '') + '\u0001' + (who.model || '');
      if (last && last.key === k) {
        last.to = to;
        return last;
      }
      const s = {
        key: k, agent: who.agent || '', model: who.model || '',
        from, to, files: 0, bytes: 0, versions: [],
      };
      segs.push(s);
      return s;
    };
    if (vs.length) {
      let prevT = from;
      for (const v of vs) {
        const t = Date.parse(v.time);
        const s = push(v.who || {}, prevT, t);
        s.versions.push(v.version);
        prevT = t;
      }
      segs[segs.length - 1].to = to;                   // 最后一版之后到收工，算在最后一段
    } else {
      const wa = p ? (p.agentManual || p.agent || '') : '';
      const wm = p ? (p.modelManual || p.model || '') : '';
      segs.push({
        key: wa + '\u0001' + wm, agent: wa, model: wm,
        from, to, files: 0, bytes: 0, versions: [], nosnap: true,
      });
    }
    for (const f of files) {
      let i = segs.findIndex((s) => f.mtime <= s.to);
      if (i < 0) i = segs.length - 1;
      segs[i].files += 1;
      segs[i].bytes += f.size || 0;
      f.seg = i;                                       // 前端按段分组展示用
    }
  }

  // 头部那个「谁写的」用项目级口径（手填压过自动），不是当场重认一遍：
  // 当场认的会随目录里的痕迹文件变化，同一天刷新两次可能给出两个答案。
  let who = whoWrote(dirAbs);
  if (p) who = { agent: p.agentManual || p.agent || '', model: p.modelManual || p.model || '' };
  return {
    dir: dirAbs, day: wanted, name: path.basename(dirAbs),
    projectId: p ? p.id : '', registered: !!p,
    total, bytes, files: files.slice(0, 40),
    versions, agent: who.agent, model: who.model, segs,
  };
}

function detailReportCached(dirAbs, day) {
  const key = dirAbs + '|' + day;
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < 30000) return hit.rep;
  const rep = detailReport(dirAbs, day);
  detailCache.set(key, { at: Date.now(), rep });
  if (detailCache.size > 60) detailCache.clear();
  return rep;
}


// ---------------------------------------------------------------- 开发日志导出
//
// 「导出开发日志」要回答的是：**这段时间到底干了什么**。
// 所以它不是把某个接口的 JSON 存下来，而是把三样东西按天缝起来：
//   1. 改动 —— 每天每个项目动了几个文件，来自 scanMonthTree（和项目日程同一套数）；
//   2. 版本 —— 那天收了哪几版、说明、增删改，来自版本快照；
//   3. 工作日志 —— agent 自己在项目档案 `docs/<项目 id>/daily.md` 里写的「## 日志」条目。
//
// **一条硬规矩：改动数只摆一个口径。** 项目日程的横条对「那天收了版」的项目取的是
// 版本里的文件数（版本行优先，因为它带 +/~/- 明细），这里就直接用那一天的那一行的数，
// 不另算一遍。同一个日子，横条写 146、导出的日志写 132，用户只会认定导出坏了。
// 字节数**故意不给**：版本行里的 size 是整个快照的大小，「这天动了多少」拿不到，
// 摆出来就是第三把尺子，概览合计和分项必然对不上。
const DEVLOG_SPAN_MAX = 400;      // 一天一个日期头，再多就不是日志是一本书了
const DEVLOG_NAME_RE = /^开发日志-.+\.md$/;

/** 把查询参数收成 {from,to,dir}，返回 `{error}` 就是参数不对 */
function devlogQuery(from, to, dir) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const today = activityLib.dayKey(new Date());
  let a = ok(from) ? String(from) : '';
  let b = ok(to) ? String(to) : '';
  // 只给一个端点时，另一个补成同一天 —— 点「导出这天」只传一个比传两个更不容易错
  if (a && !b) b = a;
  if (b && !a) a = b;
  if (!a) { a = today.slice(0, 8) + '01'; b = today; }        // 默认：本月至今
  let d = null;
  if (dir) {
    d = scopeDirParam(dir);
    if (d === false) return { error: '只能看扫描范围内的文件夹（家目录或已导入的扫描位置）' };
    if (d === 'missing') return { error: '这个文件夹已经不在了（可能改名或删掉了）' };
  }
  if (a > b) { const t = a; a = b; b = t; }                     // 反了就翻过来，不报错
  const span = Math.round((parseDayMs(b) - parseDayMs(a)) / DAY_MS) + 1;
  if (span > DEVLOG_SPAN_MAX) return { error: `范围太长（${span} 天），一次最多 ${DEVLOG_SPAN_MAX} 天` };
  return { from: a, to: b, dir: d || null, span };
}

/** from/to 之间的每一个月（`YYYY-MM`），逐月扫树用 */
function devlogMonths(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const ey = Number(to.slice(0, 4));
  const em = Number(to.slice(5, 7));
  while (y < ey || (y === ey && m <= em)) {
    out.push(y + '-' + String(m).padStart(2, '0'));
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    if (out.length > 40) break;
  }
  return out;
}

const DEVLOG_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 日志里一行文字的卫生处理：折掉换行、压掉连续空白（markdown 的换行有语义） */
function mdLine(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}
/** 反引号包住的东西里不能再有反引号 */
function mdCode(s) {
  return '`' + mdLine(s).replace(/`/g, "'") + '`';
}

const devlogCache = new Map();
function devlogReport(from, to, dir) {
  const key = from + '|' + to + '|' + (dir || '');
  const hit = devlogCache.get(key);
  if (hit && Date.now() - hit.at < 30000) return hit.rep;
  const rep = buildDevlog(from, to, dir);
  devlogCache.set(key, { at: Date.now(), rep });
  if (devlogCache.size > 8) devlogCache.clear();
  return rep;
}

function buildDevlog(from, to, dir) {
  // ---- 1. 改动：逐月扫树，只留区间内的天
  const dayRows = new Map();          // day -> rows[]
  for (const m of devlogMonths(from, to)) {
    let cal;
    try { cal = mergeActivityIntoCalendar(store.monthCalendar(m), dir); }
    catch (_) { continue; }           // 某个月读不出来，不该让整份导出失败
    for (const [d, rows] of Object.entries(cal.days || {})) {
      if (d < from || d > to) continue;
      const cur = dayRows.get(d) || [];
      for (const x of rows) cur.push(x);
      dayRows.set(d, cur);
    }
  }

  // ---- 2. 版本：按天归到项目下
  const inside = (p) => !dir || p === dir || String(p).startsWith(dir + path.sep);
  const versByDay = new Map();        // day -> Map(projectId -> [v...])
  const projects = [];
  const regIds = new Set();           // 导入过的项目 id —— 没在里面的一律标「未导入」
  for (const p of store.listProjects()) {
    if (!inside(path.resolve(p.path))) continue;
    projects.push(p);
    regIds.add(p.id);
    let vs = [];
    try { vs = store.listVersions(p.id); } catch (_) { vs = []; }
    for (const v of vs) {
      if (!v.time) continue;
      const d = activityLib.dayKey(new Date(v.time));
      if (d < from || d > to) continue;
      let m2 = versByDay.get(d);
      if (!m2) versByDay.set(d, (m2 = new Map()));
      const arr = m2.get(p.id) || [];
      arr.push(v);
      m2.set(p.id, arr);
    }
  }

  // ---- 3. 工作日志：项目档案里 agent 自己写的那几行。按**项目 id** 归，不按名字
  //（`projects.json` 里真有同名项目，按名字归会串到一起）
  const logsByDay = new Map();        // day -> [{pid, project, time, text}]
  for (const p of projects) {
    let d;
    try { d = store.projdocs.readDaily(p); } catch (_) { continue; }
    for (const it of (d.log || [])) {
      if (!it || it.day < from || it.day > to) continue;
      const arr = logsByDay.get(it.day) || [];
      arr.push({ pid: p.id, project: p.name, time: it.time || '', text: it.text || '' });
      logsByDay.set(it.day, arr);
    }
  }

  // ---- 合计（按项目）：跨天累加，这就是「这个月它干了多少」
  const tot = new Map();
  let dayFiles = 0;
  let activeDays = 0;
  const days = [...dayRows.keys()].sort();
  for (const d of days) {
    const rows = dayRows.get(d) || [];
    if (rows.length) activeDays += 1;
    for (const x of rows) {
      dayFiles += x.files || 0;
      // `id` 必须一起带进聚合对象：下面判断「这是不是已导入的项目」全靠它。
      // 少了它，`regIds.has(undefined)` 永远假，整份日志会给每个项目都盖一个「未导入」。
      const o = tot.get(x.id) || { id: x.id, name: x.name, kind: x.kind || 'proj', files: 0, versions: 0, logs: 0 };
      o.files += x.files || 0;
      o.versions += x.versions || 0;      // 只用于排表，实际版本数下面按 manifest 重数
      tot.set(x.id, o);
    }
  }
  for (const m2 of versByDay.values()) {
    for (const [pid, arr] of m2) {
      const o = tot.get(pid);
      if (o) o.realVersions = (o.realVersions || 0) + arr.length;
    }
  }
  for (const arr of logsByDay.values()) {
    for (const it of arr) {
      const o = tot.get(it.pid);
      if (o) o.logs += 1;
    }
  }

  const list = [...tot.values()].sort((a, b) => b.files - a.files);
  const dirN = list.filter((x) => x.kind === 'dir').length;
  const projN = list.length - dirN;
  // 只数**项目**里没导入的。把 kind:'dir' 的也算进来，会写出「17 个项目（18 个未导入）」
  // 这种比总数还大的数 —— 一句话里两个数互相打架，用户只会觉得整份日志不可信。
  const unregN = list.filter((x) => x.kind !== 'dir' && !regIds.has(x.id)).length;
  const verN = [...versByDay.values()].reduce((s, m2) => s + [...m2.values()].reduce((n, a) => n + a.length, 0), 0);
  const logN = [...logsByDay.values()].reduce((s, a) => s + a.length, 0);
  const scopeName = dir ? path.basename(dir) : '全部文件夹';

  const out = [];
  out.push('# 开发日志 · ' + from + ' → ' + to, '');
  out.push('> Demonotes 自动汇总。文件改动按修改时间统计（和项目日程同一套数），'
    + '版本与说明来自版本快照，工作日志来自各项目的项目档案（`docs/<项目 id>/daily.md`）。  ');
  out.push('> 生成时间 ' + new Date().toLocaleString('zh-CN', { hour12: false })
    + ' · 范围 ' + scopeName + ' · 按日期升序', '');

  out.push('## 概览', '');
  out.push('- 覆盖 **' + (days.length ? Math.round((parseDayMs(to) - parseDayMs(from)) / DAY_MS) + 1 : 0)
    + ' 天**，其中 **' + activeDays + ' 天**有改动');
  // 和看板同一个说法：项目是项目、目录是目录，认出来但没导入的单独报个数。
  // 一律写成「N 个项目」正是那一屏一直在犯的毛病，导出没理由再犯一次。
  out.push('- 涉及 **' + projN + ' 个项目**'
    + (unregN ? '（' + unregN + ' 个未导入）' : '')
    + (dirN ? '、**' + dirN + ' 个**未认成项目的目录' : ''));
  out.push('- 合计 **' + dayFiles + ' 个文件次**' + (verN ? '，收了 **' + verN + ' 个版本**' : '')
    + (logN ? '，**' + logN + ' 条**工作日志' : ''));
  out.push('');
  if (list.length) {
    out.push('| 项目 | 文件次 | 版本 | 日志 |', '|---|---:|---:|---:|');
    for (const x of list.slice(0, 20)) {
      out.push('| ' + mdLine(x.name) + (regIds.has(x.id) ? '' : '（未导入）') + ' | ' + x.files + ' | '
        + (x.realVersions || 0) + ' | ' + x.logs + ' |');
    }
    if (list.length > 20) out.push('', '另有 ' + (list.length - 20) + ' 项未列出。');
    out.push('');
  }

  if (!days.length) {
    out.push('这段时间没有检测到任何文件改动。', '');
    return { text: out.join('\n'), name: devlogFileName(scopeName, from, to), stats: { days: 0, activeDays: 0, projN, dirN, files: 0, versions: verN, logs: logN } };
  }

  out.push('---', '');
  for (const d of days) {
    const rows = dayRows.get(d) || [];
    const vers = versByDay.get(d) || new Map();
    const logs = logsByDay.get(d) || [];
    const sum = rows.reduce((s, x) => s + (x.files || 0), 0);
    const dt = new Date(parseDayMs(d));
    out.push('## ' + d + ' ' + DEVLOG_WEEK[dt.getDay()], '');
    const bits = [sum + ' 个文件次'];
    const projRows = rows.filter((x) => x.kind !== 'dir');
    const dirRows = rows.filter((x) => x.kind === 'dir');
    if (projRows.length) bits.push(projRows.length + ' 个项目');
    if (dirRows.length) bits.push(dirRows.length + ' 个未导入目录');
    if (vers.size) bits.push('收了 ' + [...vers.values()].reduce((n, a) => n + a.length, 0) + ' 版');
    if (logs.length) bits.push(logs.length + ' 条日志');
    out.push(bits.join(' · '), '');

    // 先把这一天的日志按项目 id 分好，再跟着各项目那节一起吐。
    // 不能「先吐完所有项目、再回头插日志」—— 那样要么插错位置，要么全掉到文末。
    const logByPid = new Map();
    for (const it of logs) {
      const arr = logByPid.get(it.pid) || [];
      arr.push(it);
      logByPid.set(it.pid, arr);
    }
    const seenPid = new Set();

    for (const x of rows) {
      if (x.kind === 'dir') continue;
      seenPid.add(x.id);
      out.push('### ' + mdLine(x.name) + (regIds.has(x.id) ? '' : '（未导入）'), '');
      out.push('- 改动 ' + (x.files || 0) + ' 个文件');
      for (const v of (vers.get(x.id) || [])) {
        const c = v.changed;
        // `changed` 是 `{changes:[…], counts:{added,modified,removed}}`，
        // 数字在 counts 里，不在 changed 自己身上（这里原来写 c.added，写出三个 undefined）
        const n = c && c.counts;
        const cnt = n ? `（+${n.added} ~${n.modified} −${n.removed}）` : '';
        const note = v.note ? ' ' + mdLine(v.note) : '';
        out.push('- 版本 ' + mdCode(v.version) + note + cnt);
        const chs = (c && c.changes) || [];
        for (const ch of chs.slice(0, 8)) {
          const sym = ch.status === 'added' ? '+' : ch.status === 'removed' ? '−' : '~';
          out.push('  - ' + sym + ' ' + mdCode(ch.relPath));
        }
        if (chs.length > 8) out.push('  - …另有 ' + (chs.length - 8) + ' 处改动');
      }
      for (const it of (logByPid.get(x.id) || [])) {
        out.push('- 日志' + (it.time ? ' ' + mdCode(it.time) : '') + ' ' + mdLine(it.text));
      }
      out.push('');
    }
    // 那天只有日志、没有文件改动的项目（agent 写了几行但没存盘、或者改的东西在忽略目录里）
    for (const [pid, arr] of logByPid) {
      if (seenPid.has(pid)) continue;
      out.push('### ' + mdLine(arr[0].project), '');
      for (const it of arr) out.push('- 日志' + (it.time ? ' ' + mdCode(it.time) : '') + ' ' + mdLine(it.text));
      out.push('');
    }
    if (dirRows.length) {
      out.push('### 其他动过的目录', '');
      for (const x of dirRows) out.push('- ' + mdCode(x.name) + ' ' + (x.files || 0) + ' 个文件');
      out.push('');
    }
  }

  // ---- 事件档案：这段时间里「做过什么动作」——导入、搬走、删除、回滚、手写记录。
  //
  // 为什么非加这一段不可：项目一旦被移出/删掉，它就**不再是 store 里的项目**了，
  // 上面的版本、改动、日志三段全都看不见它。可「我把这个项目删了」本身是这段时间里
  // 真真切切发生的一件事，导出里查不到 = 历史断在这一刀上。
  // 这一节的数据来自统一日志，它跟项目的存亡无关，所以断不了。
  const events = journalLib.query({ from, to, dir: dir || '', limit: 2000, order: 'asc' });
  const struct = events.filter((e) => e.type !== 'version');
  if (struct.length) {
    out.push('---', '');
    out.push('## 事件档案（导入 / 搬移 / 删除 / 回滚 / 手写）', '');
    out.push(`> 来自统一日志，共 ${struct.length} 条。**这一段专挑上面正文里查不到的事**：`);
    out.push('> 项目一旦被移出或删掉，它就不再是「当前项目」，版本、改动、日志三段都看不见它，');
    out.push(`> 只有这份日志还记得它存在过。日志双份存放：软件数据目录一份，项目自己的 \`${journalLib.MIRROR_DIR}/\` 里一份。`, '');
    for (const e of struct) {
      const who = e.name ? `**${mdLine(e.name)}**　` : '';
      const detail = String((e.data && e.data.detail) || '').trim();
      out.push(`- ${e.day} ${journalLib.localHM(e.ts)} · [${journalLib.typeName(e.type)}] ${who}${mdLine(e.title)}`
        + (detail ? `　${mdLine(detail)}` : ''));
    }
    out.push('');
  }

  return {
    text: out.join('\n'),
    name: devlogFileName(scopeName, from, to),
    stats: { days: Math.round((parseDayMs(to) - parseDayMs(from)) / DAY_MS) + 1, activeDays, projN, dirN, files: dayFiles, versions: verN, logs: logN, events: struct.length },
  };
}

function devlogFileName(scopeName, from, to) {
  const safe = String(scopeName).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || '全部';
  return '开发日志-' + safe + '-' + from.replace(/-/g, '') + '-' + to.replace(/-/g, '') + '.md';
}


// ---------------------------------------------------------------- 文件夹视图
//
// 右栏那个「今天哪些项目有更新」原来是**一条目录树**：一级目录一行、它的子目录缩进
// 跟在后面。看 `~/Documents` 还行，因为一级就是「文件夹」；可一旦人真正关心的文件夹
// 在第二、三层（`Documents/AI项目/工具项目/demonotes`），看到的就全是
// `工具项目` 和 `工具项目/html编辑器` 这种空壳，真正在改的那个项目反而没露脸。
//
// 于是加了个「挑一个文件夹」的入口：选定之后，这一栏换成**那个文件夹里各项目的干活量**。
// 关键在「什么算一个项目」。
//
// 判据只有一条：**别把人往下带**。判错的两个方向代价不对称——
//   拆太细（把 src/ public/ 旧版/ 当项目）：用户得在一堆碎目录里找项目名，正是
//     他说的「太细了导致显示项目里的小文件夹去了」；
//   合太粗（把整个资料库算一个）：只是少看见点细节，还能往下选一层补回来。
// 所以宁粗勿细，具体规则见 resolveProjectRoots。

/**
 * 认定「这像个项目」的痕迹文件。
 *
 * `README.md` **故意不在里面**：`行业研究/` 下十六个报告每个都有 README，
 * `健康/` 的每个子目录也有。拿它当判据会把资料库炸成几十个项目，
 * 这是最典型的一种「太细」。
 *
 * `HANDOFF.md` 也不在：它是交接单，出现在「一堆项目的上级目录」里很正常
 * （`工具项目/HANDOFF.md`），把它当痕迹会让整个 `工具项目` 塌成一行。
 */
const PROJ_MARKERS = new Set([
  '.git', '.hg',
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
  'pyproject.toml', 'requirements.txt', 'setup.py', 'Cargo.toml', 'go.mod',
  'composer.json', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'codex.md',
  '.claude', '.workbuddy', '.cursor', '.cursorrules', '.obsidian', '.venv',
  'index.html',
]);

let direntCache = null;
/** readdir 在一个请求里会被问很多遍（认项目、再扫文件），按目录缓存一小会儿 */
function dirents(dir) {
  const now = Date.now();
  if (!direntCache) direntCache = new Map();
  const hit = direntCache.get(dir);
  if (hit && now - hit.at < 5000) return hit.list;
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { list = []; }
  direntCache.set(dir, { at: now, list });
  if (direntCache.size > 4000) direntCache.clear();
  return list;
}

/** 子目录（不跟软链、不数隐藏目录、按名字排序，保证每次结果一样） */
function childDirsOf(dir) {
  return dirents(dir)
    .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.'))
    .filter((e) => !store.isIgnored(e.name))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 这个目录自己带不带项目痕迹 */
function hasProjMarker(dir) {
  const names = new Set(dirents(dir).map((e) => e.name));
  for (const m of PROJ_MARKERS) if (names.has(m)) return true;
  return false;
}

const folderRootsCache = new Map();

/**
 * 「这个目录肚子里有项目吗」——容器的判据。
 *
 * 只看一层是不够的：`Documents/AI项目` 自己一个痕迹文件都没有，痕迹都在它的孙子那一层
 * （`AI项目/工具项目/Pangu爬虫/AGENTS.md`）。只数直接子目录的话，`~/Documents` 会被判成
 * 「一个项目」，然后整棵 21k 个文件合成一行 —— 比原来按目录列还糟。
 *
 * 所以：自己有痕迹（工作目录本身）算；
 * 自己没有、但下面**至少两处**各有痕迹的，也算（它是个分类目录）。
 * 阈值 2 是刻意的：只有一处带痕迹的多半是「项目 + 一个素材/导出目录」，
 * 那时它就该是一个项目，摊开会把项目名弄丢。
 */
function bearingProjects(dir) {
  if (hasProjMarker(dir)) return true;
  const kids = childDirsOf(dir);
  if (kids.length < 2) return false;
  let n = 0;
  for (const k of kids) {
    if (hasProjMarker(k.path) && (n += 1) >= 2) return true;
  }
  return false;
}

/**
 * 把一个文件夹拆成「里面有几个项目」。
 *
 * 三条规则，按顺序：
 *   1. **单子目录塌缩**：`工具项目/html编辑器` 里只有 `demonotes` 一个子目录，
 *      而 `demonotes` 自己带 `package.json` —— 真正干活的是里面那个。
 *      不塌缩的话，外面两层空壳会各自算一个项目，界面上就是两个 0 文件的空行。
 *   2. **容器下钻**：自己没有痕迹、但下面至少两处各自带痕迹，说明它是个分类目录
 *      （`AI项目` / `工具项目` / `项目`），逐个子目录摊开。
 *   3. 其余就地算一个项目。**带痕迹的不再往下拆** —— `资料下载-…` 有 AGENTS.md，
 *      它是工作目录本身，它下面那 15 个分类是它内部的分类，不是 15 个项目。
 *
 * **深度只走两层**（选定目录的下一层、下两层）。这条上限是被 `~/Documents` 逼出来的：
 * 放宽到四层的话，45 个一级目录会一路炸成几百个「项目」，撞上总数上限之后
 * 剩下的全被截掉，界面上还不知道自己被截了。两层刚好够表达
 * 「`Documents` → `AI项目` → `工具项目/*`」这种最常见的套法，
 * 再深的就只能自己往下选一层——反正选择器就是干这个的。
 */
function resolveProjectRoots(dirAbs, opts) {
  const maxDepth = (opts && opts.maxDepth) || 2;
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const abs = path.resolve(p);
    if (seen.has(abs)) return;
    seen.add(abs);
    out.push(abs);
  };

  const walk = (d, depth) => {
    if (out.length >= 60) return;
    const kids = childDirsOf(d);
    if (!kids.length) { add(d); return; }                 // 叶子目录，就是它自己

    // 1. 单子目录塌缩。**要放在深度判断前面**：`工具项目/html编辑器/demonotes`
    //    是一条「壳 → 壳 → 真项目」的链，中间那两层塌完已经到深度上限了，
    //    先判深度会把 `html编辑器` 这个空壳当成项目收下。
    //    连塌上限给 maxDepth + 3，防「a/b/c/d/e 一路单传」那种病态结构。
    if (kids.length === 1 && hasProjMarker(kids[0].path) && depth < maxDepth + 3) {
      walk(kids[0].path, depth + 1);
      return;
    }
    if (depth >= maxDepth) { add(d); return; }

    // 2. 容器下钻
    const selfMarked = hasProjMarker(d);
    const bearing = kids.filter((k) => bearingProjects(k.path));
    // 子目录多到 60 个以上就不再摊了：那种层级的目录是「分类的集合」，
    // 摊开也没人看，而且总数上限会把后面的一半直接截掉、界面上还看不出被截。
    const isContainer = !selfMarked && bearing.length >= 2 && kids.length <= 60;
    if (!isContainer) { add(d); return; }
    for (const k of kids) walk(k.path, depth + 1);
  };

  walk(dirAbs, 0);
  // 一个都没认出来（空文件夹、或者只剩被忽略的文件）时，退回「它自己就是那个项目」
  if (!out.length) out.push(path.resolve(dirAbs));
  return out.slice(0, 60);
}

/** 认项目的结果缓存一分钟：一次请求里会问好几遍，但目录结构也可能刚变 */
function projectRootsOf(dirAbs) {
  const abs = path.resolve(dirAbs);
  const hit = folderRootsCache.get(abs);
  if (hit && Date.now() - hit.at < 60000) return hit.roots;
  const roots = resolveProjectRoots(abs);
  folderRootsCache.set(abs, { at: Date.now(), roots });
  if (folderRootsCache.size > 200) folderRootsCache.clear();
  return roots;
}

/**
 * 可选的范围列表（给右栏那个下拉用）。
 *
 * 只放「一眼就知道是什么」的几档：全部 / 扫描根 / 根下面的分类目录 / 已导入项目。
 * 不把整棵树摊开当选项——四十多个目录全塞进下拉，跟没做选择器一样。
 */
function folderChoices() {
  const out = [{ path: '', name: '全部（按目录）', kind: 'all' }];
  const seen = new Set();
  const push = (o) => {
    if (seen.has(o.path)) return;
    seen.add(o.path);
    out.push(o);
  };
  for (const r of workspaceRoots()) {
    push({ path: r, name: path.basename(r), kind: 'root' });
    for (const k of childDirsOf(r)) {
      // 「够格单列一档」= 摊开之后至少有 3 个项目。这里直接调 resolveProjectRoots，
      // 不另写一套更便宜的近似判据：两套判据迟早会给出两个答案，用户在下拉里
      // 看到的「AI项目（11 个项目）」和点进去的数对不上，那种不一致最难解释。
      // 代价是打开下拉时多走几十次 readdir，几十毫秒，值得。
      let n = 0;
      try { n = resolveProjectRoots(k.path).length; } catch (_) { n = 0; }
      if (n >= 3) push({ path: k.path, name: k.name, kind: 'group', projects: n });
    }
  }
  for (const p of store.listProjects()) {
    if (!p.path) continue;
    try { if (!fs.statSync(p.path).isDirectory()) continue; } catch (_) { continue; }
    push({ path: p.path, name: p.name, kind: 'project' });
  }
  return out;
}

/** 'YYYY-MM-DD' → 那天零点（本地）。不用 `new Date(str)`：那个按 UTC 解析，会差一天 */
function parseDayMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return dayStart();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

const agentCache = new Map();
/** 谁写的、什么模型。识别一次要翻目录，缓存十分钟 */
function whoWrote(dirAbs) {
  const hit = agentCache.get(dirAbs);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit;
  let r = { agent: '', model: '' };
  try {
    const d = agentLib.detect(dirAbs);
    r = { agent: d.agent || '', model: d.model || '' };
  } catch (_) { /* 识别不出来就算了，界面不显示 */ }
  const v = { at: Date.now(), ...r };
  agentCache.set(dirAbs, v);
  if (agentCache.size > 300) agentCache.clear();
  return v;
}

/**
 * 一层薄缓存（40 秒）。
 *
 * 这个接口要真的扫一遍目录——全量 `~/Documents` 三百多毫秒到一秒。
 * 右栏现在是**默认视图**，点日历换一天就会调它一次；不缓存的话连着翻几天
 * 每一格都要等一秒。40 秒足够盖住「来回点几天对比」这种用法，
 * 又短到不会让「刚改完文件回来看」看到旧数（何况轮次账本本来也是半小时一轮）。
 */
const folderCache = new Map();
function folderReportCached(dirAbs, day) {
  const key = (dirAbs || '') + '|' + (day || '');
  const hit = folderCache.get(key);
  if (hit && Date.now() - hit.at < 40000) return { ...hit.rep, cached: true };
  const rep = folderReport(dirAbs, day);
  folderCache.set(key, { at: Date.now(), rep });
  if (folderCache.size > 40) folderCache.clear();
  return rep;
}

/**
 * 某个文件夹里，各项目干了多少活。
 *
 * 口径：
 *   - `dayFiles/dayBytes`：**所选那天**这个项目改了文件（按文件 mtime 归日，
 *     和活动账本同一套本地时区）；
 *   - `winFiles/winDays`：窗口内（至少最近 7 天）的合计，用来在提示里给一句
 *     「近 7 天有几天在动」——只看一天，「今天改了 3 个文件」说明不了工作量；
 *   - `rounds/churned`：来自 lib/touches.js 的文件级轮次。`rounds / files`
 *     就是「平均每个文件被改了几遍」，>1 就是在来回改。
 *
 * 一个文件只归**最深的那个项目根**：`工具项目` 和 `工具项目/demonotes`
 * 同时被认出来时，里面的文件不能两边都算（那正是 build 45 翻倍的老毛病）。
 */
function folderReport(dirAbs, day) {
  const t0 = Date.now();
  const wantedDay = /^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))
    ? String(day)
    : activityLib.dayKey(new Date());
  const dayMs = parseDayMs(wantedDay);
  // 窗口至少覆盖最近 7 天，同时必须盖住所选那天（可能是一周多以前）
  const fromMs = Math.min(dayMs, dayStart() - 6 * DAY_MS);

  // `dirAbs` 为空 = 「全部扫描根」：右栏默认就是这个口径（今天哪些项目在动），
  // 不指定文件夹也要按项目算。否则默认会退回目录树，等于没改。
  const multi = !dirAbs;
  const bases = multi ? workspaceRoots() : [path.resolve(dirAbs)];
  // 每个根各自认项目，然后去掉「被别的项目根包住」的那些——
  // `~/Documents` 认出来的 `AI项目/健康` 和 `~/Desktop` 认出来的东西不可能重叠，
  // 但如果将来有重叠（比如把一个已导入项目的父目录也加进扫描根），外层优先。
  const cand = [];
  for (const b of bases) {
    try { cand.push(...projectRootsOf(b)); } catch (_) { /* 这个根读不了就跳过 */ }
  }
  const roots = [];
  for (const r of cand.slice().sort((a, b) => a.length - b.length)) {
    if (roots.some((o) => r === o || r.startsWith(o + path.sep))) continue;
    if (!roots.includes(r)) roots.push(r);
  }
  const rootSet = new Set(roots);
  const touched = touchesLib.read();

  const blank = () => ({
    dayFiles: 0, dayBytes: 0, dayLast: 0,
    winFiles: 0, winBytes: 0, winLast: 0,
    days: new Set(), rounds: 0, churned: 0, maxRounds: 0, tracked: 0,
  });
  const acc = new Map();                       // 项目路径 → 统计；'' = 直属文件
  const dirsScanned = { n: 0 };

  // 归属：从文件往上找最近的、自己认出来的项目根。用缓存表按目录记忆，
  // 一个目录下几百个文件只查一次。
  const ownerCache = new Map();
  const ownerOf = (fileAbs) => {
    const d = path.dirname(fileAbs);
    if (ownerCache.has(d)) return ownerCache.get(d);
    let best = '';
    for (const r of rootSet) {
      if (fileAbs !== r && !fileAbs.startsWith(r + path.sep)) continue;
      if (r.length > best.length) best = r;
    }
    ownerCache.set(d, best);
    return best;
  };

  const walk = (base, dir, depth) => {
    if (depth > 9) return;
    dirsScanned.n += 1;
    for (const e of dirents(dir)) {
      if (e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      const rel = abs.slice(base.length + 1);
      if (store.isIgnored(rel)) continue;
      if (e.isDirectory()) { walk(base, abs, depth + 1); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = fs.statSync(abs); } catch (_) { continue; }
      if (!st.size || st.mtimeMs < fromMs) continue;   // 空文件不算干活

      const key = ownerOf(abs);
      const a = acc.get(key) || (acc.set(key, blank()), acc.get(key));
      const dk = activityLib.dayKey(new Date(st.mtimeMs));

      a.winFiles += 1;
      a.winBytes += st.size;
      if (st.mtimeMs > a.winLast) a.winLast = st.mtimeMs;
      a.days.add(dk);
      if (dk === wantedDay) {
        a.dayFiles += 1;
        a.dayBytes += st.size;
        if (st.mtimeMs > a.dayLast) a.dayLast = st.mtimeMs;
      }
      const t = touched[abs];
      if (Array.isArray(t) && t.length >= 3) {
        const r = t[0] || 0;
        a.tracked += 1;
        a.rounds += r;
        if (r > 1) a.churned += 1;
        if (r > a.maxRounds) a.maxRounds = r;
      }
    }
  };
  for (const b of bases) {
    try {
      if (fs.statSync(b).isDirectory()) walk(b, b, 0);
    } catch (_) { /* 卷掉了 / 没权限，跳过这个根 */ }
  }

  const known = new Map(store.listProjects().map((p) => [path.resolve(p.path), p]));
  const rows = roots.map((r) => {
    const a = acc.get(r) || blank();
    const p = known.get(r);
    const who = whoWrote(r);
    // rel 要给足上下文：多根模式下同名目录很多（两个 `灰产数据研究`、两个 `行业研究`），
    // 只显示 basename 会出现两行一模一样的名字，用户没法分辨。
    const home = bases.find((b) => r === b || r.startsWith(b + path.sep)) || bases[0];
    const rel = home && r !== home
      ? path.relative(home, r).split(path.sep).join('/')
      : path.basename(r);
    return {
      path: r,
      name: path.basename(r),
      rel: rel || path.basename(r),
      registered: !!p,
      projectId: p ? p.id : '',
      dayFiles: a.dayFiles,
      dayBytes: a.dayBytes,
      dayLast: a.dayLast || null,
      winFiles: a.winFiles,
      winBytes: a.winBytes,
      winLast: a.winLast || null,
      activeDays: a.days.size,
      rounds: a.rounds,
      churned: a.churned,
      maxRounds: a.maxRounds,
      tracked: a.tracked,
      // 平均每个文件被改了几遍：1 = 一遍过，>1 = 在来回改。
      // **分母只能用「有轮次记录的文件数」**，不能用 winFiles：
      // 轮次账是软件开着的时候一轮一轮记下来的，窗口里那些老文件压根没有记录，
      // 拿总数当分母会把它稀释成一个恒小于 1 的数——那个数没有意义（更像「覆盖率」），
      // 却会被读成「改得不多」。分母不对，指标就是假的。
      churn: a.tracked ? Number((a.rounds / a.tracked).toFixed(2)) : 0,
      agent: who.agent,
      model: who.model,
    };
  });

  // 直属在所选目录里的散文件（比如 `AI项目/` 根上那几个 md）。
  // 它们不属于任何项目，但不能装作没有——不然「合计」和加起来对不上。
  const loose = acc.get('') || blank();

  rows.sort((x, y) => (y.dayFiles - x.dayFiles) || (y.winBytes - x.winBytes) || x.name.localeCompare(y.name));
  const alive = rows.filter((r) => r.winFiles > 0);

  return {
    dir: multi ? '' : bases[0],
    name: multi ? '全部' : (path.basename(bases[0]) || bases[0]),
    day: wantedDay,
    fromMs,
    ms: Date.now() - t0,
    scanned: dirsScanned.n,
    projects: alive,
    quiet: rows.length - alive.length,          // 窗口内一点没动的项目，只报个数
    loose: { dayFiles: loose.dayFiles, dayBytes: loose.dayBytes, winFiles: loose.winFiles },
    totals: {
      projects: alive.length,
      all: rows.length,
      dayFiles: alive.reduce((s, r) => s + r.dayFiles, loose.dayFiles),
      dayBytes: alive.reduce((s, r) => s + r.dayBytes, loose.dayBytes),
      winFiles: alive.reduce((s, r) => s + r.winFiles, loose.winFiles),
      rounds: alive.reduce((s, r) => s + r.rounds, 0),
      churned: alive.reduce((s, r) => s + r.churned, 0),
      tracked: alive.reduce((s, r) => s + r.tracked, 0),
    },
  };
}

/**
 * 跑一次检查：写账本，并对「已导入的项目」补一条 daily 日志（给 AI 看的那份）。
 *
 * 返回 { day, items, registered }。items 里每个都带上「今天第几次」「最近一次时间」，
 * 这些只有账本知道——markdown 里存不住累计计数。
 */
async function runActivityScan() {
  const now = new Date();
  const items = await collectToday();
  const known = new Map(store.listProjects().map((p) => [path.resolve(p.path), p]));

  // 一次落盘。逐个 record() 的话十几个目录就是十几次「整份文件读+写」——
  // 账本现在永久保留、逐年变大，那样每半小时要写几十 MB 的盘，没必要。
  const writes = activityLib.recordMany(
    items.map((it) => ({
      path: it.path, name: it.name, files: it.files, bytes: it.bytes, level: it.level, parent: it.parent,
    })),
    now,
  );

  const recorded = items.map((it, i) => {
    const { entry, changed } = writes[i] || { entry: {}, changed: false };
    const p = known.get(path.resolve(it.path));
    let logged = false;
    // 只在**真的又有改动**时刷新日志行。
    // 不这样的话每 30 分钟一次的巡检会把时间戳一直顶到「刚刚」，
    // 日志里那条看着就像「刚刚才动过」，纯属自欺。
    if (p && changed) {
      try {
        store.projdocs.ensureDaily(p);
        store.projdocs.upsertTodayLog(
          p, `今日更新 第 ${entry.count} 次 · ${entry.files} 个文件 · ${fmtBytes(entry.bytes)}`, now,
        );
        logged = true;
      } catch (_) { /* 日志写不进去不影响账本 */ }
    }
    return {
      path: it.path,
      name: it.name,
      files: entry.files,
      bytes: entry.bytes,
      count: entry.count,
      lastAt: entry.lastAt,
      level: it.level || 1,
      parent: it.parent || '',
      changed,
      registered: !!p,
      projectId: p ? p.id : '',
      logged,
    };
  });

  return { day: activityLib.dayKey(now), at: now.toISOString(), items: recorded };
}

async function handleApi(req, res, u) {
  const seg = u.pathname.split('/').filter(Boolean); // ['api', ...]
  const rest = seg.slice(1);
  const method = req.method;

  // GET /api/state  —— 给前端拿端口等信息
  if (rest[0] === 'state' && method === 'GET') {
    return json(res, 200, {
      appPort: APP_PORT,
      previewPort: PREVIEW_PORT,
      home: store.HOME,
      backend: watcher.backend,
      debounceMs: cfg.debounceMs,
      inboxDir: store.inboxDir(),
      exportDir: store.exportDir(),
      version: VERSION,
      maxFileSize: cfg.maxFileSize || store.MAX_FILE_SIZE,
    });
  }

  // GET /api/events —— SSE 长连接，新版本一生成就推过来（前端不再轮询）
  if (rest[0] === 'events' && method === 'GET') {
    openSse(req, res);
    return; // 连接保持打开，绝不能走 json() 把它 end 掉
  }

  // GET /api/board —— 中台看板：跨项目总览一次拿全
  if (rest[0] === 'board' && method === 'GET') {
    return json(res, 200, store.board({ isWatching: (id) => watcher.isWatching(id) }));
  }

  // GET /api/series?days=30 —— 逐日序列，给「实时仪表盘」模板供数。
  // 和 board 分开：board 是「现在什么样」，series 是「这几十天怎么走过来的」，
  // 两者的读取频率差很远（board 跟着 SSE 刷，series 只在换窗口 / 手动刷新时拉）。
  if (rest[0] === 'series' && method === 'GET') {
    return json(res, 200, store.series(u.searchParams.get('days')));
  }

  // GET /api/cal?month=2026-10 —— 按月取「每天每个项目改了多少文件」，给「项目日历」模板供数。
  //
  // 为什么不复用 series：series 的窗口是「最近 N 天」，只能往回看 120 天，
  // 而且它只数版本数、不数文件。日历要能翻到任意一个月，也要知道那天动了几个文件。
  // 口径（去重文件数 / 第一版整份算动过）写在 store.monthCalendar 头上。
  // GET /api/cal/rule?dir=&deep= —— 「按现在这套规则，会分成几条横条、都叫什么」
  //
  // 规则那条栏要的是**改一个数就能立刻看见后果**，而不是保存、刷新、再数一遍。
  // 这里只回名字和总数，不扫文件 —— 真正的统计留在 /api/cal。
  // 必须排在 /api/cal 之前：`rest[0]` 都是 'cal'，先匹配到月历分支就再也进不了这里。
  if (rest[0] === 'cal' && rest[1] === 'rule' && method === 'GET') {
    try {
      const dir = scopeDirParam(u.searchParams.get('dir'));
      if (dir === false) return json(res, 400, { error: '只能看扫描范围内的文件夹（家目录或已导入的扫描位置）' });
      if (dir === 'missing') return json(res, 404, { error: '这个文件夹已经不在了（可能改名或删掉了）' });
      const dv = Number(u.searchParams.get('deep'));
      const deep = dv === 2 ? 2 : (dv === 1 ? 1 : 0);
      const roots = deep
        ? (dir ? scopedProjectRoots(dir, deep) : calProjectRoots(deep))
        : (dir ? [dir] : calBaseRoots());
      const base = dir ? path.dirname(dir) : '';
      const rows = roots.map((r) => ({
        name: path.basename(r),
        rel: (base && r.startsWith(base + path.sep)) ? r.slice(base.length + 1) : r,
      })).sort((a, b) => a.rel.localeCompare(b.rel));
      return json(res, 200, {
        rule: calRule(), deep, dir: dir || '',
        count: rows.length,
        rows: rows.slice(0, 80),
      });
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  if (rest[0] === 'cal' && method === 'GET') {
    try {
      // `dir` = 只看这个文件夹（右栏那个「总文件夹」选择器）。不给就是全部扫描根。
      const dir = scopeDirParam(u.searchParams.get('dir'));
      if (dir === false) return json(res, 400, { error: '只能看扫描范围内的文件夹（家目录或已导入的扫描位置）' });
      if (dir === 'missing') return json(res, 404, { error: '这个文件夹已经不在了（可能改名或删掉了）' });
      // 版本 + 文件改动一起给：只看版本的话，改了一整天没收版的日子是空白格子。
      // `deep`：0 按大类 / 1 具体项目 / 2 具体项目 + 挂上大类名（两级都看得见）。
      // 1 和 2 的分组完全相同，只有标签不一样 —— 所以数字必须一样。
      const dv = Number(u.searchParams.get('deep'));
      const deep = dv === 2 ? 2 : (dv === 1 ? 1 : 0);
      const cal = mergeActivityIntoCalendar(store.monthCalendar(u.searchParams.get('month')), dir, deep);
      cal.dir = dir || '';
      cal.deep = deep;
      return json(res, 200, cal);
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  // GET /api/detail?dir=&day= —— 那天那个目录里具体改了哪些文件（项目日程右栏用）
  if (rest[0] === 'detail' && method === 'GET') {
    const dir = scopeDirParam(u.searchParams.get('dir'));
    if (dir === false) return json(res, 400, { error: '只能看扫描范围内的文件夹（家目录或已导入的扫描位置）' });
    if (dir === 'missing') return json(res, 404, { error: '这个文件夹已经不在了（可能改名或删掉了）' });
    if (!dir) return json(res, 400, { error: '缺 dir' });
    try {
      return json(res, 200, detailReportCached(dir, u.searchParams.get('day')));
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  // ---------------------------------------------------------------- 开发日志导出
  //
  // GET  /api/devlog?from=&to=&dir=   —— 生成正文，**不落盘**（专用看板拿它做预览）
  // POST /api/devlog {from,to,dir}    —— 生成并写进导出目录
  // GET  /api/devlog/list             —— 导出目录里已经导过的那几份
  //
  // 为什么不「预览时先写一份临时文件」：预览会跟着输入框一直变，
  // 每变一次就往用户的导出目录里丢一个文件，那不是导出是垃圾场。
  // ---------------------------------------------------------------- 统一日志
  //
  // 全站共用的那一份「发生过什么」：导入 / 收版 / 回滚 / 搬走 / 删除 / 手写记录。
  // 开发日志、日历、项目日程、日志页都从这里取数 —— 各自去算一套必然对不上，
  // 最后变成「日历说这天干了活，导出里却查不到」。
  // 「谁做的这个项目 / 用的什么模型」——会话账本这一路的三个接口。
  // 界面右下角那格的数据从这里来，详见 lib/sessions.js 的说明。
  //   GET  /api/who/status  索引状态：什么时候建过、认到多少会话文件、认出多少项目
  //   GET  /api/who/detail    单个项目的模型分布（明细弹窗用）
  //   GET  /api/who/timeline  单个项目的工作进程：每天哪些模型、干了什么、多少量
  //   POST /api/who/rescan    重查账本并重认全部项目（force=true 连索引一起重来）
  if (rest[0] === 'who') {
    if (rest[1] === 'status' && method === 'GET') {
      const idx = sessionsLib.readIndex();
      const all = store.listProjects();
      const map = sessionsLib.lookupQuick(all.map((p) => ({ id: p.id, path: p.path })));
      return json(res, 200, {
        builtAt: idx.builtAt || '',
        files: Object.keys(idx.files || {}).length,
        matched: map.size,
        projects: all.length,
        sources: sessionsLib.SOURCES.map((s) => ({ id: s.id, dir: s.dir, exists: fs.existsSync(s.dir) })),
      });
    }

    if (rest[1] === 'detail' && method === 'GET') {
      const pid = u.searchParams.get('pid') || '';
      const one = store.listProjects().filter((p) => p.id === pid);
      if (!one.length) return json(res, 404, { error: '项目不存在' });
      const map = sessionsLib.lookupQuick(one.map((p) => ({ id: p.id, path: p.path })));
      return json(res, 200, {
        hit: map.get(pid) || null,
        doc: whodoc.readWhoDoc(one[0].path),
        docPath: whodoc.docPath(one[0].path),
      });
    }

    // 工作进程时间线：这个项目每天用哪些模型、干了什么、多少量。
    // 扫日志要几百毫秒，所以结果按项目缓存，索引没变就直接用旧的。
    if (rest[1] === 'timeline' && method === 'GET') {
      const pid = u.searchParams.get('pid') || '';
      const one = store.listProjects().filter((p) => p.id === pid);
      if (!one.length) return json(res, 404, { error: '项目不存在' });
      try {
        const r = timelineLib.timeline(one[0], { pid, force: u.searchParams.get('force') === '1' });
        const days = Number(u.searchParams.get('days')) || 14;
        return json(res, 200, { ...r, days: r.days.slice(0, days), total: r.days.length });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (rest[1] === 'rescan' && method === 'POST') {
      const b = await body(req);
      try {
        const r = store.whoFromSessions({ force: !!b.force });
        return json(res, 200, { ok: true, ...r });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
  }

  if (rest[0] === 'journal') {
    if (rest[1] === 'status' && method === 'GET') {
      const st = journalLib.stats();
      const mirrors = [];
      for (const p of store.listProjects()) {
        if (!p.path) continue;
        const f = path.join(p.path, journalLib.MIRROR_DIR, journalLib.MIRROR_JSONL);
        let lines = 0;
        try { lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((x) => x.trim()).length; } catch (_) { lines = 0; }
        mirrors.push({ id: p.id, name: p.name, dir: p.path, exists: lines > 0, events: lines });
      }
      return json(res, 200, { ...st, mirrors, mirrorDirName: journalLib.MIRROR_DIR, mirrorFile: journalLib.MIRROR_JSONL, mirrorDoc: journalLib.MIRROR_MD });
    }

    // 从项目里的镜像捞回主账。什么时候会用：换机器只带了项目文件夹、数据目录被清。
    if (rest[1] === 'repair' && method === 'POST') {
      try {
        const dirs = journalCandidateDirs();
        // 异步版：候选里有云盘/外置盘路径，同步版会把事件循环摁死
        const r = await journalLib.repairFromMirrorsAsync(dirs);
        return json(res, 200, { ok: true, ...r, candidates: dirs.length });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (rest[1] === 'dirs' && method === 'GET') {
      return json(res, 200, { dirs: journalLib.knownDirs(Number(u.searchParams.get('limit')) || 300) });
    }

    if (!rest[1] && method === 'GET') {
      const sp = u.searchParams;
      const today = activityLib.dayKey(new Date());
      const day = sp.get('day') || '';
      const from = day || sp.get('from') || '';
      const to = day || sp.get('to') || '';
      const rows = journalLib.query({
        from, to, day,
        dir: sp.get('dir') || '',
        pid: sp.get('pid') || '',
        type: sp.get('type') || '',
        q: sp.get('q') || '',
        limit: sp.get('limit') || 500,
        order: sp.get('order') || 'desc',
      });

      // 把「哪天哪个目录动了多少」的活动账本也合成进来，让一条时间线能答两个问题。
      // 它和事件的区别：事件是「人/软件做了一件事」，活动是「文件自己变了多少」。
      // 两边合不到一个文件里（活动是累计计数、一天翻写几十次，事件是追加流水），
      // 但在**看**的时候必须同屏，否则「这天到底干了没有」还是得开两个页面对。
      //
      // 合成出来的条目要**跟着上面的筛选条件一起过滤**：点了「只看删除」却冒出一堆
      // 改动行，用户只会以为筛选坏了。
      let touches = [];
      let touchHidden = 0;
      const typeFilter = String(sp.get('type') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const wantTouch = !typeFilter.length || typeFilter.includes('touch');
      const dirFilter = sp.get('dir') ? path.resolve(String(sp.get('dir'))) : '';
      const qText = String(sp.get('q') || '').trim().toLowerCase();
      const TOUCH_PER_DAY = 8;   // 一天动几十个目录时只摆最大的 8 个，其余报个数
      if (wantTouch && sp.get('merge') !== '0' && (from || to)) {
        const d = new Date(from || today);
        const end = new Date(to || (day || today));
        d.setHours(0, 0, 0, 0);
        end.setHours(0, 0, 0, 0);
        const span = Math.round((end - d) / 86400000);
        // 跨度太大就别做：一天一次全账本遍历，一年就是 365 次读盘，界面会卡住。
        if (span >= 0 && span <= 62) {
          const cur = new Date(d);
          while (cur <= end) {
            const key = activityLib.dayKey(cur);
            let list = activityLib.list(key);
            if (dirFilter) {
              list = list.filter((it) => it.path === dirFilter || it.path.startsWith(dirFilter + path.sep));
            }
            if (qText) list = list.filter((it) => String(it.name || '').toLowerCase().includes(qText)
              || it.path.toLowerCase().includes(qText));
            list.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || (b.files || 0) - (a.files || 0));
            touchHidden += Math.max(0, list.length - TOUCH_PER_DAY);
            for (const it of list.slice(0, TOUCH_PER_DAY)) {
              touches.push({
                id: `touch:${key}:${it.path}`,
                ts: it.lastAt || `${key}T00:00:00.000Z`,
                day: key,
                type: 'touch',
                pid: it.projectId || '',
                name: it.name,
                dir: it.path,
                title: `改动 ${it.files} 个文件 · 第 ${it.count} 次`,
                data: { files: it.files, bytes: it.bytes, count: it.count,
                  detail: `${(it.bytes / 1048576).toFixed(1)}MB · 当天第 ${it.count} 次` },
                virtual: true,
              });
            }
            cur.setDate(cur.getDate() + 1);
          }
        }
      }
      const events = rows.concat(touches)
        .sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
      return json(res, 200, {
        from, to, day, events,
        total: events.length,
        real: rows.length,
        virtual: touches.length,
        // 一天动几十个目录时，剩下的在这里报个数，别默默吞掉让人以为只有这么多
        virtualHidden: touchHidden,
        types: journalLib.TYPES,
      });
    }

    if (!rest[1] && method === 'POST') {
      // 手写一条。所有的自动写入都在各自动作里埋好了，这里是给用户「补一句」用的。
      const b = await body(req);
      const text = String(b.text || '').trim();
      if (!text) return json(res, 400, { error: '没写内容' });
      const dir = String(b.dir || '').trim();
      const evt = journalLib.add({
        type: 'note',
        pid: String(b.pid || ''),
        name: b.name ? String(b.name) : (dir ? path.basename(path.resolve(dir)) : ''),
        dir: dir || '',
        title: text,
        data: { detail: '', by: 'user' },
      });
      return json(res, 200, { ok: true, event: evt });
    }
  }

  // ---------------------------------------------------------------- 快照瘦身
  //
  // 「把历史版本里复制出来的文件副本删掉，只留小文本」。以前收版是真复制一份，
  // 一个 11GB 的项目就能让数据目录跟着涨 11GB。这个接口让用户能立刻把空间要回来，
  // 不用等下次启动。
  if (rest[0] === 'snapshots' && rest[1] === 'slim' && method === 'POST') {
    const b = await body(req).catch(() => ({}));
    const pid = typeof b.pid === 'string' && b.pid ? b.pid : null;
    const r = store.slimSnapshots({ only: pid });
    if (!r.errors.length && r.versions) {
      try {
        journalLib.add({
          type: 'note',
          pid: pid || '',
          name: pid ? (store.getProject(pid) || {}).name || '' : '',
          dir: pid ? (store.getProject(pid) || {}).path || '' : '',
          title: `快照瘦身：${r.versions} 版删掉副本，腾出 ${(r.bytesFreed / 1048576).toFixed(0)}MB（保留 ${r.textKept} 个文本文件）`,
          data: { detail: '', by: 'user' },
        });
      } catch (_) { /* 记不住不影响瘦身结果 */ }
    }
    return json(res, 200, {
      ok: true,
      ...r,
      freedMB: Math.round(r.bytesFreed / 1048576),
    });
  }

  if (rest[0] === 'devlog') {
    if (rest[1] === 'list' && method === 'GET') {
      const dir = store.exportDir();
      let items = [];
      try {
        items = fs.readdirSync(dir)
          .filter((f) => DEVLOG_NAME_RE.test(f))
          .map((f) => {
            const st = fs.statSync(path.join(dir, f));
            return { name: f, size: st.size, mtime: st.mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime);
      } catch (_) { items = []; }
      return json(res, 200, { dir, items });
    }
    try {
      if (method === 'GET') {
        const q = devlogQuery(u.searchParams.get('from'), u.searchParams.get('to'), u.searchParams.get('dir'));
        if (q.error) return json(res, 400, { error: q.error });
        const rep = devlogReport(q.from, q.to, q.dir);
        return json(res, 200, {
          from: q.from, to: q.to, dir: q.dir || '', span: q.span,
          name: rep.name, text: rep.text, stats: rep.stats,
          outDir: store.exportDir(),
        });
      }
      if (method === 'POST') {
        const b = await body(req);
        const q = devlogQuery(b.from, b.to, b.dir);
        if (q.error) return json(res, 400, { error: q.error });
        const rep = devlogReport(q.from, q.to, q.dir);
        const dir = store.exportDir();
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, rep.name);
        fs.writeFileSync(file, rep.text, 'utf8');
        return json(res, 200, {
          ok: true, file, name: rep.name, dir, bytes: Buffer.byteLength(rep.text),
          stats: rep.stats, from: q.from, to: q.to,
        });
      }
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
    return json(res, 405, { error: '不支持的方法' });
  }

  // ---------------------------------------------------------------- 笔记区
  //
  // 这一块服务于四件事：日历写日记、快速捕获、模板、数据视图。
  // 它们都只碰 DEMONOTES_HOME/notes，绝不往被监听的工作目录里写东西 ——
  // 工作目录是 agent 的地盘，动它就是越界。
  if (rest[0] === 'notes') {
    const what = rest[1];
    try {
      if (what === 'root' && method === 'GET') {
        notesLib.ensure();
        return json(res, 200, {
          root: notesLib.notesRoot(),
          dirs: { day: notesLib.NOTES_DAY_DIR, capture: notesLib.NOTES_CAP_DIR, template: notesLib.NOTES_TPL_DIR },
          kinds: notesLib.CAP_KINDS,
        });
      }

      // 某一天：正文 + 当天工作记录（版本线聚合）
      if (what === 'day' && method === 'GET') {
        return json(res, 200, notesLib.readDay(u.searchParams.get('d')));
      }
      if (what === 'day' && method === 'POST') {
        const b = await body(req);
        return json(res, 200, { ok: true, ...notesLib.writeDay(b.d, b.text) });
      }

      // 某月概览：哪天有字 / 有捕获 / 有几个版本 / **动了几个目录**
      //
      // 最后一项来自活动账本，在 server 这一层拼进去而不是塞进 notes.js：
      // notes 是「日记/捕获」的文件库，不该知道版本线和活动账本；
      // 而且账本的口径（level!==2、按天聚合）只该在一个地方算。
      if (what === 'month' && method === 'GET') {
        const ym = u.searchParams.get('ym');
        const sum = notesLib.monthSummary(ym);
        try {
          const days = sum.days || (sum.days = {});
          for (const [d, v] of Object.entries(activityLib.days())) {
            if (!String(d).startsWith(String(ym))) continue;
            days[d] = Object.assign(days[d] || {}, { act: v });
          }
        } catch (_) { /* 账本读不出来不该让日历整屏报错 */ }
        return json(res, 200, sum);
      }

      if (what === 'capture' && method === 'POST') {
        const b = await body(req);
        return json(res, 200, { ok: true, ...notesLib.appendCapture(b.text, b.kind) });
      }
      if (what === 'captures' && method === 'GET') {
        // ?d=YYYY-MM-DD → 那一天的条目（日历右栏用）；不带 d → 最近 N 条
        const d = u.searchParams.get('d');
        if (d) return json(res, 200, notesLib.readCaptureItems(d));
        const n = Number(u.searchParams.get('limit')) || 20;
        return json(res, 200, { items: notesLib.recentCaptures(Math.min(n, 200)) });
      }

      if (what === 'templates' && method === 'GET') {
        return json(res, 200, { items: notesLib.listTemplates() });
      }
      if (what === 'templates' && method === 'POST') {
        const b = await body(req);
        return json(res, 200, { ok: true, ...notesLib.saveTemplate(b.name, b.body) });
      }
      if (what === 'templates' && method === 'DELETE') {
        const name = u.searchParams.get('name');
        return json(res, 200, { ok: notesLib.removeTemplate(name) });
      }
      if (what === 'from-template' && method === 'POST') {
        const b = await body(req);
        return json(res, 200, { ok: true, ...notesLib.createFromTemplate(b.name, b.title, b.dir) });
      }

      if (what === 'file' && method === 'GET') {
        return json(res, 200, notesLib.readNote(u.searchParams.get('p')));
      }
      if (what === 'file' && method === 'POST') {
        const b = await body(req);
        return json(res, 200, { ok: true, ...notesLib.writeNote(b.p, b.text) });
      }
      if (what === 'file' && method === 'DELETE') {
        return json(res, 200, { ok: notesLib.deleteNote(u.searchParams.get('p')) });
      }

      // 数据视图：按标签 / 状态 / 类型 / 关键词筛
      if (what === 'query' && method === 'GET') {
        return json(res, 200, notesLib.query({
          tag: u.searchParams.get('tag') || '',
          status: u.searchParams.get('status') || '',
          type: u.searchParams.get('type') || '',
          text: u.searchParams.get('text') || '',
          dir: u.searchParams.get('dir') || '',
          includeDays: u.searchParams.get('days') === '1',
        }));
      }
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    return json(res, 404, { error: '不认识的笔记接口：' + (what || '') });
  }

  // ---------------------------------------------------------------- 项目档案
  //
  // 记忆 / 工作日志这两份文件住在**数据目录**：DEMONOTES_HOME/docs/<项目 id>/{memory,daily}.md
  //
  // 早期是直接躺在项目根目录里的，理由是「agent 只看得见工作目录」；代价是每个项目的
  // 主文件夹里都多两个文件，访达里一排项目下面各挂两份档案。现在改成集中存放，
  // 「AI 能看见」这一头靠 promptFor / 交接单里的**绝对路径**来保证。
  // 老位置的文件会在第一次读写时自动搬过来（projdocs.migrateLegacy）。

  // ---------------------------------------------------------------- 每日活动
  //
  // GET  /api/activity      —— 今天账本里已有的记录（打开界面就能看，不用等按钮）
  // POST /api/activity/scan —— 立刻扫一遍并记账（「更新工作记录」按钮 / 启动时）

  if (rest[0] === 'activity' && method === 'GET') {
    const day = u.searchParams.get('day') || activityLib.dayKey(new Date());
    const known = new Map(store.listProjects().map((p) => [path.resolve(p.path), p]));
    const raw = activityLib.list(day).map((it) => {
      const p = known.get(it.path);
      return {
        path: it.path,
        name: it.name,
        files: it.files,
        bytes: it.bytes,
        count: it.count,
        firstAt: it.firstAt,
        lastAt: it.lastAt,
        level: it.level === 2 ? 2 : 1,
        parent: it.parent || '',
        registered: !!p,
        projectId: p ? p.id : '',
      };
    });
    // 账本是按路径存的 JSON，顺序会丢。这里重排成「父目录一行，它的子目录紧跟其后」，
    // 跨父目录之间按体积降序——今天干得最多的排最上面。
    //
    // 但**不能直接信记录里的 parent**：老账本是「按导入项目的 group 一个子树一个子树」
    // 扫出来的，那些记录压根没有 parent 字段，全是顶级。新旧混在同一天，同一条路径
    // 就既当爹又当儿——`AI项目` 20931 个文件和它下面的 `灰产数据研究` 19714 个文件
    // 各算一笔，页面上报的合计直接翻倍。用户看到的就是「数不对」。
    //
    // 所以这里不信 parent，按路径重新归位：谁的路径把我的包住，谁就是我爹；取最深的那个。
    // level 也一并重算（旧数据里的 1/2 同样不可信），只用来标记「有没有爹」——
    // 前端拿它区分总量和明细，不再用它推层级。
    const byBytes = (a, b) => (b.bytes || 0) - (a.bytes || 0) || (b.files || 0) - (a.files || 0);
    const inside = (child, parent) => child !== parent && child.startsWith(parent + path.sep);
    const allPaths = raw.map((i) => i.path);
    for (const it of raw) {
      let parentPath = '';
      for (const p of allPaths) {
        if (!inside(it.path, p)) continue;
        if (parentPath.length >= p.length) continue;   // 取最深的那个
        parentPath = p;
      }
      it.parent = parentPath;
      it.level = parentPath ? 2 : 1;
    }
    const kidsOf = new Map();
    for (const it of raw) {
      if (!it.parent) continue;
      if (!kidsOf.has(it.parent)) kidsOf.set(it.parent, []);
      kidsOf.get(it.parent).push(it);
    }
    for (const list of kidsOf.values()) list.sort(byBytes);
    // 深度优先展开成扁平的渲染序：爹在前，儿子紧跟，跨组按体积降序。
    const items = [];
    const emit = (it, depth) => {
      items.push({ ...it, depth });
      for (const k of kidsOf.get(it.path) || []) emit(k, depth + 1);
    };
    raw.filter((i) => !i.parent).sort(byBytes).forEach((i) => emit(i, 0));
    // 整理记录单独给一份，**不混进 items**：它不是「哪个目录动了几千个文件」，
    // 而是「今天把哪片文件挪了位置」。混进去会把当天的文件数翻倍（那些文件没被改）。
    return json(res, 200, { day, items, moves: migrate.onDay(day) });
  }

  if (rest[0] === 'activity' && rest[1] === 'scan' && method === 'POST') {
    try {
      const r = await runActivityScan();
      return json(res, 200, { ok: true, ...r });
    } catch (e) {
      return json(res, 500, { ok: false, error: e.message });
    }
  }

  // GET /api/folder/list —— 右栏那个「挑个文件夹」的下拉选项
  // GET /api/folder?dir=&day= —— 那个文件夹里各项目干了多少活
  //
  // 和 /api/activity 是两回事，两个都留着：
  //   /api/activity 答「今天整台机器动了哪些目录」，是**目录树**；
  //   /api/folder   答「我说的这个文件夹里，几个项目各干了多少」，是**项目**。
  // 把文件夹视图塞进 activity 里当个参数会毁掉前者的语义（那条路上面刚为父子
  // 重复计数打过补丁），所以宁可多一个接口。
  if (rest[0] === 'folder') {
    if (rest[1] === 'list' && method === 'GET') {
      try {
        return json(res, 200, { items: folderChoices() });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (method === 'GET') {
      const dir = u.searchParams.get('dir');
      // 不带 dir = 「全部扫描根」。右栏默认就是这个口径：
      // 标题写的是「今天哪些项目有更新」，不指定文件夹也得按项目答，
      // 不然默认又退回目录树，等于没改。
      if (!dir) {
        try {
          return json(res, 200, folderReportCached('', u.searchParams.get('day')));
        } catch (e) {
          return json(res, 500, { error: e.message });
        }
      }
      let abs;
      try { abs = path.resolve(dir); } catch (_) { return json(res, 400, { error: '路径不对' }); }
      try {
        if (!fs.statSync(abs).isDirectory()) return json(res, 400, { error: '这不是个文件夹' });
      } catch (_) {
        return json(res, 404, { error: '找不到这个文件夹' });
      }
      // 只允许看扫描范围里面的东西（家目录 + 扫描根，扫描根含移动硬盘上的
      // 已导入项目目录 / extraRoots）。这是个本地工具，可接口是监听在 0.0.0.0 上的
      // （手机同 WiFi 要能连），不加一道边界就等于把整块盘的开目录清单交出去。
      if (!inScanScope(abs)) {
        return json(res, 400, { error: '只能看扫描范围内的文件夹（家目录或已导入的扫描位置）' });
      }
      try {
        return json(res, 200, folderReportCached(abs, u.searchParams.get('day')));
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
  }

  if (rest[0] === 'docs') {
    const p = store.getProject(rest[1]);
    if (!p) return json(res, 404, { error: '没有这个项目' });
    try {
      if (method === 'GET') {
        const m = store.projdocs.readMemory(p);
        const d = store.projdocs.readDaily(p);
        return json(res, 200, {
          memory: { exists: m.exists, text: m.text, file: m.file, path: m.path },
          daily: {
            exists: d.exists, file: d.file, path: d.path,
            plan: d.plan, log: d.log.slice(-60),
            prompts: d.prompts || [],
          },
          prompt: store.projdocs.promptFor(p),
        });
      }
      if (method === 'POST') {
        const b = await body(req);
        if (b.action === 'ensure') {
          return json(res, 200, {
            ok: true,
            memory: store.projdocs.ensureMemory(p),
            daily: store.projdocs.ensureDaily(p),
          });
        }
        if (b.action === 'memory') {
          store.projdocs.writeMemory(p, b.text);
          return json(res, 200, { ok: true });
        }
        if (b.action === 'plan') {
          store.projdocs.writePlan(p, b.items);
          return json(res, 200, { ok: true });
        }
        if (b.action === 'log') {
          return json(res, 200, { ok: true, ...store.projdocs.appendDaily(p, b.text) });
        }
        // 追加一条提示词（写进「## 提示词」，同时刷新本轮的交接单）
        if (b.action === 'prompt') {
          const text = String(b.text || '').trim();
          if (!text) return json(res, 400, { error: '提示词是空的' });
          const r = store.projdocs.addPrompts(p, text);
          writePromptHandoff(p, r.prompts);
          return json(res, 200, { ok: true, added: r.added, stamp: r.stamp });
        }
        // 整段重写（勾选 / 取消勾选都走这里）。**不提供删除**：
        // 一条提示词效果不好时还要翻回去重发，删了就没得翻了。
        if (b.action === 'prompts') {
          const items = (Array.isArray(b.items) ? b.items : []).map((it) => ({
            text: String((it && it.text) || '').trim(),
            done: !!(it && it.done),
            stamp: String((it && it.stamp) || ''),
          })).filter((it) => it.text);
          store.projdocs.writePrompts(p, items);
          return json(res, 200, { ok: true, count: items.length });
        }
        return json(res, 400, { error: '不认识的 action：' + b.action });
      }
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // -------------------------------------------------- 提示词（跨项目）
  //
  // 这一组存在的唯一理由：**在看板上就能给多个项目写提示词**，不用一个个点进去。
  // 没有「接口给 AI 用」这回事——提示词落在每个项目自己的工作日志里，
  // agent 打开那份 markdown 就能读，不需要任何协议。
  if (rest[0] === 'prompts') {
    try {
      if (method === 'GET') {
        // 汇总所有项目的提示词，未勾的在前。看板面板拿它做「全站在等什么」。
        const out = [];
        for (const p of store.listProjects()) {
          let d;
          try { d = store.projdocs.readDaily(p); } catch (_) { continue; }
          for (const it of (d.prompts || [])) {
            out.push({
              projectId: p.id, projectName: p.name,
              done: it.done, stamp: it.stamp, text: it.text,
            });
          }
        }
        out.sort((a, b) => (a.done === b.done)
          ? String(b.stamp).localeCompare(String(a.stamp))
          : (a.done ? 1 : -1));
        return json(res, 200, { items: out });
      }
      if (method === 'POST') {
        const b = await body(req);
        const text = String(b.text || '').trim();
        if (!text) return json(res, 400, { error: '提示词是空的' });
        const ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 200);
        if (!ids.length) return json(res, 400, { error: '先选项目' });
        const done = [];
        const skip = [];
        for (const id of ids) {
          const p = store.getProject(id);
          if (!p) { skip.push(id); continue; }
          try {
            const r = store.projdocs.addPrompts(p, text);
            writePromptHandoff(p, r.prompts);
            done.push({ id: p.id, name: p.name, stamp: r.stamp });
          } catch (e) {
            skip.push(p.name || id);
          }
        }
        return json(res, 200, { ok: true, count: done.length, projects: done, skipped: skip });
      }
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // GET /api/heat —— 一年里每天收了几版（中台的 GitHub 式格子图）
  //
  // 除了版本数，还捎上**当天有没有文件改动**（activityLib.days()）。只看版本的话，
  // 一天没点收版就是空白格——可人明明改了一整天文件，热力图却像在说「你没干活」。
  if (rest[0] === 'heat' && method === 'GET') {
    return json(res, 200, { ...store.heatmap(), act: activityLib.days() });
  }

  // 每日额度：一份「今天领过了没有」的清单 + 领取规则（按钮怎么找）。
  //
  // **它仍然不查余额。** 各家都没有公开的「剩余免费额度」接口，硬做只能抓页面，
  // 既脆弱又要存账号凭据。这里只记两件事：今天领没领、领到多少（你自己填的那个数）。
  // 真正的「点一下」发生在应用内的领取窗口里（外壳注入脚本），后端不碰第三方站点。
  if (rest[0] === 'tokens') {
    try {
      if (method === 'GET') {
        // 装饰（算 done）不能只在 POST 里做：刷新页面走的是 GET，
        // 少了这一步，「已领」会全部变回「记一下」。
        const cur = readTokens();
        return json(res, 200, decorateTokens(cur.items, store.projdocs.localDay(new Date())));
      }
      if (method === 'POST') {
        const b = await body(req);
        const cur = readTokens();
        const today = store.projdocs.localDay(new Date());
        if (Array.isArray(b.items)) {
          const list = b.items.map((it, i) => normToken(it, i)).slice(0, 30);
          writeTokens(list);
          return json(res, 200, decorateTokens(list, today));
        }
        const id = String(b.id || '');
        const item = cur.items.find((x) => x.id === id);
        if (!item) return json(res, 404, { error: '没有这一项' });
        // 「只带 id（可带 amount）、不带 done」= 老接口的「点一下切换」。
        // 这个口子**必须收窄**：长期任务那几个补丁（task / used / note…）也走这一个接口，
        // 按「不带 done 就翻转」的老规矩，改一次任务就会把今天的「已领」翻回未领 ——
        // 那种 bug 用户根本查不出是怎么来的。所以只有纯领用请求才允许翻。
        const otherKeys = Object.keys(b).filter((k) => k !== 'id' && k !== 'amount' && k !== 'done');
        if (b.done === undefined && otherKeys.length === 0) {
          item.last = item.last === today ? '' : today;
          item.amount = item.last ? (Number(item.quota) || 0) : 0;
        } else if (b.done !== undefined) {
          // 新接口显式给 done：领取窗口点成功之后要的是「记上」，不是「翻转」
          item.last = b.done ? today : '';
          item.amount = b.done ? (Number(b.amount) || Number(item.quota) || 0) : 0;
        }
        // ---- 长期任务字段（同一个接口改，避免两处写同一个文件互相覆盖） ----
        if (b.task !== undefined) item.task = String(b.task || '').slice(0, 120);
        if (b.taskText !== undefined) item.taskText = String(b.taskText || '').slice(0, 4000);
        if (b.taskPrompt !== undefined) item.taskPrompt = String(b.taskPrompt || '').slice(0, 8000);
        if (b.taskAt !== undefined) item.taskAt = String(b.taskAt || '').slice(0, 10);
        if (b.used !== undefined) {
          const u = String(b.used || '');
          item.used = (u === 'full' || u === 'part') ? u : '';
          item.usedAt = item.used ? today : '';
        }
        // 今天这一句：「每天更新一点」的流水。一天一条，清空就把那天那条删掉。
        if (b.note !== undefined) {
          const t = String(b.note || '').slice(0, 300);
          item.log = Array.isArray(item.log) ? item.log : [];
          const at = item.log.findIndex((x) => x.day === today);
          if (!t) {
            if (at >= 0) item.log.splice(at, 1);
          } else if (at >= 0) item.log[at].text = t;
          else item.log = [...item.log, { day: today, text: t }].slice(-30);
        }
        writeTokens(cur.items);
        return json(res, 200, decorateTokens(cur.items, today));
      }
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // 长期任务：给「每天开一次 agent、用掉当天那点免费额度、推进一小步」这类事用的。
  //
  // 数据不另开文件 —— agent 就是「每日额度」那份清单，任务挂在它上面，
  // 所以「今天领没领」和「这个 agent 在做什么」天然是同一行，不用两边对。
  // 这里只多存一样东西：prompt 模板（tpl）。
  if (rest[0] === 'ltask') {
    try {
      if (method === 'GET') {
        const cur = readTokens();
        const d = decorateTokens(cur.items, store.projdocs.localDay(new Date()));
        return json(res, 200, {
          today: d.today,
          items: d.items,
          sum: d.sum,
          tpl: cur.tpl || LTASK_TPL_DEFAULT,
          tplIsDefault: !cur.tpl,       // 没改过就显示默认那份，改过就用他的
          progressFile: LTASK_PROGRESS_FILE,
        });
      }
      if (method === 'PUT') {
        const b = await body(req);
        const cur = readTokens();
        const tpl = b.tpl === undefined ? cur.tpl : String(b.tpl || '').slice(0, 8000);
        writeTokens(cur.items, tpl);
        return json(res, 200, { ok: true, tpl: tpl || LTASK_TPL_DEFAULT, tplIsDefault: !tpl });
      }
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // GET /api/browse?path=xxx —— 列目录（供导入项目时选择文件夹）
  if (rest[0] === 'browse' && method === 'GET') {
    const raw = u.searchParams.get('path') || '';
    const target = raw ? path.resolve(raw) : require('os').homedir();
    try {
      const st = fs.statSync(target);
      if (!st.isDirectory()) return json(res, 400, { error: '不是文件夹' });
      const entries = fs.readdirSync(target, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return json(res, 200, {
        current: target,
        parent: path.dirname(target),
        dirs: entries,
      });
    } catch (e) {
      return json(res, 400, { error: e.message, current: target });
    }
  }

  // GET /api/tree?path=xxx —— 列某目录的直接子项（侧栏树按需展开用）
  //
  // 和 /api/browse 的区别：browse 是导入项目时的「选文件夹」浏览器，只看目录；
  // 这里要还原真实结构——所有文件夹都返回（含空的），文件也全返回
  // （html / markdown / 图片能预览，pdf / mp4 等以 kind:'other' 原样打开），
  // 并附上每个子目录本层有几个可显示文件。
  if (rest[0] === 'tree' && method === 'GET') {
    const raw = u.searchParams.get('path') || '';
    if (!raw) return json(res, 400, { error: '缺少 path' });
    const abs = path.resolve(raw);
    const root = rootFor(abs);
    if (!root) return json(res, 403, { error: '这个路径不在已导入的工作区里' });
    let info;
    try { info = store.listDir(abs); }
    catch (e) { return json(res, 400, { error: e.message }); }
    const relOf = (p) => path.relative(root, p).split(path.sep).filter(Boolean).join('/');
    // 「只从侧栏隐藏」的东西不再列出来（磁盘上一个字节都没动）
    const hide = hiddenSet();
    const show = (x) => !hide.has(path.resolve(x.path));
    return json(res, 200, {
      root,
      token: b64url(root),
      path: abs,
      rel: relOf(abs),
      counts: info.counts,
      dirs: info.dirs.filter(show).map((d) => ({ ...d, rel: relOf(d.path) })),
      files: info.files.filter(show).map((f) => ({ ...f, rel: relOf(f.path) })),
    });
  }

  // GET /api/livedir —— 实时预览目录的轻量递归清单（不读内容不算哈希），
  // 给右栏「完整度」的简单计算用；守卫和 /api/tree 同一套（rootFor）。
  if (rest[0] === 'livedir' && method === 'GET') {
    const raw = u.searchParams.get('path') || '';
    if (!raw) return json(res, 400, { error: '缺少 path' });
    const abs = path.resolve(raw);
    // 实时预览的目录常常**没有导入**（侧栏树给的就是扫描根下的普通目录），
    // 所以这里的守卫和 /api/tree 的 rootFor 不同：用统一的扫描范围口径。
    if (!inScanScope(abs)) return json(res, 403, { error: '这个路径不在扫描范围内' });
    let r;
    try { r = store.listFilesLite(abs); }
    catch (e) { return json(res, 400, { error: e.message }); }
    return json(res, 200, r);
  }

  // GET /api/dirboard —— 一个文件夹的「看板」清单：里面有哪些能打开的页面。
  // 点文件夹不再替用户随机挑一个文件预览，先出这张清单，点哪条预览哪条。
  // 守卫与 /api/tree 同一套（必须落在已导入的工作区里）。
  if (rest[0] === 'dirboard' && method === 'GET') {
    const raw = u.searchParams.get('path') || '';
    if (!raw) return json(res, 400, { error: '缺少 path' });
    const abs = path.resolve(raw);
    if (!rootFor(abs) && !inScanScope(abs)) {
      return json(res, 403, { error: '这个路径不在已导入的工作区里' });
    }
    let st;
    try { st = fs.statSync(abs); } catch (_) { return json(res, 404, { error: '这个路径已经不在磁盘上了' }); }
    if (!st.isDirectory()) return json(res, 400, { error: '这不是文件夹' });
    let b;
    try { b = store.dirBoard(abs); }
    catch (e) { return json(res, 400, { error: e.message }); }
    // 「只从侧栏隐藏」的东西也不该出现在看板上
    const hide = hiddenSet();
    b.items = b.items.filter((x) => !hide.has(path.resolve(path.join(abs, x.rel || ''))));
    const root = rootFor(abs);
    b.token = root ? b64url(root) : '';
    // 这一层相对工作区根的路径。前端看板条目是「相对 root」拼 URL 的，
    // 交给后端算比让前端猜根节点准——已登记项目的根节点前端未必缓存过。
    b.rel = root ? path.relative(path.resolve(root), abs).split(path.sep).join('/') : '';
    return json(res, 200, b);
  }

  // DELETE /api/tree —— 删掉一个文件夹（或只把它从侧栏藏起来）
  if (rest[0] === 'tree' && method === 'DELETE') {
    const b = await body(req);
    if (!b.path) return json(res, 400, { error: '缺少 path' });
    const abs = path.resolve(b.path);
    const root = rootFor(abs);
    if (!root) return json(res, 403, { error: '这个路径不在已导入的工作区里' });
    if (abs === path.resolve(root)) return json(res, 403, { error: '不能删工作区本身的根目录' });
    if (abs === path.parse(abs).root) return json(res, 403, { error: '不能删磁盘根目录' });
    if (!fs.existsSync(abs)) return json(res, 404, { error: '这个文件夹已经不在磁盘上了' });
    let st;
    try { st = fs.statSync(abs); } catch (e) { return json(res, 400, { error: e.message }); }
    if (!st.isDirectory()) return json(res, 400, { error: '这不是文件夹' });

    // 只藏不删：磁盘不动，只把路径记进配置
    if (b.hide) {
      const cur = store.readConfig();
      const list = (Array.isArray(cur.hiddenPaths) ? cur.hiddenPaths : []).slice();
      if (!list.map((x) => path.resolve(String(x))).includes(abs)) list.push(abs);
      store.writeConfig({ hiddenPaths: list.slice(-500) });
      return json(res, 200, { ok: true, hidden: abs, items: peekDir(abs, 60) });
    }

    // 内容对不上就拒绝（见文件顶部那段注释的第 3 条）
    let names;
    try { names = fs.readdirSync(abs); }
    catch (e) { return json(res, 400, { error: '读不到这个文件夹：' + e.message }); }
    if (Array.isArray(b.expectFiles)) {
      const want = b.expectFiles.slice().sort().join('\u0000');
      if (want !== names.slice().sort().join('\u0000')) {
        return json(res, 409, {
          error: `这个文件夹的内容刚刚变过（现在有 ${names.length} 项），为安全起见没有删，刷新一下再来`,
        });
      }
    }

    // 先摘监听：否则刚删掉的文件还会触发一次「变更」，收出一版空目录
    const reg = store.readProjects().projects
      .filter((p) => { const pp = path.resolve(p.path); return pp === abs || pp.startsWith(abs + path.sep); });
    for (const p of reg) { try { watcher.unwatch(p.id); } catch (_) {} }

    let to = '';
    try { to = moveToTrash(abs); }
    catch (e) { return json(res, 400, { error: e.message }); }

    // 删文件夹也是一种「删除动作」，必须留痕。
    // 工作目录没了以后，projects.json 里的条目还在（还能看历史版本），
    // 但如果没有这一笔，日后回看根本不知道「它是哪天被删的、当时有多少版」。
    for (const p of reg) {
      journalDelete(p, { kind: 'trash', trash: to, items: names.length, detail: `文件夹已移入废纸篓（${names.length} 项），版本快照仍保留` });
    }
    if (!reg.length) {
      journalLib.add({
        key: `trash:${abs}:${Date.now()}`,
        type: 'delete', name: path.basename(abs), dir: path.dirname(abs),
        title: `${path.basename(abs)} 被移入废纸篓`,
        data: { kind: 'trash', path: abs, trash: to, items: names.length, imported: false,
          detail: `不是已导入的项目，没留下版本快照（${names.length} 项）` },
      });
    }

    // 导入**不删**：工作目录没了，但快照还在，用户仍然要能看到自己的历史版本。
    // 只是从此不再监听（上面已摘），界面上会提示这一点。
    return json(res, 200, {
      ok: true, path: abs, trash: to,
      items: names.length, moved: names.slice(0, 60),
      registered: reg.map((p) => p.name),
    });
  }

  // DELETE /api/file —— 删掉一个文件（同样走废纸篓）
  if (rest[0] === 'file' && method === 'DELETE') {
    const b = await body(req);
    if (!b.path) return json(res, 400, { error: '缺少 path' });
    const abs = path.resolve(b.path);
    if (!rootFor(abs)) return json(res, 403, { error: '这个路径不在已导入的工作区里' });
    if (!fs.existsSync(abs)) return json(res, 404, { error: '这个文件已经不在了' });
    let st;
    try { st = fs.statSync(abs); } catch (e) { return json(res, 400, { error: e.message }); }
    if (!st.isFile()) return json(res, 400, { error: '这不是文件（文件夹请走侧栏的删除按钮）' });
    if (b.hide) {
      const cur = store.readConfig();
      const list = (Array.isArray(cur.hiddenPaths) ? cur.hiddenPaths : []).slice();
      if (!list.map((x) => path.resolve(String(x))).includes(abs)) list.push(abs);
      store.writeConfig({ hiddenPaths: list.slice(-500) });
      return json(res, 200, { ok: true, hidden: abs });
    }
    let to = '';
    try { to = moveToTrash(abs); } catch (e) { return json(res, 400, { error: e.message }); }
    return json(res, 200, { ok: true, path: abs, trash: to });
  }

  // GET /api/peek?path=xxx —— 这个目录此刻**原样**有什么（不筛可显示类型）
  //
  // 给删除确认弹窗用：要删之前得先把「里面到底有什么」原封不动列给人看，
  // 再把这份名单当作删除时的核对依据（内容变了就拒绝删）。
  // 和 /api/tree 的区别正是「不筛」——/api/tree 只列 html/md/图片，
  // 拿它当依据的话，目录里的 .git、node_modules 就都看不见了，等于瞒着人删东西。
  if (rest[0] === 'peek' && method === 'GET') {
    const raw = u.searchParams.get('path') || '';
    if (!raw) return json(res, 400, { error: '缺少 path' });
    const abs = path.resolve(raw);
    if (!rootFor(abs)) return json(res, 403, { error: '这个路径不在已导入的工作区里' });
    let es;
    try { es = fs.readdirSync(abs, { withFileTypes: true }); }
    catch (e) { return json(res, 400, { error: '读不到：' + e.message }); }
    return json(res, 200, {
      path: abs,
      bare: es.map((e) => e.name),
      names: es.map((e) => e.name + (e.isDirectory() ? '/' : '')).slice(0, 400),
      total: es.length,
      dirs: es.filter((e) => e.isDirectory()).length,
      files: es.filter((e) => e.isFile()).length,
    });
  }

  // GET /api/projects
  if (rest[0] === 'projects' && rest.length === 1 && method === 'GET') {
    const projects = store.listProjects().map((p) => ({
      ...p,
      watching: watcher.isWatching(p.id),
      pendingNotes: store.readNotes(p.id).length,
    }));
    return json(res, 200, { projects });
  }

  // POST /api/scan {path} —— 导入之前先看看里面有什么子项目
  if (rest[0] === 'scan' && method === 'POST') {
    const b = await body(req);
    if (!b.path) return json(res, 400, { error: '缺少 path' });
    try {
      return json(res, 200, store.scanSubProjects(b.path, { maxDepth: b.maxDepth || 2 }));
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // POST /api/projects
  //   {name, path}                    —— 导入一个
  //   {paths: [...], group}           —— 批量导入（工作区里勾出来的子项目）
  if (rest[0] === 'projects' && rest.length === 1 && method === 'POST') {
    const b = await body(req);
    const targets = Array.isArray(b.paths) && b.paths.length
      ? b.paths.map((x) => (typeof x === 'string'
        ? { rootPath: x, name: '' }
        : { rootPath: x.path, name: x.name || '' }))
      : (b.path ? [{ rootPath: b.path, name: b.name || '' }] : []);
    if (!targets.length) return json(res, 400, { error: '缺少 path' });

    const out = [];
    for (const t of targets) {
      try {
        const p = store.addProject({ name: t.name, rootPath: t.rootPath, group: b.group });
        // 自动收版关着就不挂监听（懒注册策略，见 ensureWatchers）
        if (store.readConfig().autoSnapshot !== false) watcher.watch(p);
        // 记一笔「导入」：它是这个项目的时间零点，之后所有版本都挂在它后面
        journalImport(p, { group: b.group ? path.resolve(b.group) : '' });
        // 导入时立刻收一版（若目录里已有产物）
        let snap = null;
        try { snap = takeSnapshot(p.id, { note: '初始版本', source: 'init' }); } catch (_) {}
        out.push({ project: p, snapshot: snap });
      } catch (e) {
        out.push({ error: e.message, path: t.rootPath });
      }
    }
    const ok = out.filter((x) => x.project);
    if (!ok.length) return json(res, 400, { error: (out[0] && out[0].error) || '导入失败' });
    // 头两个字段保留单数形态，兼容只导入一个的老调用方
    return json(res, 200, {
      project: ok[0].project,
      snapshot: ok[0].snapshot,
      projects: ok.map((x) => x.project),
      snapshots: ok.map((x) => x.snapshot),
      failed: out.filter((x) => x.error),
    });
  }

  // 项目级操作 /api/projects/:id/...
  if (rest[0] === 'projects' && rest[1]) {
    const id = rest[1];
    const action = rest[2];

    if (!action && method === 'DELETE') {
      watcher.unwatch(id);
      const gone = store.getProject(id);
      if (!gone) return json(res, 404, { error: '项目不存在' });
      // 两种删法，别混成一个模糊的「移除」：
      //   ?purge=1 —— 连档案一起删（**移进废纸篓**，不是 rm；工作目录里的原文件一个字节不动）
      //   默认     —— 只从列表里移除，档案留在数据目录，重新导入同一目录就接回版本线
      const purge = u.searchParams.get('purge') === '1';
      let trash = '';
      let docsTrash = '';
      if (purge) {
        const pdir = path.join(store.HOME, 'projects', id);
        if (fs.existsSync(pdir)) {
          try {
            trash = moveToTrash(pdir);
          } catch (e) {
            // 移不动就**什么都不删**：只从列表里抹掉、档案却还在，是最难解释的状态。
            return json(res, 500, { error: '档案没法移进废纸篓：' + e.message });
          }
        }
        // 项目档案（记录/<名字>-<id>/memory.md + daily.md）跟着一起走。
        // 它删不掉也不该把整个删除拦下来 —— 版本档案才是主体。
        try {
          const dd = store.projdocs.docDir(gone);
          if (fs.existsSync(dd)) docsTrash = moveToTrash(dd);
        } catch (_) { /* 忽略 */ }
      }
      // 记账要在 removeProject **之前**：之后就拿不到项目名和版本线了，
      // 而这一笔恰恰要写下「它有多少版、最后一版什么时候收的」。
      journalDelete(gone, { kind: purge ? 'purge' : 'remove', purged: purge, trash, docsTrash });
      store.removeProject(id);
      return json(res, 200, {
        ok: true, journal: true, purged: purge, trash, docsTrash,
      });
    }

    // GET /api/projects/:id/versions/:v —— 某版 manifest
    if (action === 'versions' && rest[3] && method === 'GET') {
      const one = store.getVersion(id, rest[3]);
      if (!one) return json(res, 404, { error: '版本不存在: ' + rest[3] });
      return json(res, 200, { version: one });
    }

    if (action === 'versions' && method === 'GET') {
      const versions = store.listVersions(id);
      return json(res, 200, { versions });
    }

    // GET /api/projects/:id/patch?v=v3&path=index.html —— 某版某文件的行级 diff
    if (action === 'patch' && method === 'GET') {
      const v = u.searchParams.get('v');
      const rel = u.searchParams.get('path');
      if (!v || !rel) return json(res, 400, { error: '缺少 v 或 path' });
      return json(res, 200, store.filePatch(id, v, rel));
    }

    // GET /api/projects/:id/editables?v=v12 —— 编辑器左上方那排文件
    //
    // 两个来源**合并**，缺一个都会让人困惑：
    //   * 工作目录里现在有的 → agent 刚写完还没收版的文件也在，能马上改；
    //   * 当前版本里有的     → 已经被删掉/改名的文件也还能翻出来看一眼（只读）。
    // 只按版本清单列的话，会出现「我刚让它建的 styles.css 怎么不在列表里」；
    // 只看工作目录的话，历史版里删掉的文件就永远打不开了。
    if (action === 'editables' && method === 'GET') {
      const p = store.getProject(id);
      if (!p) return json(res, 404, { error: '项目不存在' });
      const map = new Map();
      const add = (relPath, where) => {
        if (!relPath || !store.isTextPath(relPath)) return;
        const cur = map.get(relPath) || { relPath, inRoot: false, inVersion: false };
        cur[where] = true;
        map.set(relPath, cur);
      };
      if (p.path && fs.existsSync(p.path)) {
        try {
          for (const f of store.scanFiles(p.path, cfg.maxDepth || 6, cfg.maxFileSize || store.MAX_FILE_SIZE)) {
            add(f.relPath, 'inRoot');
          }
        } catch (_) { /* 目录读不动就当没有，版本那边还有一份 */ }
      }
      const vq = u.searchParams.get('v');
      if (vq) {
        try {
          const ver = store.getVersion(id, vq);
          for (const f of (ver && ver.files) || []) add(f.relPath, 'inVersion');
        } catch (_) { /* 版本读不出来不影响工作目录那份 */ }
      }
      const files = [...map.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));
      return json(res, 200, { files, root: p.path || null });
    }

    // POST /api/projects/:id/replace  { path, items:[{before, after}] }
    //
    // 「在预览里点着字改」保存时走这里。为什么不整份回写 outerHTML：
    // 预览里的 DOM 是浏览器解析过、脚本跑过之后的产物，outerHTML 回写等于把
    // 运行时状态（内联样式、注入的标签、被脚本改过的结构）全烤进源文件，
    // 之后 agent 再看这份文件会一脸问号。所以只做**纯文本替换**：
    // 在源码里找到那段文字，换成新文字，除此之外一个字节都不动。
    //
    // 匹配不上或者有多处的，一件都不写，全部列出来让人去源码里改 ——
    // 宁可什么都不改，也不要改错地方。
    if (action === 'replace' && method === 'POST') {
      const p = store.getProject(id);
      if (!p) return json(res, 404, { error: '项目不存在' });
      const b = await body(req);
      const rel = String(b.path || '').replace(/^\/+/, '').trim();
      const items = Array.isArray(b.items) ? b.items : [];
      if (!rel) return json(res, 400, { error: '缺少 path' });
      if (!store.isTextPath(rel)) return json(res, 400, { error: '这个类型不支持编辑: ' + rel });
      if (!items.length) return json(res, 400, { error: '没有要改的内容' });
      if (!p.path) return json(res, 400, { error: '这个项目没有工作目录' });

      const rootDir = path.resolve(p.path);
      const abs = path.resolve(rootDir, rel);
      if (!within(abs, rootDir)) return json(res, 403, { error: '路径越界了' });
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        return json(res, 404, {
          error: '工作目录里没有 ' + rel + '（预览的可能是旧版本，先切到最新版再改）',
        });
      }

      let src;
      try {
        src = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(abs));
      } catch (_) {
        return json(res, 400, { error: '这个文件不是 UTF-8 编码，界面里改会毁掉原有字符' });
      }

      const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const countOf = (hay, needle) => (needle ? hay.split(needle).length - 1 : 0);

      const applied = [];
      const failures = [];
      for (const it of items) {
        const before = String((it && it.before) || '');
        const after = String((it && it.after) || '');
        if (!before.trim()) { failures.push({ before, reason: '空文本' }); continue; }
        if (before === after) continue;

        // 先按**整个元素**找：`<h1>第一页</h1>`。
        //
        // 只按文字找是不够的 —— 新建的页面里「第一页」既是 <title> 又是 <h1>，
        // 出现两次就判不出来，界面报「没法确定改哪一处」，看着就像编辑功能坏了。
        // 页面那边会带上 el.tagName，这里按标签把它圈住；圈出来正好一处才敢改。
        const tag = String((it && it.tag) || '').toLowerCase();
        // 页面会带「同标签同原文里我是第几个」。空白模板里两段占位文字
        // 都是「正文。」，按元素匹配必然命中两处；不认序号就只能报
        // 「没法确定改哪一个」—— 用户改完字保存不了，这条路等于断的。
        const idx = Number.isInteger(it && it.index) && it.index >= 0 ? it.index : 0;

        // ① 首选：按**内层 HTML** 整段对。
        //
        // `<h2><em>—</em> 背景与问题</h2>` 这种夹着内联标签的段落，纯文本根本
        // 在源码里搜不到（文字被标签切开了），只能靠 innerHTML 定位。
        // 对上的那次替换是「把内层整段换掉」，结构原样保留。
        const beforeHtml = String((it && it.html) || '');
        const afterHtml = String((it && it.htmlAfter) || '');
        if (/^[a-z][a-z0-9-]*$/.test(tag) && beforeHtml && afterHtml && beforeHtml !== afterHtml) {
          const lit = beforeHtml.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp('<' + tag + '(\\s[^>]*)?>' + lit + '</' + tag + '>', 'gi');
          const hits = [];
          let m;
          while ((m = re.exec(src)) !== null) {
            hits.push(m);
            if (hits.length > 64) break;
          }
          const pick = hits.length === 1 ? hits[0] : (hits.length > idx ? hits[idx] : null);
          if (pick) {
            const full = pick[0];
            const headEnd = full.indexOf('>') + 1;
            const replaced = full.slice(0, headEnd) + afterHtml + full.slice(headEnd + beforeHtml.length);
            src = src.slice(0, pick.index) + replaced + src.slice(pick.index + full.length);
            continue;
          }
        }

        if (/^[a-z][a-z0-9-]*$/.test(tag)) {
          const open = new RegExp('<' + tag + '(\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi');
          const hits = [];
          let m;
          while ((m = open.exec(src)) !== null) {
            const inner = m[2];
            if (inner === before || inner === esc(before)) hits.push(m);
            // 同文同标签可能有一串（列表、卡片、模板占位句），别只看前两个就走
            if (hits.length > 64) break;
          }
          const pick = hits.length === 1 ? hits[0] : (hits.length > idx ? hits[idx] : null);
          if (pick) {
            const nextInner = pick[2] === before ? after : esc(after);
            // 内层文本紧跟在开始标签的 `>` 后面（正则保证），所以先切开头标签，
            // 再整段换掉内层 —— 比按字符串 indexOf 找一个可能重复的片段可靠。
            const headEnd = pick[0].indexOf('>') + 1;
            const replaced = pick[0].slice(0, headEnd) + nextInner + pick[0].slice(headEnd + pick[2].length);
            src = src.slice(0, pick.index) + replaced + src.slice(pick.index + pick[0].length);
            continue;
          }
          if (hits.length > 1) {
            failures.push({ before, reason: `页面上有 ${hits.length} 个 <${tag}> 都是这段文字，没法确定改哪一个` });
            continue;
          }
        }

        // 退路：按纯文字找。源码里可能是「原字」也可能是「转义过的字」，两种都找；
        // 只有**总共正好出现一次**才敢改。
        const rawHits = countOf(src, before);
        const escHits = before === esc(before) ? 0 : countOf(src, esc(before));
        const total = rawHits + escHits;
        if (total === 0) {
          failures.push({ before, reason: '源码里找不到这段文字（可能是脚本渲染出来的，或中间夹了标签）' });
          continue;
        }
        if (total > 1) {
          failures.push({ before, reason: `这段文字在文件里出现 ${total} 次，没法确定改哪一处` });
          continue;
        }
        // 用哪一份的写法换就保留哪一份的写法：原文没转义，新的也不转义
        src = rawHits === 1
          ? src.replace(before, () => after)
          : src.replace(esc(before), () => esc(after));
      }

      if (failures.length) {
        return json(res, 200, { ok: false, failures, applied: [] });
      }

      const backupDir = path.join(store.HOME, 'backups', id);
      let backup = null;
      try {
        fs.mkdirSync(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        backup = path.join(backupDir, stamp + '-' + path.basename(rel));
        fs.copyFileSync(abs, backup);
      } catch (_) { backup = null; }

      // 这次写是「人在编辑」，不是 agent 在产出：先按住 watcher，
      // 否则每停顿一下就自动收一版，版本线里全是只差一个字的版本。
      // 收版交给退出编辑时那次显式 snapshot。
      watcher.mute(p.id, 5000);

      fs.writeFileSync(abs, src, 'utf8');
      return json(res, 200, { ok: true, path: rel, abs, count: items.length, backup });
    }

    // ------------------------------------------------ 手动编辑：读一个文件的源码
    //
    // GET  /api/projects/:id/file?path=index.html[&v=v3]
    // PUT  /api/projects/:id/file   { path, text }
    //
    // 读的顺序是**先工作目录、后版本快照**，这一点决定了「改的是什么」：
    //   * 工作目录里有这个文件 → 它就是真源，可写（writable:true）；
    //   * 只在快照里（工作目录已删/改名）→ 只读，界面上明说「只能看不能改」。
    // 反过来（先读快照）会让人以为自己在改历史版本，改完发现源文件没动。
    //
    // 写回**只碰用户明确选中的那一个文件**，而且只写已导入项目的根目录之内（within）。
    // 这个软件本该不碰工作目录，这里是唯一的例外——因为「我就要自己改这一行」
    // 是用户的明确动作，不是软件自作主张。写之前把原文件拷一份到 HOME/backups/<pid>/，
    // 手滑了还能捞回来。
    if (action === 'file' && (method === 'GET' || method === 'PUT')) {
      const p = store.getProject(id);
      if (!p) return json(res, 404, { error: '项目不存在' });

      // 统一收口：只有文本类文件能进编辑器。二进制进来只会把 textarea 变成乱码地狱。
      const cleanRel = (raw) => String(raw || '').replace(/^\/+/, '').trim();

      if (method === 'GET') {
        const rel = cleanRel(u.searchParams.get('path'));
        const vq = u.searchParams.get('v') || '';
        if (!rel || rel.includes('\0')) return json(res, 400, { error: '缺少 path' });
        if (!store.isTextPath(rel)) return json(res, 400, { error: '这个类型不支持编辑: ' + rel });

        const rootDir = p.path ? path.resolve(p.path) : null;
        let abs = null;
        let text = null;
        let from = 'version';

        if (rootDir) {
          const cand = path.resolve(rootDir, rel);
          if (within(cand, rootDir) && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            abs = cand;
            from = 'root';
          }
        }
        if (abs) {
          const st = fs.statSync(abs);
          if (st.size > store.MAX_FILE_SIZE) {
            return json(res, 400, { error: '文件太大，不适合在界面里改（' + Math.round(st.size / 1048576) + 'MB）' });
          }
          const buf = fs.readFileSync(abs);
          try {
            // fatal:true —— 不是 UTF-8 就直接拒，别给一串 U+FFFD 让用户去猜
            text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
          } catch (_) {
            return json(res, 400, { error: '这个文件不是 UTF-8 编码，界面里改会毁掉原有字符' });
          }
        } else if (vq) {
          text = store.readVersionFile(id, vq, rel);
          if (text === null) return json(res, 404, { error: '这一版里没有这个文件: ' + rel });
        } else {
          return json(res, 404, { error: '工作目录里没有这个文件: ' + rel });
        }

        return json(res, 200, {
          path: rel,
          text,
          size: Buffer.byteLength(text),
          from,                      // root = 工作目录（真源） / version = 只能看
          writable: from === 'root',
          abs: abs || null,
          entry: p.entry || null,
        });
      }

      // ---- PUT：写回工作目录
      const b = await body(req);
      const rel = cleanRel(b.path);
      const text = typeof b.text === 'string' ? b.text : null;
      if (!rel || rel.includes('\0')) return json(res, 400, { error: '缺少 path' });
      if (text === null) return json(res, 400, { error: '缺少 text（或这次提交被体积上限截断了）' });
      if (!store.isTextPath(rel)) return json(res, 400, { error: '这个类型不支持编辑: ' + rel });
      if (text.length > 4e6) return json(res, 400, { error: '内容太大，保存会被截断' });
      if (!p.path) return json(res, 400, { error: '这个项目没有工作目录' });

      const rootDir = path.resolve(p.path);
      const abs = path.resolve(rootDir, rel);
      if (!within(abs, rootDir)) return json(res, 403, { error: '路径越界了' });
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        return json(res, 404, { error: '工作目录里没有这个文件，改不了（可能已删除或被改名）' });
      }

      // 备份：文件名前面加时间戳，保留扩展名，方便直接认出是什么文件
      const backupDir = path.join(store.HOME, 'backups', id);
      let backup = null;
      try {
        fs.mkdirSync(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        backup = path.join(backupDir, stamp + '-' + path.basename(rel));
        fs.copyFileSync(abs, backup);
      } catch (_) { backup = null; }   // 备份失败不该挡住保存，但会在响应里如实标出来

      fs.writeFileSync(abs, text, 'utf8');
      return json(res, 200, {
        ok: true,
        path: rel,
        abs,
        bytes: Buffer.byteLength(text),
        backup,
      });
    }

    // ------------------------------------------------ 本地检出（worktree）
    //
    // POST   /api/projects/:id/worktree   {version, force?}  把某版落成真实目录
    // GET    /api/projects/:id/worktree                       已落地了哪几版
    // DELETE /api/projects/:id/worktree?version=v3            删掉本地副本
    //
    // 落在数据目录里（<home>/projects/<id>/worktrees/<v>），不落到项目工作目录旁边 ——
    // 放旁边会被监听器当成「项目里多了几千个文件」，一晚上能收出几十个版本。
    // 打开 Finder 由前端调 /api/open 完成（那边已经有路径白名单）。
    if (action === 'worktree' && method === 'POST') {
      if (!store.getProject(id)) return json(res, 404, { error: '项目不存在' });
      const b = await body(req);
      const v = String(b.version || '');
      if (!/^v\d+$/.test(v)) return json(res, 400, { error: '版本号不合法：' + v });
      let r;
      try {
        r = store.extractVersion(id, v, { force: !!b.force });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
      return json(res, 200, {
        ok: true,
        path: r.path,
        version: r.version,
        files: r.files,
        bytes: r.bytes,
        reused: !!r.reused,
        skipped: (r.skipped || []).length,
        // 只回前 20 条：清单可能上万行，全塞给前端等于把 manifest 又传一遍
        skippedList: (r.skipped || []).slice(0, 20),
      });
    }
    if (action === 'worktree' && method === 'GET') {
      if (!store.getProject(id)) return json(res, 404, { error: '项目不存在' });
      return json(res, 200, { items: store.listWorktrees(id) });
    }
    if (action === 'worktree' && method === 'DELETE') {
      if (!store.getProject(id)) return json(res, 404, { error: '项目不存在' });
      const v = String(u.searchParams.get('version') || '');
      if (!/^v\d+$/.test(v)) return json(res, 400, { error: '版本号不合法：' + v });
      const gone = store.removeWorktree(id, v);
      return json(res, 200, { ok: true, removed: gone, version: v });
    }

    // ------------------------------------------------ 新建文件（HTML / Markdown / SQLite）
    //
    // POST /api/projects/:id/newfile   { kind: 'html'|'md'|'sqlite', name?, dir? }
    //
    // 为什么单独开一个口子，而不是复用 PUT /file：
    // 那个接口明确拒绝「工作目录里没有的文件」（它是给「改已有文件」用的，
    // 顺手放开成「没有就建」会让「改了个已删除的文件」悄悄变成新建，语义全乱）。
    // 新建是另一件事：必须显式点名类型、必须拒绝覆盖、必须落在项目根之内。
    if (action === 'newfile' && method === 'POST') {
      const p = store.getProject(id);
      if (!p) return json(res, 404, { error: '项目不存在' });
      if (!p.path) return json(res, 400, { error: '这个项目没有工作目录，不能在里面新建文件' });

      const b = await body(req);
      const kind = String(b.kind || '').toLowerCase();
      const KINDS = {
        html: { ext: '.html', def: 'index.html', make: htmlSkeleton },
        md: { ext: '.md', def: 'note.md', make: markdownSkeleton },
        sqlite: { ext: '.sqlite', def: 'data.sqlite', bin: true },
      };
      const k = KINDS[kind];
      if (!k) return json(res, 400, { error: '不支持的类型: ' + kind });

      let name = String(b.name || '').trim() || k.def;
      if (name.includes('\0') || /[\/\\]/.test(name) || name === '.' || name === '..') {
        return json(res, 400, { error: '文件名不合法' });
      }
      // 只打了主名就按类型补后缀；已经带了别的后缀则照用户写的来
      if (!/\.[A-Za-z0-9]{1,8}$/.test(name)) name += k.ext;

      const dirRel = String(b.dir || '').replace(/^\/+|\/+$/g, '');
      // 名字里带的子路径（前端从 "lib/app.html" 拆出来的 "lib"）。
      // 和 dir 分成两个字段是有意的：
      //   dir 是界面给的落点 —— 光标可能还停在一个刚被删掉的目录上，它必须**已经存在**，
      //       否则 mkdirSync(recursive) 会凭空在磁盘上重建一棵树，人只想建个文件；
      //   sub 是用户当场写进文件名的路径 —— 那是明确意图，允许连同目录一起建出来。
      const subRel = String(b.sub || '').replace(/^\/+|\/+$/g, '');
      if (subRel.split('/').some((x) => x === '..')) return json(res, 400, { error: '路径里不能带 ..' });

      const rootDir = path.resolve(p.path);
      if (dirRel) {
        const dAbs = path.resolve(rootDir, dirRel);
        if (!within(dAbs, rootDir)) return json(res, 403, { error: '路径越界了' });
        let dst = null;
        try { dst = fs.statSync(dAbs); } catch (_) { dst = null; }
        if (!dst) return json(res, 400, { error: '目标文件夹已经不在磁盘上了：' + dirRel + '（点侧栏的 ⟳ 刷新后再试）' });
        if (!dst.isDirectory()) return json(res, 400, { error: '目标位置不是文件夹：' + dirRel });
      }
      const abs = path.resolve(rootDir, dirRel, subRel, name);
      if (!within(abs, rootDir)) return json(res, 403, { error: '路径越界了' });
      if (fs.existsSync(abs)) return json(res, 409, { error: '已经存在同名文件：' + path.basename(abs) });

      try {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        if (k.bin) fs.writeFileSync(abs, emptySqliteBytes());
        else fs.writeFileSync(abs, k.make(path.basename(name, path.extname(name))), 'utf8');
      } catch (e) {
        return json(res, 500, { error: '写入失败：' + e.message });
      }

      const rel = path.relative(rootDir, abs).split(path.sep).join('/');
      return json(res, 200, {
        ok: true, path: rel, abs, kind, size: fs.statSync(abs).size,
      });
    }

    // 批注持久化：刷新、换设备都不丢
    if (action === 'notes' && method === 'GET') {
      return json(res, 200, { notes: store.readNotes(id) });
    }
    if (action === 'notes' && method === 'PUT') {
      const b = await body(req);
      return json(res, 200, { notes: store.writeNotes(id, b.notes) });
    }

    // PUT /api/projects/:id/agent —— 谁写的这一版：手填 agent / 基模，或者重新识别
    //
    // 两个动作走同一个口子，因为界面上就是同一行上的「改」和「重新识别」：
    //   { agent, model }  人工填写（写进 *Manual，永远压过自动识别）
    //   { redetect: true } 重新识别一次（只更新自动值，人工填的不动）
    // POST 也收：这是个「设值」接口，客户端用哪个动词都不该失败
    // （前端本来走的 postJson，只认 PUT 的结果是 404 —— 猜错了动词，还没报错在脸上）。
    if (action === 'agent' && (method === 'PUT' || method === 'POST')) {
      const b = await body(req);
      const p = store.setProjectAgent(id, {
        redetect: !!b.redetect,
        agent: typeof b.agent === 'string' ? b.agent : undefined,
        model: typeof b.model === 'string' ? b.model : undefined,
      });
      if (!p) return json(res, 404, { error: '项目不存在' });
      return json(res, 200, { project: p });
    }

    if (action === 'snapshot' && method === 'POST') {
      const b = await body(req);
      try {
        const r = takeSnapshot(id, { note: b.note || '', source: b.source || 'manual' });
        if (!r) return json(res, 200, { ok: false, message: '与上一版无差异，未创建' });
        return json(res, 200, { ok: true, version: r });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    if (action === 'diff' && method === 'GET') {
      const v = u.searchParams.get('v');
      return json(res, 200, store.diffWithPrev(id, v));
    }

    // 回滚到某一版。store 那边会先自动存一版当前状态，且不删除目标版之外的文件。
    if (action === 'rollback' && method === 'POST') {
      const b = await body(req);
      const v = String(b.v || '').trim();
      if (!v) return json(res, 400, { error: '缺少版本号' });
      try {
        const r = store.rollbackTo(id, v);
        // 回滚是件大事，前后都得留下凭据：
        // ① 动刀前那一版（store 内部自己收的，绕开了 takeSnapshot，这里补记）
        if (r && r.safety) {
          try { journalVersion(id, store.getVersion(id, r.safety)); } catch (_) { /* 版本读不出来就算了 */ }
        }
        const pNow = store.getProject(id);
        journalLib.add({
          key: `rollback:${id}:${v}:${Date.now()}`,
          type: 'rollback', pid: id, name: pNow ? pNow.name : '',
          dir: pNow ? pNow.path : '',
          title: `回滚到 ${v}`,
          data: { version: v, safety: r && r.safety ? r.safety : '', restored: (r && r.written) || 0,
            extra: Array.isArray(r && r.extra) ? r.extra.length : 0,
            detail: `回滚到 ${v}，写回 ${(r && r.written) || 0} 个文件；动刀前的状态存为 ${(r && r.safety) || '（无）'}` },
        });
        // 回滚改了磁盘上的文件，watcher 会自己收一版；但用户此刻要的是「看到结果」，
        // 所以立刻再收一版，让版本线上能直接对上"回滚之后长这样"。
        let after = null;
        try { after = takeSnapshot(id, { note: '回滚到 ' + v + ' 之后', source: 'rollback' }); } catch (_) { after = null; }
        broadcast('snapshot', { projectId: id, version: after ? after.version : null });
        return json(res, 200, { ok: true, ...r, after: after ? after.version : null });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // 写 feedback.md 到工作目录，返回可直接粘贴的一句话
    if (action === 'feedback' && method === 'POST') {
      const b = await body(req);
      const p = store.getProject(id);
      if (!p) return json(res, 404, { error: '项目不存在' });
      const notes = Array.isArray(b.notes) ? b.notes.filter((n) => String(n.text || '').trim()) : [];
      if (!notes.length) return json(res, 400, { error: '没有批注内容' });

      const version = b.version || (store.listVersions(id).slice(-1)[0] || {}).version || 'v1';
      const diff = store.diffWithPrev(id, version);

      const lines = [];
      lines.push('# Demonotes 修改反馈');
      lines.push('');
      lines.push(`- 项目：${p.name}`);
      lines.push(`- 工作目录：${p.path}`);
      lines.push(`- 基于版本：${version}（入口文件：${b.entry || '自动推断'}）`);
      lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN')}`);
      lines.push('');
      lines.push('## 需要修改的地方');
      lines.push('');
      notes.forEach((n, i) => {
        lines.push(`${i + 1}. ${n.text}`);
        if (n.selector) lines.push(`   - 位置：${n.position || '—'}`);
        if (n.selector) lines.push(`   - 选择器：\`${n.selector}\``);
        if (n.text2) lines.push(`   - 元素文本：${n.text2}`);
        lines.push('');
      });
      lines.push('## 约束');
      lines.push('');
      lines.push('- 只改上面列出的几处，其余部分（布局、配色、文案）保持原样，不做额外重构。');
      lines.push('- 改完直接覆盖写回原文件，不要新建副本文件。');
      if (diff.modified && diff.modified.length) {
        lines.push(`- 上一版相对更早版本改动过的文件：${diff.modified.join('、')}（供参考，不代表本次要改）`);
      }

      const file = path.join(p.path, store.FEEDBACK_FILE);
      fs.writeFileSync(file, lines.join('\n'), 'utf8');

      // 批注已经全部进了 feedback.md，清单里的草稿清空——
      // 之后看板上这一项就变成「等 agent 改」，等它写出新版本自然消解
      store.clearNotes(id);

      const prompt = `读工作目录下的 ${store.FEEDBACK_FILE}，按里面的批注修改页面。只改提到的部分，其余保持原样，改完覆盖写回原文件。`;
      return json(res, 200, { ok: true, file, prompt, notes: notes.length });
    }

    if (action === 'open' && method === 'GET') {
      const p = store.getProject(id);
      if (!p) return json(res, 404, { error: '项目不存在' });
      return json(res, 200, { path: p.path });
    }
  }

  // -------------------------------------------------- 设置
  //
  // 版本库有多大。遍历一次要几百毫秒，而「关于」页没必要实时，缓存 30 秒。
  let statsCache = { at: 0, data: null };
  function libraryStats() {
    if (statsCache.data && Date.now() - statsCache.at < 30000) return statsCache.data;
    const projects = store.readProjects().projects;
    let versions = 0;
    for (const p of projects) { try { versions += store.countVersions(p.id); } catch (_) {} }
    let bytes = 0;
    const walk = (dir) => {
      let es;
      try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of es) {
        const p = path.join(dir, e.name);
        try {
          if (e.isDirectory()) walk(p);
          else bytes += fs.statSync(p).size;
        } catch (_) {}
      }
    };
    walk(path.join(store.HOME, 'projects'));
    statsCache = { at: Date.now(), data: { projects: projects.length, versions, bytes } };
    return statsCache.data;
  }

  // GET /api/build —— 给前端判断「代码换了没有」的指纹。
  // 起因：改了 public 下的东西、重启服务，已经打开的窗口**不会**重新加载 ——
  // WKWebView（外壳）/ 浏览器标签都还举着旧 DOM，人看到的永远是上一版界面，
  // 于是「明明改了、按钮就是没有」。只 stat 三个文件，比读一遍便宜得多。
  if (rest[0] === 'build' && method === 'GET') {
    const stampOf = (rel) => {
      try {
        const st = fs.statSync(path.join(PUBLIC, rel));
        return Math.round(st.mtimeMs).toString(36) + '-' + st.size.toString(36);
      } catch (_) { return '0'; }
    };
    return json(res, 200, {
      stamp: ['index.html', 'app.js', 'style.css'].map(stampOf).join('.'),
      version: VERSION,
      // 谁在服务：调试实例（DEMONOTES_HOME 指到 /tmp）和正式实例最容易搞混
      home: store.HOME,
    });
  }

  if (rest[0] === 'config' && method === 'GET') {
    const c = store.readConfig();
    return json(res, 200, {
      config: c,
      // 解析后的外观（旧配置没有 appearance 时按老键推算），前端直接拿它渲染设置和换肤
      appearance: appearanceOf(c),
      stats: libraryStats(),
      derived: {
        inboxDir: store.inboxDir(),
        recordsDir: store.recordsRoot(),
        exportDir: store.exportDir(),
        defaultInboxDir: store.DEFAULT_INBOX_DIR,
        defaultExportDir: store.defaultExportDir(),
        maxFileSizeMB: Math.round((c.maxFileSize || store.MAX_FILE_SIZE) / 1048576),
      },
      version: VERSION,
      home: store.HOME,
      backend: watcher.backend,
      desktop: DESKTOP,
    });
  }

  // PUT /api/config —— 改设置。数值类一律夹到合法区间，避免手滑填个 0 把监听弄死
  if (rest[0] === 'config' && method === 'PUT') {
    const b = await body(req);
    const patch = {};
    const clampNum = (v, lo, hi) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return undefined;
      return Math.min(hi, Math.max(lo, Math.round(n)));
    };

    if (typeof b.inboxDir === 'string' && b.inboxDir.trim()) {
      patch.inboxDir = path.resolve(b.inboxDir.trim());
    }
    if (typeof b.exportDir === 'string' && b.exportDir.trim()) {
      patch.exportDir = path.resolve(b.exportDir.trim());
    }
    if (b.debounceMs !== undefined) patch.debounceMs = clampNum(b.debounceMs, 200, 60000);
    if (b.maxDepth !== undefined) patch.maxDepth = clampNum(b.maxDepth, 1, 12);
    // 监听深度：只影响「监听器往深处注册多少层」，收版深度走 maxDepth
    if (b.watchDepth !== undefined) patch.watchDepth = clampNum(b.watchDepth, 1, 12);
    if (b.maxFileSizeMB !== undefined) {
      const mb = clampNum(b.maxFileSizeMB, 1, 500);
      if (mb !== undefined) patch.maxFileSize = mb * 1048576;
    }
    if (b.autoSnapshot !== undefined) {
      patch.autoSnapshot = !!b.autoSnapshot;
      // 懒注册的另一半：把自动收版打开时才挂监听（启动时不挂，见 ensureWatchers）
      if (patch.autoSnapshot) setTimeout(ensureWatchers, 0);
    }
    // 快照方式：lite（默认，只记清单 + 小文本）/ full（复制整个文件夹，占盘）
    if (b.snapshotMode !== undefined) patch.snapshotMode = b.snapshotMode === 'full' ? 'full' : 'lite';
    if (b.snapshotTextKB !== undefined) {
      const kb = clampNum(b.snapshotTextKB, 1, 4096);
      if (kb !== undefined) patch.snapshotTextKB = kb;
    }
    if (b.snapshotInlineMB !== undefined) {
      const mb = clampNum(b.snapshotInlineMB, 0, 500);
      if (mb !== undefined) patch.snapshotInlineMB = mb;
    }
    if (b.snapshotCopyMB !== undefined) {
      const mb = clampNum(b.snapshotCopyMB, 0, 50000);
      if (mb !== undefined) patch.snapshotCopyMB = mb;
    }
    if (b.uiDensity !== undefined) patch.uiDensity = b.uiDensity === 'compact' ? 'compact' : 'comfy';
    // 侧栏树：展开一格是「一层」还是「一路到底」；要不要记住上次展开的样子
    if (b.treeExpand !== undefined) patch.treeExpand = b.treeExpand === 'all' ? 'all' : 'one';
    if (b.rememberTree !== undefined) patch.rememberTree = !!b.rememberTree;
    // 新建文件落在哪：「current」跟着左侧选中的文件夹（默认），「root」永远项目根。
    // 只认这两个值——配置里被手改成别的，前端会落回 current，两边口径必须一致。
    if (b.newFileDir !== undefined) {
      patch.newFileDir = ['root', 'workspace'].includes(b.newFileDir) ? b.newFileDir : 'current';
    }
    // 「只从侧栏隐藏」的路径清单。空数组 = 全部恢复显示。
    if (Array.isArray(b.hiddenPaths)) {
      patch.hiddenPaths = b.hiddenPaths
        .map((s) => String(s == null ? '' : s).trim())
        .filter((s) => s && path.isAbsolute(s))
        .slice(-500);
    }

    // 启动时打开哪儿 / 记住上次看的项目
    if (b.startView !== undefined) patch.startView = ['board', 'project'].includes(b.startView) ? b.startView : 'project';
    if (b.lastProjectId !== undefined) patch.lastProjectId = String(b.lastProjectId || '');
    // 手动收版输入框里预填的备注
    if (typeof b.snapshotNote === 'string') patch.snapshotNote = b.snapshotNote.slice(0, 80);
    // 额外忽略规则：只保留能看懂的简单片段，其余丢掉（宁可少忽略，也不要把规则写歪）
    if (Array.isArray(b.ignoreExtra)) {
      patch.ignoreExtra = b.ignoreExtra
        .map((s) => String(s == null ? '' : s).trim())
        .filter((s) => s && s.length <= 60 && !s.includes('/'))
        .slice(0, 40);
    }

    // 项目档案 / 中台显示开关。
    // 这五个都是「默认开」，所以配置文件里通常根本没有这个键——只有关掉时才写一个 false 进去。
    // 忘了在这里放行是最隐蔽的一类 bug：前端点得动、localStorage 里也没有缓存、刷新就弹回去，
    // 看上去像「开关坏了」，其实是请求在半路被这个白名单吃掉了。
    for (const k of ['autoMemory', 'autoDaily', 'showHeat', 'showToday', 'showToken']) {
      if (b[k] !== undefined) patch[k] = !!b[k];
    }

    // 中台模板：classic = 原来那套块状看板，live = 实时交易仪表盘。
    // （第三套「项目日历」已经搬出去做独立插件了，不再走这里。老配置里存着 'cal' 的，
    //   这里一律落回 classic —— 前端也做了同样的兜底，两边都不能让中台两边都不挂。）
    if (b.boardTemplate !== undefined) {
      patch.boardTemplate = b.boardTemplate === 'live' ? 'live' : 'classic';
    }
    // 仪表盘的数据窗口（天）：7~120，越界就夹住
    if (b.liveRange !== undefined) patch.liveRange = clampNum(b.liveRange, 7, 120);
    // 项目日程（独立插件）：每格最多几个横条（超出显示 +N）、一周从哪天起
    if (b.calMax !== undefined) patch.calMax = clampNum(b.calMax, 1, 8);
    if (b.calWeekStart !== undefined) {
      patch.calWeekStart = b.calWeekStart === 'sun' ? 'sun' : 'mon';
    }
    // 项目日程的自动刷新间隔（秒），0 = 不自动。允许的几档在界面上是固定的，
    // 但服务端也得夹一遍：手改配置文件写进个 5，就会变成每 5 秒扫一次全盘。
    if (b.calAuto !== undefined) {
      const n = Number(b.calAuto);
      patch.calAuto = [0, 30, 60, 180, 600].includes(n) ? n : 0;
    }
    // 横条的粒度：0 = 按大类（`行业研究` 一整根），1 = 再往里一层（里面的具体项目），
    // 2 = 和 1 同一套分组，但每根横条前面挂上大类名（两级都看得见）。
    // 前端只认这三个值，别的一律当 0 —— 否则配置文件里写个 7 就会静默变成「按大类」，
    // 而界面上的选择器却停在「具体项目」上，两边对不上。
    if (b.calDepth !== undefined) {
      const d = Number(b.calDepth);
      patch.calDepth = d === 1 || d === 2 ? d : 0;
    }
    // 「什么算一个项目」的规则：往下展开几层、至少几个子目录才拆、真项目拆不拆。
    // 三个值都夹一遍范围 —— 手改配置文件写进个 99，会把 `~/Documents` 一路炸成几千个根。
    if (b.calRule !== undefined) {
      const r = (b.calRule && typeof b.calRule === 'object') ? b.calRule : {};
      patch.calRule = {
        rounds: clampNum(r.rounds === undefined ? 3 : r.rounds, 1, 4),
        minKids: clampNum(r.minKids === undefined ? 2 : r.minKids, 2, 6),
        noSplitMarked: r.noSplitMarked !== false,
      };
    }
    // 动效强度：full 全开 / calm 只留必要 / off 全关（低配机器和晕动症都要有路可走）
    if (b.liveFx !== undefined) {
      patch.liveFx = ['full', 'calm', 'off'].includes(b.liveFx) ? b.liveFx : 'full';
    }
    // 额外扫描位置：默认只有 ~/Documents 和 ~/Desktop，整理时搬到别的卷（移动硬盘）
    // 的目标得记在这里，否则那片文件「在磁盘上好好的，应用里一片空白」。
    // 只收绝对路径、去重、最多 12 条 —— 它会被每轮巡检走一遍，写多了是纯拖慢。
    if (b.extraRoots !== undefined) {
      const arr = Array.isArray(b.extraRoots) ? b.extraRoots : [];
      const out = [];
      for (const x of arr) {
        const s = String(x || '').trim();
        if (!s || !path.isAbsolute(s)) continue;
        const abs = path.resolve(s);
        if (!out.includes(abs)) out.push(abs);
        if (out.length >= 12) break;
      }
      patch.extraRoots = out;
    }
    // 每日额度：自动领取的四个开关。
    // `quotaAt` 夹成 HH:MM —— 手改配置文件写个 25:99，定时器会算出一个永远不触发的时刻，
    // 表现是「开了自动领取但从来不跑」，查起来很费劲。
    if (b.quotaAuto !== undefined) patch.quotaAuto = !!b.quotaAuto;
    if (b.quotaOnBoot !== undefined) patch.quotaOnBoot = !!b.quotaOnBoot;
    if (b.quotaAutoClose !== undefined) patch.quotaAutoClose = !!b.quotaAutoClose;
    if (b.quotaAt !== undefined) {
      const t = String(b.quotaAt || '').trim();
      patch.quotaAt = /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : '09:00';
    }
    // 背景网格 + 粒子（纯装饰，关掉不影响任何数据）
    if (b.liveBg !== undefined) patch.liveBg = !!b.liveBg;
    // 板块开关：稀疏表，只有「被关掉」的才写进去，和 plugins 一个口径。
    // 三张表各管一屏（名字里的 cal 是历史遗留，现在指独立插件「项目日程」）：
    //   liveBlocks    —— 仪表盘八块
    //   classicBlocks —— 块状看板（指标带 / 热力 / 漏斗 / 跟进表 / 待办 / 额度 / 来源 / 动态…）
    //   calBlocks     —— 项目日程（顶部合计 / 右上提示 / 底部图例）
    // 老配置里只有 showHeat / showToday / showToken 三个键，读取时依次回退，不用迁移。
    for (const key of ['liveBlocks', 'classicBlocks', 'calBlocks']) {
      const b2 = b[key];
      if (!b2 || typeof b2 !== 'object' || Array.isArray(b2)) continue;
      // 稀疏表的语义：只有「关掉的」才在里面，空对象 = 全开。
      // 所以收到 {} 要当成「清空这张表」，而不是「什么也不改」——
      // 设置里的「恢复默认」发的就是 {}，合并的话一个都清不掉，按钮等于没反应。
      if (!Object.keys(b2).length) { patch[key] = {}; continue; }
      const next = { ...(store.readConfig()[key] || {}) };
      for (const [id, v] of Object.entries(b2)) {
        if (typeof id === 'string' && id.length <= 40) next[id] = !!v;
      }
      patch[key] = next;
    }

    // 插件开关。两张稀疏表：
    //   plugins     —— { board: false }  关掉的功能
    //   railPlugins —— { calendar: false } 不占左栏图标位的功能
    // 只有「被关掉/被收起」的才会写进去，所以空对象 = 全开，恢复默认就是清空。
    // 同样必须在白名单里放行，否则跟前几个开关一样：点得动、存不住、还不报错。
    for (const k of ['plugins', 'railPlugins']) {
      if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k])) {
        const next = { ...(store.readConfig()[k] || {}) };
        for (const [id, v] of Object.entries(b[k])) {
          // 键名只可能是我们自己的插件 id，长度卡一下防止被塞进奇怪的东西
          if (typeof id === 'string' && id.length <= 40) next[id] = !!v;
        }
        patch[k] = next;
      }
    }

    // 预览外观（markdown 在应用里怎么看）
    if (b.preview && typeof b.preview === 'object') {
      const cur = store.readConfig().preview || {};
      const next = { ...cur };
      if (b.preview.theme !== undefined) {
        next.theme = b.preview.theme === 'app' ? 'app' : themesLib.getTheme(b.preview.theme).id;
      }
      if (b.preview.width !== undefined) {
        next.width = ['narrow', 'normal', 'wide'].includes(b.preview.width) ? b.preview.width : 'normal';
      }
      if (b.preview.fontSize !== undefined) {
        next.fontSize = ['small', 'normal', 'large'].includes(b.preview.fontSize) ? b.preview.fontSize : 'normal';
      }
      if (b.preview.codeWrap !== undefined) next.codeWrap = !!b.preview.codeWrap;
      if (b.preview.imgFull !== undefined) next.imgFull = !!b.preview.imgFull;
      patch.preview = next;
    }
    // 外观：界面 / 预览 / 导出 三处风格。值要么是 'ui'（跟随界面）、'own'（保持源文件，
    // 只有预览有这一档），要么是一个具体主题 id（单独指定）。
    if (b.appearance && typeof b.appearance === 'object') {
      const cur = store.readConfig().appearance || {};
      const next = { ...cur };
      const ids = themesLib.THEMES.map((t) => t.id);
      if (b.appearance.ui !== undefined) {
        next.ui = ids.includes(b.appearance.ui) ? b.appearance.ui : 'dark';
      }
      if (b.appearance.preview !== undefined) {
        const v = b.appearance.preview;
        // 认得出来的才收：'ui' / 'own' / 具体主题；其余一律回到「跟随界面」，
        // 不能像 getTheme 那样悄悄兜成某个具体主题——那等于把「跟随界面」改成了「单独指定」。
        next.preview = (v === 'ui' || v === 'own') ? v : (ids.includes(v) ? v : 'ui');
      }
      // html 产出物要不要也盖主题（默认 own = 保持它自己的样子）
      if (b.appearance.previewHtml !== undefined) {
        next.previewHtml = b.appearance.previewHtml === 'theme' ? 'theme' : 'own';
      }
      if (b.appearance.export !== undefined) {
        next.export = b.appearance.export === 'ui' || ids.includes(b.appearance.export)
          ? b.appearance.export : 'ui';
      }
      // 强调色：'' = 跟随风格。非法值也落成 ''（回到跟随），不保留半截脏数据
      if (b.appearance.accent !== undefined) next.accent = normAccent(b.appearance.accent);
      patch.appearance = next;
    }
    if (b.publish && typeof b.publish === 'object') {
      // 发布相关单独归一组，合并而不是整体替换，避免少传一个键就把别人的设置清掉
      const cur = store.readConfig().publish || {};
      const next = { ...cur };
      if (b.publish.theme !== undefined) next.theme = themesLib.getTheme(b.publish.theme).id;
      if (b.publish.target !== undefined) next.target = ['dir', 'zip', 'single'].includes(b.publish.target) ? b.publish.target : 'dir';
      if (b.publish.scope !== undefined) next.scope = ['dir', 'file'].includes(b.publish.scope) ? b.publish.scope : 'dir';
      if (b.publish.inlineImages !== undefined) next.inlineImages = !!b.publish.inlineImages;
      if (b.publish.inlineMaxMB !== undefined) next.inlineMaxMB = clampNum(b.publish.inlineMaxMB, 0, 64);
      if (b.publish.makeIndex !== undefined) next.makeIndex = !!b.publish.makeIndex;
      if (b.publish.nav !== undefined) next.nav = !!b.publish.nav;
      if (b.publish.openAfter !== undefined) next.openAfter = !!b.publish.openAfter;
      if (typeof b.publish.author === 'string') next.author = b.publish.author.slice(0, 120);
      patch.publish = next;
    }

    // 完整度分析：方式（simple / local / online）+ 两条 API 路的地址和模型。
    // 整体合并而不是整体替换——右栏改方式时只发 { mode }，别把地址模型冲掉。
    if (b.analyze && typeof b.analyze === 'object') {
      const cur = store.readConfig().analyze || {};
      const next = { ...cur };
      if (b.analyze.mode !== undefined) {
        next.mode = ['simple', 'local', 'online'].includes(b.analyze.mode) ? b.analyze.mode : 'simple';
      }
      // 地址只做「去空白 + 限长」，不校验格式：内网写 http://192.168.x.x、带端口、
      // 带路径都合法，校验严了反而把能用的写法拦在门外。
      for (const [k, cap] of [['localUrl', 200], ['localModel', 100],
        ['onlineUrl', 200], ['onlineModel', 100], ['onlineKey', 200]]) {
        if (typeof b.analyze[k] === 'string') next[k] = b.analyze[k].trim().slice(0, cap);
      }
      // 每种方式各自的「选中就自动分析」开关（简单计算默认开，API 两种默认关）
      for (const k of ['autoSimple', 'autoLocal', 'autoOnline']) {
        if (b.analyze[k] !== undefined) next[k] = b.analyze[k] === true;
      }
      patch.analyze = next;
    }

    try {
      const next = store.writeConfig(patch);
      // 规则 / 粒度 / 扫描根一改，日历那几层缓存全部作废：
      // 否则「保存了，画面没动」，人只会以为规则没生效，接着改第二遍。
      if (patch.calRule !== undefined || patch.calDepth !== undefined
          || patch.extraRoots !== undefined || patch.extraIgnore !== undefined) {
        calRootsCache.clear();
        calBaseCache = null;
        folderRootsCache.clear();
        monthScanCache.clear();
        folderCache.clear();
      }
      // 工作根目录换个地方：立刻把新目录建出来，省得用户自己去 mkdir；
      // 记录（项目档案）跟着搬，否则用户会以为「换了位置，记录全丢了」。
      if (patch.inboxDir) {
        const oldRoot = store.recordsRoot();
        store.ensureInbox();
        store.syncDocsRoot();
        try {
          const n = store.migrateDocRoots([oldRoot]);
          if (n) console.log(`  [记录搬家] ${n} 个文件 -> ${store.recordsRoot()}`);
        } catch (_) {}
      }
      return json(res, 200, { ok: true, config: next });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // POST /api/analyze —— 某一版的文件完整度（AI 路）。
  // 「简单计算」不经过这里：清单本来就在前端手里，纯算术没必要绕服务端。
  // 本地 / 线上都由服务端转发，一是浏览器没有 CORS 顾虑，二是 Key 不落前端。
  if (rest[0] === 'analyze' && method === 'POST') {
    const b = await body(req);
    // 实时预览（没建版本线的目录）：body 给 dir 就地取清单，不用先导入。
    let v = null;
    let p = null;
    if (b.dir) {
      const abs = path.resolve(String(b.dir));
      if (!inScanScope(abs)) return json(res, 403, { error: '这个路径不在扫描范围内' });
      let st;
      try { st = fs.statSync(abs); } catch (_) { return json(res, 404, { error: '这个文件夹已经不在了' }); }
      if (!st.isDirectory()) return json(res, 400, { error: '这不是文件夹' });
      const lite = store.listFilesLite(abs);
      v = { files: lite.files, version: '实时预览', entry: null };
      p = { name: path.basename(abs), path: abs };
    } else {
      p = store.getProject(String(b.projectId || ''));
      if (!p) return json(res, 404, { error: '项目不存在' });
      v = store.getVersion(p.id, String(b.version || ''));
      if (!v) return json(res, 404, { error: '版本不存在' });
    }
    const ac = store.readConfig().analyze || {};
    // body.mode 优先（右栏三选一切换时会带上），否则按设置里的 mode，
    // mode = 'simple' 时 AI 路不会来，这里兜成 local。
    const mode = ['local', 'online'].includes(b.mode)
      ? b.mode : (ac.mode === 'online' ? 'online' : 'local');
    try {
      const r = await analyzeLib.analyzeWithAI(ac, mode, v, p);
      return json(res, 200, Object.assign({ mode }, r));
    } catch (e) {
      return json(res, 502, { error: e.message });
    }
  }

  // GET /api/ai —— 按 agent / 基模看这个月的进度（「AI 口径」那一屏）
  //
  // 两个口径各说各的，界面上分开摆，不混在一张表里：
  //   · 文件次 / 活跃天 —— 和「项目日程」同一套数（按天扫文件），归属用**项目当前**口径
  //     （手填 > 自动识别）。文件本身不带「谁改的」这个信息，硬拆只能瞎猜；
  //   · 版本数 —— 用**版本当时记录的 who**（收版那刻认的），所以同月换过 AI
  //     会分别记到各自名下，和文件次不完全同源，标签上写明。
  // 认不出来的归到「待确认」，不藏起来——那一格就是让人去项目属性里补填的。
  if (rest[0] === 'ai' && method === 'GET') {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(u.searchParams.get('month') || '')
      ? u.searchParams.get('month') : activityLib.dayKey(new Date()).slice(0, 7);
    const by = u.searchParams.get('by') === 'model' ? 'model' : 'agent';
    let dir = scopeDirParam(u.searchParams.get('dir'));
    if (dir === false) return json(res, 400, { error: '只能看扫描范围内的文件夹（家目录或已导入的扫描位置）' });
    if (dir === 'missing') return json(res, 404, { error: '这个文件夹已经不在了（可能改名或删掉了）' });
    if (!dir) dir = '';

    const whoOf = (p) => ({
      agent: p.agentManual || p.agent || '',
      model: p.modelManual || p.model || '',
    });
    const projects = store.listProjects();
    const pmap = new Map(projects.map((p) => [p.id, p]));
    const inside = (x) => !dir || x === dir || x.startsWith(dir + path.sep);

    // ① 文件次 / 活跃天：整月扫一次（和项目日程同一份，带缓存），
    //    再把每天的文件按**收版时刻**切段分给各个口径 —— 和当天详情里
    //    「按 AI 分开」是同一把刀，所以两个地方看到的拆分必然一致。
    //    那天一个版都没收就整块归到项目的当前口径（没有别的凭据可用）。
    const scanned = monthScanCached(month, dir || '', 1);
    const perKey = new Map();     // key -> { key, label, files, days:Set, projs:Map }
    const group = (key, label) => {
      let g = perKey.get(key);
      if (!g) perKey.set(key, (g = { key, label: label || '待确认', files: 0, days: new Set(), projs: new Map() }));
      return g;
    };
    const projOf = (g, pid, pname) => {
      let pr = g.projs.get(pid);
      if (!pr) g.projs.set(pid, (pr = { id: pid, name: pname, files: 0, days: new Set(), versions: 0 }));
      return pr;
    };
    // 每个项目当月的收版时刻 + 那一版的口径（按天索引）
    const verIdx = new Map();     // pid -> Map(day -> [{t, agent, model}])
    for (const p of projects) {
      if (!inside(path.resolve(p.path))) continue;
      let vs = [];
      try { vs = store.listVersions(p.id); } catch (_) { vs = []; }
      const byDay = new Map();
      for (const v of vs) {
        if (!v.time) continue;
        const day = activityLib.dayKey(new Date(v.time));
        if (day.slice(0, 7) !== month) continue;
        const arr = byDay.get(day) || [];
        arr.push({
          t: Date.parse(v.time),
          agent: (v.who && v.who.agent) || (p.agentManual || p.agent || ''),
          model: (v.who && v.who.model) || (p.modelManual || p.model || ''),
        });
        byDay.set(day, arr);
      }
      for (const a of byDay.values()) a.sort((x, y) => x.t - y.t);
      verIdx.set(p.id, byDay);
    }

    for (const [day, m] of scanned) {
      for (const [root, v] of m) {
        if (root.startsWith('loose:')) continue;         // 不是项目的目录：没有口径可言
        const p = projects.find((x) => path.resolve(x.path) === root);
        if (!p) continue;
        if (!inside(path.resolve(p.path))) continue;
        const vs = (verIdx.get(p.id) || new Map()).get(day) || [];
        const keyOf = (w) => (by === 'model' ? (w.model || '') : (w.agent || ''));
        if (!vs.length) {
          const w = whoOf(p);
          const g = group(keyOf(w), by === 'model' ? w.model : w.agent);
          const pr = projOf(g, p.id, p.name);
          g.files += v.files; g.days.add(day);
          pr.files += v.files; pr.days.add(day);
          continue;
        }
        // 每个文件按修改时刻落进唯一的段：第一个「收版时刻 ≥ 这个时间」的段，
        // 都晚了就归最后一段（那一段一直延续到收工）
        const per = new Map();
        for (const mt of (v.mt || [])) {
          let i = vs.findIndex((x) => mt <= x.t);
          if (i < 0) i = vs.length - 1;
          const w = vs[i];
          const k = keyOf(w);
          per.set(k, (per.get(k) || 0) + 1);
        }
        // mt 被截断（一天超过 2000 个文件）时剩下的按最后一段的口径补上，
        // 保证**各组加起来正好等于当天的文件次**
        const counted = [...per.values()].reduce((s, x) => s + x, 0);
        if (v.files > counted) {
          const w = vs[vs.length - 1];
          const k = keyOf(w);
          per.set(k, (per.get(k) || 0) + (v.files - counted));
        }
        for (const [k, n] of per) {
          const w = vs.find((x) => keyOf(x) === k) || {};
          const g = group(k, by === 'model' ? (w.model || '') : (w.agent || ''));
          const pr = projOf(g, p.id, p.name);
          g.files += n; g.days.add(day);
          pr.files += n; pr.days.add(day);
        }
      }
    }

    // ② 版本数：按版本当时记的 who，落到对应的组
    for (const p of projects) {
      if (!inside(path.resolve(p.path))) continue;
      let vs = [];
      try { vs = store.listVersions(p.id); } catch (_) { vs = []; }
      for (const v of vs) {
        if (!v.time) continue;
        const day = activityLib.dayKey(new Date(v.time));
        if (day.slice(0, 7) !== month) continue;
        const wa = (v.who && v.who.agent) || (p.agentManual || p.agent || '');
        const wm = (v.who && v.who.model) || (p.modelManual || p.model || '');
        const key = by === 'model' ? wm : wa;
        // 这个文件月没扫到（比如目录在外置盘、没插）也要建组，否则版本数会凭空少一块
        const g = group(key, by === 'model' ? wm : wa);
        const pr = projOf(g, p.id, p.name);
        pr.versions += 1;
        g.days.add(day);
        pr.days.add(day);
      }
    }

    const groups = [...perKey.values()].map((g) => ({
      key: g.key,
      label: g.label || '待确认',
      unknown: !g.key,
      files: g.files,
      days: g.days.size,
      versions: [...g.projs.values()].reduce((s, x) => s + x.versions, 0),
      projN: g.projs.size,
      projects: [...g.projs.values()]
        .map((x) => ({ id: x.id, name: x.name, files: x.files, days: x.days.size, versions: x.versions }))
        .sort((a, b) => (b.files - a.files) || String(a.name).localeCompare(String(b.name))),
    })).sort((a, b) => (b.files - a.files)
      || (b.versions - a.versions)
      || (Number(!!b.unknown) - Number(!!a.unknown))
      || String(a.label).localeCompare(String(b.label)));

    const sum = {
      files: groups.reduce((s, g) => s + g.files, 0),
      versions: groups.reduce((s, g) => s + g.versions, 0),
      projN: new Set(groups.flatMap((g) => g.projects.map((x) => x.id))).size,
    };
    // 项目总数（含这个月没动静的）：「待确认」那组常常就是它们
    const projAll = projects.filter((p) => inside(path.resolve(p.path)));
    const unknownN = projAll.filter((p) => !(by === 'model'
      ? (p.modelManual || p.model) : (p.agentManual || p.agent))).length;
    return json(res, 200, {
      month, by, groups, sum, projAll: projAll.length, unknownN, dir,
    });
  }

  // GET /api/themes —— 四套模板（设置里的默认值 + 发布面板挑样式都用它）
  if (rest[0] === 'themes' && method === 'GET') {
    return json(res, 200, { themes: themesLib.themeList(), defaultTheme: themesLib.DEFAULT_THEME });
  }

  // -------------------------------------------------- 收件箱
  //
  // GET /api/inbox —— 收件箱里现在有什么（给「拖进来的东西去哪了」一个答案）
  if (rest[0] === 'inbox' && method === 'GET') {
    const dir = store.ensureInbox();
    let info = null;
    try { info = store.listDir(dir); } catch (e) { return json(res, 400, { error: e.message }); }
    const projects = store.readProjects().projects;
    return json(res, 200, {
      path: dir,
      dirs: info.dirs.map((d) => ({
        ...d, registered: projects.some((p) => path.resolve(p.path) === d.path),
      })),
      files: info.files,
    });
  }

  // POST /api/open —— 在系统文件管理器里打开一个目录（或选中一个文件）
  //
  // 为什么做在后端：浏览器拿不到本地路径，也无从知道该怎么打开。
  // 危险面很清楚——只接受已导入项目、收件箱、导出目录范围内的路径。
  if (rest[0] === 'open' && method === 'POST') {
    const b = await body(req);
    const target = b.path ? path.resolve(b.path) : '';
    if (!target) return json(res, 400, { error: '缺少 path' });
    const ok = [
      ...allowedRoots(), path.resolve(store.inboxDir()),
      path.resolve(store.exportDir()), path.resolve(PUBLISH_PREVIEW),
      path.resolve(store.HOME),   // 数据目录本体（日志、快照都在里面）
    ].some((r) => target === r || target.startsWith(r + path.sep));
    const st = fs.existsSync(target);
    if (!ok) return json(res, 403, { error: '这个路径不在 Demonotes 的范围内，已拒绝打开' });
    if (!st) return json(res, 400, { error: '路径不存在: ' + target });

    const cmd = process.platform === 'darwin'
      ? ['open', b.reveal ? '-R' : '', target].filter(Boolean)
      : process.platform === 'win32'
        ? ['explorer', target]
        : ['xdg-open', target];
    execFile(cmd[0], cmd.slice(1), (err) => {
      if (err) console.error(`[open] 失败: ${err.message}`);
    });
    return json(res, 200, { ok: true, path: target });
  }

  // -------------------------------------------------- 打开本机软件
  //
  // 「每日额度」清单里每一项都有一个「打开」：用户要的是**打开那个软件**，
  // 不是把官网丢进浏览器。这两件事差别很大——官网要登录、要点两下才进得去，
  // 而额度就在软件里。
  //
  // `app` 接受四种写法，按顺序认：
  //   1. `scheme://…` 或 `http(s)://…` → `open <它>`（深链 / 本地 Control UI 地址）
  //   2. 带点的纯 ASCII（`cn.trae.app`）→ `open -b <bundle id>`
  //   3. 其它（`Trae CN` / `千问`）→ `open -a <名字>`
  // 全程 execFile，不经过 shell，参数里带什么都不会变成命令。
  if (rest[0] === 'app' && rest[1] === 'open' && method === 'POST') {
    const b = await body(req);
    const app = String(b.app || '').trim().slice(0, 200);
    if (!app) return json(res, 400, { error: '没指定应用' });
    // 以 - 开头会被 open 当成选项（`open -a --args …`），直接拒掉
    if (app.startsWith('-')) return json(res, 400, { error: '名字不对' });

    const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(app);
    const isBundle = !isUrl && /^[A-Za-z0-9._-]+$/.test(app) && app.includes('.');
    // `open` 是 macOS 的命令。Windows / Linux 上「按名字启动某个软件」没有一条
    // 等价的、不经 shell 的路子（要么 shell:AppsFolder，要么 .desktop 名字），
    // 与其猜，不如直说：网址照常开，本地软件这件事只在 macOS 上有。
    if (process.platform !== 'darwin') {
      if (!isUrl) return json(res, 400, { error: '「打开本地软件」只在 macOS 上有；这里先点名字把这一项改成网址' });
      const err = await new Promise((resolve) => {
        const c = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', app]] : ['xdg-open', [app]];
        execFile(c[0], c[1], { timeout: 8000 }, (e, so, se) => resolve(e ? (se || e.message) : ''));
      });
      return err ? json(res, 404, { error: String(err).trim().slice(0, 120) }) : json(res, 200, { ok: true, app });
    }
    const tries = isUrl
      ? [['open', [app]]]
      : isBundle
        // bundle id 认不出来时退回按名字找一次：装的是同一个软件，名字对就还能开
        ? [['open', ['-b', app]], ['open', ['-a', app]]]
        : [['open', ['-a', app]]];

    const run = (cmd) => new Promise((resolve) => {
      execFile(cmd[0], cmd[1], { timeout: 8000 }, (err, so, se) => resolve(err ? (se || err.message) : ''));
    });
    let lastErr = '';
    for (const cmd of tries) {
      const err = await run(cmd);
      if (!err) return json(res, 200, { ok: true, app });
      lastErr = err;
    }
    // 原始 stderr 是英文而且常常只说「文件不存在」——那是在说「没有这个名字的软件」。
    // 照实翻成人话，并给出下一步（改哪儿）。lastErr 只留在服务端日志里。
    console.error(`[app/open] ${app} 失败: ${String(lastErr).trim().slice(0, 200)}`);
    return json(res, 404, {
      error: '没找到这个软件（名字要和「应用程序」里的 .app 一致，也可以填 bundle id 或本地地址）',
    });
  }

  // 本机装了哪些软件 —— 只给「加一项 / 改一项」那个下拉用，读两个目录就够，不查 plist
  if (rest[0] === 'app' && rest[1] === 'list' && method === 'GET') {
    const home = require('os').homedir();
    const dirs = [path.join('/Applications'), path.join(home, 'Applications'),
      path.join('/System/Applications')];
    const names = [];
    for (const dir of dirs) {
      try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!e.isDirectory() || !e.name.endsWith('.app')) continue;
          names.push(e.name.slice(0, -4));
        }
      } catch (_) { /* 那个目录不存在就算了 */ }
    }
    names.sort((a, b) => a.localeCompare(b, 'zh'));
    return json(res, 200, { items: [...new Set(names)] });
  }

  // -------------------------------------------------- 开机（登录）自启
  if (rest[0] === 'autostart') {
    const st = autostartState();
    if (method === 'GET') return json(res, 200, st);
    if (method === 'POST') {
      const b = await body(req);
      if (!st.supported) return json(res, 400, { error: st.reason || '这台机器上不支持' });
      try {
        if (b.on) {
          fs.mkdirSync(path.dirname(st.plist), { recursive: true });
          fs.writeFileSync(st.plist, autostartXml(st.exe));
        } else {
          // 关：先尽力从本次登录里注销（没 load 过会报错，忽略），再删文件
          try { execFileSync('launchctl', ['unload', '-w', st.plist], { timeout: 5000 }); } catch (_) { /* 没导入过 */ }
          if (fs.existsSync(st.plist)) fs.unlinkSync(st.plist);
        }
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
      return json(res, 200, autostartState());
    }
  }

  // -------------------------------------------------- 整理（把一片文件换个位置）
  //
  // 「整理」是**一类任务**，不是 N 个项目各更新了一次：文件换了个位置，
  // 内容一个字节都没改。所以这里只在 tidy.json 里记一条，账本靠 remap 跟着走，
  // 绝不按项目逐条记「今天更新了 1 个文件」—— 那种记录等于把整理说成干活。
  //
  // 三个动作分开，因为都能单独用、也能单独出错：
  //   plan  预演（纯读：多少文件、多大、跨不跨卷、装不装得下）
  //   move  真搬 + 自动改历史
  //   remap 只改历史（用户在访达里已经搬完了，只是没告诉应用）
  if (rest[0] === 'tidy') {
    if (rest[1] === 'plan' && method === 'GET') {
      try {
        return json(res, 200, migrate.plan(u.searchParams.get('from'), u.searchParams.get('to'), {
          merge: u.searchParams.get('merge') === '1',
        }));
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (rest.length === 1 && method === 'GET') {
      return json(res, 200, {
        items: migrate.list(60),
        roots: workspaceRoots(),
        file: path.join(store.HOME, 'tidy.json'),
      });
    }
    if (rest.length === 1 && method === 'POST') {
      const b = await body(req);
      if (tidyBusy) return json(res, 409, { error: '上一次整理还没结束，等它跑完' });
      const from = String(b.from || '').trim();
      const to = String(b.to || '').trim();
      const mode = b.mode === 'remap' ? 'remap' : 'move';
      const merge = !!b.merge;
      tidyBusy = true;
      try {
        const pl = migrate.plan(from, to, { merge });
        if (!pl.ok) return json(res, 400, { error: pl.errors[0], plan: pl });
        // 只改历史时：源目录必须真的不在了（否则改完两边都算「同一批文件」，
        // 老目录以后再动会被记到新路径上）。在访达里复制而不是移动的人会撞到这条。
        if (mode === 'remap') {
          if (pl.srcExists && !b.force) {
            return json(res, 400, { error: '源目录还在。确认真的搬完了再点；如果只是复制了一份，别改历史（两边都会算「有改动」）', plan: pl });
          }
          if (!fs.existsSync(pl.to)) return json(res, 400, { error: '目标目录不存在，先把路径填对', plan: pl });
        }
        let moved = null;
        if (mode === 'move') moved = migrate.doMove(from, to, { merge, deleteSource: !!b.deleteSource });

        // 搬完**立刻**改历史：不留「同一批文件既在旧路径又在新路径」的中间态。
        // 那一刻要是被半小时一次的巡检扫到，就会记成一大堆「新增」。
        //
        // 但跨卷复制、又把原目录留着的时候**先不改**：那是两个完整副本，
        // 历史写过去就成了「两边都算同一批文件」。等用户确认删掉原目录之后
        // 再点「把历史改到新位置」，一次改干净。
        // 撞名没搬走的那些文件仍在老位置，历史必须留在老路径上（传进去跳过）。
        const copiedLeft = !!(moved && moved.mode === 'copied' && moved.leftInPlace);
        const r = copiedLeft ? null : migrate.remapAll(from, to, moved ? moved.conflicts : []);
        // 目标在扫描根之外（移动硬盘 / 另一个卷）→ 记成额外扫描位置。
        // 不记的话，搬走那一刻应用就再也看不见那片文件，且不会报任何错。
        const extra = migrate.ensureVisible(pl.to, workspaceRoots());

        const rec = migrate.add({
          kind: mode,
          from: pl.from, to: pl.to,
          files: pl.files, bytes: pl.bytes, sameDev: pl.sameDev,
          mode: moved ? moved.mode : '', merge,
          conflicts: moved ? moved.conflicts.length : 0,
          leftInPlace: moved ? moved.leftInPlace : false,
          trashed: moved ? moved.trashed : '',
          remap: r, ms: moved ? moved.ms : 0,
          note: String(b.note || '').slice(0, 200),
        });

        // 搬每一次都要留痕。放在这一层而不是 lib/migrate 里 —— 只有这里知道
        // 「这次搬了多少、是真搬还是只改历史、有没有留在原地、撞名几个」。
        journalMove(pl.from, pl.to, {
          mode, files: pl.files, bytes: pl.bytes,
          conflicts: moved && moved.conflicts ? moved.conflicts.length : 0,
          leftInPlace: !!(moved && moved.leftInPlace), remapped: !!r,
        });

        // 缓存全作废：扫描根、月历那套「项目根」都是按老路径算过的
        calRootsCache.clear();
        monthScanCache.clear();
        activityLib.reload();
        touchesLib.reload();

        return json(res, 200, {
          ok: true, plan: pl, moved: moved ? {
            mode: moved.mode, ms: moved.ms, leftInPlace: moved.leftInPlace,
            trashed: moved.trashed, conflicts: moved.conflicts.slice(0, 20),
            conflictCount: moved.conflicts.length,
          } : null,
          remap: r, rec, extraRoots: extra, roots: workspaceRoots(),
        });
      } catch (e) {
        return json(res, e.code === 'TIDY_INVALID' ? 400 : 500, { error: e.message, plan: e.plan || null });
      } finally {
        tidyBusy = false;
      }
    }
  }

  // -------------------------------------------------- 拖入导入
  //
  // 浏览器拖放拿不到文件在磁盘上的原始路径（这是安全策略，改不了），
  // 所以只能把**内容**传上来。分三步是为了让界面能显示进度、也为了能中途取消：
  //   begin（建个临时目录换回 token）→ put（每个文件一次请求）→ done（导入 + 收第一版）
  if (rest[0] === 'import' && method === 'POST' && rest[1] === 'begin') {
    const b = await body(req);
    const inbox = store.ensureInbox();
    const want = String(b.name || '').trim().replace(/[/\\?%*:|"<>]/g, '-') || '导入';
    let dir = path.join(inbox, want);
    if (fs.existsSync(dir)) {
      for (let i = 2; i < 999; i++) {
        if (!fs.existsSync(`${dir} (${i})`)) { dir = `${dir} (${i})`; break; }
      }
    }
    try { fs.mkdirSync(dir, { recursive: true }); }
    catch (e) { return json(res, 400, { error: '收件箱里建目录失败: ' + e.message }); }
    const token = crypto.randomBytes(8).toString('hex');
    pendingImports.set(token, dir);
    return json(res, 200, { token, dir });
  }

  // put 的 body 是**原始字节**，不是 JSON——省掉 base64 那 33% 的膨胀
  if (rest[0] === 'import' && method === 'POST' && rest[1] === 'put') {
    const token = String(u.searchParams.get('token') || '');
    const rel = String(u.searchParams.get('rel') || '');
    const dir = pendingImports.get(token);
    if (!dir) return json(res, 400, { error: '导入会话不存在或已结束' });
    if (!rel || rel.startsWith('/') || rel.includes('..')) return json(res, 400, { error: '非法路径' });

    const out = path.resolve(dir, rel);
    if (!within(out, dir)) return json(res, 400, { error: '路径越出了导入目录' });

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const data = Buffer.concat(chunks);
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, data);
    } catch (e) { return json(res, 400, { error: e.message, rel }); }
    return json(res, 200, { ok: true, bytes: data.length });
  }

  if (rest[0] === 'import' && method === 'POST' && rest[1] === 'mkdir') {
    const b = await body(req);
    const dir = pendingImports.get(String(b.token || ''));
    if (!dir) return json(res, 400, { error: '导入会话不存在或已结束' });
    const rel = String(b.rel || '');
    if (!rel || rel.includes('..')) return json(res, 400, { error: '非法路径' });
    const out = path.resolve(dir, rel);
    if (!within(out, dir)) return json(res, 400, { error: '路径越出了导入目录' });
    try { fs.mkdirSync(out, { recursive: true }); }
    catch (e) { return json(res, 400, { error: e.message }); }
    return json(res, 200, { ok: true });
  }

  if (rest[0] === 'import' && method === 'POST' && (rest[1] === 'done' || rest[1] === 'cancel')) {
    const b = await body(req);
    const token = String(b.token || '');
    const dir = pendingImports.get(token);
    pendingImports.delete(token);
    if (!dir) return json(res, 400, { error: '导入会话不存在' });
    if (rest[1] === 'cancel') {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
      return json(res, 200, { ok: true, cancelled: true });
    }
    try {
      const p = store.addProject({ name: b.name || path.basename(dir), rootPath: dir, group: store.inboxDir() });
      // 自动收版关着就不挂监听（懒注册策略，见 ensureWatchers）
      if (store.readConfig().autoSnapshot !== false) watcher.watch(p);
      let snapshot = null;
      try { snapshot = takeSnapshot(p.id, { note: '拖进收件箱', source: 'import' }); } catch (_) {}
      const latest = { ...p, versionCount: 1, latest: snapshot };
      broadcast('import', { projectId: p.id, name: p.name });
      return json(res, 200, { ok: true, project: latest, snapshot, dir });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  // -------------------------------------------------- 按路径导入（桌面版拖入）
  //
  // 网页里拿不到拖入项的原始路径（浏览器的安全策略），只能把字节读出来再写一份，
  // 于是就有了「复制到收件箱」这套妥协。桌面外壳能直接拿到 file:// 路径
  //（见 macos/build/main.swift 的 DropWebView），所以走这条接口：
  // **文件夹只登记路径，原地读你磁盘上的原文件**——像 Obsidian 打开一个 vault，
  // 一个字节都不复制，项目里的东西还是你原来那份。
  //
  // 单独一个文件没法「原地」引用（项目的最小单位是文件夹），只有这种才退回复制：
  // 落到 <工作根目录>/<文件名>/ 里，和「新建文件」的默认落点保持一致。
  if (rest[0] === 'import' && method === 'POST' && rest[1] === 'paths') {
    const b = await body(req);
    const list = Array.isArray(b.paths) ? b.paths.filter((x) => typeof x === 'string' && x.trim()) : [];
    if (!list.length) return json(res, 400, { error: '缺少 paths' });

    const out = { imported: [], copied: [], failed: [] };
    for (const raw of list.slice(0, 40)) {
      let abs;
      try { abs = path.resolve(raw); } catch (_) { out.failed.push({ path: raw, error: '路径无效' }); continue; }
      let st = null;
      try { st = fs.statSync(abs); } catch (_) { st = null; }
      if (!st) { out.failed.push({ path: abs, error: '路径不存在（可能已经被移走或删掉了）' }); continue; }

      let rootDir = abs;
      let copied = false;
      if (!st.isDirectory()) {
        // 单文件：复制到 <工作根目录>/<主名>/，再按文件夹导入（不然没有目录可挂）
        const stem = path.basename(abs).replace(/\.[^.]+$/, '') || 'imported';
        let dir = path.join(store.inboxDir(), stem);
        for (let i = 2; i < 999 && fs.existsSync(dir); i++) dir = path.join(store.inboxDir(), `${stem} (${i})`);
        try {
          fs.mkdirSync(dir, { recursive: true });
          fs.copyFileSync(abs, path.join(dir, path.basename(abs)));
        } catch (e) {
          out.failed.push({ path: abs, error: '复制失败: ' + e.message });
          continue;
        }
        rootDir = dir;
        copied = true;
      }

      try {
        const p = store.addProject({ name: '', rootPath: rootDir, group: copied ? store.inboxDir() : null });
        // 自动收版关着就不挂监听（懒注册策略，见 ensureWatchers）
        if (store.readConfig().autoSnapshot !== false) watcher.watch(p);
        // 和 /api/projects 走同一本账：导入是这个项目的时间零点
        journalImport(p, { group: copied ? store.inboxDir() : '' });
        let snapshot = null;
        try {
          snapshot = takeSnapshot(p.id, { note: copied ? '拖入文件' : '拖入（原地）', source: 'import' });
        } catch (_) {}
        (copied ? out.copied : out.imported).push({ project: p, snapshot, path: rootDir });
        broadcast('import', { projectId: p.id, name: p.name });
      } catch (e) {
        out.failed.push({ path: abs, error: e.message });
      }
    }
    const first = out.imported[0] || out.copied[0] || null;
    return json(res, 200, {
      ...out,
      project: first ? first.project : null,
      snapshot: first ? first.snapshot : null,
    });
  }

  // -------------------------------------------------- HTML 项目模板
  //
  // GET /api/templates —— 右栏那排卡片要用：名字、一句话说明、主色。
  // 不带正文：10 份 HTML 加起来几十 KB，每次渲染右栏都传一遍纯属浪费。
  //
  // 股权投资项目也挂在这张表里（kind='equity'），但**不能**当成普通模板发过去 ——
  // 它产出的是一个文件夹，前端认 kind 走另一条新建流程。两类东西排在一起，
  // 是因为「新建」这个动作对用户来说只有一处，多开一个入口只会让人找。
  if (rest[0] === 'templates' && method === 'GET') {
    return json(res, 200, {
      templates: tplLib.list(),
      equity: { ...equityLib.META, items: equityLib.ITEMS },
    });
  }

  // -------------------------------------------------- 新建 HTML 项目
  //
  // POST /api/newhtml   { name, template }
  //
  // 「新建 HTML」不再是在**当前项目里**添一个 index.html。
  //
  // 理由很简单：一个人会写很多个页面（报告、作品集、公众号稿…），全都叫
  // index.html 又都躺在同一个项目根下，第二次新建就会撞名、第三次就分不清谁是谁，
  // 版本线也会被搅成一锅 —— 明明是两个不相干的产出，diff 里却显示「改了一个文件」。
  //
  // 所以一个页面 = 一个独立文件夹 = 一条独立版本线，落在工作根目录下：
  //   <工作根目录>/<项目名>/index.html
  //   <工作根目录>/<项目名>/README.md
  // 跟 Obsidian 的一个 vault 里装一堆笔记是一个意思。
  if (rest[0] === 'newhtml' && method === 'POST') {
    const b = await body(req);
    const tplId = String(b.template || 'blank');
    const tpl = tplLib.get(tplId);
    if (!tpl) return json(res, 400, { error: '没有这个模板：' + tplId });

    let name = String(b.name || '').trim().replace(/\s+/g, ' ');
    // 兜底跟前端一致：默认就叫今天（2026-12-03），不叫「未命名页面」——
    // 十几个「未命名页面」躺在树里，比日期难认多了。
    if (!name) {
      const d = new Date();
      name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    if (name.length > 60) return json(res, 400, { error: '项目名太长了（60 字以内）' });
    // 目录名里不能出现分隔符，也不能是 . / ..（会指到父目录去）
    if (/[\/\\:\0]/.test(name) || name === '.' || name === '..') {
      return json(res, 400, { error: '项目名里不能有 / \\ : 这些符号' });
    }

    const root = store.inboxDir();
    try { fs.mkdirSync(root, { recursive: true }); } catch (e) {
      return json(res, 500, { error: '工作根目录建不出来：' + e.message });
    }
    const abs = path.join(root, name);
    if (!within(abs, root)) return json(res, 403, { error: '路径越界了' });

    // 同名文件夹已经在了：把已有的那条项目一起带回去，前端好直接「打开它」——
    // 只回一句「重名」，人还得自己去左边找，白跑一趟。
    if (fs.existsSync(abs)) {
      const dup = store.listProjects().find((p) => path.resolve(p.path) === path.resolve(abs)) || null;
      return json(res, 409, {
        error: `工作根目录里已经有「${name}」这个文件夹了`,
        exists: abs,
        project: dup,
      });
    }

    try {
      fs.mkdirSync(abs);
      fs.writeFileSync(path.join(abs, 'index.html'), tplLib.render(tpl.id, name), 'utf8');
      fs.writeFileSync(path.join(abs, 'README.md'), tplLib.readme(name, tpl.id), 'utf8');
    } catch (e) {
      // 写了一半（多半是磁盘满/权限）：把刚建的目录收掉，别留个空壳在那儿。
      try { fs.rmdirSync(abs); } catch (_) {}
      return json(res, 500, { error: '写入失败：' + e.message });
    }

    let p;
    try {
      p = store.addProject({ name, rootPath: abs, group: root });
    } catch (e) {
      return json(res, 500, { error: '项目登记失败：' + e.message });
    }
    if (store.readConfig().autoSnapshot !== false) watcher.watch(p);
    journalImport(p, { group: root, template: tpl.id });
    let snapshot = null;
    try {
      snapshot = takeSnapshot(p.id, { note: '新建 HTML 项目（' + tpl.name + '）', source: 'import' });
    } catch (_) { /* 收版失败不影响新建本身 */ }
    broadcast('import', { projectId: p.id, name: p.name });

    return json(res, 200, {
      ok: true,
      project: p,
      snapshot,
      template: tpl.id,
      path: abs,
      entry: 'index.html',
    });
  }

  // -------------------------------------------------- 股权投资项目
  //
  // 跟 newhtml 的区别只在「产出的东西」：那个产一个页面，这个产一整个工作目录。
  // 落点同样是工作根目录 —— 所以「把工作根设成 D:\」就等于「默认建在 D 盘」，
  // 不需要再单独记一个盘符（跨系统、跨机器搬家时路径才不会失效）。
  //
  // POST /api/equity/new { name, items:[], dir }
  if (rest[0] === 'equity' && rest[1] === 'new' && method === 'POST') {
    const b = await body(req);
    let name = String(b.name || '').trim().replace(/\s+/g, ' ');
    if (!name) {
      const d = new Date();
      name = `股权-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    if (name.length > 60) return json(res, 400, { error: '项目名太长了（60 字以内）' });
    if (/[\/\\:\0]/.test(name) || name === '.' || name === '..') {
      return json(res, 400, { error: '项目名里不能有 / \\ : 这些符号' });
    }

    const items = Array.isArray(b.items) ? b.items.map(String) : [];
    const files = equityLib.plan(name, items);

    // 落点：默认工作根；允许传 dir，但必须落在已授权的根里（和导入同一把尺子）
    const root = b.dir ? path.resolve(String(b.dir)) : path.resolve(store.inboxDir());
    if (b.dir && !within(root, path.resolve(store.inboxDir())) && !rootFor(root)) {
      return json(res, 403, { error: '只能建在工作根目录（或已导入的项目）里' });
    }
    try { fs.mkdirSync(root, { recursive: true }); } catch (e) {
      return json(res, 500, { error: '目标目录建不出来：' + e.message });
    }
    const abs = path.join(root, name);
    if (!within(abs, root)) return json(res, 403, { error: '路径越界了' });
    if (fs.existsSync(abs)) {
      const dup = store.listProjects().find((p) => path.resolve(p.path) === path.resolve(abs)) || null;
      return json(res, 409, { error: `这个位置已经有「${name}」了`, exists: abs, project: dup });
    }

    // 先建目录再登记：addProject 要求目录存在。写一半失败就把空壳收掉，
    // 别留一个「看着像项目、点开什么都没有」的文件夹。
    try {
      fs.mkdirSync(abs);
    } catch (e) {
      return json(res, 500, { error: '建文件夹失败：' + e.message });
    }
    let p;
    try {
      for (const f of files) {
        const fp = path.join(abs, f.rel);
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, f.content, 'utf8');
      }
      p = store.addProject({ name, rootPath: abs, group: root });
    } catch (e) {
      try { fs.rmSync(abs, { recursive: true, force: true }); } catch (_) {}
      return json(res, 500, { error: '创建失败：' + e.message });
    }

    if (store.readConfig().autoSnapshot !== false) watcher.watch(p);
    journalImport(p, { group: root, template: 'equity' });
    let snapshot = null;
    try {
      snapshot = takeSnapshot(p.id, { note: '新建股权投资项目', source: 'import' });
    } catch (_) { /* 收版失败不影响新建本身 */ }
    broadcast('import', { projectId: p.id, name: p.name });
    return json(res, 200, {
      ok: true, project: p, snapshot, path: abs,
      entry: 'index.html', items: files.map((f) => f.rel),
    });
  }

  // POST /api/equity/extract { projectId }
  //
  // 扫 00-资料，抽文字 → 写 01-整理/_原文摘录.md + 猜几个字段回填表单。
  // 只填空格子：人已经填过的、AI 已经确认过的，一律不动。
  if (rest[0] === 'equity' && rest[1] === 'extract' && method === 'POST') {
    const b = await body(req);
    const p = store.getProject(String(b.projectId || ''));
    if (!p) return json(res, 404, { error: '没有这个项目' });
    const base = path.resolve(p.path);
    const src = path.join(base, '00-资料');
    if (!fs.existsSync(src)) {
      return json(res, 400, { error: '这个项目里没有 00-资料 文件夹，先建一个再把资料拖进去' });
    }

    // 递归收集，跳过隐藏文件和 Office 的临时锁文件（~$开头）
    const files = [];
    (function walk(dir) {
      let list;
      try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const d of list) {
        if (d.name.startsWith('.') || d.name.startsWith('~$')) continue;
        const fp = path.join(dir, d.name);
        if (d.isDirectory()) { walk(fp); continue; }
        if (files.length >= 300) return;
        files.push(fp);
      }
    })(src);

    const rows = [];
    const skipped = [];
    const MAX = 60 * 1024 * 1024;
    for (const fp of files) {
      const rel = path.relative(base, fp);
      let st;
      try { st = fs.statSync(fp); } catch (_) { continue; }
      if (st.size > MAX) { skipped.push([rel, '文件超过 60MB，跳过']); continue; }
      let buf;
      try { buf = fs.readFileSync(fp); } catch (e) { skipped.push([rel, e.message]); continue; }
      let r;
      try { r = officeLib.extractText(buf, fp); } catch (e) { r = { text: '', kind: 'err', why: e.message }; }
      if (!r.text || !r.text.trim()) { skipped.push([rel, r.why || '里面没有可读的文字']); continue; }
      rows.push({ rel, kind: r.kind, text: r.text });
    }

    if (!rows.length) {
      return json(res, 400, {
        error: '一个文件都没抽出文字',
        skipped: skipped.slice(0, 20),
      });
    }

    const all = rows.map((r) => r.text).join('\n');
    const fields = equityLib.guessFields(all.slice(0, 400000));
    const at = new Date().toLocaleString('zh-CN');
    const dump = equityLib.renderDump({ rows, skipped, total: files.length, at });

    // 写盘：摘录 + 表单种子。两处都 mute 一下，免得 watcher 把中间状态收成一版。
    try { watcher.mute(p.id, 5000); } catch (_) {}
    try {
      const outDir = path.join(base, '01-整理');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, '_原文摘录.md'), dump.md, 'utf8');

      const htmlPath = path.join(base, 'index.html');
      if (fs.existsSync(htmlPath)) {
        const html = fs.readFileSync(htmlPath, 'utf8');
        const next = equityLib.mergeSeed(html, fields, {
          at, files: rows.length, chars: dump.chars,
        });
        if (next && next !== html) fs.writeFileSync(htmlPath, next, 'utf8');
      }
    } catch (e) {
      return json(res, 500, { error: '写文件失败：' + e.message });
    }

    let snapshot = null;
    try {
      snapshot = takeSnapshot(p.id, { note: '从 00-资料 抽取文字并回填', source: 'import' });
    } catch (_) {}

    return json(res, 200, {
      ok: true,
      files: rows.length,
      total: files.length,
      chars: dump.chars,
      fields,
      filled: Object.keys(fields).length,
      skipped: skipped.slice(0, 20),
      snapshot,
    });
  }

  // POST /api/equity/save { projectId, fields }
  //
  // 表单页在预览 iframe 里（7701），跟这里是两个源，它自己发不了请求，
  // 所以由父页面把 postMessage 转过来。落点是 index.html 里的种子 ——
  // 也就是说「填格子」改的是文件本身，会进版本线，不是存在浏览器里那种草稿。
  // 这里**不** mute watcher：人停手 3 秒自动收一版，正是想要的节奏。
  if (rest[0] === 'equity' && rest[1] === 'save' && method === 'POST') {
    const b = await body(req);
    const p = store.getProject(String(b.projectId || ''));
    if (!p) return json(res, 404, { error: '没有这个项目' });
    const fields = b.fields && typeof b.fields === 'object' ? b.fields : null;
    if (!fields) return json(res, 400, { error: '缺少 fields' });
    // 只认 200 个键、每个值 20KB 以内：这是本地服务，但别留一个「随便写多大都行」的口子
    const keys = Object.keys(fields).slice(0, 200);
    if (keys.length !== Object.keys(fields).length) return json(res, 400, { error: '字段太多了' });

    const htmlPath = path.join(path.resolve(p.path), 'index.html');
    if (!fs.existsSync(htmlPath)) return json(res, 400, { error: '项目里没有 index.html' });
    let html;
    try { html = fs.readFileSync(htmlPath, 'utf8'); } catch (e) {
      return json(res, 500, { error: '读不了 index.html：' + e.message });
    }
    const slim = {};
    for (const k of keys) {
      const v = fields[k] == null ? '' : String(fields[k]);
      if (v.length > 20000) return json(res, 400, { error: '有个格子内容太长了：' + k });
      slim[k] = v;
    }
    const next = equityLib.writeSeed(html, slim);
    if (!next) return json(res, 400, { error: 'index.html 里没有 eqSeed，可能不是股权项目的表单' });
    if (next !== html) {
      try { fs.writeFileSync(htmlPath, next, 'utf8'); } catch (e) {
        return json(res, 500, { error: '写文件失败：' + e.message });
      }
    }
    return json(res, 200, { ok: true, changed: next !== html });
  }

  // -------------------------------------------------- 发布
  //
  // 写文件的落点也走一道闸：只允许写进「导出目录」（设置里可改）。
  // 这是本地服务，但前端 Hussar 都能发请求，落点不设限就等于给同网的任意脚本
  // 一个「往磁盘任意位置写文件」的接口。

  if (rest[0] === 'publish' && method === 'POST') {
    const b = await body(req);
    const src = b.path ? path.resolve(b.path) : '';
    if (!src) return json(res, 400, { error: '缺少 path' });
    if (!rootFor(src) && !within(src, path.resolve(store.inboxDir()))) {
      return json(res, 403, { error: '只能发布已导入的项目，或收件箱里的文件夹' });
    }
    if (!fs.existsSync(src)) return json(res, 400, { error: '路径不存在: ' + src });

    const cfgNow = store.readConfig();
    const pc = (cfgNow.publish || {});
    // 面板里显式选了模板就用它；没选就按「外观 → 导出」解析（与界面一致 / 单独指定）
    const theme = themesLib.getTheme(b.theme || exportThemeId(cfgNow)).id;
    const author = b.author !== undefined ? b.author : (pc.author || '');
    const opts = {
      theme, author, title: b.title,
      inlineImages: b.inlineImages !== undefined ? b.inlineImages : pc.inlineImages !== false,
      inlineMaxMB: pc.inlineMaxMB,
      makeIndex: pc.makeIndex !== false,
      nav: pc.nav !== false,
    };

    // 预览：把站点真渲一份出来写到临时目录，再用 /live/<token> 打开。
    // 这样「多选模板看看效果」和「真的发布」用的是同一份渲染结果，不会两套样子。
    if (rest[1] === 'preview') {
      try {
        const isFile = fs.statSync(src).isFile();
        // 单文件的预览要把图片内联起来——它的图片在源目录里、不会被拷进预览目录，
        // 不内联就是一片碎图。真正的导出（buildSingle）本来也是内联的，两边保持一致。
        const r = publish.buildSite(src, { ...opts, inlineImages: isFile || opts.inlineImages === true });
        fs.mkdirSync(PUBLISH_PREVIEW, { recursive: true });
        const token = crypto.randomBytes(6).toString('hex');
        const dir = path.join(PUBLISH_PREVIEW, token);
        publish.writeToDir(r.files, dir);
        // 顺手清理：预览是临时的，攒着只会白白占空间
        try {
          const olds = fs.readdirSync(PUBLISH_PREVIEW)
            .filter((n) => n !== token)
            .sort((a, b2) => fs.statSync(path.join(PUBLISH_PREVIEW, b2)).mtimeMs - fs.statSync(path.join(PUBLISH_PREVIEW, a)).mtimeMs);
          for (const old of olds.slice(4)) fs.rmSync(path.join(PUBLISH_PREVIEW, old), { recursive: true, force: true });
        } catch (_) {}
        return json(res, 200, {
          ok: true,
          index: r.index || (r.files[0] && r.files[0].name) || 'index.html',
          token: b64url(dir), files: r.files.length, warnings: r.warnings,
        });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    if (rest[1] === 'plan') {
      try {
        const pl = publish.plan(src, opts);
        return json(res, 200, { ok: true, plan: pl });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    if (rest[1] === 'run') {
      const target = b.target || pc.target || 'dir';
      try {
        if (target === 'zip') {
          const r = publish.buildSite(src, opts);
          const zip = makeZip(r.files.map((f) => ({ name: f.name, data: f.data, mtime: f.mtime })));
          const name = String(b.name || publish.zipName(r.ctx.siteTitle, theme));
          // ZIP **一定同时落一份到导出目录**。浏览器里的下载在系统外壳（WKWebView）
          // 里多半没有下文，光返回字节等于用户拿不到东西；落盘了就有保底。
          const destDir = resolveExportDest(b.dest);
          fs.mkdirSync(destDir, { recursive: true });
          const file = path.join(destDir, name);
          fs.writeFileSync(file, zip);
          return json(res, 200, {
            ok: true, kind: 'zip', name, file, size: zip.length,
            data: zip.toString('base64'),
            files: r.files.map((f) => f.name), warnings: r.warnings,
          });
        }

        if (target === 'single') {
          const s = publish.buildSingle(src, opts);
          const destDir = resolveExportDest(b.dest);
          fs.mkdirSync(destDir, { recursive: true });
          const file = path.join(destDir, s.name);
          fs.writeFileSync(file, s.data);
          return json(res, 200, {
            ok: true, kind: 'single', file, name: s.name, size: s.data.length, warnings: s.warnings,
          });
        }

        // dir：整个站点写到一个文件夹里
        const r = publish.buildSite(src, opts);
        const base = resolveExportDest(b.dest);
        const destDir = path.join(base, String(b.name || r.ctx.siteTitle).replace(/[/\\?%*:|"<>]/g, '-'));
        publish.writeToDir(r.files, destDir);
        return json(res, 200, {
          ok: true, kind: 'dir', dir: destDir, count: r.files.length,
          index: r.index, files: r.files.map((f) => f.name), warnings: r.warnings,
        });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
  }

  return json(res, 404, { error: 'not found' });
}

// ---------------------------------------------------------------- 预览服务

function sendHtml(res, html) {
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

/**
 * 跳转。
 * redirect() 接受**未编码**的路径，逐段百分号编码后才写 Location——
 * HTTP 头只能放 ISO-8859-1，而路径里几乎一定会有中文（「末日地下堡垒/index.html」），
 * 直接塞进去会让 writeHead 抛 ERR_INVALID_CHAR，整个预览变 500。
 * redirectRaw() 用于**已经编码过**的 URL（比如 u.pathname），再编一次会变成 %25 双重转义。
 */
function redirectRaw(res, pathname) {
  res.writeHead(302, { Location: pathname });
  res.end();
}
function redirect(res, to) {
  redirectRaw(res, String(to).split('/').map((s) => encodeURIComponent(s)).join('/'));
}

function notFound(res, msg) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(msg || '404');
}

function handlePreview(req, res, u) {
  // 注入脚本自身
  if (u.pathname === '/_demonotes/inject.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    return res.end(INJECT);
  }

  // 两种根：
  //   /p/<projectId>/<version>/…   版本快照（建了版本线的项目）
  //   /live/<token>/…              真实目录（还没建版本线的文件夹 / 文件）
  let rootDir = null;
  let fallbackRoot = null;
  let entryHint = null;
  let relRaw = '';

  const snap = u.pathname.match(/^\/p\/([a-f0-9]+)\/(v\d+)(\/.*)?$/);
  const live = u.pathname.match(/^\/live\/([A-Za-z0-9_-]+)(\/.*)?$/);

  if (snap) {
    const pid = snap[1]; const ver = snap[2];
    relRaw = snap[3] || '/';
    const vDir = store.versionDir(pid, ver);
    const mfPath = path.join(vDir, 'manifest.json');
    if (!fs.existsSync(mfPath)) return notFound(res, '版本不存在: ' + ver);
    const manifest = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    // 入口在第一次收版时就固化了，优先信它，别每来一次请求重新猜
    entryHint = manifest.entry || store.inferEntry(manifest.files);

    // 轻量快照（默认）不复制文件——项目本来就在你自己的磁盘上，为「能看见它」
    // 再复制一份纯属白占空间。只有完整备份模式才有 files/ 副本。
    // 没有副本就**直接看工作目录**：图片、html、md 全都读真源，一个字节都不多占。
    const vFiles = path.join(vDir, 'files');
    let proj = null;
    try { proj = store.getProject(pid); } catch (_) { proj = null; }
    const liveRoot = (proj && proj.path && fs.existsSync(proj.path)) ? path.resolve(proj.path) : null;
    let hasCopy = false;
    try { hasCopy = fs.existsSync(vFiles) && fs.readdirSync(vFiles).length > 0; } catch (_) { hasCopy = false; }
    if (hasCopy) { rootDir = vFiles; fallbackRoot = liveRoot; }
    else { rootDir = liveRoot || vFiles; fallbackRoot = null; }
  } else if (live) {
    relRaw = live[2] || '/';
    let decoded = '';
    try { decoded = unb64url(live[1]); } catch (_) { return notFound(res, 'token 无法解析'); }
    const root = path.resolve(decoded);
    // 只允许已导入的项目 / 工作区（以及发布预览目录），否则这个端口等于「读任意本地文件」
    if (!isLiveAllowed(root)) return notFound(res, '这个路径不在已导入的工作区里');
    if (!fs.existsSync(root)) return notFound(res, '目录已不存在: ' + root);
    rootDir = root;
  } else {
    return notFound(res);
  }

  let rel = '';
  try { rel = decodeURIComponent(relRaw.replace(/^\//, '')); } catch (_) { return notFound(res, '路径编码有误'); }

  let abs = path.resolve(rootDir, rel);
  if (!within(abs, rootDir)) { res.writeHead(403); return res.end('403'); }
  // 副本里缺这一个（完整备份超出预算 / 轻量快照）就回落到工作目录看真源
  if (!fs.existsSync(abs) && fallbackRoot) {
    const alt = path.resolve(fallbackRoot, rel);
    if (within(alt, fallbackRoot) && fs.existsSync(alt)) { rootDir = fallbackRoot; abs = alt; }
  }
  if (!fs.existsSync(abs)) return notFound(res, '404 ' + rel);

  const st = fs.statSync(abs);

  // -------------------------------------------------- 目录
  if (st.isDirectory()) {
    // 目录 URL 必须以 / 结尾，否则页面里的相对链接会解析到上一层去
    // （u.pathname 已经是百分号编码过的，必须走 redirectRaw，不能再编一次）
    if (!u.pathname.endsWith('/')) return redirectRaw(res, u.pathname + '/');

    // 版本根：有固化入口就直接跳过去（保持「打开版本 = 打开入口页」的语义）
    if (!rel && entryHint) return redirect(res, entryHint);

    let out;
    try {
      // cfg 是启动时读的快照；外观在设置里改完要立刻见效，所以这里每次重读
      let pvNow = cfg.preview || {};
      let pvTheme = previewThemeId(cfg);
      try { const c = store.readConfig(); pvNow = c.preview || {}; pvTheme = previewThemeId(c); } catch (_) {}
      out = render.renderDirectory(abs, {
        title: path.basename(abs),
        theme: pvTheme,
        preview: { ...pvNow, theme: pvTheme || 'app' },   // 'own'（保持源文件）→ 应用自己的 markdown 样式
      });
    }
    catch (e) { return notFound(res, '渲染失败: ' + e.message); }
    if (out.type === 'redirect') return redirect(res, out.to);
    return sendHtml(res, out.html);
  }

  // -------------------------------------------------- 文件
  if (!st.isFile()) return notFound(res, '不是文件');

  const name = path.basename(abs);
  const kind = store.kindOf(name);

  if (kind === 'md') {
    let text = '';
    try { text = fs.readFileSync(abs, 'utf8'); } catch (e) { return notFound(res, '读不到: ' + e.message); }
    // 同目录还有哪些文件，做成可点的胶囊附在文末
    let info = null;
    try { info = store.listDir(path.dirname(abs)); } catch (_) {}
    // cfg 是启动时读的快照；外观在设置里改完要立刻见效，所以这里每次重读
    let pvNow = cfg.preview || {};
    let pvTheme = previewThemeId(cfg);
    try {
      const c = store.readConfig();
      pvNow = c.preview || {};
      pvTheme = previewThemeId(c);   // 'own'（保持源文件）→ null，不套主题
    } catch (_) {}
    return sendHtml(res, render.markdownFilePage(name, text, info, {
      theme: pvTheme,
      extraCss: render.previewCss({ ...pvNow, theme: pvTheme || 'app' }),
    }));
  }

  // 图片一律吐原始字节。
  // 千万不能在这里包一层查看页——HTML 页面里的 <img src="logo.png">
  // 走的是同一个路由，包成网页整站就全变成「查看器」了。
  let data = fs.readFileSync(abs);

  if (kind === 'html') {
    let html = data.toString('utf8');
    // 剥离页面自带的 CSP，否则注入脚本会被拦截
    html = html.replace(/<meta[^>]*http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*>/gi, '');
    // 设置里选了「html 产出物也套用预览风格」时，把主题 CSS 注进去（默认不注，见 htmlPreviewThemed）
    if (htmlPreviewThemed()) {
      let c = cfg;
      try { c = store.readConfig(); } catch (_) {}
      const tid = previewThemeId(c);
      if (tid) {
        html = injectHeadStyle(html, themesLib.getTheme(tid).css
          + render.previewCss({ ...(c.preview || {}), theme: tid }));
      }
    }
    const tag = '<script src="/_demonotes/inject.js"></script>';
    if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, tag + '</body>');
    else html += tag;
    data = Buffer.from(html, 'utf8');
  }

  const ext = path.extname(abs).toLowerCase();
  // MIME 表认不出的（无扩展名、或「xxx.jpg【贵】」这种带尾巴的名字）按魔数嗅探：
  // 不兜这一层的话，图库页里这些图全都变成下载而不是显示。
  let ctype = MIME[ext];
  if (!ctype) {
    const sn = store.sniffMediaKind ? store.sniffMediaKind(abs) : null;
    ctype = sn || 'application/octet-stream';
  }
  res.writeHead(200, {
    'Content-Type': ctype,
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

// ---------------------------------------------------------------- 主服务静态

function handleApp(req, res, u) {
  if (u.pathname.startsWith('/api/')) return handleApi(req, res, u);

  let rel = u.pathname === '/' ? '/index.html' : u.pathname;
  const abs = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!abs.startsWith(PUBLIC) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404');
  }
  const ext = path.extname(abs).toLowerCase();
  const data = fs.readFileSync(abs);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

// ---------------------------------------------------------------- 启动

const app = http.createServer((req, res) => {
  const u = new URL(req.url, `http://localhost:${APP_PORT}`);
  Promise.resolve()
    .then(() => handleApp(req, res, u))
    .catch((e) => json(res, 500, { error: e.message }));
});

const preview = http.createServer((req, res) => {
  const u = new URL(req.url, `http://localhost:${PREVIEW_PORT}`);
  try { handlePreview(req, res, u); } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 ' + e.message);
  }
});

// 端口被占：不要甩一段 EADDRINUSE 栈。
// 这个软件最常见的「打不开」就是这个 —— 上一次没关干净，或者另一个副本还开着。
// 说清楚「是谁占了、怎么办」，比让用户去搜 'listen EADDRINUSE :::7700' 有用得多。
function onListenError(port, what) {
  return (e) => {
    if (e && e.code === 'EADDRINUSE') {
      console.error(`\n  !! ${what}端口 ${port} 已经被占用。`);
      console.error('     多半是上一个 Demonotes 还在跑（或者别的程序用了这个端口）。');
      console.error(`     先打开 http://localhost:${port} 看看是不是已经开着；`);
      console.error(`     要换端口：DEMONOTES_APP_PORT / DEMONOTES_PREVIEW_PORT 环境变量。\n`);
    } else {
      console.error(`\n  !! ${what}端口 ${port} 起不来：${e && e.message}\n`);
    }
    process.exit(1);
  };
}

// 启动时把所有项目的老档案一次性搬走。
//
// migrateLegacy 平时是「谁被打开就搬谁」，够懒也够安全，但对用户不友好：升级之后
// 访达里那一排 _demonotes_*.md 还在，得把每个项目都点开一遍才陆续消失。他要的是
// 「主文件夹立刻干净」，所以这里主动扫一遍。migrateLegacy 幂等、不覆盖已有文件、
// 项目目录不存在时直接跳过，扫全量没有额外风险。
function migrateAllDocs() {
  let moved = 0;
  let projects = [];
  try { projects = store.listProjects() || []; } catch (_) { return; }
  for (const p of projects) {
    try {
      const list = store.projdocs.migrateLegacy(p);
      moved += list.length;
      for (const m of list) {
        console.log(`  [档案搬家] ${path.relative(path.dirname(p.path), m.from)} -> ${m.to}`);
      }
    } catch (_) { /* 单个项目搬不动不影响启动 */ }
  }
  if (moved) console.log(`  项目档案已搬到数据目录：${moved} 个文件（放回项目文件夹只会让主目录变乱）`);
}
migrateAllDocs();

// 档案根从 `<数据目录>/docs` 搬到 `<工作根目录>/记录`。这里补上「旧位置 → 新位置」
// 的搬家，否则升级之后会看着像「纪录全没了」——文件还在，只是还在老地方。
try {
  const n = store.migrateDocRoots([store.LEGACY_DOCS_DIR]);
  if (n) console.log(`  项目档案已搬进工作根目录：${n} 个文件 -> ${store.recordsRoot()}`);
} catch (_) { /* 搬不动不影响启动 */ }

// 启动清扫：把上次没收完的残缺版本目录（没有 manifest 的 vN）挪出版本线。
// 不扫的话侧栏会挂着一个点开什么都没有的版本，看起来像「文件没收到」的灵异 bug。
try {
  const swept = store.sweepIncompleteVersions();
  for (const s of swept) console.log(`  [残版清理] ${s.project} ${s.from} 已挪出（${s.to}）`);
} catch (_) { /* 清扫失败不影响启动 */ }

// 快照瘦身：老版本是真把项目复制了一份进数据目录，升级上来先还给用户。
// 只在「默认是轻量方式、且还没瘦过身」时自动跑一次；想留着副本的去设置里
// 把快照方式切成「完整备份」，之后收的新版就不再动。
// 推到下一轮事件循环再跑：删 2GB 的副本要一会儿，同步跑会把「双击图标到看见界面」
// 拖长，界面先出来、瘦身随后进行（和下面的每日活动扫描同一个道理）。
setImmediate(() => {
  try {
    const c = store.readConfig();
    if (c.snapshotMode !== 'full' && !c.slimmedAt) {
      const r = store.slimSnapshots({});
      if (r.versions) {
        console.log(`  [快照瘦身] ${r.versions} 版删掉了文件副本，腾出 ${(r.bytesFreed / 1048576).toFixed(0)}MB（保留 ${r.textKept} 个文本文件）`);
      }
      for (const e of r.errors.slice(0, 5)) console.log(`  [快照瘦身] 有一版没清干净：${e}`);
      store.writeConfig({ slimmedAt: new Date().toISOString() });
    }
  } catch (_) { /* 瘦身失败不影响启动 */ }
});

// 统一日志：把老项目的历史版本补进新账（幂等，重启多次也只补缺的），
// 再顺手从各个项目自带的 .demonotes/journal.jsonl 捞一次 —— 万一上次的主账没保住。
try {
  const bf = backfillJournal();
  if (bf.versions || bf.imports) console.log(`  [统一日志] 补齐历史：${bf.imports} 条导入、${bf.versions} 条版本`);
} catch (_) { /* 回填失败不影响启动 */ }
// 镜像找回要挨个读项目目录的 .demonotes/journal.jsonl —— 候选来自历史活动账
// （近 2000 个目录），里面混着云盘挂载点、已拔掉的移动硬盘路径，同步读一 open
// 就把事件循环摁死（14:17 实测界面/API 全卡死 3 分钟）。用异步版：磁盘等待
// 交给线程池，云盘再慢主循环照常转。推到 listen 之后慢慢补。
setImmediate(async () => {
  try {
    const rp = await journalLib.repairFromMirrorsAsync(journalCandidateDirs());
    if (rp.added) console.log(`  [统一日志] 从项目里的镜像找回 ${rp.added} 条（翻了 ${rp.scanned} 个目录）`);
  } catch (_) { /* 找回失败不影响启动 */ }
});

// 每日活动：**每次启动自动跑一次**。
//
// 用 setImmediate 推到下一轮事件循环，而不是在 listen 之前同步跑：扫工作区要
// stat 几万个文件（8GB 那类目录），同步跑会把「双击图标到能看见界面」拉长好几秒。
// 界面先出来，账本随后补上。
//
// 之后每 30 分钟再扫一次——桌面端常常一开一整天，只靠启动那一次的话，
// 下午干的活要到明天开机才被记上。扫描只读 mtime，指纹没变就不写盘、不计数。
function scheduleActivityScan() {
  setImmediate(async () => {
    try {
      const r = await runActivityScan();
      const n = r.items.length;
      if (n) console.log(`  [今日活动] 记下 ${n} 个目录（${r.items.reduce((s, x) => s + x.files, 0)} 个文件）`);
    } catch (e) {
      console.log(`  [今日活动] 扫描失败：${e.message}`);
    }
    // 只记「今天」的话，软件没开的那几天永远是空的——账本一打开就是几个洞。
    // mtime 能证明「那天动过什么」，所以顺手把最近 7 天缺的补上。
    // 只补缺、不改已有（理由见 backfillRecent 的注释），一次遍历，0.3 秒量级。
    try {
      const b = await backfillRecent(7);
      if (b.filled) console.log(`  [今日活动] 补记 ${b.filled} 条：${b.daysDone.join(', ')}`);
    } catch (e) {
      console.log(`  [今日活动] 补记失败：${e.message}`);
    }
  });
  const timer = setInterval(() => {
    runActivityScan().catch(() => { /* 后台巡检失败不打扰用户 */ });
  }, 30 * 60 * 1000);
  timer.unref();
}
scheduleActivityScan();

// 「谁做的 / 什么模型」：会话账本这一路要读各家几百 MB 的日志（首次全量 1.6 秒），
// 必须在 listen 之后再慢慢补，界面不能等它。之后每次启动走增量：
// 只重读变长了的日志，实测几毫秒。
setImmediate(() => {
  try {
    const r = store.whoFromSessions();
    if (r.fromSession) {
      console.log(`  [谁写的] 会话账本认出 ${r.fromSession}/${r.count} 个项目（${r.ms}ms，${r.files} 个会话文件）`);
    }
  } catch (e) {
    console.log(`  [谁写的] 会话账本识别失败（不影响使用）：${e.message}`);
  }
});

app.listen(APP_PORT, '0.0.0.0', () => {
  console.log(`\n  Demonotes 主界面   http://localhost:${APP_PORT}`);
}).on('error', onListenError(APP_PORT, '主界面'));
preview.listen(PREVIEW_PORT, '0.0.0.0', () => {
  const nets = [];
  const os = require('os');
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) nets.push(ni.address);
    }
  }
  console.log(`  预览服务         http://localhost:${PREVIEW_PORT}`);
  console.log(`  数据目录         ${store.HOME}`);
  console.log(`  监听后端         ${watcher.backend}`);
  if (nets.length) console.log(`  手机同 WiFi 访问  http://${nets[0]}:${APP_PORT}`);
  console.log('');
}).on('error', onListenError(PREVIEW_PORT, '预览服务'));

process.on('SIGINT', () => { watcher.closeAll(); process.exit(0); });
