/**
 * 存储层：项目索引、版本快照、manifest
 *
 * 全部数据在 DEMONOTES_HOME（默认 ~/.demonotes）下，
 * 绝不写入被监听的工作目录。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const agentLib = require('./agent');   // 「谁写的这一版」的识别，见 lib/agent.js
const sessionsLib = require('./sessions'); // 本机 agent 会话账本，见 lib/sessions.js
const whodoc = require('./whodoc');    // 项目自带的「谁做的」档案，见 lib/whodoc.js
const projdocs = require('./projdocs'); // 项目内的记忆/工作日志（给 AI 读的两份文件）

// 「谁写的」这套字段的口径版本。识别办法升级过一次（原来只认目录痕迹文件，
// 现在加上了会话账本），所以要有个版本号，**提升后全体老项目自动重认一遍**，
// 否则它们的 whoChecked 标记会让新算法永远轮不到它们。
const WHO_VERSION = 2;

// ---------------------------------------------------------------- 数据目录
//
// 改名（VibeLens → Demonotes）留下的唯一一件麻烦事：老用户的版本库在
// ~/.vibelens 里，新版本默认找 ~/.demonotes。不能要求用户自己 mv —— 那一步
// 一旦漏掉，表现就是「打开 app 发现项目和版本全不见了」，比不改名还糟。
//
// 所以做一次性自动迁移，规则三条：
//   1. 显式指定了环境变量就完全不动它（测试与多实例都靠这个）；
//   2. 只有「新目录不存在、旧目录存在」才迁移；两者都在就视为已迁过，不碰；
//   3. 迁移失败一律退回旧目录继续用 —— 宁可继续用旧名字，也不能因为改名
//      把用户的版本库弄丢。同卷 rename 是原子且瞬时的，132M 也不会拖慢启动。
//
// 注意调用时机：本函数必须在任何 mkdir 之前跑完。外壳（main.swift）也会写
// 日志到数据目录，它那边有同样一份逻辑并且更早执行，就是为了不让
// 「先建出空的新目录」把这里的迁移条件（新目录不存在）变成永假。
const LEGACY_HOME = path.join(os.homedir(), '.vibelens');
const DEFAULT_HOME = path.join(os.homedir(), '.demonotes');

function resolveHome() {
  const explicit = process.env.DEMONOTES_HOME || process.env.VIBELENS_HOME;
  if (explicit) return explicit;
  if (fs.existsSync(DEFAULT_HOME) || !fs.existsSync(LEGACY_HOME)) return DEFAULT_HOME;
  try {
    fs.renameSync(LEGACY_HOME, DEFAULT_HOME);
    console.log(`[demonotes] 数据目录已迁移：${LEGACY_HOME} -> ${DEFAULT_HOME}`);
    return DEFAULT_HOME;
  } catch (e) {
    console.error(`[demonotes] 数据目录迁移失败（${e.code || e.message}），继续使用 ${LEGACY_HOME}`);
    return LEGACY_HOME;
  }
}

const HOME = resolveHome();

// 项目档案（记忆 / 工作日志）早期集中放在数据目录 `<HOME>/docs/`。后来用户明确
// 要求「记录也收在工作根目录里」，于是搬到了 `<工作根目录>/记录/`（见文件末尾的
// syncDocsRoot）。这里先把旧位置记下来：模块加载期间有任何一次读写落下之前，
// 路径必须是可用的，不能等配置读完才 set。
projdocs.setDocsRoot(path.join(HOME, 'docs'));

// 交回给 agent 的反馈文件名。旧名留着只为一件事：忽略规则要能挡住改名之前
// 残留在工作目录里的那个文件，否则收版会把它当成新内容反复收进版本线。
const FEEDBACK_FILE = '_demonotes_feedback.md';
const LEGACY_FEEDBACK_FILE = '_vibelens_feedback.md';

// 默认忽略规则
// 注意：所有点开头的文件/目录已被下方 isIgnored 一刀切忽略，
// 这里保留同名条目只为把「为什么忽略它」写在明面上，不靠通配规则去猜。
const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'out',
  '.demonotes', '.vibelens', '.cache', '.vite', 'coverage', '__pycache__',
  '.workbuddy',   // agent 的元数据/记忆，不是 AI 产出物，别混进版本线
  // 工作根目录自己也是一条项目（「新建落在工作根目录」要用），里面躺着
  // 每个项目的记录（memory.md / daily.md）。不挡的话，写一行日志 = 收一版。
  '记录',
]);
const IGNORE_FILES = new Set([
  '.DS_Store', 'Thumbs.db', FEEDBACK_FILE, LEGACY_FEEDBACK_FILE,
  // 记忆 / 工作日志：它们本来就住在项目里，但由本工具写入。
  // 不忽略的话，「写一行日志」= 一次改动 = 收一版 = 再写一行日志……自己喂自己。
  projdocs.MEMORY_FILE, projdocs.DAILY_FILE,
]);
const IGNORE_EXT = new Set(['.log']);
// 编辑器 / 系统的临时文件、各类备份：这些一变就收一版，纯属版本噪声
const IGNORE_PATTERNS = [
  /^\._/,              // macOS AppleDouble
  /~$/,                // 各类备份文件
  /^\.~lock\./,        // LibreOffice 锁文件
  /^\$~/,              // Windows Office 锁文件
  /\.sw[a-p]$/i,       // vim swap
  /\.(bak|old|orig)(\.|$)/i,  // foo.bak / xxx.REVD.bak.html / a.old
];
// 单个文件超过这个体积就只记 hash、不存内容。
// 为什么从 5MB 提到 50MB：单文件 HTML 最常见的膨胀方式就是内嵌 base64 图片，
// 而**超限的文件在预览里会直接 404**（只记了 hash，快照里没有内容）。
// 用户的「末日地下堡垒」主文件已经 3.31MB，离 5MB 太近，随时会踩线翻车。
// 50MB 足够覆盖绝大多数单页应用，同时挡住真正的大二进制文件把版本库撑爆。
// 可用 config.json 的 maxFileSize 覆盖，不必改代码。
const MAX_FILE_SIZE = 50 * 1024 * 1024;

// 允许做文本 diff 的扩展名
const TEXT_EXT = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.json', '.md', '.txt', '.svg', '.xml', '.yml', '.yaml', '.csv',
  '.vue', '.svelte', '.py', '.sh', '.env', '.gitignore',
]);

// ---------------------------------------------------------------- 可显示的文件类型
// 「项目」不再只认 html：markdown、图片文件夹同样是能打开看的东西。
// 侧栏树的文件行、预览页的入口推断、扫描候选判定，共用这一张表。
const VIEW_EXT = {
  html: ['.html', '.htm'],
  md: ['.md', '.markdown'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp', '.ico'],
};
const EXT_KIND = new Map();
for (const [kind, list] of Object.entries(VIEW_EXT)) {
  for (const ext of list) EXT_KIND.set(ext, kind);
}
const MD_RE = /\.(md|markdown)$/i;
const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;

/** 按扩展名判断文件属于哪类可显示内容；不是可显示的返回 null */
function kindOf(name) {
  return EXT_KIND.get(path.extname(name).toLowerCase()) || null;
}

/**
 * 魔数嗅探：微信 / 网盘落盘的文件经常把扩展名弄丢（「提示：点开扫码」其实是一张
 * JPEG），或者带着尾巴（「xxx.jpg【贵】」）。读文件头十几字节判断真实类型，
 * 返回 MIME（image/jpeg …）或 null。只读一次文件头，代价可忽略。
 */
function sniffMediaKind(absPath) {
  let fd = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    if (n < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
    if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
    if (buf.slice(0, 4).toString('latin1') === '1a45') return 'video/webm';   // EBML / matroska
    if (buf.slice(0, 4).toString('latin1') === 'RIFF') return 'video/avi';    // 前面没认成 WEBP 的 RIFF 当 AVI
    if (buf.slice(4, 8).toString('latin1') === 'ftyp') return 'video/mp4';    // mp4 / mov / m4v 同族
    return null;
  } catch (_) { return null; }
  finally { if (fd != null) { try { fs.closeSync(fd); } catch (_) {} } }
}

function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'projects'), { recursive: true });
  if (!fs.existsSync(configPath())) {
    fs.writeFileSync(configPath(), JSON.stringify({
      appPort: 7700,
      previewPort: 7701,
      debounceMs: 3000,
      maxDepth: 6,
      // 单个文件超过这个字节数就只记 hash、不存内容（预览里会 404）。
      // 50MB 是为「单文件 HTML + 内嵌 base64 图片」这类项目留的余量。
      maxFileSize: 50 * 1024 * 1024,
      // ------------------------------------------------------------------ 存档方式
      // **只有一种：每个文件的每一版都落成真文件（档案）。**
      //
      // 曾经默认是 'lite'（只记清单 + 小文本），理由是怕 11GB 素材库被整份复制。
      // 但那等于「历史只记了个文件名」：工作目录一删，版本线里就只剩下一串路径，
      // 回滚不出来——而这个工具的立身之本就是「每一次写出都留底」。
      // 所以改回真文件，代价用硬链接摊薄：没改动的文件与上一版共用同一份 inode，
      // 一个 HTML 项目收十版也只占一份。
      //
      // 老配置里的 'lite' 仍能读（见 readConfig 的归一化），只是不会再产生新版本。
      snapshotMode: 'full',
      snapshotTextKB: 256,     // 旧 lite 版遗留，保留只为读老数据
      snapshotInlineMB: 20,    // 同上
      snapshotCopyMB: 2048,    // 单版最多复制多少 MB；超出部分只记清单并明说
    }, null, 2));
  }
  if (!fs.existsSync(projectsPath())) {
    fs.writeFileSync(projectsPath(), JSON.stringify({ projects: [] }, null, 2));
  }
  // 给老档案补「这是哪个目录」的身份证。只跑一次，之后的导入靠它接回版本线。
  ensureProjectIdFiles();
}

const configPath = () => path.join(HOME, 'config.json');
const projectsPath = () => path.join(HOME, 'projects.json');

function readConfig() {
  const c = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  // 存档方式只留 'full'：每个文件的每一版都写一份真文件进 versions/vN/files/。
  //
  // 归一化放在读取这一层，是因为「收版怎么存」这件事只该有一个答案 ——
  // 设置页、导入、手动收版、回滚后重收，全都走 readConfig，改一处就全对齐。
  // 老配置文件里写着的 'lite' 不删（降级回旧版还能认），但运行时一律按档案走。
  // 已经收下的 lite 版本不受影响：它们自己带着 mode 字段，读取时按各自的 mode 解析。
  c.snapshotMode = 'full';
  return c;
}

/**
 * 改配置。
 *
 * 只做浅合并，且**不动端口**——端口是启动那一刻就定死的，改它没有任何即时效果，
 * 反而让人以为「设置已经保存了」而下次启动发现没生效。要改端口走环境变量。
 */
function writeConfig(patch) {
  const cur = readConfig();
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === 'appPort' || k === 'previewPort') continue;
    if (v === undefined) continue;
    next[k] = v;
  }
  dropExtraIgnoreCache();   // 忽略规则可能刚被改，缓存必须作废
  fs.writeFileSync(configPath(), JSON.stringify(next, null, 2));
  return next;
}

// ---------------------------------------------------------------- 收件箱 / 导出目录
//
// 「拖进来就加入」得有个落点，默认 ~/Demonotes/。
// 为什么是主目录下的明文文件夹、而不是数据目录里的某个子目录：
//   1. 用户在 Finder 里能直接看到，也能自己往里放东西；
//   2. 和 agent 的工作目录同层，路径短、好粘贴；
//   3. **它和 ~/.demonotes 是两个地方**——后者装的是版本快照，是内部结构，
//      绝不能让用户把产出物直接丢进去。
// 路径只存在 config.json 里一处（唯一真值来源），可以在设置里改。
const DEFAULT_INBOX_DIR = path.join(os.homedir(), 'Demonotes');

/**
 * 导出 / 发布产物的默认落点，刻意避开一切可能被监听的目录：
 * 落在收件箱里会被 watcher 当成「agent 改了文件」再收一版，白赚一堆噪声版本。
 */
function defaultExportDir() {
  const dl = path.join(os.homedir(), 'Downloads');
  return fs.existsSync(dl) ? path.join(dl, 'Demonotes-export') : path.join(os.homedir(), 'Demonotes-export');
}

const inboxDir = () => readConfig().inboxDir || DEFAULT_INBOX_DIR;
const exportDir = () => readConfig().exportDir || defaultExportDir();

/** 把工作根目录建出来（删掉之后下次启动还会建回来） */
function ensureInbox() {
  const dir = inboxDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    // 丢一份说明进去：空文件夹最容易让人怀疑「是不是坏了」
    const readme = path.join(dir, 'README.md');
    // 老版本的说明写的是「拖进来会复制一份」——那套语义已经废了，留着就是把
    // 用户往错的方向引。只在这种「我们自己写的、且内容过期」的情况下覆盖。
    let stale = false;
    try {
      stale = fs.existsSync(readme) && fs.readFileSync(readme, 'utf8').includes('收件箱');
    } catch (_) { stale = false; }
    if (!fs.existsSync(readme) || stale) {
      fs.writeFileSync(readme, [
        '# 工作根目录',
        '',
        '这里放两样东西：',
        '',
        '- **你新建的文件**——没在侧栏指定子文件夹时，新文件默认落在这一层；',
        '- **记录/**——每个项目的项目档案（`memory.md` 长期记忆、`daily.md` 工作日志），',
        '  按「项目名-编号」分目录，直接在访达里能打开看。',
        '',
        '导入不会复制文件：把文件夹拖进窗口、或者点「导入文件夹」，都只是**登记一个路径**，',
        '项目里读的还是你磁盘上原来那一份（像 Obsidian 打开一个 vault）。',
        '只有单个文件（比如一个孤零零的 `.html`）没有目录可挂，才会复制一份进来。',
        '',
        '> 位置可以在「设置 → 文件夹」里改，改完记录会跟着搬过去。',
        '',
      ].join('\n'), 'utf8');
    }
  } catch (e) {
    console.error(`[demonotes] 工作根目录创建失败：${dir} (${e.message})`);
  }
  return dir;
}

function readProjects() {
  return JSON.parse(fs.readFileSync(projectsPath(), 'utf8'));
}

function writeProjects(data) {
  fs.writeFileSync(projectsPath(), JSON.stringify(data, null, 2));
}

/**
 * 项目导入的路径整段改写（整理 / 搬盘之后）。
 *
 * **id 不能重新生成**：项目档案 `docs/<id>/`、版本线 `projects/<id>/` 全按 id 存的，
 * 换个 id 就等于把档案和所有版本扔了。这里只改「它在磁盘上的哪个位置」。
 * 顺带把 `group`（导入时记的分组目录）一起改 —— 它是 `workspaceRoots()` 的来源之一，
 * 不改的话扫描根还指着已经不存在的老目录。
 *
 * 返回改了几条。
 */
function remapProjects(from, to) {
  const a = path.resolve(from);
  const b = path.resolve(to);
  if (!a || !b || a === b) return 0;
  const pre = a + path.sep;
  const data = readProjects();
  let n = 0;
  for (const p of data.projects || []) {
    for (const k of ['path', 'group']) {
      const v = String(p[k] || '');
      if (v === a || v.startsWith(pre)) { p[k] = b + v.slice(a.length); n += 1; }
    }
  }
  if (n) writeProjects(data);
  return n;
}

const projectDir = (id) => path.join(HOME, 'projects', id);
const versionDir = (id, v) => path.join(projectDir(id), 'versions', v);

/**
 * 项目列表（界面左侧树 + 中台 + 日程都用它）。
 *
 * `latest` 只带元信息，**不带 files / changed 明细**：
 * 一个 2 万文件的项目，单是 latest.files 就是 3.8MB，18 个项目能让
 * /api/projects 一次吐 4MB JSON —— 而前端真正用到的只有 version 和 time。
 * 要看某版文件清单，走 /api/projects/:id/versions/:v。
 */
function slimLatest(lv) {
  if (!lv) return null;
  return {
    version: lv.version,
    time: lv.time,
    note: lv.note || '',
    source: lv.source || '',
    entry: lv.entry || null,
    mode: lv.mode || '',
    partial: !!lv.partial,
    who: lv.who || null,
    fileCount: Array.isArray(lv.files) ? lv.files.length : 0,
    changed: lv.changed ? { counts: lv.changed.counts } : null,
  };
}

