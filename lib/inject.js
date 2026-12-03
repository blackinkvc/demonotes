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
    if (d.type === 'edit-on') {
      editOn = true;
      collecting = null;
      if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
      document.body.style.cursor = 'text';
      ensureEditCss();
      markEditables();
      document.body.setAttribute('data-dn-hint', '');
      setTimeout(function () { document.body.removeAttribute('data-dn-hint'); }, 1600);
    }
    if (d.type === 'edit-off') { leaveEdit(false); }
    if (d.type === 'edit-clear') { leaveEdit(true); }
    // 收集改动并交给父页面写盘。rid 让父页面能回执「这一批存好了」——
    // 收到回执才把「已落盘的内容」往前挪，否则下次保存会拿旧内容去源码里找，
    // 找不到就整批失败。步进式自动保存全靠这个回执。
    if (d.type === 'edit-collect') { askCollect(d.rid); }
    if (d.type === 'edit-ack') {
      // 这一批真的写进文件了：把基线挪到刚提交的内容上。
      if (collecting && collecting.rid === d.rid) {
        collecting.snap.forEach(function (s) {
          edited.forEach(function (rec) {
            if (rec.uid !== s.uid) return;
            rec.savedText = s.text;
            rec.savedHtml = s.html;
            rec.before = s.text;        // 兼容老字段
            rec.beforeHtml = s.html;
          });
        });
        collecting = null;
      }
      // 存的这一会儿又改了，或者父页面在催：立刻再来一次
      if (queuedRid) { var q = queuedRid; queuedRid = null; askCollect(q); }
      else if (dirtyItems().length) scheduleAuto(0);
    }
    if (d.type === 'edit-nak') {
      collecting = null;
      if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
      post({ type: 'edit-fail', reason: d.reason || '保存失败' });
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
  var edited = new Map();      // element -> { before, after, savedText, savedHtml, uid, dupIndex }
  var editSeq = 0;             // 每个被编辑过的段落一个稳定编号，回执按它对齐
  var autosaveTimer = null;    // 打字停下来的那一刻自动存一次
  var collecting = null;       // 已经发出去、还没等到回执的那一批
  var EDIT_SKIP = /^(HTML|BODY|SCRIPT|STYLE|IFRAME|IMG|INPUT|TEXTAREA|SELECT|VIDEO|AUDIO|CANVAS|SVG|BR|HR)$/;

  // ---------------------------------------------------------- 自动保存
  //
  // 参照任何 Office / 笔记软件：改完就是改了，没有「保存」这一步。
  // 打字停 700ms 存一次；点别处（失焦）立刻存；按 ⌘S 立刻存；
  // 退出编辑前把没存的那一批兜住。
  //
  // 为什么不「每次 input 都存」：一次输入会连发好几个 input，
  // 而且中文输入法组字期间内容是中间态，存下去就是乱码。
  var AUTOSAVE_MS = 700;

  function scheduleAuto(ms) {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(function () {
      autosaveTimer = null;
      if (!editOn || collecting) return;   // 上一批还在路上，等回执自己会接着存
      askCollect();
    }, ms === undefined ? AUTOSAVE_MS : ms);
  }

  /** 把还没落盘的改动交出去。rid 给了就用父页面那个（它要等回执），没给就自己编。 */
  var reqSeq = 0;
  var queuedRid = null;        // 上一批没回来时，父页面又催了一次
  function askCollect(forceRid) {
    if (collecting) { if (forceRid) queuedRid = forceRid; return; }
    var rid = forceRid || ('r' + (++reqSeq));
    var items = dirtyItems();
    if (!items.length) {
      post({ type: 'edit-items', rid: rid, items: [], path: location.pathname });
      return;
    }
    collecting = { rid: rid, snap: items.map(function (it) {
      return { uid: it.uid, text: it.after, html: it.htmlAfter };
    }) };
    post({ type: 'edit-items', rid: rid, items: items, path: location.pathname });
  }

  /** 还没落盘的段落。before 一律用「上一次存进文件的内容」，不是最初打开时那份。 */
  function dirtyItems() {
    var items = [];
    edited.forEach(function (rec, el) {
      if (!el || !el.parentNode) return;              // 被页面脚本换掉了
      var now = norm(el.innerText || el.textContent);
      var nowHtml = cleanHtml(el);
      if (now === rec.savedText && nowHtml === rec.savedHtml) return;
      rec.after = now;
      // tag 是给服务端定位用的：同一段文字在文件里常常出现两次
      //（<title>第一页</title> 和 <h1>第一页</h1>），光靠文字根本分不清改哪一处，
      // 带上标签名就能先按「<h1>…</h1>」这种整元素去匹配。
      items.push({
        uid: rec.uid,
        selector: cssPath(el),
        tag: (el.tagName || '').toLowerCase(),
        // 同标签同原文里我是第几个。空白模板两段占位文字都叫「正文。」，
        // 不带序号服务端只能说「没法确定改哪一个」。
        index: rec.dupIndex || 0,
        before: rec.savedText,
        after: now,
        // 内层 HTML，改前 / 改后各一份。
        // 报告的标题是 `<h2><em>—</em> 背景与问题</h2>`，文字被标签切开了，
        // 只传纯文本在源码里根本搜不到，这一句就永远改不了。
        html: rec.savedHtml,
        htmlAfter: nowHtml,
      });
    });
    return items;
  }

  // 编辑态的样式。**只用我们自己的属性选择器**，页面原有选择器一条都不碰。
  //
  // 两个关键点：
  //   1. 用 box-shadow 而不是 outline —— 不占布局、不加宽度，段落不会因为
  //      被点过而抖动一下；outline 在 Safari 里还会沿着行内盒画出奇怪的形状。
  //   2. 描边**只在 :focus 时出现**。早先是点一次就往元素上挂一个 inline 的
  //      蓝框，点过五段就有五个框留着，整篇文章看着像一排输入框 —— 人根本
  //      看不出这还是不是自己的页面。
  var EDIT_CSS = '[data-dn-edit]{cursor:text;border-radius:3px;'
    + 'transition:background-color .12s ease,box-shadow .12s ease}'
    + '[data-dn-edit]:hover{background-color:rgba(76,154,255,.07);'
    + 'box-shadow:0 0 0 2px rgba(76,154,255,.16)}'
    + '[data-dn-edit]:focus{outline:none;background-color:rgba(76,154,255,.05);'
    + 'box-shadow:0 0 0 2px #4c9aff}'
    // 刚进编辑模式时，把「哪些地方能点」闪一下再消退：
    // 不闪的话，页面看着和只读视图一模一样，人不知道该往哪儿点。
    + 'body[data-dn-hint] [data-dn-edit]{animation:dnHint 1.5s ease-out 1}'
    + '@keyframes dnHint{0%{background-color:rgba(76,154,255,.13)}100%{background-color:transparent}}';

  function ensureEditCss() {
    if (document.getElementById('__dn_edit_css')) return;
    var s = document.createElement('style');
    s.id = '__dn_edit_css';
    s.textContent = EDIT_CSS;
    (document.head || document.documentElement).appendChild(s);
  }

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
    var ce = el.closest && el.closest('[contenteditable="plaintext-only"],[contenteditable="true"]');
    if (ce) return ce;
    if (el.querySelector('script,style,iframe,img,input,textarea,select,video,audio,canvas,svg')) return null;
    var t = (el.textContent || '').trim();
    if (!t) return null;
    if (blockChild(el)) return null;
    // 内联元素（<em> <strong> <a> <span>）不单独开编辑：
    //   1. 它们常常是段落里的装饰（报告标题里的那条蓝色短线就是个 <em>），
    //      单独编辑它只能改那一小段，人点上去一头雾水；
    //   2. 更要命的是，标记用的 data-dn-edit 会留在它的 innerHTML 里，
    //      回写时源码对不上，整段就存不下去。
    // 点它们时向上找到所属的块级段落，整段一起改。
    var dp = '';
    try { dp = getComputedStyle(el).display || ''; } catch (_) {}
    if (dp.indexOf('inline') === 0) return null;
    return el;
  }

  /** 从点击位置向上找「该由谁来接这次编辑」。 */
  function editHost(node) {
    var el = node;
    while (el && el.nodeType === 1) {
      var ce = el.closest && el.closest('[contenteditable="plaintext-only"],[contenteditable="true"]');
      if (ce) return ce;
      if (el === document.body) return null;
      if (textLeaf(el) === el) return el;
      el = el.parentElement;
    }
    return null;
  }

  function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  /** 把所有「自带文字的叶子块」标上 data-dn-edit，让鼠标一上去就能看出这里能改。 */
  function markEditables() {
    var all = document.body.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.hasAttribute('data-dn-edit')) continue;
      if (textLeaf(el) === el) el.setAttribute('data-dn-edit', '');
    }
  }

  /** 复制一份并抹掉我们自己挂上去的标记，用来跟源码对齐。 */
  function cleanHtml(el) {
    var c = el.cloneNode(true);
    var marked = c.querySelectorAll('[data-dn-edit],[contenteditable]');
    for (var i = 0; i < marked.length; i++) {
      marked[i].removeAttribute('data-dn-edit');
      marked[i].removeAttribute('contenteditable');
    }
    c.removeAttribute('data-dn-edit');
    c.removeAttribute('contenteditable');
    return c.innerHTML;
  }

  function clearEditables() {
    var all = document.body.querySelectorAll('[data-dn-edit]');
    for (var i = 0; i < all.length; i++) all[i].removeAttribute('data-dn-edit');
  }

  function leaveEdit(restore) {
    editOn = false;
    document.body.style.cursor = '';
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
    collecting = null;
    edited.forEach(function (rec, el) {
      if (restore) el.textContent = rec.savedText;
      el.removeAttribute('contenteditable');
      el.style.outline = '';
      el.style.outlineOffset = '';
      el.style.borderRadius = '';
    });
    edited.clear();
    clearEditables();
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
    // 挡在门外，整段改动就这么无声丢了。
    rec.after = norm(el.innerText || el.textContent);
    var n = countDirty();
    post({ type: 'edit-count', n: n });
    // 有变化才排自动保存；把字全删回原样就不必白写一次盘。
    if (n) scheduleAuto();
  }, true);

  // 点到别处 = 这一段改完了。立刻存，不等那 900ms。
  document.addEventListener('focusout', function (e) {
    if (!editOn) return;
    if (!e.target || !e.target.isContentEditable) return;
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
    if (!collecting && dirtyItems().length) askCollect();
  }, true);

  function countDirty() {
    var n = 0;
    edited.forEach(function (rec) { if (rec.after !== rec.savedText) n++; });
    return n;
  }

  // 编辑模式下点哪儿哪儿可改。
  //
  // 这里踩过一个很致命的坑：早先在 **click** 的捕获阶段 preventDefault + focus()，
  // 结果光标永远停在段尾 —— 人点段落中间想改一个字，敲进去的字跑到最后面去了。
  // 原因就是 preventDefault 把「按鼠标位置放光标」这个默认行为掐掉了，
  // 而 contenteditable 元素 focus() 的默认光标位置是末尾。
  //
  // 现在的做法：在 **mousedown**（默认行为之前）把元素变成可编辑，
  // **不** preventDefault，让 WebKit 自己按点击处定位光标。
  // 只在 click 阶段拦一下链接跳转，别让人改字改到一半翻页跑掉。
  document.addEventListener('mousedown', function (e) {
    if (!editOn || e.button !== 0) return;
    var hit = e.target;
    if (!hit || hit.nodeType !== 1) return;
    var el = hit.closest && hit.closest('[contenteditable]');
    if (!el) el = editHost(hit);
    if (!el) return;                       // 容器 / 图片：交给下面的 click 去提示
    if (!el.isContentEditable) {
      var before = norm(el.innerText || el.textContent);
      var html0 = cleanHtml(el);
      // 「同标签同原文里我是第几个」必须在**动手改之前**算：
      // 等改完再算，页面上已经找不到原来那段文字了，序号必然错。
      var dup = 0;
      try {
        var tag = (el.tagName || '').toLowerCase();
        var all = document.getElementsByTagName(el.tagName);
        var same = [];
        for (var i = 0; i < all.length; i++) {
          if (norm(all[i].innerText || all[i].textContent) === before) same.push(all[i]);
        }
        dup = same.indexOf(el);
        if (dup < 0) dup = 0;
      } catch (_) { dup = 0; }
      el.setAttribute('contenteditable', 'plaintext-only');
      el.setAttribute('data-dn-edit', '');
      edited.set(el, {
        before: before, after: before,
        savedText: before, savedHtml: html0,
        uid: ++editSeq, dupIndex: dup,
      });
    }
    pendingCaret = { el: el, x: e.clientX, y: e.clientY };
  }, true);

  // 光标校准：元素是**在这次 mousedown 里才变成可编辑的**，
  // WebKit 的「按鼠标位置放光标」这一步已经来不及做了，落到段尾。
  // 所以抬键后自己按点击坐标算一次 caret，塞进 selection。
  var pendingCaret = null;
  document.addEventListener('mouseup', function () {
    if (!editOn || !pendingCaret) return;
    var p = pendingCaret;
    pendingCaret = null;
    setTimeout(function () {
      var el = p.el;
      if (!el || !el.isContentEditable) return;
      var r = null;
      if (document.caretRangeFromPoint) {
        r = document.caretRangeFromPoint(p.x, p.y);
      } else if (document.caretPositionFromPoint) {
        var pos = document.caretPositionFromPoint(p.x, p.y);
        if (pos) { r = document.createRange(); r.setStart(pos.offsetNode, pos.offset); }
      }
      if (!r) return;
      // 落点不在这一段里（点到了段外的空白）就别乱搬光标
      if (!el.contains(r.startContainer)) return;
      r.collapse(true);
      var s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    }, 0);
  }, true);

  document.addEventListener('click', function (e) {
    if (!editOn) return;
    var hit = e.target;
    var el = hit && hit.closest ? hit.closest('[contenteditable]') : null;
    if (el) {
      // 段落里可能有链接：编辑的时候点它是想改字，不是想跳走
      if (hit.closest('a[href]')) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    post({ type: 'edit-hint', msg: '这里是容器 · 点具体的标题或段落文字' });
  }, true);

  // 回车 = 这一段改完了。改的是「一段纯文字」，回车在 HTML 里不是新段落，
  // 写回源文件会把两段粘成一行；要加段落得去源码里加。
  document.addEventListener('keydown', function (e) {
    if (!editOn) return;
    var el = e.target;
    if (!el || !el.isContentEditable) return;
    // ⌘S：焦点在页面里，快捷键落在这边，得转回父页面去做保存
    if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 's') {
      e.preventDefault();
      post({ type: 'cmd-s' });
      return;
    }
    if (e.key === 'Enter') {
      // 回车不是「换行」，是「这一段改完了」：直接退出去，顺手把这一段存掉。
      // 改的是一段纯文字，回车在 HTML 里不是新段落，写回源文件会把两段粘成一行；
      // 要加段落得去源码里加。
      e.preventDefault();
      el.blur();
      post({ type: 'edit-hint', msg: undefined, done: true });
    } else if (e.key === 'Escape') {
      // Esc 只是「我要退出」，**不在这里直接拆编辑态**：
      // 得让父页面先把没落盘的那一批存掉，否则刚敲的字跟着一起没了。
      e.preventDefault();
      el.blur();
      post({ type: 'edit-escape' });
    }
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
