/**
 * 预览注入脚本 —— 运行在 iframe 内部（7701 端口，自己的 origin）
 *
 * 为什么必须由服务端注入：iframe 与父页面（7700）不同 origin，
 * 父页面碰不到 iframe 的 DOM，只有跑在 iframe 内部的脚本才能读取元素信息。
 * 读完之后通过 postMessage 主动发给父页面。
 *
 * 约束：独立命名空间、只加事件监听、不改任何既有样式。
 */
(function () {
  if (window.__demonotesInjected) return;
  window.__demonotesInjected = true;

  var NS = 'demonotes';
  var overlay = null;
  var box = null;
  var current = null;
  var enabled = false;

  function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + el.id;
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && parts.length < 6) {
      var sel = node.tagName.toLowerCase();
      if (node.id) { parts.unshift('#' + node.id); break; }
      var cls = (node.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (cls.length) sel += '.' + cls.join('.');
      var parent = node.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (c) {
          return c.tagName === node.tagName && (c.getAttribute('class') || '') === (node.getAttribute('class') || '');
        });
        if (same.length > 1) sel += ':nth-of-type(' + (Array.prototype.indexOf.call(parent.children, node) + 1) + ')';
      }
      parts.unshift(sel);
      node = parent;
    }
    return parts.join(' > ');
  }

  function viewportDesc(rect) {
    var vh = window.innerHeight || 1;
    var screen = Math.floor(rect.top / vh) + 1;
    var hPos = rect.left + rect.width / 2 < window.innerWidth / 3 ? '左侧'
      : rect.left + rect.width / 2 > (window.innerWidth * 2) / 3 ? '右侧' : '中间';
    return '第 ' + screen + ' 屏，' + hPos;
  }

  function snippet(el) {
    var t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    return t.slice(0, 60);
  }

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = NS + '-overlay';
    overlay.style.cssText = 'position:absolute;pointer-events:none;z-index:2147483647;'
      + 'border:2px solid #ff5a3c;background:rgba(255,90,60,.08);border-radius:3px;display:none;';
    document.body.appendChild(overlay);

    box = document.createElement('div');
    box.className = NS + '-tag';
    box.style.cssText = 'position:absolute;pointer-events:none;z-index:2147483647;'
      + 'background:#ff5a3c;color:#fff;font:11px/1.4 system-ui,sans-serif;padding:2px 6px;'
      + 'border-radius:3px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:none;';
    document.body.appendChild(box);
  }

  function show(el) {
    ensureOverlay();
    var r = el.getBoundingClientRect();
    var sx = window.scrollX, sy = window.scrollY;
    overlay.style.display = 'block';
    overlay.style.left = (r.left + sx) + 'px';
    overlay.style.top = (r.top + sy) + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';
    box.style.display = 'block';
    box.style.left = (r.left + sx) + 'px';
    box.style.top = Math.max(0, r.top + sy - 20) + 'px';
    box.textContent = el.tagName.toLowerCase() + ' · ' + snippet(el).slice(0, 40);
  }

  function hide() {
    if (overlay) overlay.style.display = 'none';
    if (box) box.style.display = 'none';
  }

  function post(payload) {
    try { parent.postMessage({ __demonotes: true, ...payload }, '*'); } catch (_) {}
  }

  document.addEventListener('mouseover', function (e) {
    if (!enabled) return;
    var el = e.target;
    if (!el || el.tagName === 'HTML' || el.tagName === 'BODY') return;
    if (el.className && String(el.className).indexOf(NS) === 0) return;
    current = el;
    show(el);
  }, true);

  document.addEventListener('mouseout', function () {
    if (enabled) hide();
  }, true);

  document.addEventListener('click', function (e) {
    if (!enabled) return;
    var el = e.target;
    if (!el || el.tagName === 'HTML' || el.tagName === 'BODY') return;
    if (el.className && String(el.className).indexOf(NS) === 0) return;
    e.preventDefault();
    e.stopPropagation();
    var r = el.getBoundingClientRect();
    post({
      type: 'pick',
      selector: cssPath(el),
      tag: el.tagName.toLowerCase(),
      position: viewportDesc(r),
      text: snippet(el),
      size: Math.round(r.width) + '×' + Math.round(r.height),
    });
  }, true);

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || !d.__demonotes) return;
    if (d.type === 'enable') { enabled = true; document.body.style.cursor = 'crosshair'; }
    if (d.type === 'disable') { enabled = false; hide(); document.body.style.cursor = ''; }
    if (d.type === 'edit-on') { editOn = true; document.body.style.cursor = 'text'; }
    if (d.type === 'edit-off') { leaveEdit(false); }
    if (d.type === 'edit-clear') { leaveEdit(true); }
    if (d.type === 'edit-collect') {
      var items = [];
      edited.forEach(function (rec, el) {
        if (rec.after !== rec.before) {
          // tag 是给服务端定位用的：同一段文字在文件里常常出现两次
          //（<title>第一页</title> 和 <h1>第一页</h1>），光靠文字根本分不清改哪一处，
          // 带上标签名就能先按「<h1>…</h1>」这种整元素去匹配。
          items.push({
            selector: cssPath(el),
            tag: (el.tagName || '').toLowerCase(),
            before: rec.before,
            after: rec.after,
          });
        }
      });
      post({ type: 'edit-items', items: items, path: location.pathname });
    }
  });

  // ---------------------------------------------------------- 直接改文字
  //
  // 和「点选元素」是两种模式，互斥：
  //   点选 —— 圈一个元素，攒成批注交给 AI；
  //   改文字 —— 把这一段变成可编辑的，自己改完直接写回源文件。
  //
  // 只在「自己直接带文字的元素」上开编辑。容器（比如 <div> 里套着三个 <p>）不开：
  // 一次编辑跨好几个段落，回写的时候既说不清改了哪一段，也没法做纯文本替换。
  var editOn = false;
  var edited = new Map();      // element -> { before, after }
  var EDIT_SKIP = /^(HTML|BODY|SCRIPT|STYLE|IFRAME|IMG|INPUT|TEXTAREA|SELECT|VIDEO|AUDIO|CANVAS|SVG|BR|HR)$/;

  function blockChild(el) {
    var kids = el.children;
    for (var i = 0; i < kids.length; i++) {
      var d = getComputedStyle(kids[i]).display;
      if (d === 'block' || d === 'flex' || d === 'grid' || d === 'list-item'
        || d === 'table' || d === 'table-row' || d === 'table-cell') return true;
    }
    return false;
  }

  function textLeaf(el) {
    if (!el || el.nodeType !== 1) return null;
    if (EDIT_SKIP.test(el.tagName)) return null;
    if (el.closest && el.closest('[contenteditable="plaintext-only"],[contenteditable="true"]')) return el.closest('[contenteditable]');
    if (el.querySelector('script,style,iframe,img,input,textarea,select,video,audio,canvas,svg')) return null;
    var t = (el.textContent || '').trim();
    if (!t) return null;
    if (blockChild(el)) return null;
    return el;
  }

  function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  function leaveEdit(restore) {
    editOn = false;
    document.body.style.cursor = '';
    edited.forEach(function (rec, el) {
      if (restore) el.textContent = rec.before;
      el.removeAttribute('contenteditable');
      el.style.outline = '';
      el.style.outlineOffset = '';
      el.style.borderRadius = '';
    });
    edited.clear();
    post({ type: 'edit-count', n: 0 });
  }

  document.addEventListener('input', function (e) {
    if (!editOn) return;
    var el = e.target;
    if (!el || el.nodeType !== 1 || !el.isContentEditable) return;
    var rec = edited.get(el);
    if (!rec) return;
    // 只记「现在是什么」，**不要**在这里因为「暂时等于原文」就把这条删掉。
    // 往原文后面补字（「日常巡检」→「日常巡检（每日两次）」）时，打到第 4 个字
    // 内容正好回到原文，删了就再也加不回来：后面的每个字都会被 `if (!rec) return`
    // 挡在门外，计数恒为 0，保存时提示「还没改任何东西」——改动就这么无声丢了。
    // 算不算「改过」由 countDirty / edit-collect 去比，它们本来就比 after !== before。
    rec.after = norm(el.innerText || el.textContent);
    post({ type: 'edit-count', n: countDirty() });
  }, true);

  function countDirty() {
    var n = 0;
    edited.forEach(function (rec) { if (rec.after !== rec.before) n++; });
    return n;
  }

  // 编辑模式下点哪儿哪儿可改。用捕获阶段，先把页面自己的点击拦下来
  // （否则点一个 `<a>` 会直接翻页，正在改的字就没了）。
  document.addEventListener('click', function (e) {
    if (!editOn) return;
    var hit = e.target;
    var already = hit && hit.closest ? hit.closest('[contenteditable]') : null;
    var el = already || textLeaf(hit);
    if (!el) {
      post({ type: 'edit-hint', msg: '这里是容器，点具体的标题 / 段落文字' });
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (!el.isContentEditable) {
      var before = norm(el.innerText || el.textContent);
      el.setAttribute('contenteditable', 'plaintext-only');
      el.style.outline = '2px solid #4c9aff';
      el.style.outlineOffset = '2px';
      el.style.borderRadius = '2px';
      edited.set(el, { before: before, after: before });
    }
    el.focus();
  }, true);

  // ---------------------------------------------------------- 站内链接留在 app 里
  //
  // 两个外壳都把「新窗口」一律交给系统浏览器（macOS 是 NSWorkspace.open，
  // Windows 是 ShellExecute）—— 那是给外链准备的正确行为。但 AI 产出的 HTML 里
  // 很常见 <a target="_blank" href="other.html">，本意是「在这个站点里翻页」，
  // 结果一点就把浏览器叫起来，用户看到的就是「怎么跳到外面去了」。
  //
  // markdown 那边已经在渲染时就不再给站内链接加 _blank（见 lib/md.js 的
  // linkTarget），这里兜住 HTML 产出物，以及运行时才插进来的链接。
  // 判据只有一个：同源就地跳，不同源才放它去系统浏览器。
  function sameSite(u) {
    try {
      var a = document.createElement('a');
      a.href = u;                                  // 由浏览器解析成绝对地址
      return /^https?:$/.test(a.protocol) && a.host === location.host;
    } catch (err) { return false; }
  }

  document.addEventListener('click', function (e) {
    if (enabled || editOn) return;                 // 点选 / 改文字模式下，点击优先给那两件事
    // 只接管「干净的一次左键单击」。带修饰键的、中键、右键菜单都放它走，
    // 免得把用户想「新窗口打开」的意图也吃掉。
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var node = e.target;
    var a = node && node.closest ? node.closest('a[href]') : null;
    if (!a) return;
    if (a.hasAttribute('download')) return;         // 下载链接不拦
    var raw = String(a.getAttribute('href') || '').trim();
    if (!raw || raw.charAt(0) === '#') return;      // 页内锚点，交给浏览器滚
    if (/^(?:javascript|mailto|tel):/i.test(raw)) return;

    // 只有「同源 http(s)」才接管。外链、file:、其它 scheme 一律放给外壳，
    // 由外壳（NSWorkspace / ShellExecute）去开系统浏览器 —— 那是对的。
    if (!sameSite(a.href)) return;

    e.preventDefault();
    e.stopPropagation();

    // 同一页的锚点只滚动，不重新加载（重新加载会把滚动位置也弄丢）
    if (a.href.split('#')[0] === location.href.split('#')[0]) {
      if (a.hash) location.hash = a.hash;
      return;
    }
    location.href = a.href;                         // 就地翻页，留在 app 里
  }, true);

  // 脚本里 window.open 同一个站内地址的，也一并收进来
  var nativeOpen = window.open;
  window.open = function (u) {
    if (u && sameSite(String(u))) { location.href = String(u); return null; }
    return nativeOpen.apply(window, arguments);
  };

  // 页面加载完成后通知父页面，便于显示状态
  window.addEventListener('load', function () { post({ type: 'ready', title: document.title }); });
  window.addEventListener('error', function (ev) {
    post({ type: 'error', message: String(ev.message || ''), source: String(ev.filename || '') });
  });
  setTimeout(function () { post({ type: 'ready', title: document.title }); }, 300);
})();