function listProjects() {
  const { projects } = readProjects();
  return projects.map((p) => {
    // 走索引，不读 manifest：lastVersion() 虽然只读一份，但大项目那份就是 4MB，
    // 18 个项目轮流读一遍要 250ms。索引里本来就有每版摘要。
    let latest = null;
    try {
      const rows = projectIndex(p.id);
      if (rows.length) {
        const r = rows[rows.length - 1];
        latest = {
          version: r.v,
          time: r.time,
          note: r.note || '',
          source: r.source || '',
          entry: r.entry || null,
          mode: r.mode || '',
          partial: !!r.partial,
          who: r.who || null,
          fileCount: r.fileCount || 0,
          changed: r.counts ? { counts: r.counts } : null,
        };
      }
    } catch (_) { /* 项目目录缺失时容错 */ }
    return { ...p, versionCount: countVersions(p.id), latest };
  });
}

function getProject(id) {
  const { projects } = readProjects();
  return projects.find((p) => p.id === id) || null;
}

/**
 * 扫描一个目录，找出里面「值得单独建一条版本线」的子项目。
 *
 * 为什么需要：用户常常把一堆项目塞在同一个父目录下（比如 ~/Documents/AI项目/，
 * 底下有十几个互不相关的项目）。如果直接把父目录当成一个项目导入，等于把
 * 这些东西糊进同一条版本线，而且入口 html 只能瞎猜一个——
 * 实测就发生过「20 个子项目被识别成 1 个」。
 * 正确做法是让父目录当「工作区」，把里面的子项目各自建成一条线。
 *
 * 判定规则（可预测优先，不做模糊猜测）：
 *   - 往下最多 maxDepth 层
 *   - 某个目录在**自己这一层**直接有 .html → 它就是一个子项目，且不再往里走。
 *     再往里通常是这个项目自己的子页面，挖出来只会得到一堆碎项目。
 *   - 只有在 markdown / 图片、没有 html 的目录也算候选（「项目」不再只认 html），
 *     但如果往下一层能找到 html，就以那个 html 目录为准——
 *     典型例子：未来太空移民手册_完整版/ 有 10 个 md，
 *     而它里面的 fictech-archive/ 才是真正那个网站。两个都列会让人不知道该勾哪个。
 *   - 都没有就继续往下找
 *   - 顶层那些既没 html、往下也没找到的目录，照样作为 plain 候选列出来
 *     （视频 / PDF / 压缩包 / 源码目录打不开页面，但它们天天在变，
 *      用户要导入的正是「这个文件夹昨天动了没」）。只是默认不勾。
 */
function scanSubProjects(rootPath, { maxDepth = 2 } = {}) {
  const root = path.resolve(rootPath);
  if (!fs.existsSync(root)) throw new Error('路径不存在: ' + root);
  if (!fs.statSync(root).isDirectory()) throw new Error('不是文件夹: ' + root);

  const countViewableIn = (dir) => countViewable(dir);

  /** 顶层有 index.html 或 README/说明 这类「一看就是首页」的文件 */
  const hasHomeFile = (dir) => {
    try {
      return fs.readdirSync(dir).some((f) => /^index\.html?$/i.test(f)
        || /^(readme|index|说明|介绍|手册)\.(md|markdown)$/i.test(f));
    } catch (_) { return false; }
  };

  // 粗略的文件计数，用来让用户判断这个目录「像不像一个项目」
  const countFiles = (dir) => {
    let n = 0;
    const walk = (d, depth) => {
      if (depth > 4) return;
      let es;
      try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
      for (const e of es) {
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory()) {
          if (IGNORE_DIRS.has(e.name)) continue;
          walk(path.join(d, e.name), depth + 1);
        } else {
          n++;
        }
      }
    };
    walk(dir, 0);
    return n;
  };

  const listDirs = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !IGNORE_DIRS.has(e.name) && !e.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (_) { return []; }
  };

  const topDirs = listDirs(root).map((e) => e.name);
  const candidates = [];
  const rootCounts = countViewableIn(root);
  const rootViewable = rootCounts.html + rootCounts.md + rootCounts.image;

  const visit = (dir, depth) => {
    for (const e of listDirs(dir)) {
      const abs = path.join(dir, e.name);
      const c = countViewableIn(abs);
      const viewable = c.html + c.md + c.image;
      if (viewable > 0) {
        const files = countFiles(abs);
        const hasIndex = hasHomeFile(abs);
        // 「像不像一个项目」的判定。不做硬过滤——藏起来会让用户以为扫漏了，
        // 所以弱候选照样列出，只是默认不勾，并标成「疑似」。
        //
        // files >= 2 是底线：只有一个文件的目录不可能是项目。
        // （实测 image-prompt-manager/templates 只有一个 index.html，
        //  光看「有 index」会误判成项目，加上这条就对了。）
        const strong = files >= 2 && (hasIndex || c.html >= 2 || files >= 4);
        const cand = {
          path: abs,
          name: e.name,
          relPath: path.relative(root, abs),
          depth: depth + 1,
          htmlCount: c.html,
          mdCount: c.md,
          imageCount: c.image,
          files,
          hasIndex,
          strong,
          shadowed: false,   // 底下还有更像项目的 html 目录 → 这一条不列
        };
        candidates.push(cand);
        if (c.html > 0) continue;    // 本层有 html：它自己就是项目，别再往里挖
        // 只有 md / 图片：先记着，再往下看看有没有 html 目录把它顶掉
        if (depth + 1 < maxDepth) {
          const before = candidates.length;
          visit(abs, depth + 1);
          if (candidates.length > before) cand.shadowed = true;
        }
        continue;
      }
      if (depth + 1 < maxDepth) visit(abs, depth + 1);
    }
  };
  // 选中目录自己本层就有 html → 它自己就是那个项目，别再往里挖。
  // 同一条规则在 visit 里也用在子目录上：进了「一个网站」就停。
  // （实测漏进来的例子：末日地下堡垒/ 本层有 index.html，
  //  再往下挖会把它自己的 assets/shots（20 张截图）也提成一个「项目」，
  //  等于同一批文件被两条版本线各收一份。）
  if (rootCounts.html === 0) visit(root, 0);

  const visible = candidates.filter((c) => !c.shadowed);
  for (const c of visible) delete c.shadowed;

  // 选中目录自身什么时候也算一个项目？
  //   - 本层直接有 html：那它就是个网页项目
  //   - 或者有 md / 图片、而底下再也找不到更像项目的目录（纯文档 / 纯图集）
  // 刻意排除「本层只有 md、底下却挖出一堆子项目」的情形：
  // 比如 AI项目/ 这一层躺着两个 md，但真正该导入的是里面那 16 个目录。
  // 把父目录也塞进候选，用户一进来就会看到「AI项目」被默认勾上，纯属噪声。
  const rootIsProject = rootCounts.html > 0 || (rootViewable > 0 && !visible.length);

  // 「没有可预览的页面」不等于「不能导入」。
  // 视频、PDF、压缩包、源码、纯数据目录在预览器里一个都打不开，可它们天天在变，
  // 而这一屏要回答的恰恰是「这个文件夹昨天动了没」——以前这里只报一句
  // 「另有 13 个文件夹没有单独列出」，等于把人挡在门外，想导入也没得勾。
  // 所以：没被上面那些候选覆盖到的顶层文件夹，一律补进列表，标成 plain。
  // 它们仍然不是 strong（默认不勾）——一次全勾进去会让树里多出几十个项目。
  const covered = new Set(visible.map((c) => c.relPath.split(path.sep)[0]));
  if (rootIsProject) covered.add('.');

  const plain = topDirs.filter((n) => !covered.has(n)).map((n) => {
    const abs = path.join(root, n);
    return {
      path: abs, name: n, relPath: n, depth: 1,
      htmlCount: 0, mdCount: 0, imageCount: 0,
      files: countFiles(abs),
      hasIndex: false,
      strong: false,
      plain: true,                    // 没有可预览的页面，但照样能导入
    };
  });

  // 两拨合起来按名字排：`03-新材料`、`10-出海`、`11-摩托车` 这样连号看下来才顺，
  // 分成「能打开的」「不能打开的」两段，反而找不到自己那一条。
  const list = [...visible, ...plain].sort((a, b) => a.relPath.localeCompare(b.relPath));

  return {
    root,
    name: path.basename(root),
    rootProject: rootIsProject
      ? {
        path: root, name: path.basename(root), relPath: '', depth: 0,
        htmlCount: rootCounts.html, mdCount: rootCounts.md, imageCount: rootCounts.image,
        files: countFiles(root),
        hasIndex: hasHomeFile(root), strong: true,
      }
      : null,
    candidates: list,
    plainCount: plain.length,
    // 老字段保留：还有调用方按它判「有没有漏的」，现在漏的是 0
    noWebCount: 0,
  };
}

// ---------------------------------------------------------------- 档案身份证
//
// `projects/<id>/project.json` 只记一件事：这份档案是哪个目录的。
//
// 为什么必须有：档案目录名是随机 id，跟原路径没有关系。项目「删除记录」
// （只从列表里拿掉）之后，数据目录里就留着一份没人认领的档案 —— 再导入同一个
// 目录会分到新 id、从 v1 重新开始，旧档案再也读不回来。有了这张身份证，
// 导入前先按路径找一遍，找到就沿用那个 id，版本线原样接上。
//
// 它是**声明**，不是缓存：跟着档案走，档案在它在。

const projectIdFile = (id) => path.join(projectDir(id), 'project.json');

function writeProjectIdFile(p) {
  if (!p || !p.id) return;
  try {
    fs.mkdirSync(projectDir(p.id), { recursive: true });
    fs.writeFileSync(projectIdFile(p.id), JSON.stringify({
      id: p.id,
      path: p.path,
      name: p.name || '',
      entry: p.entry || null,
      createdAt: p.createdAt || '',
    }, null, 2));
  } catch (_) { /* 写不进去不影响导入 */ }
}

/** 按原路径找一份**没有登记**的旧档案。找到就等于「版本线可以接上」。 */
function findArchivedProject(abs) {
  const root = path.join(HOME, 'projects');
  let names = [];
  try { names = fs.readdirSync(root); } catch (_) { return null; }
  for (const d of names) {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.join(root, d, 'project.json'), 'utf8')); } catch (_) { continue; }
    if (!j || !j.path) continue;
    if (path.resolve(String(j.path)) !== abs) continue;
    if (j.id && j.id !== d) continue;      // 对不上宁可当没有，别接错线
    return { ...j, id: d };
  }
  return null;
}

let projectIdFilesReady = false;
/**
 * 给已有档案补身份证，只跑一次。
 * 老档案当初没有这个文件，不补的话「删了再导入」永远接不回来。
 */
function ensureProjectIdFiles() {
  if (projectIdFilesReady) return 0;
  projectIdFilesReady = true;
  let n = 0;
  try {
    for (const p of readProjects().projects) {
      if (!p || !p.id) continue;
      if (fs.existsSync(projectIdFile(p.id))) continue;
      writeProjectIdFile(p);
      n++;
    }
  } catch (_) { /* 忽略 */ }
  return n;
}

function addProject({ name, rootPath, group }) {
  const data = readProjects();
  const abs = path.resolve(rootPath);
  if (!fs.existsSync(abs)) throw new Error('路径不存在: ' + abs);
  if (!fs.statSync(abs).isDirectory()) throw new Error('不是文件夹: ' + abs);
  const dup = data.projects.find((p) => path.resolve(p.path) === abs);
  if (dup) {
    // 已经导入过了。如果这次是带着工作区来的、而它还没有归属，就顺手收进去——
    // 否则会出现「路径明明在工作区里，树里却孤零零挂在最外层」这种别扭状态。
    // 反过来（已有归属、这次不带 group）不动它，避免误伤。
    if (group && !dup.group) {
      dup.group = path.resolve(group);
      writeProjects(data);
    }
    return dup;
  }

  // 同一个目录以前导入过、后来被「删除记录」了 —— 档案还躺在数据目录里，
  // 就把它接回来，别另起一条空版本线。
  //
  // 以前这里永远 `randomBytes`，于是「移除后重新导入即可恢复」是句空话：
  // 新 id、新 v1，旧档案从此没有任何项目认领，等于白存了几百 MB。
  const old = findArchivedProject(abs);
  const id = old && old.id ? old.id : crypto.randomBytes(6).toString('hex');
  // 「谁写的」在导入时就认一次（看痕迹文件 + 扫型号字面量），
  // 认不出来就空着，界面上标「待确认」让人填。之后可以在版本属性里重新识别或手改。
  let who = { agent: '', model: '', evidence: null };
  try { who = agentLib.detect(abs); } catch (_) {}
  const p = {
    id,
    name: name || (old && old.name) || path.basename(abs),
    path: abs,
    entry: (old && old.entry) || null,   // 入口 html 相对路径，null = 自动推断
    // 非空表示它属于某个「工作区」（父目录）。侧栏据此把子项目收进父节点下面，
    // 形成「工作区 → 子项目 → 版本」的多级结构。
    group: group ? path.resolve(group) : null,
    createdAt: (old && old.createdAt) || new Date().toISOString(),
    starred: false,
    // 用哪个 agent / 哪个基模写的。agent / model = 自动识别到的；
    // agentManual / modelManual = 人工填的，非空时压过自动值（识别错了直接改掉）。
    agent: who.agent || '',
    model: who.model || '',
    agentManual: '',
    modelManual: '',
  };
  // 会话账本：索引已经建好的话这一步只读一个小 json（毫秒级），能给新项目立刻
  // 填上「谁做的 / 什么模型」。索引还没建（首次安装）就先跳过 —— 后台那轮
  // whoFromSessions() 会把它补上，不必让导入流程等着去读几百 MB 日志。
  try {
    const q = sessionsLib.lookupQuick([{ id, path: abs }]).get(id) || null;
    applyWho(p, q, who);
  } catch (_) { /* ignore */ }
  data.projects.push(p);
  writeProjects(data);
  fs.mkdirSync(path.join(projectDir(id), 'versions'), { recursive: true });
  writeProjectIdFile(p);   // 档案身份证：以后「删了再导入」靠它接回版本线

  // 新导入的项目顺手放一份「记忆」模板进项目目录。
  // 为什么在导入时就放：这套东西的价值全在「下一个 AI 看得见」，
  // 而 agent 眼里只有工作目录——等用户想起来再手动建，十次有九次不会建。
  // 写不进去（只读目录、权限）不能影响导入本身，所以整个吞掉。
  try {
    if (readConfig().autoMemory !== false) projdocs.ensureMemory(p);
  } catch (_) { /* 忽略 */ }

  return p;
}

/**
 * 改某个项目的 agent / 基模。
 * 传 { agent, model } = 人工填写（写进 *Manual 字段，永远压过自动识别）；
 * 传 { redetect: true } = 重新识别一次，只更新自动值，人工填的不动。
 */
/**
 * 给「还没有 agent / 基模字段」的老项目补一次识别。
 *
 * 这功能是后加的，早先导入的项目在 projects.json 里根本没有这两个字段，
 * 不补的话版本属性里永远是「未识别」——「自动识别」就成了一句空话。
 * 启动时跑一次，只认还没认过的（whoChecked 标记），认完写回。
 * 认不出来的也标记一下：别每次开软件都去 stat 一遍已经删掉的目录。
 *
 * 注意这里**只跑目录痕迹**（几十次 stat，毫秒级）：会话账本那一路要读上百 MB
 * 日志，由 whoFromSessions() 在 listen 之后异步补。
 */
function backfillAgent() {
  const data = readProjects();
  let n = 0;
  for (const p of data.projects) {
    if (p.whoChecked) continue;
    let who = { agent: '', model: '', evidence: null };
    try { who = agentLib.detect(p.path); } catch (_) {}
    applyWho(p, null, who);
    n++;
  }
  if (n) writeProjects(data);
  return n;
}

/**
 * 把三份证据合成一个项目的「谁写的」字段，写进对象并**同步回项目自带档案**。
 *
 * 排序从硬到软，后者只有在前者拿不出来时才顶上：
 *   会话账本（查本机对话日志，最硬，但换机器就查不到）
 *     → 项目自带档案（上一次确认过的答案，跟着项目走）
 *     → 目录痕迹（CLAUDE.md / AGENTS.md 这类招牌文件）
 * 头两名的先后要看**新旧**：会话日志有新动静就以新的为准，并顺手把档案刷新，
 * 免得抱着一份过期答案不放；会话查不到时档案才真正派上用场。
 *
 * 人工值（*Manual）不在这里被覆盖，界面读取时才压上来。
 */
