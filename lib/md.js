/**
 * 极简 Markdown → HTML
 *
 * 为什么自己写：本项目坚持零依赖（见 README「技术约定」），
 * 而文档里真正会出现的语法就那几种，几百行足够，也省掉一个要跟着升级的包。
 *
 * 安全底线：**所有文本一律先 HTML 转义，再拼标签**。
 * 输出的是用户自己写的文档，但文档里可能出现 <script> 之类的内容，
 * 直接塞进 <p> 里就等于给自己开了个 XSS 口子。
 */

'use strict';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/**
 * 链接要不要新开窗口（target="_blank"）。
 *
 * 为什么这件事必须在这里判断：两个外壳（macOS 的 WKWebView、Windows 的
 * WebView2）都把「新窗口」一律交给**系统浏览器**——那是给外链准备的正确行为。
 * 但 markdown 里绝大多数链接其实是「跳到本篇的其他章节」或「跳到旁边另一篇
 * .md」，它们本该在预览里就地翻页。过去这里一刀切加 _blank，于是点一下
 * 就把浏览器叫起来了，在 app 里看着像「跳出去了」。
 *
 * 判据：只有真正指向外面（http(s) 且主机不是本机、或者 mailto/tel）才新开窗口；
 * 相对路径、/ 开头、# 锚点一律就地跳。指向 127.0.0.1/localhost 的绝对地址也算站内
 * ——预览服务自己就在本机，那种链接是同一套服务生成的。
 */
function linkTarget(href) {
  const h = String(href == null ? '' : href).trim();
  if (!h || h.charAt(0) === '#') return '';

  const proto = /^(?:https?:)?\/\//i.test(h);
  const mail = /^(?:mailto|tel):/i.test(h);
  if (!proto && !mail) return '';              // 相对路径 / 站内绝对路径 / 其它 scheme

  if (proto) {
    const m = h.match(/^(?:https?:)?\/\/([^/?#]+)/i);
    const host = m ? m[1].replace(/^[^@]*@/, '').replace(/:\d+$/, '').toLowerCase() : '';
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') {
      return '';
    }
  }
  return ' target="_blank" rel="noopener"';
}

/**
 * 行内语法。
 * 顺序很关键：先把行内代码抠成占位符，否则代码里的 `*` `[` `_` 会被后面的规则误伤。
 */
function inline(text) {
  const codes = [];
  let s = String(text);

  s = s.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return '\u0001' + (codes.length - 1) + '\u0001';
  });

  s = esc(s);

  // 行尾两个空格 = 换行。先占位，免得被别的规则搅乱
  s = s.replace(/ {2,}$/gm, '\u0002');

  // 图片必须排在链接前面，否则 ![a](b) 会先被链接规则吃掉
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
    (_, alt, src, title) => `<img src="${src}" alt="${alt}"${title ? ` title="${title}"` : ''} loading="lazy">`);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
    (_, txt, href, title) => `<a href="${href}"${title ? ` title="${title}"` : ''}${linkTarget(href)}>${txt}</a>`);
  // 裸链接（上面 esc 过，所以是 &lt;…&gt;）
  s = s.replace(/&lt;((?:https?|mailto):[^&\s]+)&gt;/g,
    (_, href) => `<a href="${href}"${linkTarget(href)}>${href}</a>`);

  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');

  s = s.replace(/\u0002/g, '<br>');
  s = s.replace(/\u0001(\d+)\u0001/g, (_, idx) => `<code>${esc(codes[Number(idx)])}</code>`);
  return s;
}

