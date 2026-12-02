/**
 * 发布 / 导出引擎
 *
 * 一句话定位：**把「唱歌员的草稿」变成「可以发给别人的成品」**。
 *
 *   AI 产出 HTML demo / markdown 文档
 *      → 在 Demonotes 里翻版本、写批注、来回改几轮
 *      → 选模板、点发布
 *      → 单个自包含 HTML 文件 / 一整个静态站点文件夹 / 一个 ZIP
 *
 * 三种产物共用同一套「先把要点出来」的流程（scan → build → 落地），
 * 唯一区别是最后那一步把它写到哪儿。这样做的好处是：
 * 发布面板上看到的清单，和实际落盘的东西保证是同一份，不会出现
 * 「预告 5 个文件、导出 4 个」这种最伤信任的差池。
 *
 * 三条硬约束：
 *   1. **导出产物绝不携带注入脚本**——inject.js 是给「在应用里点选元素写批注」
 *      用的内部工具，不该出现在转给别人看的页面上（themes.pageShell 默认不带）。
 *   2. **CSS 一律内联**（themes 的四套主题都是自包含 CSS），离线双击也能完整显示。
 *   3. **不猜路径**：产物里的每一个链接都用 posix 相对路径现算。
 *      放进搜索引擎之后目录层级会变（站点根目录多了一层 dist/），
 *      写死 "./ src" 之类的一定会断，算出来的不会。
 *      因为导出后目录层级会变（site 里 md 会和它引用的图片放在一起，层级不变），
 *      只有 index 层级是新的，所以链接一律按 outRel 的 posix 相对路径算。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { renderMarkdown } = require('./md');
const themes = require('./themes');
const { makeZip } = require('./zip');

const esc = themes.esc;
const MD_FILE_RE = /\.(md|markdown)$/i;
// 根目录里这类名字不当成独立页面，而是整个站点的首页正文
const INDEX_FILE_RE = /^(readme|index|说明|介绍)\.(md|markdown)$/i;
// 单篇导出时，图片超过这个体积就不再内联（内联会把 base64 塞进 HTML，
// 一张 5MB 的图膨胀 33% 之后整个单文件就没人愿意打开了）
const INLINE_IMAGE_MAX = 1024 * 1024;

// 站点专属的一小块 CSS（四套主题里都不写，因为只有多页站点才会用到）。
// 单独拼在<style>最后而不是塞进主题，是为了不让主题变成「带业务判断的东西」。
const SITE_CSS = `
.dn-toc-sub{opacity:.6;font-size:.88em}
.dn-wiki-miss{opacity:.55;text-decoration:line-through}
`;

const posix = path.posix;

// ---------------------------------------------------------------- front matter

/**
 * 认 YAML front matter（Obsidian / Hugo / Jekyll 都写这个）。
 * 只解析最简单的 key: value，**不实现完整 YAML**——真有人写嵌套结构就原样留着。
 * 认得出来的键：title / subtitle|description / date / tags / draft / author
 */