function applyWho(p, hit, marks) {
  const m = marks || { agent: '', model: '', evidence: null };
  const doc = whodoc.readWhoDoc(p.path);

  // 换机器 / 重装软件后 projects.json 是空的，但项目 folder 里可能带着人工答案。
  // 这时候以项目为准，把人工值回填到索引里——不然人就得再填一遍。
  if (doc) {
    if (!p.agentManual && doc.agentManual) p.agentManual = doc.agentManual;
    if (!p.modelManual && doc.modelManual) p.modelManual = doc.modelManual;
  }

  const hitAt = hit && hit.lastAt ? hit.lastAt : 0;
  const docAt = doc && doc.evidence && doc.evidence.checkedAt
    ? (Date.parse(doc.evidence.checkedAt) || 0) : 0;
  const hitFresh = !!hit && (!doc || hitAt > docAt || p.agentSource === 'session');

  let source = '';
  let agent = '';
  let model = '';
  let models = [];
  let from = '';

  if (hitFresh) {
    source = 'session';
    agent = hit.agent || '';
    model = hit.model || '';
    models = hit.models || [];
    from = `会话账本：${hit.sessionCount} 个会话里提到 ${hit.mentions} 次`
      + (hit.via === 'cwd' ? '（其中有的会话就在这个目录里干活）' : '');
    p.sessionIds = hit.sessions || [];
    p.sessionMentions = hit.mentions || 0;
  } else if (doc && (doc.agent || doc.model)) {
    source = 'doc';
    agent = doc.agent || '';
    model = doc.model || '';
    models = Array.isArray(doc.modelList) ? doc.modelList : [];
    const d = (doc.evidence && doc.evidence.checkedAt || '').slice(0, 10);
    const how = doc.evidence && doc.evidence.source === 'session' ? '上次在本机对话日志里查到的'
      : doc.evidence && doc.evidence.source === 'manual' ? '你填过的'
        : '上次认出来的';
    from = `项目档案 who.json（${how}${d ? `，${d}` : ''}）`;
    p.sessionIds = (doc.evidence && doc.evidence.sessions) || [];
    p.sessionMentions = (doc.evidence && doc.evidence.mentions) || 0;
  } else if (m.agent || m.model) {
    source = 'marks';
    agent = m.agent || '';
    model = m.model || '';
    from = (m.evidence && m.evidence.modelFrom) || '';
    p.sessionIds = [];
    p.sessionMentions = 0;
  } else {
    p.sessionIds = [];
    p.sessionMentions = 0;
  }

  p.agent = agent;
  p.agentSource = source;
  p.model = model;
  p.modelList = models;
  p.modelFrom = from;
  p.agentEvidence = (m.evidence && m.evidence.agent) || [];
  p.sessionCount = hit ? hit.sessionCount : (p.sessionIds || []).length;
  p.sessionVia = hit ? hit.via : '';
  p.sessionLast = hit && hit.lastAt ? new Date(hit.lastAt).toISOString() : '';
  p.whoChecked = new Date().toISOString();
  p.whoVersion = WHO_VERSION;

  syncWhoDoc(p);
}

/**
 * 把当前结论写回项目里的 .demonotes/who.json。
 * 三样都没有（既没认出来、人也没填）就不写 —— 空档案只会让人以为认过了。
 * 写不进去（只读、拔盘、权限）一律吞掉：档案是增益，不是依赖。
 */
function syncWhoDoc(p) {
  if (!p || !p.path) return false;
  const manual = p.agentManual || p.modelManual;
  if (!p.agent && !p.model && !manual) return false;
  try {
    return whodoc.writeWhoDoc(p.path, {
      agent: p.agent || '',
      model: p.model || '',
      modelList: p.modelList || [],
      agentManual: p.agentManual || '',
      modelManual: p.modelManual || '',
      evidence: {
        source: manual ? 'manual' : (p.agentSource || ''),
        sessions: p.sessionIds || [],
        files: p.agentEvidence || [],
        mentions: p.sessionMentions || 0,
        checkedAt: p.whoChecked || new Date().toISOString(),
      },
    });
  } catch (_) { return false; }
}

/**
 * 用会话账本认全部项目（把 on fait 的合成逻辑放在一处，各处入口都走它）。
 * force=true 是把已经建好的索引也推倒重来（界面上的「全部重新查找」用）；
 * 平时走增量，只重读变长了的日志，几毫秒到几十毫秒。
 *
 * 这个要读到几百 MB 日志，**不准在 listen 之前同步调用**（首次全量 1.6 秒）。
 */
function whoFromSessions(opts = {}) {
  const data = readProjects();
  const list = data.projects.map((p) => ({ id: p.id, path: p.path }));
  const { map, ms, files } = sessionsLib.sync(list, { force: !!opts.force });
  let fromSession = 0;
  let written = 0;
  for (const p of data.projects) {
    const hit = map.get(p.id) || null;
    let marks = { agent: '', model: '', evidence: null };
    try { marks = agentLib.detect(p.path) || marks; } catch (_) {}
    const before = whodoc.readWhoDoc(p.path);
    applyWho(p, hit, marks);
    if (hit) fromSession++;
    // 档案是写在项目目录里的，写没写出去要如实报回来给别人看
    if (whodoc.readWhoDoc(p.path) || !before) written++;
  }
  writeProjects(data);
  return { count: data.projects.length, fromSession, ms, files, written };
}

/**
 * 改某个项目的 agent / 基模。
 * 传 { agent, model } = 人工填写（写进 *Manual 字段，永远压过自动识别）；
 * 传 { redetect: true } = 重新识别一次，只更新自动值，人工填的不动。
 * 两种情况都会把结论同步进项目自带的 who.json —— 人工答案也跟着项目走，
 * 换机器才不用重填一遍。
 */
function setProjectAgent(id, patch = {}) {
  const data = readProjects();
  const p = data.projects.find((x) => x.id === id);
  if (!p) return null;
  if (patch.redetect) {
    // 单项目重认：先把这一个扔进会话账本里查一遍（索引里没有它的路径时会全判一次），
    // 再补一遍目录痕迹。人工填的不受影响，那些字段在界面读取时才压上来。
    let hit = null;
    try {
      const r = sessionsLib.sync([{ id: p.id, path: p.path }]);
      hit = r.map.get(p.id) || null;
    } catch (_) { hit = null; }
    let who = { agent: '', model: '' };
    try { who = agentLib.detect(p.path); } catch (_) {}
    applyWho(p, hit, who);
  } else {
    if (typeof patch.agent === 'string') p.agentManual = patch.agent.slice(0, 60);
    if (typeof patch.model === 'string') p.modelManual = patch.model.slice(0, 60);
    // 传空串 = 退回自动值，who.json 里那份人工答案也一并清掉
    syncWhoDoc(p);
  }
  writeProjects(data);
  return p;
}

function removeProject(id) {
  const data = readProjects();
  const i = data.projects.findIndex((p) => p.id === id);
  if (i < 0) return false;
  data.projects.splice(i, 1);
  writeProjects(data);
  // 只出索引，档案留在磁盘上（软删除）。真要删档案是另一件事：
  // 由 DELETE /api/projects/:id?purge=1 把它移进废纸篓 —— 这里不碰任何文件。
  return true;
}

function countVersions(id) {
  const dir = path.join(projectDir(id), 'versions');
  if (!fs.existsSync(dir)) return 0;
  // 只数「有 manifest 的」：manifest 是收版完成的凭证。复制到一半断电/被杀的
  // 残缺目录不算数——否则侧栏会显示一个点开什么都没有的版本，看起来像「明明
  // 很多文件却只收到 1 个」那种没法理解的 bug。
  return fs.readdirSync(dir).filter((d) => /^v\d+$/.test(d)
    && fs.existsSync(path.join(dir, d, 'manifest.json'))).length;
}

/**
 * 比对两组文件列表，返回逐文件变化。
 * 这是「改了啥看得见」的数据来源。
 */
function compareFiles(prevFiles, curFiles) {
  const prevMap = new Map((prevFiles || []).map((f) => [f.relPath, f.hash]));
  const curMap = new Map((curFiles || []).map((f) => [f.relPath, f.hash]));
  const changes = [];
  for (const f of curFiles || []) {
    if (!prevMap.has(f.relPath)) changes.push({ relPath: f.relPath, status: 'added' });
    else if (prevMap.get(f.relPath) !== f.hash) changes.push({ relPath: f.relPath, status: 'modified' });
  }
  for (const f of prevFiles || []) {
    if (!curMap.has(f.relPath)) changes.push({ relPath: f.relPath, status: 'removed' });
  }
  changes.sort((a, b) => a.relPath.localeCompare(b.relPath));
  const counts = { added: 0, modified: 0, removed: 0 };
  for (const c of changes) counts[c.status]++;
  return { changes, counts };
}

// ---------------------------------------------------------------- manifest 缓存
//
// 一个 manifest 动辄 1MB（整份文件清单都写进去了），而 /api/projects、/api/cal、
// 项目日程这些接口会把「全部项目 × 全部版本」扫一遍。每次都 JSON.parse 一遍，
// 等于把几十 MB 读进内存再丢掉；实测一个 2 万文件的项目，光 latest 就 3.8MB。
//
// 缓存按 (mtimeMs, size) 校验：manifest 一旦被改写签名就变，自动失效，不需要
// 谁记得来清。**返回的对象会被多个调用方共享**，所以只读；要往上挂东西（比如
// changed）必须先浅拷贝 —— listVersions 已经是这么做的。
const manifestCache = new Map();     // absPath → { sig, data, bytes }
// 这一层只服务「按需读某一版明细」（对比、diff、回滚、生成反馈），
// 不再承担「让列表接口变快」的职责 —— 那件事交给下面的 index.json。
// 所以上限压到 8MB：够放两三个大项目的 manifest，再多就是白占。
const MANIFEST_CACHE_MAX_BYTES = 8 * 1024 * 1024;
let manifestCacheBytes = 0;

function readManifest(abs) {
  let st;
  try { st = fs.statSync(abs); } catch (_) { return null; }
  const sig = st.mtimeMs + ':' + st.size;
  const hit = manifestCache.get(abs);
  if (hit && hit.sig === sig) return hit.data;
  let data;
  try { data = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (_) { return null; }
  if (hit) manifestCacheBytes -= hit.bytes;      // 同键覆盖，先扣掉旧的
  const bytes = st.size;
  manifestCache.set(abs, { sig, data, bytes });
  manifestCacheBytes += bytes;
  // 按**字节**淘汰，不能按条数：单个 manifest 可能是 4MB（2 万文件的清单），
  // 按条数限 600 条就等于允许 2GB 常驻内存。
  while (manifestCacheBytes > MANIFEST_CACHE_MAX_BYTES && manifestCache.size > 1) {
    const oldest = manifestCache.keys().next().value;
    if (oldest === undefined) break;
    const rec = manifestCache.get(oldest);
    if (rec) manifestCacheBytes -= rec.bytes;
    manifestCache.delete(oldest);
  }
  return data;
}

/** 缓存失效：slimSnapshots / 手工改写 manifest 之后必须调一次 */
function dropManifestCache(absPrefix) {
  if (!absPrefix) { manifestCache.clear(); manifestCacheBytes = 0; return; }
  for (const k of [...manifestCache.keys()]) {
    if (k.startsWith(absPrefix)) {
      manifestCacheBytes -= (manifestCache.get(k) || {}).bytes || 0;
      manifestCache.delete(k);
    }
  }
}

// ---------------------------------------------------------------- 版本索引
//
// 参照 git 的思路：**大对象只留在盘上，内存里只放指针和摘要。**
//
//   manifest.json（大）  这一版**全部**文件的清单，2 万文件就是 4MB。
//                        只有真的要「对比 / diff / 回滚 / 生成反馈」时才读。
//   index.json（小）     每版一行：版本号、时间、文件数、改动计数、改动文件列表。
//                        改动列表通常只有几条到几十条（一次只改几个文件），
//                        所以整份索引是 KB 级，可以放心常驻。
//
// 于是列表类接口（项目列表、版本线、日历、看板）全走索引，一行 manifest 都不读。
// 索引与磁盘的一致性靠「版本数 + 末版号 + 目录 mtime」三件事交叉校验，
// 对不上就重建一次（只发生一次，之后又是 KB 级读）。
const indexCache = new Map();        // id → { sig, versions }
const indexPath = (id) => path.join(projectDir(id), 'index.json');

function readIndexFile(id) {
  try {
    const j = JSON.parse(fs.readFileSync(indexPath(id), 'utf8'));
    if (!j || j.v !== 2 || !Array.isArray(j.versions)) return null;
    return j.versions;
  } catch (_) { return null; }
}

function writeIndexFile(id, versions) {
  const tmp = indexPath(id) + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, versions }));
    fs.renameSync(tmp, indexPath(id));
  } catch (_) { /* 写不进去下次重建，不影响功能 */ }
}

/** 从 manifest 造一条索引行（不带 files 明细，只带摘要和改动列表） */
const FIRST_VERSION_CHANGE_CAP = 2000;

function indexRowFromManifest(vname, mf, prevMf) {
  const files = mf.files || [];
  let counts = { added: 0, modified: 0, removed: 0 };
  let changes = [];
  if (prevMf) {
    const ch = compareFiles(prevMf.files, files);
    counts = ch.counts;
    changes = ch.changes;
  } else {
    // 首版：整份清单都是「新增」。改动列表**封顶 2000 条**——小项目（绝大多数）
    // 完全精确，2 万文件的项目只存前 2000 条路径，剩下的用 fileCount 补数量，
    // 免得索引自己变成第二个大对象。
    counts = { added: files.length, modified: 0, removed: 0 };
    changes = files.slice(0, FIRST_VERSION_CHANGE_CAP)
      .map((f) => ({ relPath: f.relPath, status: 'added' }));
  }
  return {
    v: vname,
    time: mf.time || '',
    note: mf.note || '',
    source: mf.source || '',
    entry: mf.entry || null,
    mode: mf.mode || '',
    partial: !!mf.partial,
    fileCount: files.length,
    who: mf.who || null,
    counts,
    changes,
  };
}

/**
 * 项目的版本索引（每版一行，按版本号升序）。
 * 目录里出现新版本 / 版本被删掉时自动重建；平时只有一次 KB 级 JSON 读。
 */
function projectIndex(id) {
  const vdir = path.join(projectDir(id), 'versions');
  let st;
  try { st = fs.statSync(vdir); } catch (_) { return []; }
  let names;
  try { names = fs.readdirSync(vdir).filter((d) => /^v\d+$/.test(d)); } catch (_) { return []; }
  if (!names.length) return [];
  names.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  const sig = st.mtimeMs + ':' + names.length + ':' + names[names.length - 1];
  const hit = indexCache.get(id);
  if (hit && hit.sig === sig) return hit.versions;

  // 索引文件能用就用：版本数对得上、末版号对得上，就认为它是最新的。
  // 中间某一版被手工删掉时版本数会变 → 走重建，不靠猜。
  let cached = readIndexFile(id);
  const usable = cached && cached.length === names.length
    && cached[cached.length - 1].v === names[names.length - 1];
  if (usable) {
    indexCache.set(id, { sig, versions: cached });
    return cached;
  }

  // 重建：把每个 manifest 读一遍（**只发生一次**，之后就都是读 index.json 了）
  const versions = [];
  let prevMf = null;
  for (const n of names) {
    const mf = readManifest(path.join(vdir, n, 'manifest.json'));
    if (!mf) continue;                      // 没收完的残次目录
    const row = indexRowFromManifest(n, mf, prevMf);
    versions.push(row);
    prevMf = mf;
  }
  writeIndexFile(id, versions);
  indexCache.set(id, { sig, versions });
  return versions;
}

/** 索引失效：收版、删版本、slim 之后调 */
function dropIndexCache(id) {
  if (!id) { indexCache.clear(); return; }
  indexCache.delete(id);
}

/**
 * 收版成功后**追加**一行索引，而不是让它下次整个重建。
 * 大项目重建一次要读十几份 4MB 的 manifest，收版是最频繁的写路径，不能这么干。
 */
function appendIndexRow(id, row) {
  try {
    const cur = indexCache.get(id);
    const list = cur ? cur.versions.slice() : (readIndexFile(id) || []);
    // 撞号重收等情况下先摘掉同名的
    const clean = list.filter((x) => x.v !== row.v);
    clean.push(row);
    clean.sort((a, b) => Number(a.v.slice(1)) - Number(b.v.slice(1)));
    writeIndexFile(id, clean);
  } catch (_) { /* 写不进去就让它重建 */ }
  dropIndexCache(id);   // 下次 projectIndex 会重新 stat 校验，命中 index.json 直接用
}

/** 只取最后一版（收版时唯一需要的那个），不去解析前面几十版的清单 */
function lastVersion(id) {
  const dir = path.join(projectDir(id), 'versions');
  let names;
  try { names = fs.readdirSync(dir).filter((d) => /^v\d+$/.test(d)); } catch (_) { return null; }
  if (!names.length) return null;
  names.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  // 末尾可能躺着没收完的残次目录（没有 manifest），往回找第一个能读的
  for (let i = names.length - 1; i >= 0; i--) {
    const data = readManifest(path.join(dir, names[i], 'manifest.json'));
    if (data) return { version: names[i], ...data };
  }
  return null;
}

/**
 * 版本线（列表用）。**不带 files 明细** —— 明细走 getVersion()。
 *
 * 这一条是整个「索引化」的关键：版本线上的每一版只需要「时间、文件数、改了几个、
 * 改了哪几个」，不需要两万条文件清单。改动列表本来就很短（一次只动几个文件），
 * 所以整条版本线可以全驻内存。
 */
