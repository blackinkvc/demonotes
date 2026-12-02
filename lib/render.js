/**
 * 预览页渲染
 *
 * 预览端口本来只做一件事：把快照目录当静态站点 serve 出去。
 * 但「项目」不再只有 html——只有 markdown 的文件夹、只有图片的文件夹同样是产出物，
 * 点开也得看得见。浏览器自己不会渲染这些，所以在服务端补一层：
 *
 *   - 目录里本层有 html    → 302 到那个 html（保持浏览器原生行为，相对路径照旧）
 *   - 否则有 markdown      → 渲染成网页
 *   - 否则有图片           → 生成图片网格
 *   - 否则                 → 目录清单（还能顺着子目录点下去）
 *
 * 生成的页面一律用和应用一致的深色，避免在深色界面里糊一块刺眼的白。
 */

'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { renderMarkdown, esc } = require('./md');
const themes = require('./themes');

const BASE_CSS = `
*{box-sizing:border-box}
:root{
  --bg:#141516;--bg2:#1b1d1f;--bg3:#222426;--bg4:#282b2e;--line:#2e3134;
  --fg:#e6e8ea;--fg2:#9aa0a6;--fg3:#6b7075;
  --acc:#5ee08a;--blue:#6aa8ff;--mod:#d29922;--del:#f85149;
}
html,body{margin:0;background:var(--bg);color:var(--fg)}
body{
  font:14px/1.75 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB",
       "Microsoft YaHei","Segoe UI",Roboto,sans-serif;
  -webkit-font-smoothing:antialiased;
}
.wrap{max-width:860px;margin:0 auto;padding:32px 26px 96px}
`;