function splitFrontMatter(text) {
  const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const m = raw.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return { data: {}, body: raw, has: false };

  const data = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w.-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let val = kv[2].trim();
    if (/^\[.*\]$/.test(val)) {
      data[key] = val.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      continue;
    }
    val = val.replace(/^["'](.*)["']$/, '$1');
    if (/^(true|false)$/i.test(val)) data[key] = /^true$/i.test(val);
    else data[key] = val;
  }
  return { data, body: raw.slice(m[0].length), has: true };
}

/** 标题：front matter > 正文第一个 # 标题 > 文件名 */
function titleOf(data, body, absPath, fallbackTitle) {
  if (data.title && String(data.title).trim()) return String(data.title).trim();
  const line = String(body).split('\n').find((l) => /^#{1,3}\s+\S/.test(l));
  if (line) return line.replace(/^#+\s+/, '').replace(/#+\s*$/, '').trim();
  if (fallbackTitle) return fallbackTitle;
  return path.basename(absPath).replace(MD_FILE_RE, '');
}

/** 摘要：front matter 的 description，否则正文第一段（去 markdown 噪声） */
function summaryOf(data, body) {
  const d = data.description || data.subtitle || data.summary;
  if (d && String(d).trim()) return String(d).trim();
  const p = String(body).split('\n\n')
    .map((s) => s.trim())
    .find((s) => s && !/^#{1,6}\s/.test(s) && !/^([-*_])(\s*\1){2,}$/.test(s));
  if (!p) return '';
  const txt = p.replace(/`([^`]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~>#|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return txt.length > 96 ? txt.slice(0, 96) + '…' : txt;
}

// ---------------------------------------------------------------- 小工具

function uniqueName(want, taken) {
  if (!taken.has(want)) return want;
  const ext = path.extname(want);
  const stem = want.slice(0, want.length - ext.length);
  for (let i = 2; i < 999; i++) {
    const cand = `${stem}-${i}${ext}`;
    if (!taken.has(cand)) return cand;
  }
  return `${stem}-${Date.now()}${ext}`;
}

const byPath = (a, b) => String(a).localeCompare(String(b), 'zh');

/**
 * 从「当前页面所在目录」到「目标文件」的相对链接。
 * 逐段 encodeURIComponent：中文文件名、空格都会被正确处理，
 * 而 '.' / '..' 这两个段要原样保留（它们是相对路径的运算符，编码就失效了）。
 */
const hrefTo = (fromOutRel, targetOutRel) => {
  const from = posix.dirname(fromOutRel);          // '.' 表示站点根
  let h = posix.relative(from === '.' ? '/' : from + '/', '/' + targetOutRel).replace(/^\//, '');
  const encode = (seg) => (seg === '.' || seg === '..' ? seg : encodeURIComponent(seg));
  h = h.split('/').map(encode).join('/');
  if (!h.startsWith('.') && !h.startsWith('/')) h = './' + h;
  return h || targetOutRel;
};

/**
 * 正文第一行的标题和外壳上的标题是同一句话时，把正文里那行删掉——
 * 否则每篇页面都会顶着两个一模一样的大标题。
 */
function stripLeadingHeading(body, title) {
  if (!title) return body;
  const lines = String(body).split('\n');
  let i = 0;
  while (i < lines.length && /^\s*$/.test(lines[i])) i++;
  const m = lines[i] && lines[i].match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
  if (!m || m[2].trim() !== String(title).trim()) return body;
  const rest = lines.slice(i + 1);
  while (rest.length && /^\s*$/.test(rest[0])) rest.shift();
  return rest.join('\n');
}

function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------------------------------------------------------------- 扫描
//
// prepare() 只做一件事：把「源」和「产物」的对应关系定出来。
// 它是 plan（给人看的清单）和 build（真的做）的共同前提，
// 所以两边永远用同一套命名，不会出现对不上的情况。

/**
 * @param {string} abs      源路径：一个 markdown 文件，或一个文件夹
 * @param {object} opts     { title, theme, inlineImages, author }
 */
function prepare(abs, opts = {}) {
  const target = path.resolve(abs);
  let st = null;
  try { st = fs.statSync(target); } catch (_) { throw new Error('路径不存在: ' + target); }

  const isDir = st.isDirectory();
  const scope = isDir ? 'dir' : 'file';
  const root = isDir ? target : path.dirname(target);
  let siteTitle = opts.title || (isDir ? path.basename(target) : path.basename(target).replace(MD_FILE_RE, ''));

  const pages = [];
  const copies = [];
  const taken = new Set();
  const warnings = [];
  let homeSource = null;      // 根目录的 README：拿来做首页正文
  let ownIndex = null;        // 目录里已经有 index.html → 首页以它为准

  const note = (s) => { if (s && !warnings.includes(s)) warnings.push(s); };

  // ---- 单个文件
  if (!isDir) {
    const name = path.basename(target);
    const kind = store.kindOf(name);
    if (kind === 'md') {
      pages.push({ srcRel: name, srcAbs: target, outRel: null, size: st.size, mtime: st.mtime });
    } else {
      taken.add(name);
      copies.push({ srcRel: name, srcAbs: target, outRel: name, size: st.size, mtime: st.mtime });
      if (kind === 'html') note('这是一个现成的网页，模板改不了它的样子（只有 markdown 才会套主题）；发布会原样带走它。');
    }
  } else {
    // ---- 整个文件夹：按真实结构递归
    let ownIndexSize = 0;
    let ownIndexMtime = st.mtime;
    const walk = (dirRel) => {
      const absDir = dirRel ? path.join(root, dirRel) : root;
      let entries;
      try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        if (store.isIgnored(e.name)) continue;
        const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
        if (e.isDirectory()) { walk(rel); continue; }
        if (!e.isFile()) continue;
        const absFile = path.join(root, rel);
        let fs2 = null;
        try { fs2 = fs.statSync(absFile); } catch (_) {}
        const size = fs2 ? fs2.size : 0;
        const mtime = fs2 ? fs2.mtime : st.mtime;

        if (!dirRel && /^index\.html?$/i.test(e.name)) { ownIndex = { rel, size, mtime }; continue; }

        const kind = store.kindOf(e.name);
        if (kind === 'md') {
          if (!dirRel && INDEX_FILE_RE.test(e.name) && !homeSource) { homeSource = { rel, abs: absFile, size, mtime }; continue; }
          pages.push({ srcRel: rel, srcAbs: absFile, outRel: null, size, mtime });
        } else {
          copies.push({ srcRel: rel, srcAbs: absFile, outRel: rel, size, mtime });
          taken.add(rel);
        }
      }
    };
    walk('');
    if (ownIndex) {
      // 它还是得原样带走，留到最后放：要在 index 名额定完之前把它算进 taken
      copies.push({ srcRel: ownIndex.rel, srcAbs: path.join(root, ownIndex.rel), outRel: ownIndex.rel, size: ownIndex.size, mtime: ownIndex.mtime });
      taken.add(ownIndex.rel);
    }
  }

  // 整站标题：README 里那行 H1 通常比文件夹名更像标题（「未来太空移民手册」 vs「dn-pubsrc」）。
  // 用户显式给了 title 就不猜。
  if (isDir && homeSource && !opts.title) {
    const doc = readDoc(homeSource.abs);
    const t = titleOf(doc.data, doc.body, homeSource.abs, null);
    if (t) siteTitle = t;
  }

  // 站点首页：目录里有自己的 index.html 就让位给它，我们不再另造一个
  let index = null;
  if (isDir && pages.length && !ownIndex && opts.makeIndex !== false) {
    taken.add('index.html');
    index = { outRel: 'index.html', source: homeSource };
  } else if (isDir && ownIndex) {
    note(`这个文件夹里已有 ${ownIndex.rel}，导出后的首页就是它；选择了上下篇的文章才能走到它们。`);
  }

  // 页面的输出名：把 .md 换成 .html，重名自动加 -2
  // 先把「转义篇」过滤掉（front matter 里 draft: true）
  const drafts = [];
  const livePages = [];
  for (const p of pages) {
    const fm = readDoc(p.srcAbs).data;
    if (fm.draft === true) { drafts.push(p.srcRel); continue; }
    livePages.push(p);
  }
  if (drafts.length) note(`跳过 ${drafts.length} 篇标了 draft 的草稿：${drafts.slice(0, 3).join('、')}${drafts.length > 3 ? ' 等' : ''}`);

  livePages.sort((a, b) => byPath(a.srcRel, b.srcRel));
  for (const p of livePages) {
    p.outRel = uniqueName(p.srcRel.replace(MD_FILE_RE, '.html'), taken);
    taken.add(p.outRel);
    const doc = readDoc(p.srcAbs);
    p.title = titleOf(doc.data, doc.body, p.srcAbs, siteTitle);
    p.subtitle = summaryOf(doc.data, doc.body);
    p.date = fmtDate(doc.data.date || p.mtime);
    p.tags = Array.isArray(doc.data.tags) ? doc.data.tags : [];
  }

  // [[双链]]：Obsidian 用户写文档的习惯，导出成站点时应当变成真能点的链接
  const linkMap = new Map();
  for (const p of livePages) {
    const keys = [
      p.title, p.srcRel.replace(MD_FILE_RE, ''),
      posix.basename(p.srcRel).replace(MD_FILE_RE, ''),
      p.srcRel,
    ];
    for (const k of keys) linkMap.set(k.toLowerCase(), p);
  }

  return {
    scope, root, siteTitle, theme: opts.theme || themes.DEFAULT_THEME,
    pages: livePages, copies, drafts, index, linkMap, warnings,
    // 站点首页的链接目标（不一定是我们生成的 index.html）
    indexRef: index ? index.outRel : (ownIndex ? ownIndex.rel : null),
    inlineImages: opts.inlineImages !== false,
    // 单文件导出时，图片超过这个体积就不内联。由设置里的「内联图片上限」决定。
    // 注意 0 是合法值（一张都不内联），不能用 `0 || 默认` 那种写法——0 会被吞掉。
    inlineMaxBytes: Number.isFinite(Number(opts.inlineMaxMB)) && Number(opts.inlineMaxMB) >= 0
      ? Number(opts.inlineMaxMB) * 1048576
      : INLINE_IMAGE_MAX,
    makeIndex: opts.makeIndex !== false,
    nav: opts.nav !== false,
    author: opts.author || '',
    single: livePages.length === 1,
  };
}

const readCache = new Map();
/** 读一篇 markdown。同一次导出里同一文件会被读两遍（plan + build），缓存一下 */
function readDoc(abs) {
  if (readCache.has(abs)) return readCache.get(abs);
  let raw = '';
  try { raw = fs.readFileSync(abs, 'utf8'); } catch (_) {}
  const fm = splitFrontMatter(raw);
  const doc = { raw, data: fm.data, body: fm.body, hasFm: fm.has };
  readCache.set(abs, doc);
  return doc;
}
const clearDocCache = () => readCache.clear();

// ---------------------------------------------------------------- 图片内联

const MIME_IMG = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
};

/**
 * 把引用到**本地**文件的 <img> 转成 data URI——单文件导出的关键一步。
 * 不处理 http(s):// 的外链（那是远端资源，拉回来会让导出产生网络依赖）。
 */
function inlineLocalImages(html, srcDir, maxBytes) {
  // 0 是合法值（一张都不内联），不能用 `|| 默认` 的写法——0 会被吞掉
  const cap = Number.isFinite(maxBytes) ? maxBytes : INLINE_IMAGE_MAX;
  const skipped = [];
  let n = 0;
  const out = html.replace(/<img\b[^>]*\bsrc="([^"]*)"[^>]*>/g, (tag, src) => {
    if (/^(https?:|data:|#|\/\/)/i.test(src)) return tag;
    const rel = decodeURIComponent(src.split('?')[0]);
    const file = path.resolve(srcDir, rel);
    if (!file.startsWith(srcDir + path.sep) && file !== srcDir) return tag;   // 跳出根目录，不追
    let buf;
    try { buf = fs.readFileSync(file); } catch (_) { skipped.push(src); return tag; }
    if (buf.length > cap) { skipped.push(src); return tag; }
    const mime = MIME_IMG[path.extname(file).toLowerCase()] || 'image/png';
    n++;
    return tag.replace(`src="${src}"`, `src="data:${mime};base64,${buf.toString('base64')}"`);
  });
  return { html: out, inlined: n, skipped };
}

// ---------------------------------------------------------------- 双链

/**
 * [[目标]] / [[目标|显示文字]] → 指向同站点其它页面的 <a>
 * 先保护 <code> 片段：代码样例里写出 [[x]] 是在讲语法，不该变成链接。
 */
function resolveWikiLinks(html, linkMap, fromOutRel) {
  const holes = [];
  let guarded = html.replace(/<code>[\s\S]*?<\/code>|<pre[\s\S]*?<\/pre>/g, (m) => {
    holes.push(m);
    return `\u0003${holes.length - 1}\u0003`;
  });

  guarded = guarded.replace(/\[\[([^\][\n|]+)(?:\|([^\][\n]*))?\]\]/g, (all, target, label) => {
    const t = String(target).trim();
    const hit = linkMap.get(t.toLowerCase())
      || linkMap.get(posix.basename(t).toLowerCase())
      || linkMap.get(t.replace(MD_FILE_RE, '').toLowerCase());
    const text = esc((label && String(label).trim()) || t);
    if (!hit) return `<span class="dn-wiki-miss">${esc(text)}</span>`;
    return `<a href="${esc(hrefTo(fromOutRel, hit.outRel))}">${text}</a>`;
  });

  return guarded.replace(/\u0003(\d+)\u0003/g, (_, i) => holes[Number(i)]);
}

// ---------------------------------------------------------------- 渲染

/** 页脚上方的导航条：上一篇 / 目录 / 下一篇。ctx.nav 为 false 时不生成 */
function navHtml(ctx, i) {
  if (ctx.nav === false) return '';
  const links = [];
  const prev = ctx.pages[i - 1];
  const next = ctx.pages[i + 1];
  if (prev) links.push(`<a href="${esc(hrefTo(ctx.outRel, prev.outRel))}"><span class="k">上一篇</span>${esc(prev.title)}</a>`);
  if (ctx.indexRef) links.push(`<a href="${esc(hrefTo(ctx.outRel, ctx.indexRef))}"><span class="k">目录</span>${esc(ctx.siteTitle)}</a>`);
  if (next) links.push(`<a href="${esc(hrefTo(ctx.outRel, next.outRel))}"><span class="k">下一篇</span>${esc(next.title)}</a>`);
  if (!links.length) return '';
  return `<nav class="dn-nav">${links.join('')}</nav>`;
}

/** 站点首页的正文：README 原文 + 目录树 */
function indexBody(ctx) {
  let body = '';
  if (ctx.index && ctx.index.source) {
    const doc = readDoc(ctx.index.source.abs);
    body += renderMarkdown(stripLeadingHeading(doc.body, ctx.siteTitle));
    body = resolveWikiLinks(body, ctx.linkMap, ctx.index.outRel);
    body += '<hr>';
  }
  body += `<h2>目录</h2>${tocHtml(ctx.pages, ctx.index.outRel)}`;
  return body;
}

/** 按文件夹把页面排成一棵树，做成嵌套列表 */
function tocHtml(pages, indexOutRel) {
  const tree = { name: '', children: [], files: [] };
  for (const p of pages) {
    const segs = p.outRel.split('/');
    let node = tree;
    for (let i = 0; i < segs.length - 1; i++) {
      let c = node.children.find((x) => x.name === segs[i]);
      if (!c) { c = { name: segs[i], children: [], files: [] }; node.children.push(c); }
      node = c;
    }
    node.files.push(p);
  }
  const render = (node) => {
    let out = node.name ? `<li>${esc(node.name)}<ul>` : '';
    for (const c of node.children) out += render(c);
    for (const f of node.files) {
      const sub = f.subtitle ? ` <span class="dn-toc-sub">— ${esc(f.subtitle)}</span>` : '';
      out += `<li><a href="${esc(hrefTo(indexOutRel, f.outRel))}">${esc(f.title)}</a>${sub}</li>`;
    }
    if (node.name) out += '</ul></li>';
    return out;
  };
  return `<ul class="dn-toc">${render(tree)}</ul>`;
}

/** 渲染单个页面（不含 index） */
function renderPage(ctx, p, i) {
  const doc = readDoc(p.srcAbs);
  let html = renderMarkdown(stripLeadingHeading(doc.body, p.title));
  html = resolveWikiLinks(html, ctx.linkMap, p.outRel);

  let skippedImg = [];
  if (ctx.inlineImages) {
    const r = inlineLocalImages(html, path.dirname(p.srcAbs), ctx.inlineMaxBytes);
    html = r.html;
    skippedImg = r.skipped;
  }

  const meta = [];
  if (p.date) meta.push(p.date);
  if (p.tags.length) meta.push(p.tags.slice(0, 4).join(' · '));

  return themes.pageShell({
    theme: ctx.theme,
    title: p.title,
    kicker: ctx.siteTitle,
    subtitle: p.subtitle,
    meta,
    body: html,
    nav: navHtml({ ...ctx, outRel: p.outRel }, i),
    foot: ctx.author ? esc(ctx.author) : '',
    extraCss: SITE_CSS,
  });
}

// ---------------------------------------------------------------- 构建产物

/**
 * 构建完整站点（用于「导出文件夹」和「下载 ZIP」）。
 * @returns {{files: Array<{name,data,mtime}>, index: string|null, warnings: string[]}}
 */
function buildSite(abs, opts = {}) {
  clearDocCache();
  // 站点模式默认**不内联**图片：图片本来就会原样拷到产物里，
  // 再塞一份 base64 进去就是纯浪费体积。只有想导出「目录干净的纯 HTML」时才打开。
  const ctx = prepare(abs, { ...opts, inlineImages: opts.inlineImages === true });
  const files = [];

  for (const c of ctx.copies) {
    files.push({ name: c.outRel, data: fs.readFileSync(c.srcAbs), mtime: c.mtime, from: c.srcRel });
  }
  for (let i = 0; i < ctx.pages.length; i++) {
    const p = ctx.pages[i];
    files.push({
      name: p.outRel, data: Buffer.from(renderPage(ctx, p, i), 'utf8'),
      mtime: p.mtime, from: p.srcRel, generated: true,
    });
  }
  if (ctx.index) {
    files.push({
      name: ctx.index.outRel,
      data: Buffer.from(themes.pageShell({
        theme: ctx.theme,
        title: ctx.siteTitle,
        kicker: '目录',
        subtitle: `共 ${ctx.pages.length} 篇`,
        meta: [fmtDate(new Date())],
        body: indexBody(ctx),
        foot: ctx.author ? esc(ctx.author) : '',
        extraCss: SITE_CSS,
      }), 'utf8'),
      mtime: new Date(), generated: true, index: true,
    });
  }

  // 面板要先打开 index，先告诉它首页叫什么
  return { files, index: ctx.indexRef, warnings: ctx.warnings, ctx };
}

/**
 * 构建单个自包含 HTML：图片全部内联，一个文件发给谁都能打开。
 * 只能导出一篇（多篇的站点就用 buildSite）。
 */
function buildSingle(abs, opts = {}) {
  clearDocCache();
  const ctx = prepare(abs, { ...opts, inlineImages: true });
  if (ctx.pages.length !== 1) {
    throw new Error(`单文件导出一次只能导出一篇，这次是 ${ctx.pages.length} 篇`);
  }
  const p = ctx.pages[0];
  const html = renderPage(ctx, p, 0);
  const name = String(opts.name || p.title).replace(/[/\\?%*:|"<>]/g, '-').trim() + '.html';
  return { name, data: Buffer.from(html, 'utf8'), warnings: ctx.warnings, title: p.title };
}

// ---------------------------------------------------------------- 落地

/** 写到一个本地文件夹。已存在则覆盖同名文件（发布是幂等的重做） */
function writeToDir(files, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  let n = 0;
  for (const f of files) {
    const out = path.join(destDir, f.name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, f.data);
    n++;
  }
  return { dir: destDir, count: n };
}

function zipName(siteTitle, theme) {
  const t = themes.getTheme(theme);
  const safe = String(siteTitle).replace(/[/\\?%*:|"<>]/g, '-').trim() || 'demonotes';
  return `${safe}-${t.id}.zip`;
}

/**
 * 给面板看的清单：**在真的写文件之前**告诉人会产出什么。
 * 与 buildSite 共用 prepare()，所以清单和产物一定一致。
 */
function plan(abs, opts = {}) {
  clearDocCache();
  const ctx = prepare(abs, opts);
  const items = [];
  for (const c of ctx.copies) {
    items.push({ name: c.outRel, kind: 'copy', size: c.size, from: c.srcRel });
  }
  for (const p of ctx.pages) {
    items.push({ name: p.outRel, kind: 'page', size: null, from: p.srcRel, title: p.title });
  }
  if (ctx.index) {
    items.push({ name: ctx.index.outRel, kind: 'index', size: null, from: ctx.index.source ? ctx.index.source.rel : null, title: ctx.siteTitle });
  }
  items.sort((a, b) => byPath(a.name, b.name));

  const bytes = ctx.copies.reduce((s, c) => s + c.size, 0);
  return {
    scope: ctx.scope,
    root: ctx.root,
    title: ctx.siteTitle,
    theme: ctx.theme,
    themeName: themes.getTheme(ctx.theme).name,
    pageCount: ctx.pages.length,
    copyCount: ctx.copies.length,
    drafts: ctx.drafts.length,
    bytes,
    single: ctx.single,
    index: ctx.indexRef,
    items,
    warnings: ctx.warnings,
  };
}

/** 给预览 iframe 用的首页 HTML（和真导出的 index.html 同一份渲染逻辑） */
function renderIndexPreview(abs, opts = {}) {
  clearDocCache();
  const ctx = prepare(abs, opts);
  if (!ctx.index) return null;
  return themes.pageShell({
    theme: ctx.theme,
    title: ctx.siteTitle,
    kicker: '目录',
    subtitle: `共 ${ctx.pages.length} 篇`,
    meta: [fmtDate(new Date())],
    body: indexBody(ctx),
    foot: ctx.author ? esc(ctx.author) : '',
    extraCss: SITE_CSS,
  });
}

module.exports = {
  plan, buildSite, buildSingle, writeToDir,
  renderIndexPreview, prepare, splitFrontMatter, resolveWikiLinks, inlineLocalImages,
  zipName, clearDocCache, themes,
};