function listVersions(id) {
  const rows = projectIndex(id);
  const first = rows.length ? rows[0].v : null;
  return rows.map((r) => {
    const isFirst = r.v === first;
    return {
      version: r.v,
      time: r.time,
      note: r.note,
      source: r.source,
      entry: r.entry,
      mode: r.mode,
      who: r.who,
      fileCount: r.fileCount,
      // 首个版本没有「相对上一版」，changed 保持 null（界面显示「首个版本」）；
      // 但它那天确实动过 fileCount 个文件，所以另给一份 firstChanges 给日历用。
      changed: isFirst ? null : { counts: r.counts, changes: r.changes },
      firstChanges: isFirst ? r.changes : undefined,
      firstBulk: isFirst ? Math.max(0, (r.fileCount || 0) - (r.changes || []).length) : undefined,
    };
  });
}

function getVersion(id, v) {
  const data = readManifest(path.join(versionDir(id, v), 'manifest.json'));
  return data ? { version: v, ...data } : null;
}

const hashBuf = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

// ---------------------------------------------------------------- 额外忽略规则
//
// 一刀切规则挡得住 .git / node_modules 这些通用的，挡不住用户自己项目里的怪东西
// （比如 agent 爱写的 `scratch-*.html`、临时稿目录 `草稿`）。所以留一条口子，
// 由用户在设置里填。
//
// 缓存是必须的：isIgnored 在扫描目录时被**每个文件**调用一次，
// 每次都去读一遍 config.json 会把大目录的收版拖成几秒。写配置时清掉即可。
let extraIgnoreCache = null;

function extraIgnore() {
  if (extraIgnoreCache) return extraIgnoreCache;
  let list = [];
  try {
    const c = readConfig();
    list = Array.isArray(c.ignoreExtra) ? c.ignoreExtra : [];
  } catch (_) { list = []; }
  extraIgnoreCache = list.map((s) => String(s == null ? '' : s).trim()).filter(Boolean);
  return extraIgnoreCache;
}

function dropExtraIgnoreCache() { extraIgnoreCache = null; }

/** 只支持 `*` 通配（够用，而且比真 glob 好解释）；不含 * 的按整名匹配，大小写不敏感 */
function matchExtraIgnore(name) {
  for (const pat of extraIgnore()) {
    if (pat.indexOf('*') < 0) {
      if (String(name).toLowerCase() === pat.toLowerCase()) return true;
      continue;
    }
    const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    if (re.test(String(name))) return true;
  }
  return false;
}

/** 判断某个相对路径是否应被忽略 */
function isIgnored(relPath) {
  const parts = relPath.split(path.sep);
  for (const seg of parts) {
    // 一刀切：任何点开头的文件/目录都不进版本。
    // 覆盖 .pid / .env / .DS_Store / .nojekyll / .htaccess / .workbuddy / .cache ...
    // 用户拍板过这个取舍：版本线干净优先。代价是 .nojekyll、.htaccess
    // 这类对发布有意义的点文件也进不来——真要收，就改这里而不是加白名单特例。
    if (seg.startsWith('.')) return true;
    if (IGNORE_DIRS.has(seg)) return true;
    if (IGNORE_FILES.has(seg)) return true;
    // 反馈文件（新旧两个名字都要挡）。这里漏掉旧名是最容易犯的错：
    // 老项目工作目录里可能还躺着 _vibelens_feedback.md，不忽略它就会
    // 「生成反馈 → 触发收版 → 又生成反馈」转圈，而且转得悄无声息。
    if (seg.startsWith('_demonotes') || seg.startsWith('_vibelens')) return true;
    if (IGNORE_PATTERNS.some((re) => re.test(seg))) return true;
    if (matchExtraIgnore(seg)) return true;
  }
  const base = parts[parts.length - 1];
  if (IGNORE_EXT.has(path.extname(base).toLowerCase())) return true;
  return false;
}

// ---------------------------------------------------------------- 哈希缓存
//
// scanFiles 要对每个文件读**全部字节**算 sha256。一个 2 万文件的项目，收一版
// 等于把整盘读一遍——哪怕只改了一个字。实测 probe：一个 19775 个文件的项目
// 文件，单次收版光哈希就要好几秒，自动收版一开就一直在读盘。
//
// 缓存键是 (size, mtimeMs, ctimeMs) **三个都相等**才复用：
//   - size + mtime 是常规判据，但 rsync -t / touch -r 这类工具会把 mtime 抹平；
//   - ctime（inode 状态变更时间）由内核写，任何写入都会更新，用户改不回来。
// 三者同时撞车的概率可以忽略，而漏判的代价是「这一版显示没变化」——比误判新版本
// 轻得多。
//
// 落盘持久化：进程重启后第一次收版不用再全量重算。写入防抖 2 秒，失败就算了
// （缓存丢了大不了重算一遍，不能因此影响收版）。
const HASH_CACHE_FILE = () => path.join(HOME, 'hashcache.json');
const HASH_CACHE_ROOTS = 20;      // 最多留这么多个根目录的缓存
let hashStore = null;
let hashDirty = false;
let hashSaveTimer = null;

function loadHashStore() {
  if (hashStore) return hashStore;
  try {
    const j = JSON.parse(fs.readFileSync(HASH_CACHE_FILE(), 'utf8'));
    hashStore = (j && typeof j === 'object') ? j : {};
  } catch (_) { hashStore = {}; }
  return hashStore;
}

function scheduleHashSave() {
  if (hashSaveTimer) return;
  hashSaveTimer = setTimeout(() => {
    hashSaveTimer = null;
    if (!hashDirty || !hashStore) return;
    const tmp = HASH_CACHE_FILE() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(hashStore));
      fs.renameSync(tmp, HASH_CACHE_FILE());
      hashDirty = false;
    } catch (_) { /* 写不进去就下次再说 */ }
  }, 2000);
  if (hashSaveTimer.unref) hashSaveTimer.unref();
}

/** 拿某个根目录的缓存桶；顺手把最老的桶挤掉，别让它无限长 */
function hashBucketFor(rootPath, stamp) {
  const store = loadHashStore();
  let bucket = store[rootPath];
  if (!bucket || !bucket.m) { bucket = { t: stamp, m: {} }; store[rootPath] = bucket; }
  bucket.t = stamp;
  const keys = Object.keys(store);
  if (keys.length > HASH_CACHE_ROOTS) {
    keys.sort((a, b) => (store[a].t || 0) - (store[b].t || 0));
    for (const k of keys.slice(0, keys.length - HASH_CACHE_ROOTS)) delete store[k];
  }
  return bucket.m;
}

/** 遍历项目目录，返回 [{relPath, size, hash}] */
function scanFiles(rootPath, maxDepth = 12, maxFileSize = MAX_FILE_SIZE) {
  const out = [];
  const stamp = Date.now();
  let bucket = null;
  try { bucket = hashBucketFor(rootPath, stamp); } catch (_) { bucket = null; }
  const seen = new Set();
  let reused = 0;
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(rootPath, abs);
      if (isIgnored(rel)) continue;
      if (e.isDirectory()) {
        walk(abs, depth + 1);
      } else if (e.isFile()) {
        let st;
        try { st = fs.statSync(abs); } catch (_) { continue; }
        if (st.size === 0) continue;
        seen.add(rel);
        let hash = '';
        if (st.size <= maxFileSize) {
          const c = bucket && bucket[rel];
          if (c && c[0] === st.size && c[1] === st.mtimeMs && c[2] === st.ctimeMs && c[3]) {
            hash = c[3];
            reused++;
          } else {
            try {
              hash = hashBuf(fs.readFileSync(abs));
              if (bucket) { bucket[rel] = [st.size, st.mtimeMs, st.ctimeMs, hash]; hashDirty = true; }
            } catch (_) { hash = ''; }
          }
        }
        out.push({ relPath: rel, size: st.size, hash, oversize: st.size > maxFileSize });
      }
    }
  };
  walk(rootPath, 0);
  // 已经消失的文件从缓存桶里摘掉，否则搬走/删掉的东西会一直占着缓存
  if (bucket) {
    for (const rel of Object.keys(bucket)) {
      if (!seen.has(rel)) { delete bucket[rel]; hashDirty = true; }
    }
  }
  if (hashDirty) scheduleHashSave();
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  // 挂在数组上只是为了排查时看得到命中了多少；JSON 序列化不会带上它
  Object.defineProperty(out, 'hashReused', { value: reused, enumerable: false });
  return out;
}

/**
 * scanFiles 的轻量版：只列「相对路径 + 大小」，不读内容、不算哈希。
 * 给「实时预览目录」的完整度分析用——那个目录还没建版本线，
 * 分析只看清单形状（入口/说明/分层），用不着哈希，读内容纯浪费。
 * 上限 5000 个：超了截断并标 truncated，别在大目录上转半天。
 */
function listFilesLite(rootPath, maxDepth = 12, maxFileSize = MAX_FILE_SIZE) {
  const out = [];
  let truncated = false;
  const walk = (dir, depth) => {
    if (truncated || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (truncated) return;
      const abs = path.join(dir, e.name);
      const rel = path.relative(rootPath, abs);
      if (isIgnored(rel)) continue;
      if (e.isDirectory()) {
        walk(abs, depth + 1);
      } else if (e.isFile()) {
        let st;
        try { st = fs.statSync(abs); } catch (_) { continue; }
        if (st.size === 0) continue;   // 与 scanFiles 同口径：空文件不入清单
        out.push({ relPath: rel, size: st.size, oversize: st.size > maxFileSize });
        if (out.length >= 5000) truncated = true;
      }
    }
  };
  walk(rootPath, 0);
  return { files: out.sort((a, b) => a.relPath.localeCompare(b.relPath)), truncated };
}

/**
 * 一个项目里「今天动过的文件」。
 *
 * 和 scanFiles 的区别是**不读内容、不算 hash**：这里只想知道「今天有没有干活」，
 * 不需要判断内容变没变。所以快得多——在几千个文件的目录上也能秒回。
 *
 * 为什么按 mtime 而不是按版本：收版是「用户点了才有」，而人其实一直在改文件。
 * 「今日进度」要反映的是后者，否则一天不点收版就显示「今天还没记」。
 *
 * since 默认本地今天 0 点（不是 24 小时前）——用户理解的「今天」是日历上的今天。
 */