// 页面「零件」的样式：页头、markdown 正文、附件胶囊、图片网格、目录清单、空状态。
// 单独切出来，是因为**套主题的页面也要用它们**：主题只管底色和排版基调，
// 网格、清单、胶囊这些零件的样子得跟过来，否则目录页一换主题就散架。
// 里面引用的 --bg2 / --line / --fg3 由 themeVarCss() 按该主题的界面配色补齐。
const PARTS_CSS = `
/* 页头：告诉人「现在看的是哪个文件夹」 */
.doc-head{
  display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;
  padding-bottom:12px;margin-bottom:24px;border-bottom:1px solid var(--line);
}
.doc-head .k{font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--fg3)}
.doc-head .n{font-size:15px;font-weight:700}
.doc-head .m{font-size:11.5px;color:var(--fg3);margin-left:auto}

/* ------------------------------------------------ markdown 正文 */
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{
  line-height:1.35;margin:1.7em 0 .7em;font-weight:700;
}
.md h1{font-size:25px;margin-top:0}
.md h2{font-size:20px;padding-bottom:.3em;border-bottom:1px solid var(--line)}
.md h3{font-size:16.5px}
.md h4{font-size:14.5px;color:var(--fg2)}
.md h5,.md h6{font-size:13px;color:var(--fg2)}
.md p{margin:0 0 1em}
.md ul,.md ol{margin:0 0 1em;padding-left:1.7em}
.md li{margin:.25em 0}
.md li>ul,.md li>ol{margin:.25em 0}
.md li.task{list-style:none;margin-left:-1.35em}
.md li.task input{margin-right:.45em;accent-color:var(--acc)}
.md a{color:var(--blue);text-decoration:none}
.md a:hover{text-decoration:underline}
.md img{max-width:100%;height:auto;border-radius:8px;border:1px solid var(--line);display:block;margin:1.1em 0}
.md hr{border:0;border-top:1px solid var(--line);margin:2em 0}
.md blockquote{
  margin:0 0 1em;padding:.5em 1em;border-left:3px solid var(--acc);
  background:var(--bg2);color:var(--fg2);border-radius:0 6px 6px 0;
}
.md blockquote p:last-child{margin-bottom:0}
.md code{
  font-family:"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  font-size:.87em;background:var(--bg3);padding:.14em .4em;border-radius:4px;
}
.md pre.code{
  position:relative;background:var(--bg2);border:1px solid var(--line);
  border-radius:8px;padding:13px 15px;overflow:auto;margin:0 0 1.2em;
}
.md pre.code code{background:none;padding:0;font-size:12.5px;line-height:1.65}
.md pre.code[data-lang]::before{
  content:attr(data-lang);position:absolute;top:7px;right:11px;
  font-size:10px;color:var(--fg3);letter-spacing:.06em;text-transform:uppercase;
}
.md .tw{overflow-x:auto;margin:0 0 1.2em}
.md table{border-collapse:collapse;font-size:13px;min-width:100%}
.md th,.md td{border:1px solid var(--line);padding:6px 11px;text-align:left}
.md th{background:var(--bg3);font-weight:600}
.md tbody tr:nth-child(even){background:rgba(255,255,255,.02)}

/* ------------------------------------------------ 同目录附件 */
.also{margin-top:44px;padding-top:18px;border-top:1px solid var(--line)}
.also .t{font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--fg3);margin-bottom:10px}
.chips{display:flex;flex-wrap:wrap;gap:7px}
.chip{
  display:inline-flex;align-items:center;gap:6px;font-size:12px;text-decoration:none;
  color:var(--fg2);background:var(--bg3);border:1px solid var(--line);
  border-radius:999px;padding:4px 11px;
}
.chip:hover{color:var(--fg);border-color:#45494d;text-decoration:none}
.chip.on{color:var(--fg);border-color:var(--acc)}
.chip .i{font-size:10px;color:var(--fg3)}
.chip img{width:20px;height:20px;object-fit:cover;border-radius:3px;border:0;margin:0}

/* ------------------------------------------------ 图片网格 */
.gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:14px}
.gal a{
  display:block;background:var(--bg2);border:1px solid var(--line);border-radius:9px;
  overflow:hidden;text-decoration:none;color:var(--fg2);
}
.gal a:hover{border-color:#45494d;color:var(--fg)}
.gal .ph{
  height:150px;display:flex;align-items:center;justify-content:center;
  background:repeating-conic-gradient(var(--bg3) 0 25%, var(--bg2) 0 50%) 50%/16px 16px;
}
.gal img{max-width:100%;max-height:150px;display:block}
.gal .nm{padding:7px 10px;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* ------------------------------------------------ 单图查看 */
.viewer{text-align:center}
.viewer img{max-width:100%;border-radius:8px;border:1px solid var(--line)}
.viewer .nm{margin-top:12px;font-size:12px;color:var(--fg3)}

/* ------------------------------------------------ 目录清单 */
.list{display:flex;flex-direction:column;gap:2px}
.row{
  display:flex;align-items:center;gap:10px;padding:7px 11px;border-radius:7px;
  text-decoration:none;color:var(--fg);border:1px solid transparent;
}
.row:hover{background:var(--bg2);border-color:var(--line);text-decoration:none}
.row .ic{width:16px;flex:none;text-align:center;font-size:12px;color:var(--fg3)}
.row .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .mt{flex:none;font-size:11px;color:var(--fg3)}
.row.dim{color:var(--fg3)}
.row.dim .nm{color:var(--fg3)}

.note{
  margin:26px 0;padding:22px;border:1px dashed var(--line);border-radius:10px;
  color:var(--fg3);text-align:center;font-size:13px;line-height:1.9;
}
.note b{color:var(--fg2);font-weight:600}
`;

/** 应用自带深色壳用的整包样式 = 基调 + 零件 */
const CSS = BASE_CSS + PARTS_CSS;

/**
 * 把某套主题的**界面配色**（themes.js 里每套都带的 app 调色板）写成 CSS 变量。
 * 主题自己的 CSS 用的是 --paper / --ink / --rule 这类自己的名字，
 * 而 PARTS_CSS 里的零件（网格、清单）引用的是 --bg2 / --line / --fg3。
 * 两边对不上，零件就会因为变量未定义而变成透明/黑字。
 * 这段负责把它们接上，让主题页里的零件也用该主题的颜色。
 */