/** 把「同层的条目序列」拼成可能带嵌套的 <ul>/<ol> */
function buildList(items) {
  let html = '';
  const stack = [];   // 每层: { indent, tag, liOpen }

  // 关掉最内层：先收自己的 <li>，再收列表本身。
  // liOpen 必须按层记——开子列表时父级 <li> 得保持敞着，子列表才长在它里面，
  // 所以不能用全局的一个 liOpen（那会导致最外层 <li> 永远收不掉）。
  const closeTop = () => {
    const top = stack.pop();
    if (top.liOpen) html += '</li>';
    html += top.tag === 'ol' ? '</ol>' : '</ul>';
  };

  for (const it of items) {
    while (stack.length && it.indent < stack[stack.length - 1].indent) closeTop();

    const tag = it.ordered ? 'ol' : 'ul';
    if (!stack.length || it.indent > stack[stack.length - 1].indent) {
      html += tag === 'ol' ? `<ol${it.start !== 1 ? ` start="${it.start}"` : ''}>` : '<ul>';
      stack.push({ indent: it.indent, tag, liOpen: false });
    } else {
      const top = stack[stack.length - 1];
      if (top.liOpen) { html += '</li>'; top.liOpen = false; }   // 同层的下一个条目
      if (top.tag !== tag) {
        closeTop();
        html += tag === 'ol' ? '<ol>' : '<ul>';
        stack.push({ indent: it.indent, tag, liOpen: false });
      }
    }

    const box = it.checked === null
      ? ''
      : `<input type="checkbox" disabled${it.checked ? ' checked' : ''}> `;
    html += `<li${it.checked === null ? '' : ' class="task"'}>${box}${inline(it.text)}`;
    stack[stack.length - 1].liOpen = true;
  }

  while (stack.length) closeTop();
  return html;
}

const BLOCK_START = /^\s*(#{1,6}\s|>|```|~~~|([-*+]|\d+[.)])\s)/;
const HR = /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/;

/** 把一个表格行拆成单元格 */
function splitRow(line) {
  return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
}

/**
 * 渲染 markdown 正文（只返回 body 片段，整页外壳由 render.js 负责）
 */
function renderMarkdown(src) {
  const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const isBlank = (l) => /^\s*$/.test(l);
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (isBlank(line)) { i++; continue; }

    // ---- 围栏代码块
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/);
    if (fence) {
      const mark = fence[1][0].repeat(3);
      const lang = fence[2] || '';
      const endRe = new RegExp('^\\s*' + (fence[1][0] === '`' ? '`{3,}' : '~{3,}'));
      const buf = [];
      i++;
      while (i < lines.length && !endRe.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;  // 吃掉收尾围栏
      out.push(`<pre class="code"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // ---- 分割线
    if (HR.test(line)) { out.push('<hr>'); i++; continue; }

    // ---- 标题
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const lv = h[1].length;
      out.push(`<h${lv}>${inline(h[2])}</h${lv}>`);
      i++;
      continue;
    }

    // ---- 引用（连续的 > 合成一块，内部按 markdown 再渲染一遍）
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
      continue;
    }

    // ---- 表格：本行含 |，且下一行是分隔行
    if (line.includes('|') && i + 1 < lines.length
      && /^\s*\|?[\s:|-]*-[\s:|-]*\|?[\s:|-]*$/.test(lines[i + 1])
      && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      out.push('<div class="tw"><table><thead><tr>'
        + head.map((c) => `<th>${inline(c)}</th>`).join('')
        + '</tr></thead><tbody>'
        + rows.map((r) => '<tr>' + head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('') + '</tr>').join('')
        + '</tbody></table></div>');
      continue;
    }

    // ---- 列表（有序 / 无序 / 任务清单，按缩进嵌套）
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m) {
          // 续行：缩进比条目更深的普通文本，接到上一条里
          if (items.length && !isBlank(lines[i]) && /^\s+\S/.test(lines[i])) {
            items[items.length - 1].text += ' ' + lines[i].trim();
            i++;
            continue;
          }
          break;
        }
        const indent = m[1].replace(/\t/g, '  ').length;
        let text = m[3];
        let checked = null;
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) { checked = task[1].toLowerCase() === 'x'; text = task[2]; }
        items.push({
          indent,
          ordered: /\d/.test(m[2]),
          start: parseInt(m[2], 10) || 1,
          text,
          checked,
        });
        i++;
      }
      out.push(buildList(items));
      continue;
    }

    // ---- 段落：一直吃到空行或下一个块级语法
    const buf = [line];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !BLOCK_START.test(lines[i]) && !HR.test(lines[i])) {
      buf.push(lines[i]);
      i++;
    }
    out.push(`<p>${inline(buf.join('\n'))}</p>`);
  }

  return out.join('\n');
}

module.exports = { renderMarkdown, inline, esc };