function todayActivity(p, { maxDepth = 12, since = null } = {}) {
  if (!p || !p.path) return [];
  const t = since instanceof Date ? since : new Date();
  const from = typeof since === 'number' ? since : new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const out = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(p.path, abs);
      if (isIgnored(rel)) continue;
      if (e.isDirectory()) {
        walk(abs, depth + 1);
      } else if (e.isFile()) {
        let st;
        try { st = fs.statSync(abs); } catch (_) { continue; }
        if (st.size === 0) continue;
        if (st.mtimeMs >= from) out.push({ relPath: rel, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  if (!fs.existsSync(p.path)) return [];
  walk(p.path, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** 推断入口 html。没有 html 时退到主 markdown（只有 md 的项目也能打开看）。 */
function inferEntry(files) {
  const pick = (re, prefer) => {
    const hits = files.filter((f) => re.test(f.relPath));
    if (!hits.length) return null;
    if (prefer) {
      const p = hits.find((f) => prefer.test(f.relPath));
      if (p) return p.relPath;
    }
    // 优先顶层、其次路径短
    const sorted = [...hits].sort((a, b) => {
      const da = a.relPath.split(/[\\/]/).length;
      const db = b.relPath.split(/[\\/]/).length;
      if (da !== db) return da - db;
      return a.relPath.localeCompare(b.relPath);
    });
    return sorted[0].relPath;
  };
  return pick(/\.html?$/i, /^index\.html?$/i)
    || pick(MD_RE, /^(readme|index|说明|介绍|手册)\.(md|markdown)$/i)
    || null;
}

// ---------------------------------------------------------------- 目录浏览
/**
 * 侧栏树与预览页共用：列出某个目录的**直接**子项。
 *
 * 规则刻意和版本快照不同——这里要「还原真实目录」：
 *   - 文件夹**全都列**，哪怕是空的（用户明确要求「每个文件夹都应该显示出来」）
 *   - 文件**全都列**：html / markdown / 图片能直接预览；pdf / mp4 等按原样打开；
 *     其余的列为 kind:'other'（点开是原始字节）。只列能显示的曾让整个文件夹
 *     的年报 PDF 在预览里变成「没有可显示的内容」——看着像什么都没检测到
 * 每个子目录附一份 counts（本层各有几个可显示文件），
 * 前端据此就能判断「这个文件夹能不能打开」，不必再逐层请求。
 */
function listDir(dirPath) {
  const abs = path.resolve(dirPath);
  const counts = { html: 0, md: 0, image: 0 };
  let entries;
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); }
  catch (_) { return { path: abs, name: path.basename(abs), dirs: [], files: [], counts, filesTotal: 0 }; }

  const dirs = [];
  const files = [];
  let filesTotal = 0;

  for (const e of entries) {
    if (isIgnored(e.name)) continue;
    const absChild = path.join(abs, e.name);
    if (e.isDirectory()) {
      const c = countViewable(absChild);
      dirs.push({ name: e.name, path: absChild, counts: c, filesTotal: c.filesTotal, subdirs: c.subdirs });
    } else if (e.isFile()) {
      filesTotal++;
      const kind = kindOf(e.name);
      if (!kind) {
        // 打不开预览的文件（pdf / mp4 / docx / 压缩包…）也要列出来。
        // 「检测不到」和「打不开预览」是两回事 —— 这一屏回答的是
        // 「这文件夹里有什么」，一整个文件夹的年报 PDF 列成「没有内容」就是漏报。
        // 预览服务对任何扩展名都按 MIME 原样下发，列出来就点得开。
        let st2 = null;
        try { st2 = fs.statSync(absChild); } catch (_) {}
        files.push({
          name: e.name, path: absChild, kind: 'other',
          size: st2 ? st2.size : 0,
          mtime: st2 ? st2.mtime.toISOString() : null,
        });
        continue;
      }
      counts[kind]++;
      let st = null;
      try { st = fs.statSync(absChild); } catch (_) {}
      files.push({
        name: e.name, path: absChild, kind,
        size: st ? st.size : 0,
        mtime: st ? st.mtime.toISOString() : null,
      });
    }
  }

  const byName = (a, b) => a.name.localeCompare(b.name, 'zh');
  dirs.sort(byName);
  files.sort(byName);
  return { path: abs, name: path.basename(abs), dirs, files, counts, filesTotal };
}

/** 只数**直接层**：这个目录自己有多少个可显示文件。判断「能不能打开」用它。 */
function countViewable(dirPath) {
  const out = { html: 0, md: 0, image: 0, filesTotal: 0, subdirs: 0 };
  let entries;
  try { entries = fs.readdirSync(dirPath, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of entries) {
    if (isIgnored(e.name)) continue;
    if (e.isDirectory()) { out.subdirs++; continue; }
    if (!e.isFile()) continue;
    out.filesTotal++;
    const k = kindOf(e.name);
    if (k) out[k]++;
  }
  return out;
}

/** 目录本层有没有可显示的东西（决定它是不是一个「能打开的项目」） */
function isViewableDir(dirPath) {
  const c = countViewable(dirPath);
  return c.html + c.md + c.image > 0;
}

/**
 * 一个文件夹的「看板」：里面有哪些**能打开的页面**，一条一条列出来给人挑。
 *
 * 由来：点文件夹以前是内部直接挑一个文件预览（同一层可能躺着十几份 html / md），
 * 用户看到的是「它替我选的那个」，常常不是想要的那个。这里把选择权交回去——
 * 先出清单，点哪条再预览哪条。
 *
 * 三条口径：
 *   1. 认「页面」也认「图片/视频」。子目录里能找到 html / md / 图片 / 视频都算
 *      一个条目——资料库里大量目录就是截图和录屏（一张网页都没有），按老口径
 *      「只认页面」它们全是 0 条，点开就是空白，等于整个资料库打不开。
 *      预览端本来就会给图片目录出图库页、给别的出目录清单，这里只差把口子放开。
 *   2. 本层自己有 html / md 时，第一项是「本层」；只有图片 / 视频时那一项是图库。
 *   3. 每个子目录顺带给出它的代表入口（index.html 优先、其次路径最浅），
 *      清单上就能写清楚「点进去看到的是什么」，不用点了才知道。
 *
 * 遍历有上限（depth 层、每个子目录 childCap 个文件、总条目 maxItems 条）：
 * 工作区里动辄上万个文件，不做限制点一下就卡住半天。
 */
function dirBoard(dirPath, { depth = 3, childCap = 400, maxItems = 200 } = {}) {
  const abs = path.resolve(dirPath);
  const out = { path: abs, name: path.basename(abs), items: [], truncated: false };
  const info = listDir(abs);
  const c = info.counts || { html: 0, md: 0, image: 0 };
  const PAGE_RE = /\.(html?|md|markdown)$/i;
  // 资料目录里的媒体文件经常带着尾巴：「xxx.jpg【贵】」「yyy.png可外」「zzz.mp4」后面
  // 还接字。严格按「扩展名结尾」判，整个库会被判成没有内容——这里只要求**名字里带**
  // 媒体扩展名就当媒体（误判成图片的顶多在图库里多一张打不开的卡，损失小得多）。
  const IMG_ANY_RE = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico|heic)/i;
  const VID_ANY_RE = /\.(mp4|mov|webm|m4v|mkv|avi)/i;
  // 正则认不出的文件用魔数嗅探兜底；设个上限，别让一万个无名文件把看板拖死
  let sniffed = 0;
  const SNIFF_CAP = 400;
  const mediaOf = (absFile, name) => {
    if (PAGE_RE.test(name)) return null;
    if (IMG_ANY_RE.test(name)) return 'image';
    if (VID_ANY_RE.test(name)) return 'video';
    if (sniffed >= SNIFF_CAP) return null;
    sniffed++;
    const mime = sniffMediaKind(absFile);
    return mime ? (mime.startsWith('image/') ? 'image' : 'video') : null;
  };

  const tally = (files) => {
    const n = { html: 0, md: 0, image: 0, video: 0, other: 0 };
    for (const f of files) {
      if (/\.html?$/i.test(f.relPath)) n.html++;
      else if (MD_RE.test(f.relPath)) n.md++;
      else if (f.media === 'image' || (!f.media && IMG_ANY_RE.test(f.relPath))) n.image++;
      else if (f.media === 'video' || (!f.media && VID_ANY_RE.test(f.relPath))) n.video++;
      else n.other++;
    }
    return n;
  };

  // 本层：listDir 的 counts 走严格扩展名，兜不住怪名字，这里用宽松口径重数一遍
  let selfImg = c.image;
  let selfVid = 0;
  for (const f of info.files || []) {
    const m = mediaOf(path.join(abs, f.name), f.name);
    if (m === 'image') selfImg++;
    else if (m === 'video') selfVid++;
  }

  // 本层：有页面就算一条；没有页面但有图片 / 视频，本项就是图库
  if (c.html || c.md || selfImg || selfVid) {
    const mediaOnly = !c.html && !c.md;
    const bits = [];
    if (selfImg) bits.push(`本层 ${selfImg} 张图片`);
    if (selfVid) bits.push(`${selfVid} 段视频`);
    out.items.push({
      kind: 'self', name: info.name, rel: '',
      counts: { html: c.html, md: c.md, image: selfImg, video: selfVid },
      filesTotal: info.filesTotal || 0,
      mtime: null,
      note: mediaOnly ? bits.join(' · ') : '',
    });
  }

  const walk = (root, maxDepth, cap) => {
    const files = [];
    let dirCount = 0;
    let fileCount = 0;
    const step = (dir, d) => {
      if (d > maxDepth || files.length >= cap) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        if (files.length >= cap) return;
        const child = path.join(dir, e.name);
        const rel = path.relative(root, child);
        if (isIgnored(rel)) continue;
        if (e.isDirectory()) { dirCount++; step(child, d + 1); continue; }
        fileCount++;
        let st = null;
        try { st = fs.statSync(child); } catch (_) {}
        files.push({
          relPath: rel, size: st ? st.size : 0, mtime: st ? st.mtime.toISOString() : null,
          media: mediaOf(child, e.name),   // 正则 + 魔数兜底认出来的图片 / 视频
        });
      }
    };
    step(root, 0);
    return { files, dirCount, fileCount };
  };

  const byName = (a, b) => a.name.localeCompare(b.name, 'zh');

  const dirItems = [];
  for (const d of info.dirs || []) {
    if (dirItems.length + (info.files || []).length >= maxItems) { out.truncated = true; break; }
    const got = walk(d.path, depth, childCap);
    // 没有页面也没有图片 / 视频 → 不占一行（纯 assets / 空目录）
    const counts = tally(got.files);
    if (!counts.html && !counts.md && !counts.image && !counts.video) continue;
    const entry = inferEntry(got.files);
    let st = null;
    try { st = fs.statSync(d.path); } catch (_) {}
    dirItems.push({
      kind: 'dir', name: d.name, rel: d.name, entry: entry || '',
      counts, filesTotal: got.fileCount, subdirs: got.dirCount,
      mtime: st ? st.mtime.toISOString() : null,
    });
  }
  dirItems.sort(byName);

  const fileItems = [];
  for (const f of info.files || []) {
    if (f.kind !== 'html' && f.kind !== 'md') continue;   // 图片由本层的图库项覆盖
    if (fileItems.length >= maxItems) { out.truncated = true; break; }
    fileItems.push({
      kind: 'file', name: f.name, rel: f.name, fileKind: f.kind,
      counts: { html: f.kind === 'html' ? 1 : 0, md: f.kind === 'md' ? 1 : 0, image: 0 },
      filesTotal: 1, size: f.size || 0, mtime: f.mtime || null,
    });
  }
  fileItems.sort(byName);

  out.items = [...out.items, ...dirItems, ...fileItems];
  return out;
}

/**
 * 从一堆候选里挑「主 markdown」：README / index / 说明 优先，否则取路径最浅最短的。
 * 纯 md 的文件夹打开时就是渲染它。
 */
function pickMainMd(names) {
  const mds = names.filter((n) => MD_RE.test(n));
  if (!mds.length) return null;
  const preferred = mds.find((n) => /^(readme|index|说明|介绍|手册)\.(md|markdown)$/i.test(n));
  if (preferred) return preferred;
  return [...mds].sort((a, b) => (a.length - b.length) || a.localeCompare(b, 'zh'))[0];
}


// ---------------------------------------------------------------- 版本内容存档
//
// lite 快照只留「小文本」的内容，存成两个文件：
//   content.jsonl    所有文本按顺序拼起来的字节流（不按行，因为文本本身有换行）
//   content.idx.json { 相对路径: [起始偏移, 字节数] }
// 这样随机取某一个文件是 O(1)，不用把整版文本读进内存。
const CONTENT_BLOB = 'content.jsonl';
const CONTENT_IDX = 'content.idx.json';

/** 把一批 {rel,text} 写成版本内容存档；没有内容就什么都不写。 */
function writeVersionContent(vDir, items) {
  if (!items || !items.length) return { count: 0, bytes: 0 };
  const parts = [];
  const idx = {};
  let off = 0;
  for (const it of items) {
    const buf = Buffer.from(it.text, 'utf8');
    idx[it.rel] = [off, buf.length];
    parts.push(buf, Buffer.from('\n'));
    off += buf.length + 1;
  }
  fs.writeFileSync(path.join(vDir, CONTENT_BLOB), Buffer.concat(parts));
  fs.writeFileSync(path.join(vDir, CONTENT_IDX), JSON.stringify(idx));
  return { count: items.length, bytes: off };
}

/** 读版本内容存档的索引；没有存档返回 null。 */
function readVersionIdx(vDir) {
  try { return JSON.parse(fs.readFileSync(path.join(vDir, CONTENT_IDX), 'utf8')); }
  catch (_) { return null; }
}

/** 从版本内容存档里读某个文件的文本；没存过返回 null。 */
function readVersionContent(vDir, rel) {
  if (!rel) return null;
  const idxPath = path.join(vDir, CONTENT_IDX);
  if (!fs.existsSync(idxPath)) return null;
  let idx;
  try { idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')); } catch (_) { return null; }
  const e = idx[rel];
  if (!e) return null;
  let fd;
  try {
    fd = fs.openSync(path.join(vDir, CONTENT_BLOB), 'r');
    const buf = Buffer.allocUnsafe(e[1]);
    const n = fs.readSync(fd, buf, 0, e[1], e[0]);
    return buf.toString('utf8', 0, n);
  } catch (_) {
    return null;
  } finally {
    try { if (fd !== undefined) fs.closeSync(fd); } catch (_) {}
  }
}

/**
 * 创建一版快照。
 * 返回 null 表示与上一版无差异（未创建）。
 */
function createSnapshot(id, { note = '', source = 'auto' } = {}) {
  const p = getProject(id);
  if (!p) throw new Error('项目不存在: ' + id);
  if (!fs.existsSync(p.path)) throw new Error('工作目录已不存在: ' + p.path);

  const cfg = readConfig();
  const files = scanFiles(p.path, cfg.maxDepth, cfg.maxFileSize || MAX_FILE_SIZE);
  if (!files.length) return null;

  // 收版只需要「上一版」，不需要整条版本线。原来这里调 listVersions()，会把
  // 前面每一版的 manifest 全解析一遍再逐版 diff，一个 9 版的 2 万文件项目白读 9MB。
  const prev = lastVersion(id);
  if (prev) {
    const prevMap = new Map(prev.files.map((f) => [f.relPath, f.hash]));
    const changed = files.some((f) => prevMap.get(f.relPath) !== f.hash);
    const removed = prev.files.length !== files.length;
    if (!changed && !removed) return null; // 无实质变化，丢弃
  }

  // 编号撞车守卫：上一世没收完的残缺目录可能占着这个号（进程在写 manifest 前被
  // 杀掉就会留下这种目录），直接 mkdir 会把新旧两摊文件混在一起。往后找空号。
  let vNum = countVersions(id) + 1;
  while (fs.existsSync(versionDir(id, 'v' + vNum))) vNum++;
  const nextV = 'v' + vNum;
  const dir = versionDir(id, nextV);
  const filesDir = path.join(dir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  // 「这一版是谁写的」：收版那一刻认一次（看痕迹文件 + 找型号字面量）。
  // 记在版本上而不是只记在项目上，是因为**同一个项目一天内可能换 AI**——
  // 项目级只有一格，写死一个就再也看不出「这天上午 Claude、下午 Cursor」。
  // 认不出来就空着（界面上归到「待确认」），绝不瞎猜一个填上去。
  // 人工填的值永远压过自动识别：那是用户自己拍板的口径。
  let who = { agent: '', model: '', traces: [] };
  try {
    const d = agentLib.detect(p.path);
    who = {
      agent: p.agentManual || d.agent || '',
      model: p.modelManual || d.model || '',
      traces: ((d.evidence && d.evidence.agent) || []).slice(0, 4),
      auto: !p.agentManual && !p.modelManual,
    };
  } catch (_) { /* 认不出来不影响收版 */ }

  const prevHashMap = prev ? new Map(prev.files.map((f) => [f.relPath, f.hash])) : new Map();

  // ================================================================ 收多深
  //
  // 这里曾经出过事：一个 11GB / 2 万文件的资料夹，导入就全量复制，同步复制卡死
  // 服务近一小时、吃掉十几 GB 磁盘，最后没复制完就被打断，留下一堆残缺版本。
  // 于是默认退成 lite（只记清单 + 小文本）。
  //
  // 但 lite 的代价是**历史只剩一串路径**：工作目录一删，哪一版都回滚不出来。
  // 现在改成「档案」：每个文件的每一版都写成真文件，放 versions/vN/files/。
  // 摊薄靠两件事，所以不会跟着版本数线性涨盘：
  //   1. 没改动的文件从上版 `fs.linkSync` 硬链接过来 —— 同卷零字节，只多一个目录项；
  //   2. 单版仍有 snapshotCopyMB 预算，超了只记清单并在版本属性里明说「N 个没写出」。
  //
  // readConfig 已经把 snapshotMode 归一成 'full'；这里的兜底分支只用于读老版本的
  // 路径（旧 lite 版本自己带着 mode: 'lite'，解析时按各自的 mode 走）。
  const mode = cfg.snapshotMode === 'full' ? 'full' : 'lite';
  let linked = 0;
  let copiedBytes = 0;
  let partial = false;
  let storedFiles = 0;
  let storedBytes = 0;

  if (mode === 'full') {
    const prevFilesDir = prev ? path.join(versionDir(id, prev.version), 'files') : null;

    // 与上一版内容完全相同的文件用硬链接复用，不重复占盘。
    // 档案建好就不再改写，所以共享 inode 是安全的。
    // 预算兜底 2GB：老配置里没写这一项（读取到的就是 undefined），
    // 不能让它退回到 500MB —— 那会在收一个几百 MB 的项目时静默「少存一半」。
    const cfgBudgetMB = Number(cfg.snapshotCopyMB);
    let budget = (Number.isFinite(cfgBudgetMB) && cfgBudgetMB > 0)
      ? cfgBudgetMB * 1024 * 1024
      : 2048 * 1024 * 1024;
    try {
      const st = fs.statfsSync(p.path);
      const free = Number(st.bavail) * Number(st.bsize);
      budget = Math.min(budget, Math.max(0, free - 1024 * 1024 * 1024));
    } catch (_) { /* statfs 不可用就只按预算来 */ }

    try {
      for (const f of files) {
        if (f.oversize) continue;
        if (copiedBytes + f.size > budget) { f.skipped = true; partial = true; continue; }
        const src = path.join(p.path, f.relPath);
        const dst = path.join(filesDir, f.relPath);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (prevFilesDir && f.hash && prevHashMap.get(f.relPath) === f.hash) {
          const prevAbs = path.join(prevFilesDir, f.relPath);
          try {
            if (fs.existsSync(prevAbs)) { fs.linkSync(prevAbs, dst); linked++; copiedBytes += f.size; continue; }
          } catch (_) { /* 跨设备 / 权限问题，退回真复制 */ }
        }
        try { fs.copyFileSync(src, dst); copiedBytes += f.size; } catch (_) {}
      }
      // 第二遍：预算还有富余就把跳过的按小到大补一轮
      if (partial) {
        for (const f of files.slice().sort((a, b) => a.size - b.size)) {
          if (!f.skipped) continue;
          if (copiedBytes + f.size > budget) break;
          f.skipped = false;
          try {
            const src = path.join(p.path, f.relPath);
            const dst = path.join(filesDir, f.relPath);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
            copiedBytes += f.size;
          } catch (_) { f.skipped = true; }
        }
        partial = files.some((f) => f.skipped);
      }
    } catch (_) {
      // mkdir 之类抛错（比如磁盘满）也不能吞掉整版：有多少算多少，manifest 照写
      partial = true;
    }
    try { if (!fs.readdirSync(filesDir).length) fs.rmdirSync(filesDir); } catch (_) {}
  } else {
    // ------------------------------------------------------------ 轻量：只留小文本
    // 小的先存：同样是 20MB 预算，装 400 个源码文件比装 2 个 10MB 的日志有用。
    const textCap = Math.min(
      Number(cfg.maxFileSize) || MAX_FILE_SIZE,
      Math.max(1, Number(cfg.snapshotTextKB) || 256) * 1024,
    );
    const inlineCapMB = Number(cfg.snapshotInlineMB);
    const inlineCap = (Number.isFinite(inlineCapMB) && inlineCapMB >= 0)
      ? inlineCapMB * 1024 * 1024
      : 20 * 1024 * 1024;
    const items = [];
    // 只存**这一版真正动过**的文件（首版例外：那时候全是新的，按层级从浅到深
    // 存到预算用完为止）。没变的文件沿用上一版已经存过的那份，不重复占盘——
    // 一个项目每版真正改的往往就几个文件，不这么做的话每收一版都把全部文本
    // 再抄一遍，版本一多磁盘照样涨。从没存过、也没改过的就只留在清单里。
    const prevIdx = prev ? readVersionIdx(versionDir(id, prev.version)) : null;
    // 上一版对「每个文件存了什么」的记账。没变的文件要顺着它往回指：
    // 上一版自己存的 → 指到上一版；上一版也是继承来的 → 直接沿用那个指针，
    // 免得链子越收越长。上一版是完整备份（有副本目录）→ 也能指过去。
    const prevStored = new Map((prev ? (prev.files || []) : []).map((f) => [f.relPath, f.stored]));
    const prevFull = prev
      ? (prev.mode === 'full' || fs.existsSync(path.join(versionDir(id, prev.version), 'files')))
      : false;
    const touched = new Set();
    if (prev) {
      for (const f of files) {
        const old = prevHashMap.get(f.relPath);
        if (old === undefined || old !== f.hash) touched.add(f.relPath);
      }
    } else {
      for (const f of files) touched.add(f.relPath);
    }

    const depthOf = (rel) => rel.split('/').length;
    const cands = files
      .filter((f) => !f.oversize && f.size <= textCap && isTextPath(f.relPath))
      .sort((a, b) => {
        const ta = touched.has(a.relPath) ? 0 : 1;
        const tb = touched.has(b.relPath) ? 0 : 1;
        if (ta !== tb) return ta - tb;               // 改过的优先
        const da = depthOf(a.relPath), db = depthOf(b.relPath);
        if (da !== db) return da - db;               // 浅的优先（入口、说明通常在根上）
        return a.size - b.size;                      // 同样浅就先存小的
      });
    let inherited = 0;
    for (const f of cands) {
      if (!touched.has(f.relPath)) {
        // 这版没改：上一版存过（或上一版是从更早那版继承来的）就沿用指针，
        // 从没存过就只留在清单里，不白占磁盘。
        if (!prev) continue;
        if (!f.hash || prevHashMap.get(f.relPath) !== f.hash) continue;  // 校验值对不上就别瞎继承
        const ps = prevStored.get(f.relPath);
        if (typeof ps === 'string' && ps.indexOf('inherit:') === 0) { f.stored = ps; inherited++; }
        else if (ps === 'text' || (prevIdx && prevIdx[f.relPath]) || prevFull) {
          f.stored = 'inherit:' + prev.version;
          inherited++;
        }
        continue;
      }
      if (storedBytes + f.size > inlineCap) continue;   // 改动太多装不下：小的先存，其余只记账
      let text;
      try {
        const buf = fs.readFileSync(path.join(p.path, f.relPath));
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch (_) { continue; }   // 不是 UTF-8 或读不到：不存内容，清单里照常记着
      items.push({ rel: f.relPath, text });
      storedBytes += Buffer.byteLength(text);
      storedFiles++;
      f.stored = 'text';
    }
    for (const f of files) if (!f.stored) f.stored = 'none';
    storedFiles += inherited;
    try { writeVersionContent(dir, items); } catch (_) { /* 存不下内容不影响清单 */ }
    try { fs.rmdirSync(filesDir); } catch (_) {}   // lite 不复制，空目录留着也没用
  }

  // 入口：优先用固化下来的 p.entry，但它可能已经失效——
  // agent 把 index.html 改名/删掉是常事，这时若还拿它当入口，
  // 预览会稳定 404（跳到一个不存在的文件），用户只会看到一片空白。
  // 失效就重新推断一次，并让下面的回写把新入口固化下来。
  const entryStillThere = p.entry && files.some((f) => f.relPath === p.entry);
  const entry = entryStillThere ? p.entry : (inferEntry(files) || p.entry);
  const manifest = {
    time: new Date().toISOString(),
    note,
    source,
    entry,
    mode,                       // 'lite'（只记清单 + 小文本）/ 'full'（复制了文件）
    reused: linked,
    partial,                    // full 且预算不够时才为 true
    copiedBytes,
    storedFiles,                // lite：这一版存下内容的文本文件数
    storedBytes,
    who,
    files,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  // 签名理论上已经变了，但同一毫秒内改写、且尺寸恰好相同时会撞 —— 显式清一次更稳
  dropManifestCache(dir);

  // 同步索引：追加一行就够了。**不要**在这里清索引让它重建 ——
  // 那样每次收版都要重读这条版本线上全部 manifest（大项目是几十 MB）。
  try {
    const ch = prev
      ? compareFiles(prev.files, files)
      : { changes: [], counts: { added: files.length, modified: 0, removed: 0 } };
    appendIndexRow(id, {
      v: nextV,
      time: manifest.time,
      note: manifest.note,
      source: manifest.source,
      entry: manifest.entry,
      mode: manifest.mode,
      fileCount: files.length,
      who: manifest.who,
      counts: ch.counts,
      changes: ch.changes,
    });
  } catch (_) { dropIndexCache(id); }

  // 回写入口（首次推断后固化；原来的入口失效被换掉时也一并固化）
  if (entry && p.entry !== entry) {
    const data = readProjects();
    const target = data.projects.find((x) => x.id === id);
    if (target) { target.entry = entry; writeProjects(data); }
  }

  // ---------------------------------------------------------------- 项目内两份档案
  //
  // 挂在这里而不是 server 层：**自动收版**（watcher 发现文件变了）也走这个函数，
  // 只挂 server 的话，agent 自己跑出来的版本一行都不会进日志——
  // 而这个工具的用户，绝大多数版本正是 agent 自己写出来的。
  //
  // 两个文件都在 IGNORE_FILES 里，所以这次写入不会再触发一轮收版。
  try {
    const c = readConfig();
    if (c.autoDaily !== false) {
      const nowPaths = new Set(files.map((f) => f.relPath));
      let add = 0, mod = 0, del = 0;
      for (const f of files) {
        const old = prevHashMap.get(f.relPath);
        if (old === undefined) add++;
        else if (old !== f.hash) mod++;
      }
      for (const rel of prevHashMap.keys()) if (!nowPaths.has(rel)) del++;
      const brief = prev
        ? `${files.length} 个文件（+${add} ~${mod} -${del}）`
        : `首次收版，共 ${files.length} 个文件`;
      projdocs.appendDaily(p, `${nextV} · ${brief}`, manifest.time);
      if (c.autoMemory !== false) {
        projdocs.touchMemoryAuto(p, `${projdocs.localStamp(manifest.time)} · 收到 ${nextV} · ${brief}`);
      }
    }
  } catch (_) { /* 写不进档案不能影响收版本身 */ }

  return { version: nextV, ...manifest };
}

/**
 * 回滚：把某一版的文件写回工作目录。
 *
 * 三条安全底线，都是踩过一次就不想再踩的：
 *   1. 动手前先给「当前状态」收一版（source=before-rollback）——
 *      否则回滚本身就是一次不可逆操作，用户点错了就没救；
 *   2. **不删**目标版本里没有的文件。只覆盖 + 新增，工作目录里多出来的原样留着，
 *      在返回值里列出来让用户自己决定。删文件不可逆，这个工具不替用户做这个决定；
 *   3. 超大文件（只记了 hash、快照里没内容）跳过并单独报出来，不让用户以为
 *      「回滚完了但那个大文件怎么还是新的」。
 */
function rollbackTo(id, v) {
  const p = getProject(id);
  if (!p) throw new Error('项目不存在: ' + id);
  if (!fs.existsSync(p.path)) throw new Error('工作目录已不存在: ' + p.path);
  const target = getVersion(id, v);
  if (!target) throw new Error('版本不存在: ' + v);
  const vDir = versionDir(id, v);
  const filesDir = path.join(vDir, 'files');
  const hasFiles = fs.existsSync(filesDir);
  // 内容可能全在「上一版」（这一版没变的文件沿用上一版那份），所以光看目录下
  // 有没有 content.idx.json 不够，还得看清单里有没有标着存过内容的条目。
  const hasOwn = !!readVersionIdx(vDir);
  const hasText = (target.files || []).some((f) => f && (
    f.stored === 'text' || (typeof f.stored === 'string' && f.stored.indexOf('inherit:') === 0)));
  const hasContent = hasOwn || hasText;
  if (!hasFiles && !hasContent) {
    throw new Error('这一版只记了清单，没存下任何内容，无法回滚（要能回滚到任意一版，去设置里把快照方式改成「完整备份」）');
  }

  // ① 先把当前状态存一版，保证「回滚」可撤销
  //    注意：如果工作目录此刻和最新版一模一样，createSnapshot 会返回 null
  //    （无差异不建版）。这不代表"没保护"——最新版本身就是当前状态，
  //    所以下面把 latest 一并带回去，让界面能说清楚。
  const beforeList = listVersions(id);
  const latestBefore = beforeList.length ? beforeList[beforeList.length - 1].version : null;
  let safety = null;
  try {
    safety = createSnapshot(id, { note: '回滚到 ' + v + ' 之前', source: 'before-rollback' });
  } catch (_) { safety = null; }

  // ② 覆盖 + 新增
  const targetRels = new Set((target.files || []).map((f) => f.relPath));
  let written = 0;
  const failed = [];
  const skipped = [];
  for (const f of target.files || []) {
    const src = path.join(filesDir, f.relPath);
    const dst = path.join(p.path, f.relPath);
    // 两个内容源：full 的副本文件，lite 的文本存档。都没有就跳过并报出来，
    // 不让用户以为「回滚完了但那个文件怎么还是新的」。
    let buf = null;
    if (hasFiles && fs.existsSync(src) && fs.statSync(src).isFile()) {
      try { buf = fs.readFileSync(src); } catch (_) { buf = null; }
    }
    if (buf === null) {
      const text = hasContent ? readVersionFile(id, v, f.relPath) : null;
      if (text === null) { skipped.push(f.relPath); continue; }
      buf = Buffer.from(text, 'utf8');
    }
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, buf);
      written++;
    } catch (e) {
      failed.push({ relPath: f.relPath, error: e.message });
    }
  }

  // ③ 目录里有、但这一版没有的 —— 只报告，不动
  let extra = [];
  try {
    const cfg = readConfig();
    const now = scanFiles(p.path, cfg.maxDepth, cfg.maxFileSize || MAX_FILE_SIZE);
    extra = now.map((f) => f.relPath).filter((r) => !targetRels.has(r));
  } catch (_) { extra = []; }

  return {
    version: v,
    written,
    safety: safety ? safety.version : null,
    latest: latestBefore,
    skipped,
    failed,
    extra,
  };
}

/** 与上一版比对，返回变化摘要 */
function diffWithPrev(id, v) {
  // 索引里本来就存着每版的改动清单，不用再去读两份 manifest 重算
  const rows = projectIndex(id);
  const i = rows.findIndex((x) => x.v === v);
  if (i <= 0) return { added: [], modified: [], removed: [] };
  const changes = rows[i].changes || [];
  return {
    added: changes.filter((c) => c.status === 'added').map((c) => c.relPath),
    modified: changes.filter((c) => c.status === 'modified').map((c) => c.relPath),
    removed: changes.filter((c) => c.status === 'removed').map((c) => c.relPath),
  };
}

/**
 * 启动清扫：把没收完的残缺版本目录改名挪出版本线。
 *
 * 收版是「复制全部文件 → 最后写 manifest」两步。进程在两步之间被杀
 * （断电、强退、用户重启）就会留下一个没有 manifest 的 vN 目录——
 * 里面可能已经躺着几个 GB 的半截复制。不处理它有两个后果：
 * 侧栏显示一个点开什么都没有的版本；下一版编号还会跟它撞车。
 *
 * 收版在进程内是同步的，所以「启动时还没有 manifest」等价于「永远不会
 * 再有 manifest」，改名（而不是删）是安全的，数据真丢了还能去翻。
 */
function sweepIncompleteVersions() {
  const moved = [];
  let projects = [];
  try { projects = readProjects().projects || []; } catch (_) { return moved; }
  for (const p of projects) {
    const dir = path.join(projectDir(p.id), 'versions');
    if (!fs.existsSync(dir)) continue;
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { continue; }
    for (const d of entries) {
      if (!/^v\d+$/.test(d)) continue;
      if (fs.existsSync(path.join(dir, d, 'manifest.json'))) continue;
      const to = path.join(dir, d + '.残缺-' + Date.now());
      try { fs.renameSync(path.join(dir, d), to); moved.push({ project: p.name, from: d, to }); } catch (_) {}
    }
  }
  return moved;
}

/**
 * 瘦身：把历史版本里已经复制出来的**文件副本**转成「小文本存档」，然后删掉副本。
 *
 * 修复之前那些版本是真把项目复制了一份进数据目录（一个 11GB 的资料夹 → 数据目录
 * 也跟着涨 11GB）。这份副本对「看历史」几乎没用：预览本来就回落到工作目录，
 * diff / 对比 / 回滚真正需要的只是文本。所以只把小文本留下，其余一律删。
 *
 * 顺序是「先写存档、再删副本」：中途崩了最多白留一份副本，不会两边都没有。
 * 幂等：没有 files/ 的版本直接跳过。
 */
function slimSnapshots({ only = null } = {}) {
  const out = { versions: 0, filesFreed: 0, bytesFreed: 0, textKept: 0, errors: [] };
  const cfg = readConfig();
  const textCap = Math.min(
    Number(cfg.maxFileSize) || MAX_FILE_SIZE,
    Math.max(1, Number(cfg.snapshotTextKB) || 256) * 1024,
  );
  const inlineCapMB = Number(cfg.snapshotInlineMB);
  const inlineCap = (Number.isFinite(inlineCapMB) && inlineCapMB >= 0)
    ? inlineCapMB * 1024 * 1024
    : 20 * 1024 * 1024;

  // 直接扫磁盘上的项目数据目录，而不是 projects.json：
  // **被移除的项目**数据还留在数据目录里（设计如此，历史要能找回），
  // 它们占的副本同样该还。项目名尽量从在册名单里拿，拿不到就显示 id。
  let nameById = {};
  try { for (const p of (readProjects().projects || [])) nameById[p.id] = p.name; } catch (_) {}
  let ids = [];
  try { ids = fs.readdirSync(path.join(HOME, 'projects')).filter((d) => /^[a-f0-9]+$/.test(d)); }
  catch (_) { return out; }

  for (const id of ids) {
    if (only && id !== only) continue;
    const pname = nameById[id] || id;
    const vroot = path.join(HOME, 'projects', id, 'versions');
    let vdirs = [];
    try {
      vdirs = fs.readdirSync(vroot)
        .filter((d) => /^v\d+$/.test(d))
        .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
        .map((v) => path.join(vroot, v));
    } catch (_) { continue; }

    for (const vDir of vdirs) {
      const ver = vDir.split('/').pop();
      const filesDir = path.join(vDir, 'files');
      if (!fs.existsSync(filesDir)) continue;   // 已经是 lite，跳过

      let mf = null;
      try { mf = JSON.parse(fs.readFileSync(path.join(vDir, 'manifest.json'), 'utf8')); }
      catch (_) { mf = { files: [] }; }

      const cands = [];
      const walk = (dir, pre) => {
        let ents;
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const e of ents) {
          const abs = path.join(dir, e.name);
          const rel = pre ? pre + '/' + e.name : e.name;
          if (e.isDirectory()) { walk(abs, rel); continue; }
          if (!e.isFile()) continue;
          let st;
          try { st = fs.statSync(abs); } catch (_) { continue; }
          if (st.size === 0 || st.size > textCap || !isTextPath(rel)) continue;
          cands.push({ rel, size: st.size, abs });
        }
      };
      try { walk(filesDir, ''); } catch (_) {}

      cands.sort((a, b) => a.size - b.size);
      const items = [];
      let bytes = 0;
      for (const c of cands) {
        if (bytes + c.size > inlineCap) break;
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(c.abs)); }
        catch (_) { continue; }
        items.push({ rel: c.rel, text });
        bytes += Buffer.byteLength(text);
      }

      let freed = 0;
      for (const f of (mf.files || [])) freed += f.size || 0;
      try {
        if (items.length) writeVersionContent(vDir, items);
        fs.rmSync(filesDir, { recursive: true, force: true });
      } catch (e) {
        out.errors.push(`${pname} ${ver}: ${e.message}`);
        continue;
      }
      try {
        mf.mode = 'lite';
        mf.slimmed = true;
        mf.copiedBytes = 0;
        mf.partial = false;
        mf.storedFiles = items.length;
        mf.storedBytes = bytes;
        fs.writeFileSync(path.join(vDir, 'manifest.json'), JSON.stringify(mf, null, 2));
        dropManifestCache(vDir);
      } catch (_) { /* manifest 改不动不影响已经释放出来的空间 */ }

      out.versions++;
      out.filesFreed += (mf.files || []).length;
      out.bytesFreed += freed;
      out.textKept += items.length;
    }
    // 这一轮改过 manifest（stored 字段变了），索引里的摘要按 mtime 校验抓不到，
    // 直接让它重建一次。
    dropIndexCache(id);
  }
  return out;
}

/**
 * 读取某版快照里某个文件的文本内容。越界、非文本、或这一版没存内容都返回 null。
 *
 * 两个来源：full 快照的 files/ 目录（老数据 / 开了完整备份），以及 lite 快照的
 * 内容存档 content.jsonl。**不回落工作目录**——那样 diff 会拿当前内容跟当前内容比，
 * 永远显示「没变化」，比直接说「这一版没存内容」更坑。
 */
function readVersionFile(id, v, relPath, depth = 0) {
  if (!relPath || relPath.includes('\0')) return null;
  const vDir = versionDir(id, v);
  const base = path.join(vDir, 'files');
  const abs = path.resolve(base, relPath);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null; // 防目录穿越
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
    try {
      if (fs.statSync(abs).size > MAX_FILE_SIZE) return null;
      return fs.readFileSync(abs, 'utf8');
    } catch (_) { return null; }
  }
  const own = readVersionContent(vDir, relPath);
  if (own !== null) return own;
  if (depth > 50) return null;
  // 这一版没变、内容沿用上一版的：顺着 inherit 链往回找
  let from = null;
  try {
    const mf = JSON.parse(fs.readFileSync(path.join(vDir, 'manifest.json'), 'utf8'));
    const f = (mf.files || []).find((x) => x && x.relPath === relPath);
    if (f && typeof f.stored === 'string' && f.stored.indexOf('inherit:') === 0) from = f.stored.slice(8);
  } catch (_) { return null; }
  return from ? readVersionFile(id, from, relPath, depth + 1) : null;
}