const VAR_MAP = {
  bg: '--bg', bg2: '--bg2', bg3: '--bg3', bg4: '--bg4', line: '--line',
  fg: '--fg', fg2: '--fg2', fg3: '--fg3', acc: '--acc',
};
function themeVarCss(themeId) {
  const t = themes.getTheme(themeId);
  const a = (t && t.app) || {};
  const decl = Object.entries(VAR_MAP)
    .filter(([k]) => a[k])
    .map(([k, v]) => `${v}:${a[k]}`)
    .join(';');
  return decl ? `:root{${decl};--blue:${a.acc || '#6aa8ff'}}` : '';
}

const INJECT = '<script src="/_demonotes/inject.js"></script>';

function page(title, body, extraCss) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<title>${esc(title)}</title><style>${CSS}${extraCss || ''}</style></head><body><div class="wrap">`
    + body + '</div>' + INJECT + '</body></html>';
}

// ---------------------------------------------------------------- 预览外观
//
// 预览是给「干活」看的，所以默认是和应用一致的深色；但用户在设置里可以换成
// 发布用的那四套主题——**改完顺便就知道发出去长什么样**，不用真的导出一遍。
// 两种情况拼的是同一段「外观覆盖 CSS」，只是落在不同类名上（.wrap/.md 与 .dn/.dn-body）。
const READING_WIDTH = { narrow: '640px', normal: '860px', wide: '1180px' };
const FONT_SCALE = { small: '13.5px', normal: '15px', large: '16.5px' };

/** 把设置里的预览选项变成一段覆盖 CSS。传 null 表示全用默认，不长一段空样式 */
function previewCss(pv) {
  const p = pv || {};
  const out = [];
  if (p.theme && p.theme !== 'app') {
    // 主题页：正文容器叫 .dn，正文叫 .dn-body
    if (p.width && p.width !== 'normal') out.push(`.dn{max-width:${READING_WIDTH[p.width] || READING_WIDTH.normal}}`);
    if (p.fontSize === 'small') out.push('.dn-body{font-size:14.5px}');
    if (p.fontSize === 'large') out.push('.dn-body{font-size:18.5px}');
    if (p.codeWrap) out.push('.dn-body pre code{white-space:pre-wrap;word-break:break-word}');
    if (p.imgFull) out.push('.dn-body img{max-width:100%;height:auto}');
    else out.push('.dn-body img{max-width:none;width:auto}');
  } else {
    if (p.width && p.width !== 'normal') out.push(`.wrap{max-width:${READING_WIDTH[p.width] || READING_WIDTH.normal}}`);
    if (p.fontSize && p.fontSize !== 'normal') out.push(`.md{font-size:${FONT_SCALE[p.fontSize] || FONT_SCALE.normal}}`);
    if (p.codeWrap) out.push('.md pre.code code{white-space:pre-wrap;word-break:break-word}');
    if (p.imgFull === false) out.push('.md img{max-width:none;width:auto}');
  }
  return out.length ? '\n' + out.join('\n') + '\n' : '';
}

/** 页头 */
function head(dirName, right) {
  return '<div class="doc-head"><span class="k">目录</span>'
    + `<span class="n">${esc(dirName)}</span>`
    + (right ? `<span class="m">${esc(right)}</span>` : '')
    + '</div>';
}

function fmtSize(n) {
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

/** 同目录的其它 md / 图片，做成可点的小胶囊，方便横向跳转 */
function alsoChips(info, currentName) {
  const others = info.files.filter((f) => f.name !== currentName);
  if (!others.length) return '';
  const chips = others.map((f) => {
    const icon = f.kind === 'image'
      ? `<img src="${encodeURIComponent(f.name)}" alt="">`
      : `<span class="i">${f.kind === 'md' ? 'MD' : 'HTML'}</span>`;
    return `<a class="chip" href="${encodeURIComponent(f.name)}">${icon}<span>${esc(f.name)}</span></a>`;
  }).join('');
  return `<div class="also"><div class="t">同目录还有</div><div class="chips">${chips}</div></div>`;
}

/** 取正文第一行标题当页面标题，没有就用文件名 */
function mdTitle(text, fallback) {
  const line = String(text == null ? '' : text).split('\n').find((l) => /^#{1,3}\s+\S/.test(l));
  if (line) return line.replace(/^#+\s+/, '').replace(/#+\s*$/, '').trim();
  return fallback;
}

/**
 * markdown 页。
 * opts.theme 为 null / 'app' 时用应用自己的深色壳；
 * 给了四套发布主题之一时，改用 themes.pageShell——预览即所见。
 */
function markdownPage(dirAbs, info, mdName, mdText, opts) {
  const o = opts || {};
  const title = mdTitle(mdText, o.title || info.name);
  if (o.theme && o.theme !== 'app') {
    return themes.pageShell({
      theme: o.theme, title,
      kicker: info.name,
      meta: [`${info.files.length} 个文件`],
      body: renderMarkdown(mdText),
      inject: INJECT,
      extraCss: o.extraCss,
    });
  }
  const right = `${info.files.length} 个可显示文件`;
  const body = head(o.title || info.name, right)
    + `<article class="md">${renderMarkdown(mdText)}</article>`
    + alsoChips(info, mdName);
  return page(o.title || info.name, body, o.extraCss);
}

/** 单张 markdown 文件（不经目录）：页头显示它所在的文件夹，而不是照抄「Markdown」 */
function markdownFilePage(fileName, mdText, info, opts) {
  const o = opts || {};
  const folder = (info && info.name) ? info.name : '';
  const title = mdTitle(mdText, fileName);
  if (o.theme && o.theme !== 'app') {
    return themes.pageShell({
      theme: o.theme, title,
      kicker: folder || 'Markdown',
      meta: [fileName],
      body: renderMarkdown(mdText),
      inject: INJECT,
      extraCss: o.extraCss,
    });
  }
  const body = head(folder || 'Markdown', fileName)
    + `<article class="md">${renderMarkdown(mdText)}</article>`
    + (info ? alsoChips(info, fileName) : '');
  return page(fileName, body, o.extraCss);
}

/**
 * 图片网格。
 * 给了 o.theme（四套发布主题之一）就套那套外壳——预览风格在目录页上也得生效，
 * 之前这里写死了应用自带的深色，所以「换成复古/赛博」在这类页面上完全看不出变化。
 */
function galleryPage(title, info, images, opts) {
  const o = opts || {};
  const cards = images.map((f) => `<a href="${encodeURIComponent(f.name)}" title="${esc(f.name)}">`
    + `<div class="ph"><img src="${encodeURIComponent(f.name)}" alt="${esc(f.name)}" loading="lazy"></div>`
    + `<div class="nm">${esc(f.name)}</div></a>`).join('');
  const others = info.files.filter((f) => f.kind !== 'image');
  const extra = others.length ? alsoChips({ files: others }, '') : '';
  const body = `<div class="gal">${cards}</div>` + extra;
  const meta = images.length + ' 张图片';
  if (o.theme && o.theme !== 'app') {
    return themes.pageShell({
      theme: o.theme, title,
      kicker: info.name,
      meta: [meta],
      body,
      inject: INJECT,
      extraCss: themeVarCss(o.theme) + PARTS_CSS + (o.extraCss || ''),
    });
  }
  return page(title, head(info.name, meta) + body, o.extraCss);
}

/** 目录清单：只有子目录、或者没有可显示文件时兜底（同样支持套主题） */
function listingPage(info, { reason, theme, extraCss } = {}) {
  const rows = [];
  for (const d of info.dirs) {
    const n = d.counts.html + d.counts.md + d.counts.image;
    rows.push(`<a class="row${n ? '' : ' dim'}" href="${encodeURIComponent(d.name)}/">`
      + `<span class="ic">▸</span><span class="nm">${esc(d.name)}</span>`
      + `<span class="mt">${n ? n + ' 个可显示文件' : (d.filesTotal ? d.filesTotal + ' 个文件' : '空')}</span></a>`);
  }
  for (const f of info.files) {
    // pdf / mp4 这类打不开「预览页」的文件照样列出来、照样点得开：
    // 预览服务按 MIME 原样下发，浏览器能自己看 pdf、播 mp4；其余的当下载处理。
    const other = f.kind === 'other';
    rows.push(`<a class="row${other ? ' dim' : ''}" href="${encodeURIComponent(f.name)}" ${other ? 'target="_blank" rel="noopener"' : ''}>`
      + `<span class="ic">${f.kind === 'image' ? '▣' : f.kind === 'md' ? 'M' : f.kind === 'html' ? 'H' : '▪'}</span>`
      + `<span class="nm">${esc(f.name)}</span>`
      + `<span class="mt">${fmtSize(f.size)}${other ? ' · 原样打开' : ''}</span></a>`);
  }
  const empty = !rows.length
    ? '<div class="note">这个文件夹里<b>没有可显示的内容</b>。<br>'
      + '（能显示的是 html、markdown 和图片；压缩包之类不列）</div>'
    : '';
  const tip = reason === 'no-viewable' && rows.length
    ? '<div class="note">本层没有可直接打开的 html / markdown / 图片，下面是里面的文件和子目录。</div>'
    : '';
  const body = tip + empty + `<div class="list">${rows.join('')}</div>`;
  const meta = [info.dirs.length + ' 个子目录', info.files.length + ' 个文件'].join(' · ');
  if (theme && theme !== 'app') {
    return themes.pageShell({
      theme, title: info.name || '目录',
      kicker: info.name,
      meta: [meta],
      body,
      inject: INJECT,
      extraCss: themeVarCss(theme) + PARTS_CSS + (extraCss || ''),
    });
  }
  return page(info.name || '目录', head(info.name, meta) + body, extraCss);
}

/**
 * 给一个真实目录决定怎么展示。
 * 返回 { type:'redirect', to } —— 交给调用方跳转（目录里有 html 时的正常路径）
 * 或   { type:'html', html } —— 直接把生成的页面吐出去
 */
function renderDirectory(dirAbs, opts) {
  const o = opts || {};
  // 预览外观（主题 / 阅读宽度 / 字号 / 代码换行 / 图片尺寸）——见 previewCss 的注释
  const o2 = { ...o, extraCss: previewCss(o.preview) };
  const info = store.listDir(dirAbs);

  const htmls = info.files.filter((f) => f.kind === 'html');
  if (htmls.length) {
    const idx = htmls.find((f) => /^index\.html?$/i.test(f.name));
    return { type: 'redirect', to: idx ? idx.name : htmls[0].name };
  }

  const mdName = store.pickMainMd(info.files.map((f) => f.name));
  if (mdName) {
    let text = '';
    try { text = fs.readFileSync(path.join(dirAbs, mdName), 'utf8'); } catch (_) {}
    return { type: 'html', html: markdownPage(dirAbs, info, mdName, text, o2) };
  }

  const images = info.files.filter((f) => f.kind === 'image');
  if (images.length) return { type: 'html', html: galleryPage(info.name || '图片', info, images, o2) };

  return { type: 'html', html: listingPage(info, { reason: 'no-viewable', theme: o.theme, extraCss: o2.extraCss }) };
}

module.exports = {
  page, renderDirectory, markdownPage, markdownFilePage,
  galleryPage, listingPage, CSS, previewCss, themeVarCss,
};