const isTextPath = (rel) => TEXT_EXT.has(path.extname(rel).toLowerCase());

// ---------------------------------------------------------------- 本地检出（worktree）
//
// 把某一版变成一份**真实的目录**，像 git worktree 那样：历史版本平时只躺在库里
// （清单 + 少量文本），要在 Finder 里翻、拿别的编辑器改、或者喂给另一个 AI 当输入，
// 就得有一份实打实的文件夹。
//
// 两件事决定了实现方式，都不能省：
//
//   1. **不能直接把 versions/vN/files 拷出来**。lite 模式只为这一版**改过的**文件
//      存内容，没改的用 stored="inherit:vX" 指回上一版。直接拷会缺一大半文件，
//      而且缺了什么看不出来 —— 用户只会觉得「这版怎么是空的」。
//      所以要顺着 inherit 链把每个文件的内容来源解析出来。
//
//   2. **不能硬链接**（尽管收版自己用硬链接省盘）。检出目录是给人改的，
//      硬链接跟快照共享 inode，改一个字就把历史版本一起改了 ——
//      等于把版本库当草稿纸。一律真复制 / 真写文本。
//
// 拿不到内容的文件（二进制、超大、这一版压根没存）不静默跳过：记进 meta 的
// skipped 列表，界面上说一句「N 个文件这一版没存内容」，别让人以为检出是完整的。

const WORKTREE_META = '.demonotes-worktree.json';
const worktreeRoot = (id) => path.join(projectDir(id), 'worktrees');

/**
 * 把 v 版落地到 <数据目录>/projects/<id>/worktrees/<v>。
 *
 * @param {string} id 项目 id
 * @param {string} v  形如 v3
 * @param {{force?: boolean}} [opt] force=true 时即使已有副本也重新生成
 * @returns {{path, version, files, skipped: string[], bytes, reused?: boolean}}
 */
function extractVersion(id, v, opt) {
  const o = opt || {};
  if (!/^v\d+$/.test(String(v || ''))) throw new Error('版本号不合法：' + v);
  const mf = readManifest(path.join(versionDir(id, v), 'manifest.json'));
  if (!mf) throw new Error('版本不存在：' + v);
  const files = (mf.files || []).filter((f) => f && f.relPath);
  const dest = path.join(worktreeRoot(id), v);

  // 已经落地过且标记对得上就直接复用：拷贝一个 2 万文件的目录要几十秒，
  // 而人点这个按钮十次有九次只是想再打开看看。
  const metaPath = path.join(dest, WORKTREE_META);
  if (!o.force && fs.existsSync(metaPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (m && m.version === v && m.files === files.length - (m.skipped || 0)) {
        return {
          path: dest, version: v, files: m.files || 0,
          skipped: Array.isArray(m.skippedList) ? m.skippedList : [],
          bytes: m.bytes || 0, reused: true,
        };
      }
    } catch (_) { /* 标记坏了就当没有，重建一份 */ }
  }

  // 重建前先清掉旧的：半新半旧混在一起比没有更难查。
  // 这里删的是数据目录里**可再生**的派生副本（随时能从版本快照重新生成），
  // 不是用户的工作目录，所以不走废纸篓。
  try { fs.rmSync(dest, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(dest, { recursive: true });

  // 每版只加载一次的东西：清单里的 stored 映射、内容索引、blob 文件句柄。
  const storedCache = new Map();
  const idxCache = new Map();
  const fdCache = new Map();

  const storedMapOf = (ver) => {
    if (storedCache.has(ver)) return storedCache.get(ver);
    const m = readManifest(path.join(versionDir(id, ver), 'manifest.json'));
    const map = m ? new Map((m.files || []).filter((f) => f && f.relPath).map((f) => [f.relPath, f.stored])) : null;
    storedCache.set(ver, map);
    return map;
  };
  const idxOf = (ver) => {
    if (idxCache.has(ver)) return idxCache.get(ver);
    const idx = readVersionIdx(versionDir(id, ver));
    idxCache.set(ver, idx);
    return idx;
  };
  /** 这一版自己存的内容（content.jsonl 里的一段）。同一版的 blob 只开一次句柄。 */
  const readOwn = (ver, rel) => {
    const idx = idxOf(ver);
    if (!idx) return null;
    const e = idx[rel];
    if (!e || !Array.isArray(e)) return null;
    try {
      let fd = fdCache.get(ver);
      if (fd === undefined) {
        fd = fs.openSync(path.join(versionDir(id, ver), CONTENT_BLOB), 'r');
        fdCache.set(ver, fd);
      }
      const buf = Buffer.allocUnsafe(e[1]);
      const n = fs.readSync(fd, buf, 0, e[1], e[0]);
      return buf.toString('utf8', 0, n);
    } catch (_) { return null; }
  };

  /** 找这个文件在这一版的「实物」：{abs} 指向完整副本，{text} 是存下来的文本，都没有则 null。 */
  const resolve = (rel, ver, depth) => {
    if (!rel || depth > 64) return null;
    if (rel.split('/').some((x) => x === '..' || x === '')) return null;
    const full = path.join(versionDir(id, ver), 'files', rel);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return { abs: full };
    } catch (_) {}
    const text = readOwn(ver, rel);
    if (text !== null) return { text };
    const st = storedMapOf(ver);
    const ptr = st && st.get(rel);
    if (typeof ptr === 'string' && ptr.indexOf('inherit:') === 0) {
      return resolve(rel, ptr.slice(8), depth + 1);
    }
    return null;
  };

  let written = 0;
  let bytes = 0;
  const skipped = [];
  try {
    for (const f of files) {
      const rel = f.relPath;
      const src = resolve(rel, v, 0);
      if (!src) { skipped.push(rel); continue; }
      const out = path.resolve(dest, rel);
      if (!out.startsWith(dest + path.sep)) { skipped.push(rel); continue; }
      try {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        if (src.abs) {
          fs.copyFileSync(src.abs, out);
          bytes += fs.statSync(out).size;
        } else {
          fs.writeFileSync(out, src.text, 'utf8');
          bytes += Buffer.byteLength(src.text);
        }
        written++;
      } catch (_) { skipped.push(rel); }
    }
  } finally {
    for (const fd of fdCache.values()) { try { fs.closeSync(fd); } catch (_) {} }
  }

  const meta = {
    project: id,
    version: v,
    versionTime: mf.time || '',
    entry: mf.entry || '',
    createdAt: new Date().toISOString(),
    files: written,
    skipped: skipped.length,
    // 只留前 200 条：清单本身可能上万行，全写进去等于把 manifest 又抄一遍
    skippedList: skipped.slice(0, 200),
    bytes,
  };
  try { fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2)); } catch (_) {}

  return { path: dest, version: v, files: written, skipped, bytes };
}

/** 这个项目已经落地了哪几版（读 meta，不扫文件）。 */
function listWorktrees(id) {
  const root = worktreeRoot(id);
  let names;
  try { names = fs.readdirSync(root); } catch (_) { return []; }
  const out = [];
  for (const n of names) {
    if (!/^v\d+$/.test(n)) continue;
    const metaPath = path.join(root, n, WORKTREE_META);
    let m = null;
    try { m = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (_) { continue; }
    out.push({ version: n, path: path.join(root, n), ...m });
  }
  return out.sort((a, b) => (a.version < b.version ? 1 : -1));
}

/** 删掉某一版的本地副本（只删数据目录里的派生目录）。 */
function removeWorktree(id, v) {
  if (!/^v\d+$/.test(String(v || ''))) return false;
  const dest = path.join(worktreeRoot(id), v);
  if (!fs.existsSync(dest)) return false;
  fs.rmSync(dest, { recursive: true, force: true });
  return true;
}

/**
 * 行级 diff（LCS 动态规划，无外部依赖）。
 * 返回 [{ t: ' ' | '-' | '+', s: 行内容, oldNo, newNo }]
 */
function lineDiff(oldText, newText) {
  const a = String(oldText).split('\n');
  const b = String(newText).split('\n');
  const n = a.length, m = b.length;

  // 超大文件不做 O(n*m)，直接整段替换，避免卡死后端
  if (n * m > 1e6) {
    return [
      ...a.map((s, i) => ({ t: '-', s, oldNo: i + 1, newNo: null })),
      ...b.map((s, i) => ({ t: '+', s, oldNo: null, newNo: i + 1 })),
    ];
  }

  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: ' ', s: a[i], oldNo: i + 1, newNo: j + 1 }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', s: a[i], oldNo: i + 1, newNo: null }); i++; }
    else { out.push({ t: '+', s: b[j], oldNo: null, newNo: j + 1 }); j++; }
  }
  while (i < n) out.push({ t: '-', s: a[i], oldNo: ++i, newNo: null });
  while (j < m) out.push({ t: '+', s: b[j], oldNo: null, newNo: ++j });
  return out;
}

/**
 * 取某版相对上一版、某个文件的文本 diff。
 * 返回 { relPath, prevVersion, status, lines, stats } 或 { error }
 */
function filePatch(id, v, relPath) {
  // 这里要真的读两版的**明细**（判断路径存在性 + 取旧/新文本），所以走 getVersion
  // 而不是索引。索引里只有「改动过的文件」，判断不了「没改但存在」。
  const rows = projectIndex(id);
  const idx = rows.findIndex((x) => x.v === v);
  if (idx < 0) return { error: '版本不存在: ' + v };
  if (idx === 0) return { error: '这是第一个版本，没有可对比的上一版' };
  const cur = getVersion(id, rows[idx].v);
  const prev = getVersion(id, rows[idx - 1].v);
  if (!cur || !prev) return { error: '版本清单读不出来', relPath };

  // 先确认这个路径确实出现在某一版的 manifest 里，
  // 这样越界路径（如 ../../etc/hosts）会走到「没有这个文件」而不是去读磁盘
  const inPrev = (prev.files || []).some((f) => f.relPath === relPath);
  const inCur = (cur.files || []).some((f) => f.relPath === relPath);
  if (!inPrev && !inCur) return { error: '这两版里都没有这个文件', relPath };

  const status = !inPrev ? 'added' : inCur ? 'modified' : 'removed';
  if (!isTextPath(relPath)) return { error: '非文本文件，不做行级对比', relPath, status, binary: true };

  const oldText = inPrev ? readVersionFile(id, prev.version, relPath) : '';
  const newText = inCur ? readVersionFile(id, cur.version, relPath) : '';
  if ((inPrev && oldText === null) || (inCur && newText === null)) {
    return { error: '快照里读不到这个文件', relPath, status };
  }

  const lines = lineDiff(oldText || '', newText || '');
  const stats = { add: 0, del: 0 };
  for (const l of lines) { if (l.t === '+') stats.add++; else if (l.t === '-') stats.del++; }
  return { relPath, prevVersion: prev.version, version: cur.version, status, lines, stats };
}

// ---------------------------------------------------------------- 批注持久化
//
// 批注必须落盘，否则看板「待办」里的「批注待反馈」无从谈起，刷新一下也就没了。
// 存在项目目录里（~/.demonotes/projects/<id>/notes.json），不碰工作目录。

const notesPath = (id) => path.join(projectDir(id), 'notes.json');

function readNotes(id) {
  const f = notesPath(id);
  if (!fs.existsSync(f)) return [];
  try { return JSON.parse(fs.readFileSync(f, 'utf8')).notes || []; } catch (_) { return []; }
}

function writeNotes(id, notes) {
  const list = (Array.isArray(notes) ? notes : [])
    .map((n, i) => ({
      id: n.id || 'n' + Date.now().toString(36) + i,
      text: String(n.text || '').trim(),
      selector: n.selector || '',
      position: n.position || '',
      text2: n.text2 || '',
      version: n.version || '',
      createdAt: n.createdAt || new Date().toISOString(),
    }))
    .filter((n) => n.text);
  fs.mkdirSync(projectDir(id), { recursive: true });
  fs.writeFileSync(notesPath(id), JSON.stringify({ notes: list }, null, 2));
  return list;
}

const clearNotes = (id) => writeNotes(id, []);

/** 工作目录里 feedback 文件的状态（这是「批注交给 AI」那一环的下半段） */
function feedbackState(p) {
  const f = path.join(p.path, FEEDBACK_FILE);
  if (!fs.existsSync(f)) return null;
  try {
    const st = fs.statSync(f);
    const txt = fs.readFileSync(f, 'utf8');
    return { file: f, mtime: st.mtime.toISOString(), items: (txt.match(/^\d+\. /gm) || []).length };
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------- 中台看板
//
// 一次请求把看板四块内容全算好，前端不用打一堆接口：
//   1) 项目卡片（含最近变更摘要、监听状态）
//   2) 版本变更热度序列（色块深浅 = 该版变了几个文件）
//   3) 全局动态流（所有项目收版按时间倒序）
//   4) 待办（未生成反馈的批注 / 已生成 feedback 等 agent 改）

function board({ isWatching } = {}) {
  const { projects } = readProjects();
  const cards = [];
  const activity = [];
  const pending = [];
  const watchingOf = typeof isWatching === 'function' ? isWatching : () => undefined;

  // 看板顶部的指标全部来自真实版本线，不做估算。
  // 为什么在后端算：7 天窗口要全量版本时间，而 cards.heat 只带最近 24 版，
  // 一个活跃项目一周就能超过 24 版，前端根本凑不齐，只能来这里算。
  const NOW = Date.now();
  const DAY = 86400000;
  const WEEK = 7 * DAY;
  const stats = {
    projects: 0,
    versions: 0,
    week: { now: 0, prev: 0 },   // 近 7 天 / 前 7 天各收了多少版
    idleProjects: 0,             // 超过 7 天没动的项目
    docs: { memory: 0, daily: 0 }, // 有几个项目已经建了记忆 / 工作日志
    sources: {},                 // 版本来源分布：auto / manual / init / rollback …
    // 漏斗四层，**严格嵌套**（后一层是前一层子集），否则图上会出现「下宽上窄」。
    // 导入 → 收版 → 反馈闭环 → 稳定迭代，正好是这个工具里一条项目的成熟路径。
    funnel: { registered: 0, hasVersion: 0, closed: 0, stable: 0 },
  };

  for (const p of projects) {
    let vs = [];
    try { vs = listVersions(p.id); } catch (_) { vs = []; }
    const latest = vs.length ? vs[vs.length - 1] : null;
    const notes = readNotes(p.id);
    const fb = feedbackState(p);

    // ---- 指标累加。放在 push 之前，漏斗要用同一个闭环判断。
    // 闭环 = feedback.md 生成之后 agent 又写出了新版本，说明这一轮改完了。
    const closed = !!(fb && latest && latest.time && new Date(latest.time) > new Date(fb.mtime));
    const latestMs = latest && latest.time ? new Date(latest.time).getTime() : NaN;
    const daysIdle = isNaN(latestMs) ? null : Math.max(0, Math.floor((NOW - latestMs) / DAY));

    // 项目内的规划 / 今日工作日志 / 提示词
    let planStat = null;
    let todayLog = 0;
    let promptStat = null;
    try {
      const dl = projdocs.readDaily(p);
      if (dl.exists) {
        planStat = { done: dl.plan.filter((x) => x.done).length, total: dl.plan.length };
        const today = projdocs.localDay(new Date());
        todayLog = dl.log.filter((x) => x.day === today).length;
        const open = (dl.prompts || []).filter((x) => !x.done);
        promptStat = {
          open: open.length,
          done: (dl.prompts || []).length - open.length,
          // 最近一条还没做的，看板上直接念出来，不用点进去
          latest: open.length ? open[open.length - 1].text : '',
        };
      }
    } catch (_) { /* 读不动就当没有 */ }

    stats.projects++;
    stats.funnel.registered++;
    if (fs.existsSync(projdocs.memoryPath(p))) stats.docs.memory++;
    if (fs.existsSync(projdocs.dailyPath(p))) stats.docs.daily++;
    if (vs.length) stats.funnel.hasVersion++;
    if (vs.length && closed) stats.funnel.closed++;
    if (vs.length && closed && vs.length >= 3) stats.funnel.stable++;
    if (vs.length && daysIdle !== null && daysIdle >= 7) stats.idleProjects++;
    for (const v of vs) {
      stats.versions++;
      const s = v.source || 'unknown';
      stats.sources[s] = (stats.sources[s] || 0) + 1;
      const t = new Date(v.time).getTime();
      if (!isNaN(t)) {
        // 两段窗口不重叠：近 7 天算「本周」，再往前 7 天算「上周」
        if (t >= NOW - WEEK) stats.week.now++;
        else if (t >= NOW - 2 * WEEK) stats.week.prev++;
      }
    }

    cards.push({
      id: p.id,
      name: p.name,
      path: p.path,
      watching: watchingOf(p.id),
      versionCount: vs.length,
      daysIdle,
      latest: latest ? {
        version: latest.version,
        time: latest.time,
        source: latest.source,
        note: latest.note || '',
        entry: latest.entry || null,
        fileCount: latest.fileCount || 0,
      } : null,
      lastChanged: latest && latest.changed ? latest.changed.counts : null,
      heat: vs.slice(-24).map((v) => ({
        version: v.version,
        time: v.time,
        source: v.source,
        changes: v.changed ? v.changed.changes.length : (v.fileCount || 0),
      })),
      pendingNotes: notes.length,
      // 项目内的两份档案：规划完成度 + 今天写了几条工作日志。
      // 没建这两份文件的项目给 null，界面据此显示「还没建」而不是显示 0/0。
      plan: planStat,
      todayLog,
      // 提示词：open = 还没勾的（AI 还没动过），done = 已归档
      prompts: promptStat,
      feedback: fb ? { mtime: fb.mtime, items: fb.items } : null,
    });

    for (const v of vs.slice(-40)) {
      activity.push({
        projectId: p.id,
        projectName: p.name,
        version: v.version,
        time: v.time,
        source: v.source,
        counts: v.changed ? v.changed.counts : null,
        fileCount: v.fileCount || 0,
      });
    }

    if (notes.length) {
      const last = notes[notes.length - 1];
      pending.push({
        projectId: p.id,
        projectName: p.name,
        type: 'notes',
        count: notes.length,
        time: last.createdAt || null,
        sample: String(last.text || '').slice(0, 60),
      });
    }
    if (fb) {
      pending.push({
        projectId: p.id,
        projectName: p.name,
        type: 'feedback',
        count: fb.items,
        time: fb.mtime,
        // feedback 之后 agent 又写出了新版本 → 这一轮闭环了
        resolved: closed,
        version: latest ? latest.version : null,
      });
    }
  }

  activity.sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
  pending.sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));

  return { cards, activity: activity.slice(0, 60), pending, stats };
}

/**
 * 一年「每天收了几版」——给中台那张 GitHub 式格子图用。
 *
 * 为什么不复用 board() 的 activity：那里每个项目只取最近 40 版、再截到 60 条，
 * 一年下来根本不够。这里只遍历版本清单、只留「日期 → 条数」，很轻。
 * 日期一律用本地时区（projdocs.localDay），否则东八区凌晨会整体错一天。
 */
function heatmap() {
  const { projects } = readProjects();
  const days = {};
  for (const p of projects) {
    let vs = [];
    try { vs = listVersions(p.id); } catch (_) { vs = []; }
    for (const v of vs) {
      const d = projdocs.localDay(v.time);
      if (!d) continue;
      days[d] = (days[d] || 0) + 1;
    }
  }
  return { days, today: projdocs.localDay(new Date()) };
}

/**
 * 逐日序列：给「实时仪表盘」那套模板供数（日线、柱状图、矩阵、sparkline 都吃这一份）。
 *
 * 为什么要单独一个接口，而不是让前端拿 board 凑：
 *   board.activity 每项目只留 40 版、整体截 60 条——项目一多就不够画 30 天的日线；
 *   board.cards[].heat 只带最近 24 版，而且没有增删改的文件数。
 *   这里全量遍历版本清单，只吐「按天聚合后」的结果，体积和天数成正比，跟版本总数无关。
 *
 * 指标怎么选的（重要，别随手改）：
 *   `changed.counts` **不是行数**，是「这一版里新增/修改/删除了几个文件」——
 *   buildChange() 里就是 `counts[c.status]++`。所以这里不叫行数、也不假装是行数。
 *   日线的「价」用的是**产物文件总数**：每个项目当前快照的文件数相加，
 *   随着迭代长起来，删文件时会掉下去。它像市值一样是真实存量，不是编出来的曲线。
 *
 * 每天给：
 *   versions                  —— 这一天收了几版
 *   added / modified / removed —— 这一天改动过的文件数（按状态分类，可重复计同一天多次改动）
 *   files.open/high/low/close —— 文件总数的日内四个价，K 线的开高低收直接用它
 *   path                      —— 当天每一版之后的文件总数，影线就是从这里取的极值
 *   projects                  —— 当天有版本的**不同**项目个数
 * 还额外给每个项目的逐日分布，矩阵块直接用它，不用前端再分组。
 *
 * 日期一律用本地时区（projdocs.localDay），否则东八区凌晨会整体错一天。
 */
function series(days = 30) {
  const span = Math.min(120, Math.max(7, Math.round(Number(days) || 30)));
  const today = projdocs.localDay(new Date());
  const base = new Date(today + 'T00:00:00');
  const from = new Date(base);
  from.setDate(from.getDate() - (span - 1));

  // 先把这 span 天的骨架铺出来：没数据的那天也要有一行 0，否则折线会把空白连起来，
  // 看着像「那天也在动」。
  const order = [];
  const byDay = {};
  for (let i = 0; i < span; i++) {
    const d = new Date(from);
    d.setDate(from.getDate() + i);
    const key = projdocs.localDay(d);
    order.push(key);
    byDay[key] = {
      day: key, versions: 0, added: 0, modified: 0, removed: 0, projects: 0, path: [],
      files: { open: 0, high: 0, low: 0, close: 0 },
    };
  }

  const { projects } = readProjects();
  const projOut = [];
  const events = [];              // 全部版本，按时间排序后回放，算出「文件总数」这条线

  for (const p of projects) {
    let vs = [];
    try { vs = listVersions(p.id); } catch (_) { vs = []; }
    const perDay = {};
    for (const v of vs) {
      const d = projdocs.localDay(v.time);
      const c = (v.changed && v.changed.counts) || { added: 0, modified: 0, removed: 0 };
      events.push({
        t: String(v.time || ''), pid: p.id, day: d,
        fileCount: v.fileCount || 0,
        added: c.added || 0, modified: c.modified || 0, removed: c.removed || 0,
        inWindow: !!byDay[d],
      });
      if (d && byDay[d]) {
        const cell = byDay[d];
        cell.versions++;
        cell.added += c.added || 0;
        cell.modified += c.modified || 0;
        cell.removed += c.removed || 0;
        perDay[d] = (perDay[d] || 0) + 1;
      }
    }
    // 活跃项目数：当天有版本的**不同**项目个数（不是版本数）
    for (const d of Object.keys(perDay)) byDay[d].projects++;
    projOut.push({
      id: p.id, name: p.name, versionCount: vs.length,
      lastTime: vs.length ? vs[vs.length - 1].time : null,
      perDay,
    });
  }

  // 回放：维护每个项目「最后一次快照的文件数」，累加成全局文件总数。
  // 窗口之前就存在的项目也要算进去——否则第一天的开盘价会从 0 起跳，
  // 看起来像「一天里凭空长出一百个文件」。所以回放从最早的版本开始，只是路径只记窗口内的。
  events.sort((a, b) => a.t.localeCompare(b.t));
  const lastFiles = {};
  let total = 0;

  // 把窗口外的历史版本先追完：只为把 total 算到「窗口开始那一刻」的正确高度。
  let ei = 0;
  const firstDay = order[0];
  while (ei < events.length && events[ei].day < firstDay) {
    const e = events[ei++];
    total -= lastFiles[e.pid] || 0;
    lastFiles[e.pid] = e.fileCount;
    total += e.fileCount;
  }

  // 按天走：每天的开盘 = 当天第一版之前的总数；path 记当天每一版之后的总数；
  // 收盘 = 当天最后一版之后的总数。没有版本的那天，四个价都等于当时的总数——
  // 盘面是平的，不是「缺口」。
  for (const k of order) {
    const cell = byDay[k];
    const open = total;
    const pathVals = [];
    while (ei < events.length && events[ei].day === k) {
      const e = events[ei++];
      total -= lastFiles[e.pid] || 0;
      lastFiles[e.pid] = e.fileCount;
      total += e.fileCount;
      pathVals.push(total);
    }
    const close = pathVals.length ? pathVals[pathVals.length - 1] : open;
    cell.path = pathVals;
    cell.files = {
      open,
      high: Math.max(open, ...pathVals),
      low: Math.min(open, ...pathVals),
      close,
    };
  }

  const daysOut = order.map((k) => byDay[k]);

  return {
    today, span, from: order[0], to: order[order.length - 1],
    days: daysOut, projects: projOut,
    totals: daysOut.reduce((s, d) => ({
      versions: s.versions + d.versions,
      added: s.added + d.added,
      modified: s.modified + d.modified,
      removed: s.removed + d.removed,
      files: d.files.close,
    }), { versions: 0, added: 0, modified: 0, removed: 0, files: 0 }),
  };
}

/**
 * 一个月里「每天、每个项目，改了多少个文件」—— 给中台的项目日历用。
 *
 * 口径上的两个决定：
 *   1. `files` 是**去重后的文件数**。同一天里一个文件被改了三版，仍然只算 1 个 ——
 *      否则「改得勤」会冒充「改得多」，横条上的圆圈就没有可比性了。
 *   2. 第一版没有 `changed`（没有上一版可比），那份快照里的文件全部算作「动过」。
 *      它确实是那一天新长出来的东西，不算进去反而少一块。
 *
 * `versions` 单独给，因为「一天收了几版」和「动了几个文件」是两件事：
 * 改一处、收五版，和改五十处、收一版，节奏完全不同。
 */
function monthCalendar(month) {
  const today = projdocs.localDay(new Date());
  const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || '')) ? String(month) : today.slice(0, 7);
  const { projects } = readProjects();
  const days = {};                    // '2026-10-18' -> [ {id,name,files,...} ]
  const projOut = [];

  for (const p of projects) {
    let vs = [];
    try { vs = listVersions(p.id); } catch (_) { vs = []; }
    const stat = {};                  // day -> { set, versions, added, modified, removed, who:Set }
    let inMonth = 0;
    // 项目级口径（老版本没有 v.who，用它兜底）
    const pAgent = p.agentManual || p.agent || '';
    const pModel = p.modelManual || p.model || '';

    for (const v of vs) {
      const day = projdocs.localDay(v.time);
      if (!day || day.slice(0, 7) !== m) continue;
      inMonth++;
      const c = (v.changed && v.changed.counts) || { added: 0, modified: 0, removed: 0 };
      const s = stat[day] || (stat[day] = {
        set: new Set(), bulk: 0, versions: 0, added: 0, modified: 0, removed: 0, who: new Set(),
      });
      // 这一版是谁收的：版本自带的记录最准；老版本没有就回落到项目当前口径。
      const wa = (v.who && v.who.agent) || pAgent;
      const wm = (v.who && v.who.model) || pModel;
      s.who.add(wa + '\u0001' + wm);
      s.versions++;
      s.added += c.added || 0;
      s.modified += c.modified || 0;
      s.removed += c.removed || 0;
      // 首版用 firstChanges（路径）+ firstBulk（2 万文件时被截断的那部分数量）
      const ch = (v.changed && v.changed.changes) || v.firstChanges || [];
      if (ch.length) {
        for (const x of ch) if (x && x.relPath) s.set.add(x.relPath);
      }
      if (v.firstBulk) s.bulk += v.firstBulk;
    }

    for (const day of Object.keys(stat)) {
      const s = stat[day];
      // 当天出现过的 AI 口径（去重）。横条**照旧只画一条**——那是「这天这个项目动了多少」，
      // 按 AI 拆开是点进当天之后的事（见 /api/detail 的 segs）。
      const whoList = [...s.who].map((x) => x.split('\u0001')).filter((x) => x[0] || x[1]);
      (days[day] || (days[day] = [])).push({
        id: p.id, name: p.name,
        files: s.set.size + s.bulk, versions: s.versions,
        added: s.added, modified: s.modified, removed: s.removed,
        agents: [...new Set(whoList.map((x) => x[0]).filter(Boolean))],
        models: [...new Set(whoList.map((x) => x[1]).filter(Boolean))],
      });
    }
    projOut.push({ id: p.id, name: p.name, versions: inMonth });
  }

  // 一天里按改动量从大到小：横条的顺序每天都不一样才叫「按当天说话」，
  // 固定按项目排会让人以为顺序本身有含义。
  for (const day of Object.keys(days)) {
    days[day].sort((a, b) => (b.files - a.files) || String(a.name).localeCompare(String(b.name)));
  }
  projOut.sort((a, b) => (b.versions - a.versions) || String(a.name).localeCompare(String(b.name)));

  return { month: m, today, days, projects: projOut };
}

// ---------------------------------------------------------------- 记录根
//
// 项目档案（memory.md / daily.md）住在 **工作根目录下的「记录」**：
//
//   ~/Demonotes/记录/<项目名>-<id 前 6 位>/{memory.md,daily.md}
//
// 早期是 `<数据目录>/docs/<id>/`——纯十六进制，访达里认不出是谁，而且藏在
// .demonotes 里翻不到。用户的说法是「这个文件夹就是新建产出和各种记录的文件夹」，
// 所以记录跟着工作根目录走，看得见、能自己打开看。
//
// 代价：工作根目录一改，记录也得跟着搬（migrateDocRoots 干这件事，幂等）。
const LEGACY_DOCS_DIR = path.join(HOME, 'docs');

const recordsRoot = () => path.join(inboxDir(), '记录');

/** 把档案根指到当前的工作根目录。改完 inboxDir 一定要再调一次。 */
function syncDocsRoot() {
  const dir = recordsRoot();
  projdocs.setDocsRoot(dir);
  return dir;
}

/**
 * 把 roots 里（旧位置）的档案搬进当前记录根。幂等：
 *   - 认目录按「<项目 id>」和「<项目名>-<id前6>」两种写法都试；
 *   - 目标已有同名文件就**不动**（宁可留旧的，也不覆盖新写的内容）；
 *   - 整个函数吞异常：搬不动不能挡着读写。
 */
function migrateDocRoots(roots) {
  const list = [];
  for (const root of (roots || [])) {
    if (!root) continue;
    const abs = path.resolve(root);
    if (abs === path.resolve(recordsRoot())) continue;   // 已经是新位置，跳过
    if (!fs.existsSync(abs)) continue;
    list.push(abs);
  }
  if (!list.length) return 0;

  let moved = 0;
  let projects = [];
  try { projects = listProjects(); } catch (_) { return 0; }

  for (const p of projects) {
    const dst = projdocs.docDir(p);
    const cands = [];
    for (const root of list) {
      cands.push(path.join(root, p.id));
      try { cands.push(path.join(root, projdocs.docKey(p))); } catch (_) {}
    }
    for (const src of cands) {
      if (path.resolve(src) === path.resolve(dst) || !fs.existsSync(src)) continue;
      try {
        fs.mkdirSync(dst, { recursive: true });
        for (const f of fs.readdirSync(src)) {
          const a = path.join(src, f);
          const b = path.join(dst, f);
          if (fs.existsSync(b)) continue;
          try { fs.renameSync(a, b); moved++; }
          catch (_) {
            try { fs.copyFileSync(a, b); fs.unlinkSync(a); moved++; } catch (_) {}
          }
        }
        // 空了就把旧目录收掉（不收也行，下次还是空着，不碍事）
        try { if (!fs.readdirSync(src).length) fs.rmdirSync(src); } catch (_) {}
      } catch (_) { /* 单个项目搬不动不影响别的 */ }
    }
  }
  return moved;
}

// 模块加载即生效：只要 require 了 store，档案根就已经是工作根目录下的「记录」。
// 真正搬家放在 server 启动时（要等 projects.json 读完，也得留日志）。
syncDocsRoot();

module.exports = {
  HOME, LEGACY_HOME, DEFAULT_HOME, ensureHome, readConfig, writeConfig, readProjects,
  FEEDBACK_FILE, LEGACY_FEEDBACK_FILE,
  listProjects, getProject, addProject, removeProject, setProjectAgent, backfillAgent,
  whoFromSessions, applyWho, WHO_VERSION,
  remapProjects,
  listVersions, lastVersion, getVersion, createSnapshot, rollbackTo, diffWithPrev, countVersions,
  compareFiles, readVersionFile, lineDiff, filePatch, isTextPath,
  extractVersion, listWorktrees, removeWorktree, worktreeRoot,
  scanFiles, listFilesLite, todayActivity, inferEntry, isIgnored, versionDir, MAX_FILE_SIZE, scanSubProjects,
  sweepIncompleteVersions, slimSnapshots, writeVersionContent, readVersionContent,
  readNotes, writeNotes, clearNotes, feedbackState, board, notesPath, heatmap, series,
  monthCalendar,
  projdocs,
  listDir, countViewable, isViewableDir, kindOf, pickMainMd, dirBoard, sniffMediaKind,
  VIEW_EXT, MD_RE, IMAGE_RE,
  DEFAULT_INBOX_DIR, defaultExportDir, inboxDir, exportDir, ensureInbox,
  recordsRoot, syncDocsRoot, migrateDocRoots, LEGACY_DOCS_DIR,
  isIgnored, matchExtraIgnore, dropExtraIgnoreCache,
};
