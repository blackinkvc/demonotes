/* Demonotes 前端 —— 原生 JS，无构建 */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  // 快捷键在界面里是写死的文字，而 ⌘ 只有 macOS 上有。
  // 到了 Windows 照搬就成了「让你按一个不存在的键」，所以统一按平台改写一遍：
  // 带 data-kbd 的元素把文字换掉，带 data-kbd-title 的把提示换掉。
  const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
  const CAP_KEY = IS_MAC ? '⌘⇧K' : 'Ctrl+Shift+K';

  // 手机上两个键都没有：⌘ 是 macOS 的，Ctrl 是物理键盘的。
  // 所以在安卓上「键帽」一律收起来，「按 XX」改成指路 —— 和 Windows 上那个
  // 「让你按一个不存在的键」是同一类毛病，只是这次错得更彻底。
  const IS_ANDROID = /Android/i.test(navigator.userAgent || '');
  const CAP_HINT = IS_ANDROID ? '点击左栏闪电图标' : '按 ' + CAP_KEY;
  const CAP_HINT_INLINE = IS_ANDROID ? '左栏闪电图标' : '左栏图标或 ' + CAP_KEY;

  // Android 外壳在底栏右端贴了一个原生的「⋯」（权限 / 重启 / 日志）。
  // 那是原生视图，网页这边唯一能做的是给底栏留出那块位置，否则会被盖住。
  if (IS_ANDROID) {
    document.documentElement.classList.add('is-android');
  }
  function paintKeyHints() {
    if (IS_ANDROID) {
      // 键帽整块收起来，标题里也不提按键
      $$('[data-kbd]').forEach((n) => { n.style.display = 'none'; });
      $$('[data-kbd-title]').forEach((n) => {
        if (n.dataset.kbdTitle) n.title = n.dataset.kbdTitle;
      });
      return;
    }
    $$('[data-kbd]').forEach((n) => { n.textContent = CAP_KEY; });
    $$('[data-kbd-title]').forEach((n) => {
      const t = n.dataset.kbdTitle;
      n.title = t ? t + ' · ' + CAP_KEY : CAP_KEY;
    });
  }

  let STATE = { previewPort: 7701 };
  let projects = [];
  let current = null;      // 当前项目
  let versions = [];       // 当前项目版本线
  let curVersion = null;   // 当前选中版本
  // 版本预览里「正在看哪一个文件」的相对路径（空串 = 入口页）。
  // 新建的文件往往不是入口，切版本 / 跟随最新版时必须把它带上，
  // 否则每来一个新版本，屏幕就跳回 index.html / README，人以为自己点错了。
  let curRel = '';
  let notes = [];          // 批注（已落盘，服务端为准）
  let pendingPick = null;  // 点选得到的定位信息
  let picking = false;
  let compareOn = false;
  // 「在预览里直接改文字」模式开关。放在这里而不是那一段代码旁边：
  // applyView / selectProject 这些**启动时就会跑**的函数里要读它，
  // 放后面会撞上 let 的暂时性死区（TDZ），表现是打开就白屏。
  let weOn = false;
  // 打开编辑会话时锁定的项目。保存是异步的（等注入端回执、等写盘），
  // 这段时间里人完全可能已经切到别的项目了 —— 那时候 current 已经换了人，
  // 再拿它去拼 /api/projects/<id>/replace 就会把改动写进别的项目里。
  let weProject = null;
  // 刚由「完成」收出来的那一版。服务端收版会广播 snapshot，广播回来时
  // refreshVersions 会顺手 showVersion 重载预览 —— 而这一刻页面里就是最新内容，
  // 重载纯属打扰。记下来，让它只更新版本号不换画面。
  let justSnapped = null;
  let view = 'project';    // project | board
  let openTabs = [];       // 打开过的项目（标签栏）
  let collapsed = new Set(); // 折叠起来的项目
  let boardCache = null;
  let activityCache = null;  // GET /api/activity：今天的账本（哪个目录动了多少）
  let settings = null;     // GET /api/config 的返回（设置页 + 发布面板共用）
  let themesCache = null;  // 四套模板的元信息
  let emptyMsg = null;     // 空白画面里要说的话（点分组/目录这类「没有页面」的行时会用）
  let liveNode = null;     // 正在预览的「没建版本线的文件夹 / 文件」{kind,path,name,rel,token,counts}
  let promptsCache = null; // GET /api/prompts：全站提示词，看板 / 右栏都用它（不再单独请求）
  let pmSel = new Set();   // 看板上勾了哪些项目
  let pmOpen = true;       // 看板提示词面板是否展开
  let dirBoardState = null; // 文件夹看板：{entry, board} —— 非空时中间这一屏显示清单而不是预览
  let boardBack = null;     // 从看板点进预览之后暂存的看板状态，供「← 看板」退回；换项目/换节点即清空
  // 「光标」停在哪个目录（绝对路径）。给侧栏那三个「新建」按钮算落点用。
  //
  // 为什么不直接读 dirBoardState：点进一个**空文件夹**时 openDirBoard 会走
  // clearSelection（那里没有清单可看），dirBoardState 立刻被清空——于是
  // 「站在空文件夹里按新建」和「什么都没选就按新建」变成同一件事，文件还是落到项目根。
  // 光标是另一层状态：点过哪一行就记哪儿，清空预览不会把它一起抹掉。
  let cursorDir = null;

  // 工作区的真实目录树。用户的要求是「每个文件夹都应该显示出来」，
  // 所以工作区下面不再只列已导入的项目，而是按需把真实目录拉下来。
  const fsCache = new Map();   // 绝对路径 -> /api/tree 的返回
  const fsOpen = new Set();    // 已展开的目录（绝对路径）
  const fsLoading = new Set(); // 正在读取的目录

  const previewOrigin = () => `${location.protocol}//${location.hostname}:${STATE.previewPort}`;
  const previewUrl = (pid, v) => `${previewOrigin()}/p/${pid}/${v}/`;

  // 预览页的「代」号。改设置（换风格、改宽度/字号）之后要强制重拉一次，
  // 做法是把它挂在 URL 尾巴上当查询参数——主服务的路由只看 pathname，多一个参数无副作用。
  let frameStamp = 0;
  // 戳必须每次赋值都不同：iframe 对「相同 src 赋值」不会重新导航，
  // 用户会把项目一直开着——文件改了、版本收了，预览却停在旧页面上，
  // 表现就是「内容还是缺的」。用 Date.now() 保证任何一次赋值都强制导航。
  const withStamp = (url) => url + (url.indexOf('?') < 0 ? '?' : '&') + 'dnr=' + Date.now().toString(36);
  const previewUrlS = (pid, v) => withStamp(previewUrl(pid, v));

  /**
   * 没建版本线的东西（工作区里的普通文件夹、markdown/图片文件）走实时预览：
   * 直接读真实目录，不经过快照。
   * token 是工作区根路径的 base64url —— 中文/空格路径直接放 URL 里太容易转错。
   */
  function liveUrl(token, rel, isDir) {
    const p = String(rel || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return `${previewOrigin()}/live/${token}/${p}${isDir ? '/' : ''}`;
  }

  /** 一个目录本层有几个可显示文件（html + markdown + 图片） */
  const viewableCount = (counts) => counts ? (counts.html + counts.md + counts.image) : 0;

  // ============================================================ 基础

  async function api(url, opts) {
    const r = await fetch(url, opts);
    return r.json();
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.add('hidden'), 2200);
  }

  function timeStr(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function agoStr(iso) {
    if (!iso) return '';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    return Math.floor(s / 86400) + ' 天前';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /**
   * 取一条路径的最后一段名字。
   * 不能写 p.split('/').pop()：Windows 的路径是反斜杠，那样切不开，
   * 取到的会是整条路径（界面上的名字栏就会显示成一长串 C:\Users\...）。
   * 接口回来的路径两种分隔符都可能出现，所以两种都认。
   */
  function baseName(p) {
    const s = String(p == null ? '' : p);
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i < 0 ? s : s.slice(i + 1);
  }

  /** child 是不是 parent 本身、或它下面某一层。分隔符同样两者都认。 */
  function isUnder(child, parent) {
    const c = String(child == null ? '' : child);
    const p = String(parent == null ? '' : parent);
    if (!p) return false;
    if (c === p) return true;
    if (c.slice(0, p.length) !== p) return false;
    return c.charAt(p.length) === '/' || c.charAt(p.length) === '\\';
  }

  /** 去掉最后一段，得到父目录。 */
  function parentDir(p) {
    return String(p == null ? '' : p).replace(/[\\/][^\\/]*$/, '');
  }

  /**
   * 项目根的规范写法：去掉末尾分隔符。
   * 不归一化的话 isUnder('/a/b/x', '/a/b/') 会在 charAt(5) 上判成 false——
   * 前缀比的是 'x'，不是分隔符。而 Projects 里的 path 有没有尾斜杠全看当初怎么导入的。
   */
  function normRoot(p) {
    const s = String(p == null ? '' : p);
    // 别把 '/'(根目录) 削成空串，那会让 isUnder 全盘失效
    return s.length > 1 ? s.replace(/[\\/]+$/, '') : s;
  }

  /** abs 相对项目根的路径（统一成 /）；不在这个项目里返回 null。 */
  function relInProject(proj, abs) {
    if (!proj || !proj.path || !abs) return null;
    const root = normRoot(proj.path);
    if (!isUnder(abs, root)) return null;
    return String(abs).slice(root.length).replace(/^[\\/]+/, '').split(/[\\/]/).join('/');
  }

  // ---------------------------------------------------------- 页内弹窗
  // 故意不用 window.confirm / alert / prompt。这三个在下面两种环境里会**被静默吞掉**：
  //   1. WKWebView：外壳没实现 WKUIDelegate 的对话框回调时，confirm() 恒返回 false；
  //   2. 沙箱 iframe：没带 allow-modals 时浏览器直接忽略调用，同样返回 false。
  // 两种情况的表现都是「按钮点下去毫无反应」，而且不报错，极难排查。
  // 自己画一个，三种环境行为一致。
  function uiDialog({ title, message, input, okLabel, cancelLabel, danger, altLabel, altDanger }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'modal';
      // 三个按钮的场景目前只有「移除项目」：取消 / 删除记录 / 删除。
      // 多给一个 `alt` 出口，而不是让人先选再确认——两个删除的含义差别很大，
      // 摆在一起、各自写清后果，比藏在二次确认里更不容易点错。
      wrap.innerHTML = `
        <div class="modal-box dlg-box" role="dialog" aria-modal="true">
          <div class="modal-head">${escapeHtml(title)}</div>
          <div class="modal-body">
            <div class="dlg-msg">${escapeHtml(message)}</div>
            ${input === undefined || input === null ? '' : '<input class="dlg-input" spellcheck="false">'}
          </div>
          <div class="modal-foot">
            <button class="mini" data-act="cancel">${escapeHtml(cancelLabel || '取消')}</button>
            <button class="mini primary${danger ? ' danger' : ''}" data-act="ok">${escapeHtml(okLabel || '确定')}</button>
            ${altLabel ? `<button class="mini${altDanger ? ' danger' : ''}" data-act="alt">${escapeHtml(altLabel)}</button>` : ''}
          </div>
        </div>`;
      document.body.appendChild(wrap);

      const field = wrap.querySelector('.dlg-input');
      if (field) field.value = input;

      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        resolve(val);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
        else if (e.key === 'Enter') {
          e.preventDefault(); e.stopPropagation();
          done(field ? field.value : true);
        }
      };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('[data-act="cancel"]').onclick = () => done(null);
      if (altLabel) {
        const alt = wrap.querySelector('[data-act="alt"]');
        if (alt) alt.onclick = () => done('alt');
      }
      wrap.querySelector('[data-act="ok"]').onclick = () => done(field ? field.value : true);
      wrap.onclick = (e) => { if (e.target === wrap) done(null); };
      setTimeout(() => (field || wrap.querySelector('[data-act="ok"]')).focus(), 0);
    });
  }

  /** 确认框：确定 -> true；取消 / Esc / 点遮罩 -> false */
  async function askConfirm(message, opts) {
    const o = opts || {};
    return (await uiDialog({
      title: o.title || '确认', message,
      okLabel: o.okLabel, cancelLabel: o.cancelLabel, danger: o.danger,
    })) === true;
  }

  /**
   * 三选一：'ok' / 'alt' / null。
   *
   * 不用 askConfirm 凑：那边返回布尔，多出来的 'alt' 会被 `if (!ok)` 当成「确认」，
   * 一个本该「只隐藏」的动作就会悄悄变成「删档案」。类型分开，才不会串。
   */
  async function askChoice(message, opts) {
    const o = opts || {};
    const r = await uiDialog({
      title: o.title || '确认', message,
      okLabel: o.okLabel, cancelLabel: o.cancelLabel, danger: o.danger,
      altLabel: o.altLabel, altDanger: o.altDanger,
    });
    if (r === true) return 'ok';
    if (r === 'alt') return 'alt';
    return null;
  }

  /** 输入框：确定 -> 字符串（可能是空串）；取消 / Esc -> null */
  function askText(message, def, opts) {
    const o = opts || {};
    return uiDialog({
      title: o.title || '输入', message, input: def == null ? '' : String(def),
      okLabel: o.okLabel, cancelLabel: o.cancelLabel,
    });
  }

  /**
   * 多字段表单弹窗。
   * uiDialog 只长了一个输入框，而「这一版是谁写的」要 agent 和基模两栏，
   * 再复制一遍弹窗逻辑不如抽一个通用的。同样不碰原生 prompt（原因见上方注释）。
   * @returns { [key]: 值 } ；取消 / Esc / 点遮罩 -> null
   */
  function uiForm({ title, message, fields, okLabel, cancelLabel }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'modal';
      wrap.innerHTML = `
        <div class="modal-box dlg-box" role="dialog" aria-modal="true">
          <div class="modal-head">${escapeHtml(title)}</div>
          <div class="modal-body">
            ${message ? `<div class="dlg-msg">${escapeHtml(message)}</div>` : ''}
            ${(fields || []).map((f) => `
              <label class="dlg-field">
                <span class="dlg-label">${escapeHtml(f.label)}</span>
                ${f.options ? `<select class="dlg-input" data-k="${escapeHtml(f.key)}">`
    + f.options.map((o) => `<option value="${escapeHtml(String(o.v))}"`
      + (String(f.value) === String(o.v) ? ' selected' : '') + `>${escapeHtml(o.l)}</option>`).join('')
    + '</select>'
    : `<input class="dlg-input" data-k="${escapeHtml(f.key)}" spellcheck="false"
                       placeholder="${escapeHtml(f.placeholder || '')}"
                       value="${escapeHtml(f.value == null ? '' : String(f.value))}">`}
              </label>`).join('')}
          </div>
          <div class="modal-foot">
            <button class="mini" data-act="cancel">${escapeHtml(cancelLabel || '取消')}</button>
            <button class="mini primary" data-act="ok">${escapeHtml(okLabel || '保存')}</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);

      const read = () => {
        const o = {};
        wrap.querySelectorAll('[data-k]').forEach((i) => { o[i.dataset.k] = i.value.trim(); });
        return o;
      };
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(read()); }
      };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('[data-act="cancel"]').onclick = () => done(null);
      wrap.querySelector('[data-act="ok"]').onclick = () => done(read());
      wrap.onclick = (e) => { if (e.target === wrap) done(null); };
      setTimeout(() => { const f = wrap.querySelector('[data-k]'); if (f) f.focus(); }, 0);
    });
  }

  function copy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
  }

  function chgHtml(counts) {
    if (!counts) return '<span class="c-mod">—</span>';
    if (!counts.added && !counts.modified && !counts.removed) return '<span class="c-mod">无变化</span>';
    return [
      counts.added ? `<span class="c-add" title="新增文件">+${counts.added}</span>` : '',
      counts.modified ? `<span class="c-mod" title="修改文件">~${counts.modified}</span>` : '',
      counts.removed ? `<span class="c-del" title="删除文件">-${counts.removed}</span>` : '',
    ].filter(Boolean).join(' ');
  }

  const JSON_HEAD = { 'Content-Type': 'application/json' };

  async function postJson(url, obj) {
    return api(url, { method: 'POST', headers: JSON_HEAD, body: JSON.stringify(obj || {}) });
  }

  async function saveConfig(patch) {
    const d = await api('/api/config', { method: 'PUT', headers: JSON_HEAD, body: JSON.stringify(patch) });
    if (d.error) { toast('保存失败：' + d.error); return false; }
    await loadSettings();
    // 预览页是**服务端**渲出来的（markdown、目录页、注入进去的主题都在服务端拼），
    // 改了「预览风格」只重画前端是没用的——iframe 里还是上一次那张页面，
    // 看着就像这设置根本没生效。所以每次改完设置都把预览重新拉一次。
    reloadPreview();
    return true;
  }

  /**
   * 只管界面本身的设置（强调色这种）：存了、重画界面，但**不重载预览**。
   * saveConfig 每次都会 reloadPreview —— 改颜色时会连着试好几个色，
   * 每挑一次预览就重来一遍，滚动位置也回顶，看着像页面在抽风。
   */
  async function saveConfigUi(patch) {
    const d = await api('/api/config', { method: 'PUT', headers: JSON_HEAD, body: JSON.stringify(patch) });
    if (d.error) { toast('保存失败：' + d.error); return false; }
    await loadSettings();
    return true;
  }

  async function loadSettings() {
    settings = await api('/api/config');
    if (!themesCache || !themesCache.length) {
      try { themesCache = (await api('/api/themes')).themes; } catch (_) { themesCache = []; }
    }
    applyDensity();
    applyUiTheme();
    // 插件开关只管「入口在不在」，所以每次设置刷新都重画一遍入口就够了。
    // 放在 loadSettings 里而不是各个保存点上：改插件的地方只有一个，
    // 但读设置的地方有五六处，挂在这里不会漏。
    if (typeof applyPlugins === 'function') applyPlugins();
    // 中台模板同理：改设置的入口有好几个，挂在这里不会漏。
    if (typeof applyBoardTemplate === 'function') applyBoardTemplate();
    // 经典中台的模块显隐也要补一遍。renderBoard 结尾虽然会调，但看板有可能在
    // settings 到达之前就渲染完了 —— 那一遍读到的全是默认值（全开），
    // 关掉的块就要等下一次刷新才消失。设置一到立刻纠正。
    if (typeof applyBoardToggles === 'function') applyBoardToggles();
    // 项目日程同理：它的「每格几条 / 周几起排 / 露哪几块」也在设置里，
    // 改完设置要立刻反映到已经挂着的那张月历上。
    if (typeof applyPlanner === 'function') applyPlanner();
    // 每日额度的自动领取定时器也跟着设置走：改「几点领 / 开没开」都从这里重排。
    // 挂在一个地方就不会漏（和上面几行同一个理由）。
    if (typeof qpApplyCfg === 'function') qpApplyCfg();
  }

  function applyDensity() {
    document.body.classList.toggle('dense', !!(settings && settings.config.uiDensity === 'compact'));
  }

  /**
   * 界面换肤：把选中风格的配色写进 :root 的 CSS 变量。
   * 风格不止给导出用——界面自己、预览、导出共用同一套（见设置里的「外观」）。
   * 写内联变量而不是切 class，是为了让 style.css 里那一套变量不用为每套风格复制一遍。
   */
  const UI_VAR_KEYS = ['bg', 'bg2', 'bg3', 'bg4', 'line', 'fg', 'fg2', 'fg3', 'acc', 'railbg', 'onacc'];
  function applyUiTheme() {
    const ap = (settings && settings.appearance) ? settings.appearance : {};
    const t = (themesCache || []).find((x) => x.id === (ap.ui || 'dark'));
    const v = (t && t.app) || null;
    const root = document.documentElement;
    for (const k of UI_VAR_KEYS) {
      if (v && v[k]) root.style.setProperty('--' + k, v[k]);
      else root.style.removeProperty('--' + k);   // 深色 = 默认值，去掉覆盖即可
    }
    // 内容区画布：深色主题用它那档更深的底色（#0e0f10），浅色主题必须跟着 --bg 走。
    // 不然 `.main` 一直是近黑色，而文字色换成了深棕，整片正文对比度 1.1:1 —— 看着像没内容。
    root.style.setProperty('--canvas', v ? (v.canvas || v.bg || '#0e0f10') : '#0e0f10');
    // 强调色：设置里挑了就盖过风格自带那个；没挑（空串）就让主题的值留着。
    // 强调色上面的字色（--onacc）必须跟着算——不然挑了浅黄，按钮上还是原来的浅字，
    // 直接读不出来。亮度阈值取 0.55，浅底黑字、深底白字。
    const ac = (ap.accent || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(ac)) {
      root.style.setProperty('--acc', ac);
      root.style.setProperty('--onacc', readableOn(ac));
      // 文字色另算一份「能读的」：色块用原色，字用推过亮度的同色
      const bgNow = getComputedStyle(root).getPropertyValue('--bg').trim() || '#141516';
      root.style.setProperty('--acct', readableAccent(ac, bgNow));
    } else {
      root.style.removeProperty('--acct');
    }
    // 标题栏跟顶栏同色：把顶栏底色报给 macOS 外壳（原生侧写 window.backgroundColor）。
    // 只有装好的应用里有这个桥，网页版静默跳过；报的是 --bg2，因为贴着标题栏的
    // 面包屑条和侧栏头用的都是它。
    try {
      const bg2 = getComputedStyle(root).getPropertyValue('--bg2').trim();
      if (bg2 && window.webkit && window.webkit.messageHandlers
        && window.webkit.messageHandlers.demonotesTheme) {
        window.webkit.messageHandlers.demonotesTheme.postMessage(bg2);
      }
    } catch (_) { /* 没有外壳就不报，网页版本来就没有标题栏 */ }
  }

  /** 颜色工具：WCAG 相对亮度、对比度、线性混色。只服务强调色的可读性判断。 */
  function _srgbLum(hex) {
    const h = String(hex).replace('#', '');
    const f = (i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(0) + 0.7152 * f(2) + 0.0722 * f(4);
  }
  function _contrast(a, b) {
    const la = _srgbLum(a), lb = _srgbLum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function _mixHex(a, b, t) {
    const p = (h) => [1, 3, 5].map((i) => parseInt(String(h).replace('#', '').slice(i - 1, i + 1), 16));
    const [x, y] = [p(a), p(b)];
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
  }
  /** 强调色上面该写黑字还是白字 */
  function readableOn(hex) {
    return _srgbLum(hex) > 0.35 ? '#14171a' : '#ffffff';
  }
  /**
   * 文字用的强调色。用户挑的颜色如果跟界面底色贴太近（浅黄配米色底、深蓝配深色底），
   * 原样当文字色会读不出来，所以往黑/白方向推，直到对比度够 3.5:1。
   * **只影响「色字」**：填充块、描边、进度条仍用原色——那些是色块本身，靠面积就分辨得出。
   * 没设自定义色时这个变量不存在，CSS 里 `var(--acct,var(--acc))` 直接回落到主题色。
   */
  function readableAccent(ac, bg) {
    if (_contrast(ac, bg) >= 3.5) return ac;
    const tgt = _srgbLum(bg) > 0.32 ? '#000000' : '#ffffff';
    for (let t = 0.12; t <= 1.0001; t += 0.12) {
      const m = _mixHex(ac, tgt, t);
      if (_contrast(m, bg) >= 3.5) return m;
    }
    return _mixHex(ac, tgt, 1);
  }

  /** 预览该用哪套：'ui' 跟随界面 / 'own' 保持源文件 / 具体 id = 单独指定 */
  function previewMode() {
    const p = ((settings && settings.appearance) ? settings.appearance : {}).preview;
    if (p === 'own') return 'own';
    if (p && p !== 'ui') return 'custom';
    return 'ui';
  }
  function previewTheme() {
    const a = (settings && settings.appearance) ? settings.appearance : {};
    const p = a.preview || 'ui';
    return (p === 'ui' || p === 'own') ? (a.ui || 'dark') : p;
  }
  /** 导出该用哪套：'ui' 跟随界面 / 具体 id = 单独指定（导出没有「保持源文件」这档） */
  function exportMode() {
    const a = (settings && settings.appearance) ? settings.appearance : {};
    const e = a.export || 'ui';
    return e === 'ui' ? 'ui' : 'custom';
  }
  function exportTheme() {
    const a = (settings && settings.appearance) ? settings.appearance : {};
    const e = a.export || 'ui';
    return e === 'ui' ? (a.ui || 'dark') : e;
  }

  /**
   * 字节数给人看：`573 KB` / `162 MB` / `8.3 GB`。
   *
   * `null` / `undefined` / 空串 → 空字符串（有些地方要留白，不能写「0 B」）。
   *
   * **这是全文件唯一一份**。build 35 时在热力图那边又写了一个同名函数，
   * 函数声明会被提升、后面的赢，等于把这里的实现整个换掉——同一个名字两份实现，
   * 改哪份都不确定生效，这种坑一眼看不出来。
   */
  function fmtBytes(n) {
    if (n === null || n === undefined || n === '') return '';
    const b = Number(n) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB';
    return (b / 1073741824).toFixed(1) + ' GB';
  }

  /**
   * 带自定义按钮的页内面板。
   * uiDialog 只有「确定 / 取消」两个出口，发布结果那类弹窗要三四个按钮，所以再来一个。
   * 同样遵守那条铁律：**不用原生 confirm / alert**（原因见 uiDialog 上方的注释）。
   * @returns 被点按钮的下标；点遮罩 / 关闭 -> -1
   */
  function uiPanel({ title, body, buttons }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'modal';
      wrap.innerHTML = `<div class="modal-box dlg-box" role="dialog" aria-modal="true">
        <div class="modal-head">${escapeHtml(title)}</div>
        <div class="modal-body"><div class="dlg-msg">${body}</div></div>
        <div class="modal-foot">${buttons.map((b, i) =>
          `<button class="mini${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}" data-i="${i}">${escapeHtml(b.label)}</button>`).join('')}</div>
      </div>`;
      document.body.appendChild(wrap);
      let settled = false;
      const done = (i) => {
        if (settled) return;
        settled = true;
        wrap.remove();
        resolve(i);
      };
      wrap.querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => done(Number(b.dataset.i)); });
      wrap.onclick = (e) => { if (e.target === wrap) done(-1); };
    });
  }

  /** 让系统在 Finder / 资源管理器里显示出某个目录或文件 */
  async function openSys(p, reveal) {
    const d = await postJson('/api/open', { path: p, reveal });
    if (d.error) toast(d.error);
    return d;
  }

  /**
   * 打开**本机软件**（不是官网）。
   *
   * 清单里那几项都有桌面端，点「打开」就该看见那个软件的窗口 —— 官网要登录、
   * 要点两下才进得去，而额度就在软件里。落点在后端（`execFile('open', …)`），
   * 页面这边不碰 shell，也不拼命令。
   */
  async function openApp(app, name) {
    if (!app) return false;
    const d = await postJson('/api/app/open', { app });
    if (!d || d.error) {
      toast('打不开' + (name ? '「' + name + '」' : '') + '：' + ((d && d.error) || '未知错误'));
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------- 选文件夹
  //
  // 两套，先问系统。左边「浏览」和设置里的路径行都走这里：
  //   1. 有 macOS 外壳 → 弹系统 NSOpenPanel（就是访达那张脸：侧边栏、新建文件夹、⌘⇧G）；
  //   2. 没外壳（网页版 / Windows 版）→ 退回下面这份自绘列表，功能少但处处都能用。
  // 返回值三态：字符串 = 选了；null = 用户取消；undefined = 这台机器没有原生面板。
  const _pickWaits = new Map();
  let _pickSeq = 0;
  let _pickBusy = false;   // 面板同时只能开一个：连点两下会叠两张 sheet，第二张永远卡着

  function dnCanPickFolder() {
    return !!(window.webkit && window.webkit.messageHandlers
      && window.webkit.messageHandlers.demonotesPickFolder);
  }

  function dnPickFolder(start, title) {
    if (!dnCanPickFolder()) return Promise.resolve(undefined);
    // 已经开着一张就当作「这次取消」—— 返回 null 而不是 undefined，
    // 否则调用方会以为这台机器没有原生面板，转头弹出自绘那一层。
    if (_pickBusy) return Promise.resolve(null);
    _pickBusy = true;
    return new Promise((resolve) => {
      const seq = ++_pickSeq;
      // 兜底：外壳万一没回话（面板被系统吞掉、页面中途换过），5 分钟后放开。
      // 不放开的话「浏览」这颗按钮就永久失灵，而且看不出是为什么。
      const timer = setTimeout(() => {
        if (!_pickWaits.has(seq)) return;
        _pickWaits.delete(seq);
        _pickBusy = false;
        resolve(null);
      }, 5 * 60 * 1000);
      _pickWaits.set(seq, { resolve, timer });
      try {
        window.webkit.messageHandlers.demonotesPickFolder.postMessage(JSON.stringify({
          seq, path: start || '', title: title || '选择文件夹',
        }));
      } catch (_) {
        clearTimeout(timer);
        _pickWaits.delete(seq);
        _pickBusy = false;
        resolve(undefined);
      }
    });
  }

  // 外壳选完了（或取消了）从这儿回来。取消也一定回调 ——
  // 不回的话上面那个 Promise 永远悬着，按钮点下去就再无下文。
  window.dnPickedFolder = (seq, path) => {
    const w = _pickWaits.get(Number(seq));
    if (!w) return;
    _pickWaits.delete(Number(seq));
    clearTimeout(w.timer);
    _pickBusy = false;
    w.resolve(path || null);
  };

  /** 选文件夹的小浏览器。返回绝对路径，取消返回 null */
  async function pickFolder(start, title) {
    const viaOs = await dnPickFolder(start, title);
    if (viaOs !== undefined) return viaOs;   // null 也是答案：用户取消了，别再弹一层自绘
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'modal';
      wrap.innerHTML = `<div class="modal-box pick-box" role="dialog" aria-modal="true">
        <div class="modal-head">${escapeHtml(title || '选择文件夹')}</div>
        <div class="modal-body">
          <div class="pick-cur" data-cur></div>
          <div class="pick-list" data-list><div class="pick-item">读取中…</div></div>
        </div>
        <div class="modal-foot">
          <button class="mini" data-c>取消</button>
          <button class="mini primary" data-ok>选这里</button>
        </div>
      </div>`;
      document.body.appendChild(wrap);

      let cur = start || (settings && settings.derived ? settings.derived.defaultInboxDir : '');
      let closed = false;
      const finish = (v) => { if (closed) return; closed = true; wrap.remove(); resolve(v); };

      const draw = async () => {
        wrap.querySelector('[data-cur]').textContent = cur;
        const d = await api('/api/browse?path=' + encodeURIComponent(cur))
          .catch(() => ({ dirs: [], current: cur, parent: null }));
        cur = d.current || cur;
        const list = wrap.querySelector('[data-list]');
        const items = d.dirs || [];
        list.innerHTML = (d.parent ? `<div class="pick-item up" data-p="${escapeHtml(d.parent)}">↑ 上一级</div>` : '')
          + (items.length
            ? items.map((x) => `<div class="pick-item" data-p="${escapeHtml(x.path)}">${escapeHtml(x.name)}</div>`).join('')
            : '<div class="pick-item">（这一层没有子文件夹）</div>');
        list.querySelectorAll('[data-p]').forEach((el) => { el.onclick = () => { cur = el.dataset.p; draw(); }; });
      };

      draw();
      wrap.querySelector('[data-c]').onclick = () => finish(null);
      wrap.querySelector('[data-ok]').onclick = () => finish(cur);
      wrap.onclick = (e) => { if (e.target === wrap) finish(null); };
    });
  }

  // ============================================================ 拖放导入
  //
  // 浏览器不告诉我们被拖文件的原始路径（这是安全策略，改不了），所以只能传内容：
  // 逐个文件 POST 原始字节到后台，后台照着目录结构写进收件箱。
  //
  // 三个一定会踩到的点：
  //   1. dataTransfer.items 只在 drop 事件**同步执行期间**有效，
  //      一进 await 就被清空 → 先把 entry 全取出来，再慢慢读内容；
  //   2. readEntries 一次最多给 100 条，必须反复调用到返回空数组才算读完；
  //   3. 预览区是独立的 iframe，拖到它上面父页面收不到任何事件 →
  //      一发现有文件被拖进来就铺一层全屏遮罩盖住它，drop 就落到遮罩上了。
  let dragDepth = 0;
  let importing = false;

  const hasFiles = (e) => {
    const t = e.dataTransfer && e.dataTransfer.types;
    return !!t && Array.prototype.includes.call(t, 'Files');
  };

  function showDrop(on) {
    $('#dropOverlay').classList.toggle('hidden', !on);
    if (on) {
      $('#dropBar').classList.add('hidden');
      $('#dropBar i').style.width = '0%';
      $('#dropList').innerHTML = '';
      // 桌面版能拿到真实路径，所以是「原地接入」；网页版拿不到，只能复制。
      // 两种行为的说明必须不一样，否则用户会以为文件被搬走了。
      const native = dnCanPickFolder();
      $('#dropTitle').textContent = native ? '松开即导入（原地读取）' : '松开以复制到工作根目录';
      $('#dropSub').textContent = native
        ? '文件夹只登记路径，不复制文件'
        : '网页版拿不到路径，只能复制一份';
    }
  }

  function dropSay(text, pct) {
    $('#dropTitle').textContent = text;
    if (pct != null) {
      $('#dropBar').classList.remove('hidden');
      $('#dropBar i').style.width = Math.round(pct * 100) + '%';
    }
    const el = document.createElement('div');
    el.textContent = text;
    $('#dropList').appendChild(el);
    $('#dropList').scrollTop = 1e6;
  }

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || importing) return;
    e.preventDefault();
    dragDepth++;
    showDrop(true);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth && !importing) showDrop(false);
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    // 关键：同步取出 entry，之后再 await 多久都不会失效。
    // getAsFile 那条路子是兜底——webkitGetAsEntry 在某些情况下不可用
    //（老版本 Safari、以及不是真正从文件系统拖出来的条目），这时候至少还能搬单个文件，
    // 只是没法递归子目录了。
    const items = Array.from(e.dataTransfer.items || []);
    const entries = [];
    for (const it of items) {
      const entry = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null;
      if (entry) { entries.push({ kind: 'entry', entry, name: entry.name }); continue; }
      const f = it.getAsFile ? it.getAsFile() : null;
      if (f) entries.push({ kind: 'file', file: f, name: f.name });
    }
    if (!entries.length) { showDrop(false); toast('未读取到文件'); return; }

    // 桌面版本该由外壳接住（DropWebView 拿得到真实路径，走「原地接入」）。
    // 能走到这里说明外壳那层没截住，而我们手里只有字节、没有路径 —— 这时候
    // 默默复制一份是最坏的结果：用户以为文件被引用了，实际工作目录里多了一坨副本。
    // 所以问一句，说清楚代价再干。
    if (dnCanPickFolder() && typeof window.dnDropPaths === 'function') {
      const go = await askConfirm(
        '这次没拿到文件路径，只能复制一份到工作根目录（变成副本，原目录的改动不会同步）。要继续吗？',
        { title: '没拿到路径', okLabel: '复制一份', cancelLabel: '算了' },
      );
      if (!go) { showDrop(false); return; }
    }

    await doImport(entries);
  });

  /** readEntries 一次最多返回 100 条，必须反复调用直到返回空数组 */
  function readAllEntries(reader) {
    return new Promise((resolve, reject) => {
      const all = [];
      const more = () => reader.readEntries((batch) => {
        if (!batch.length) return resolve(all);
        all.push(...batch);
        more();
      }, reject);
      more();
    });
  }

  /** 统一成 {isFile, isDirectory, name, kids(), open()} 的形状，把 entry / File 两种来源抹平 */
  function kidsOf(node) {
    if (node.getKids) return node.getKids();
    return readAllEntries(node.createReader());
  }
  async function openFile(node) {
    if (node.getFile) return node.getFile();
    return new Promise((res, rej) => node.file(res, rej));
  }

  async function collectEntries(list, prefix, files, dirs) {
    for (const e of list) {
      const rel = prefix + e.name;
      if (e.isFile) files.push({ rel, node: e });
      else if (e.isDirectory) {
        const kids = await kidsOf(e);
        if (!kids.length) dirs.push(rel);   // 空文件夹也得带过去，否则导出后结构变了
        await collectEntries(kids, rel + '/', files, dirs);
      }
    }
  }

  async function doImport(drops) {
    importing = true;
    let token = null;
    try {
      dropSay('正在读目录…', 0.02);
      const files = [];
      const dirs = [];
      let folderName;

      // 把 entry 包一层「显式叶子」，不是为了好看，是为了区分
      // 「这是个目录得递归」和「这是已经知道内容的一个文件」。
      const leaf = (name, file) => ({
        isFile: true, isDirectory: false, name,
        getFile: async () => file,
      });

      const entries = drops.map((d) => (d.kind === 'entry' ? d.entry : leaf(d.name, d.file)));

      if (entries.length === 1 && entries[0].isDirectory) {
        // 拖进来的是一个文件夹：它自己这个名字就是项目名，内容直接落进根目录
        folderName = entries[0].name;
        await collectEntries(await kidsOf(entries[0]), '', files, dirs);
      } else {
        // 多个条目同属一次拖放，就装进同一个项目文件夹——名字取第一个条目的主名。
        // 不改成时间戳：用户看得懂的名字才敢删、才找得到。
        const stem = (n) => n.replace(/\.[^.]+$/, '');
        folderName = stem(entries[0].name);
        await collectEntries(entries, '', files, dirs);
      }

      if (!files.length && !dirs.length) {
        showDrop(false);
        toast('此处没有可导入的文件');
        importing = false;
        return;
      }

      const begin = await postJson('/api/import/begin', { name: folderName });
      if (begin.error) throw new Error(begin.error);
      token = begin.token;

      const total = files.length + dirs.length;
      let done = 0;
      for (const d of dirs) {
        const r = await postJson('/api/import/mkdir', { token, rel: d });
        if (r.error) throw new Error(r.error);
        done++;
        dropSay(`创建目录 ${d}`, done / total);
      }
      for (const f of files) {
        const file = await openFile(f.node);
        const r = await api(`/api/import/put?token=${token}&rel=${encodeURIComponent(f.rel)}`, {
          method: 'POST', body: file,
        });
        if (r.error) throw new Error(`${f.rel}: ${r.error}`);
        done++;
        dropSay(`复制 ${done}/${total} · ${f.rel}`, done / total);
      }

      dropSay('导入并收第一版…', 1);
      const fin = await postJson('/api/import/done', { token });
      if (fin.error) throw new Error(fin.error);
      token = null;

      await loadProjects();
      selectProject(fin.project.id);
      showDrop(false);
      toast(`已复制到工作根目录：${fin.project.name}`);
    } catch (err) {
      if (token) { try { await postJson('/api/import/cancel', { token }); } catch (_) {} }
      showDrop(false);
      toast('导入失败：' + (err && err.message ? err.message : err));
    } finally {
      importing = false;
    }
  }

  // ============================================================ 桌面版拖入（按路径）
  //
  // 网页里 JS 拿不到拖入项的原始路径（浏览器的安全策略，改不了），所以上面那套
  // 只能把字节读出来再写一份。桌面外壳在 WKWebView 这一层就能拿到 file:// 路径
  // （见 macos/build/main.swift 的 DropWebView），拿到之后调这里 —— 有路径就不必
  // 复制：文件夹交给后台**原地登记**，项目里读的还是你磁盘上原来那一份。
  //
  // 单个文件没有目录可挂，后台会复制一份到工作根目录（和新建文件的落点一致）。
  window.dnDropPaths = async (paths) => {
    const list = Array.isArray(paths) ? paths.filter((x) => typeof x === 'string' && x) : [];
    if (!list.length || importing) return;
    importing = true;
    showDrop(true);
    try {
      dropSay(`正在登记 ${list.length} 项…`, 0.08);
      const r = await postJson('/api/import/paths', { paths: list });
      if (r.error) throw new Error(r.error);
      await loadProjects();
      const ok = (r.imported || []).concat(r.copied || []);
      if (ok[0] && ok[0].project) selectProject(ok[0].project.id);
      showDrop(false);
      const ref = (r.imported || []).length;
      const cp = (r.copied || []).length;
      const bad = (r.failed || []).length;
      const bits = [];
      if (ref) bits.push(`${ref} 个文件夹原地接入（没有复制）`);
      if (cp) bits.push(`${cp} 个文件复制到工作根目录`);
      if (bad) bits.push(`${bad} 项没导进来`);
      toast(bits.length ? bits.join('，') : '没有可导入的内容');
      if (bad) console.warn('[drop] 没能导入的项：', r.failed);
    } catch (err) {
      showDrop(false);
      toast('导入失败：' + (err && err.message ? err.message : err));
    } finally {
      importing = false;
    }
  };

  // ============================================================ 数据加载

  async function loadProjects() {
    const d = await api('/api/projects');
    projects = d.projects || [];
    // current 换成新对象，否则 watching / 待办数会停留在旧快照上
    if (current) current = projects.find((p) => p.id === current.id) || current;
    renderTree();
    renderTabs();
    renderStatus();
  }

  async function loadVersions() {
    if (!current) return;
    const d = await api(`/api/projects/${current.id}/versions`);
    versions = d.versions || [];
    if (!versions.length) {
      curVersion = null; curRel = '';
      renderTree(); renderTabs(); renderProps(); renderStage(); renderStatus(); fillCompareSelects();
      return;
    }
    curVersion = curVersion && versions.some((v) => v.version === curVersion)
      ? curVersion : versions[versions.length - 1].version;
    renderTree(); renderTabs(); renderProps(); renderStage(); renderStatus();
    showVersion(curVersion);
    fillCompareSelects();
  }

  async function loadNotes() {
    if (!current) { notes = []; renderNotes(); return; }
    const d = await api(`/api/projects/${current.id}/notes`);
    notes = d.notes || [];
    renderNotes();
  }

  let saveNotesTimer = null;
  function saveNotes() {
    clearTimeout(saveNotesTimer);
    saveNotesTimer = setTimeout(() => {
      if (!current) return;
      api(`/api/projects/${current.id}/notes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes }),
      }).catch(() => {});
    }, 350);
  }

  /** 记住「上次看的是哪个项目」，供下次启动直接回到它（设置里的「启动时打开」） */
  let lastProjTimer = null;
  function rememberProject(id) {
    if (!settings || !settings.config) return;
    if (settings.config.lastProjectId === id) return;
    clearTimeout(lastProjTimer);
    // 连着换项目时没必要每次都写一遍 config.json
    lastProjTimer = setTimeout(() => {
      api('/api/config', {
        method: 'PUT', headers: JSON_HEAD, body: JSON.stringify({ lastProjectId: id }),
      }).then((d) => { if (!d.error) settings.config.lastProjectId = id; }).catch(() => {});
    }, 900);
  }

  /**
   * @param {string} id
   * @param {object} [opt] opt.keepBoardBack = true：这次是从文件夹看板点进来的，
   *                       退回入口要留着。默认（标签栏、列表）视为离开看板，清掉。
   */
  function selectProject(id, opt) {
    const p = projects.find((x) => x.id === id) || null;
    if (!p) return;
    current = p;
    curRel = '';                  // 换项目 = 回到入口页
    rememberProject(id);
    liveNode = null;
    dirBoardState = null;
    // 进了项目预览态 = 站在这个项目的根目录里，新建就落这儿
    cursorDir = normRoot(p.path);
    if (!(opt && opt.keepBoardBack)) boardBack = null;
    emptyMsg = null;
    if (!openTabs.includes(id)) openTabs.push(id);
    collapsed.delete(id);
    saveTreeState();
    notes = [];
    pendingPick = null;
    $('#noteText').value = '';
    $('#pickHint').textContent = '';
    $('#newVerBar').classList.add('hidden');
    // 换项目时把编辑器收掉：抽屉里还是上一个项目的文件，留着只会让人改错东西。
    // 这里不弹「有未保存的改动」——切项目是明确的离开动作，未保存的改动在
    // 编辑器里本来就带着 ● 未保存 的标记，再拦一道反而烦。
    if (typeof closeEditor === 'function') closeEditor(true);
    if (typeof stopTextEdit === 'function') stopTextEdit();
    setView('project');
    renderTree(); renderTabs(); renderStage(); renderNotes(); renderPrompts();
    renderEqBox();
    loadVersions();
    loadNotes();
  }

  /**
   * 选中一个「没建版本线」的文件夹 / 文件，走实时预览。
   * 和 selectProject 的区别：不读快照、没有版本线、不能写批注
   * （批注是挂在某个版本上的，没有版本就无处可挂）。
   */
  /**
   * @param {object} node  要预览的节点
   * @param {object} [opt] opt.keepBoardBack = true 表示这次预览是从文件夹看板点进来的，
   *                       看板状态要留在 boardBack 里，好在工具栏上退回；
   *                       不传（从左侧树直接点）则视为离开看板，清掉退回入口。
   */
  function selectLive(node, opt) {
    liveNode = node;
    current = null;
    renderEqBox();          // 项目已取消选中，右栏那块「股权整理」也得跟着收起来
    dirBoardState = null;
    // 光标落到这个文件所在的目录：看完一份文件、顺手在同一层再建一个，
    // 是最常见的连续动作。不跟着走的话，新建会落回上一次点过的目录。
    if (node && node.kind === 'file' && node.path) cursorDir = normRoot(parentDir(node.path));
    if (!(opt && opt.keepBoardBack)) boardBack = null;
    versions = [];
    curVersion = null; curRel = '';
    notes = [];
    pendingPick = null;
    emptyMsg = null;
    picking = false;
    $('#pickBtn').classList.remove('on');
    compareOn = false;
    $('#compareBtn').classList.remove('on');
    $('#frameWrap').classList.remove('hidden');
    $('#compareWrap').classList.add('hidden');
    $('#newVerBar').classList.add('hidden');
    $('#diffDrawer').classList.add('hidden');
    // 实时预览的节点没有版本线，编辑器在这里无从下手 —— 一律收掉
    if (typeof closeEditor === 'function') closeEditor(true);
    if (typeof stopTextEdit === 'function') stopTextEdit();
    $('#noteText').value = '';
    $('#pickHint').textContent = '';
    setView('project');
    renderTree(); renderTabs(); renderStage(); renderNotes(); renderProps(); renderStatus();
    renderPrompts();
  }

  // ============================================================ 文件夹看板
  //
  // 点一个文件夹，中间先出这一屏：里面列着这个文件夹下**所有能打开的页面**，
  // 点哪条才预览哪条。以前是内部替人挑一个文件打开——同层可能躺着十几份
  // html / md，打开的那个常常不是想要的那个（用户报的就是这个）。
  //
  // **所有文件夹一律走这一屏**：只要目录里有东西可列，就出看板，包括只剩一条
  // 候选的情况。以前「只有一条就直接打开」看着是省了一次点击，实际代价是
  // 「有的文件夹点开是清单、有的是直接预览」，人得记住两种结果，而记住的那
  // 一半还常常是错的。统一之后点任何文件夹的预期都一样：先看清单，再挑。

  const relJoin = (a, b) => [String(a || '').replace(/^\/+|\/+$/g, ''), String(b || '').replace(/^\/+|\/+$/g, '')]
    .filter(Boolean).join('/');

  function boardItemCount(board) { return (board.items || []).length; }

  /** 从看板条目造一个 selectLive 认得的节点 */
  function nodeOfBoardItem(entry, board, item) {
    const token = board.token || entry.token;
    if (item.kind === 'self') {
      return { kind: 'dir', name: entry.name, rel: entry.rel, token, group: entry.group, path: entry.path, counts: entry.counts };
    }
    const rel = relJoin(entry.rel, item.rel);
    const p = `${entry.path.replace(/\/+$/, '')}/${item.rel}`;
    if (item.kind === 'dir') {
      return { kind: 'dir', name: item.name, rel, token, group: entry.group, path: p, counts: item.counts };
    }
    return { kind: 'file', fileKind: item.fileKind || 'other', name: item.name, rel, token, group: entry.group, path: p };
  }

  /**
   * 「这个文件夹本层没有能直接打开的东西」那段说明文字。
   *
   * 必须放在模块作用域：openDirBoard（点空文件夹 / 空看板）和树的点击处理都要用。
   * 原来它写在渲染树那个函数里，openDirBoard 里却在用 —— 一点空文件夹就
   * `containerMsgOf is not defined`，整段说明连同「打开中台看板」按钮一起不见。
   */
  function containerMsgOf(name, what, n) {
    const tail = n
      ? `<br><span>展开它可以看到里面的 ${n} 个文件夹；其中的 html / markdown / 图片将被标记。</span>`
      : '<br><span>该目录为空：没有文件，也没有子文件夹。</span>';
    return `「${escapeHtml(name)}」是一个${what}，本层没有可直接打开的内容。`
      + tail
      + '<div class="empty-act"><button class="mini" id="emptyToBoard">打开中台看板</button></div>';
  }

  /**
   * @param {object} entry 树里点到的那个目录节点
   * @param {object} [opt] opt.keep = 上一次的看板状态：只用来把「过滤词 / 类型 / 排序」
   *                       接到新一次扫描上（点「刷新」时用），不然每刷一次筛选就被清空。
   */
  async function openDirBoard(rawEntry, opt) {
    const entry = rawEntry;
    let board = null;
    try { board = await api('/api/dirboard?path=' + encodeURIComponent(entry.path)); }
    catch (e) { selectLive(entry); return; }
    if (!board || board.error) { clearSelection(containerMsgOf(entry.name, '文件夹', entry.subdirs || 0)); return; }
    const n = boardItemCount(board);
    // 一条都没有：那不是「选」的问题，是这个文件夹里没有页面，回空白说明
    if (!n) { clearSelection(containerMsgOf(entry.name, '文件夹', entry.subdirs || 0)); return; }
    // rel（相对工作区根）以后端算的为准：已登记项目从树上行拿不到可靠的根
    if (typeof board.rel === 'string' && board.rel !== entry.rel) entry.rel = board.rel;
    if (board.token) entry.token = board.token;
    const keep = (opt && opt.keep) || null;
    const kept = { q: (keep && keep.q) || '', kind: (keep && keep.kind) || 'all', sort: (keep && keep.sort) || 'name' };
    dirBoardState = { entry, board, q: kept.q, kind: kept.kind, sort: kept.sort };
    if (!(opt && opt.keep)) boardBack = null;   // 从左侧树点开的：上一层没有可退的看板
    current = null;
    renderEqBox();
    liveNode = null;
    versions = [];
    curVersion = null; curRel = '';
    notes = [];
    emptyMsg = null;
    picking = false;
    $('#pickBtn').classList.remove('on');
    compareOn = false;
    $('#compareBtn').classList.remove('on');
    $('#newVerBar').classList.add('hidden');
    $('#diffDrawer').classList.add('hidden');
    if (typeof closeEditor === 'function') closeEditor(true);
    if (typeof stopTextEdit === 'function') stopTextEdit();
    setView('project');
    renderTree(); renderTabs(); renderStage(); renderNotes(); renderProps(); renderStatus(); renderPrompts();
  }

  /** 看板上的筛选口径：类型互斥，「本层」只在「全部 / 图片」里出现 */
  function boardFilterRows(items, q, kind) {
    return items.filter((x) => {
      const c = x.counts || {};
      if (kind === 'dir') { if (x.kind !== 'dir') return false; }
      else if (kind === 'img') {
        // 图片 / 视频目录：没有页面、靠图库撑起来的那种（资料库的主流）
        if (!!(c.html || c.md) || !(c.image || c.video)) return false;
      }
      else if (kind === 'html') { if (x.kind !== 'file' || x.fileKind !== 'html') return false; }
      else if (kind === 'md') { if (x.kind !== 'file' || x.fileKind !== 'md') return false; }
      if (!q) return true;
      return x.name.toLowerCase().includes(q);
    });
  }

  function boardSortRows(rows, sort) {
    if (sort !== 'recent') return rows;
    const byName = (a, b) => a.name.localeCompare(b.name, 'zh');
    return [...rows].sort((a, b) => {
      const ta = a.mtime || '', tb = b.mtime || '';
      if (!ta && !tb) return byName(a, b);
      if (!ta) return 1;                       // 没有时间的（本层）排在最后
      if (!tb) return -1;
      return tb.localeCompare(ta) || byName(a, b);
    });
  }

  /** 当前筛选条件下会显示出来的行——行号要对着这个数组，点错行比不响应更糟 */
  function boardVisibleRows() {
    if (!dirBoardState) return [];
    const q = (dirBoardState.q || '').trim().toLowerCase();
    return boardSortRows(boardFilterRows(dirBoardState.board.items || [], q, dirBoardState.kind || 'all'), dirBoardState.sort);
  }

  /**
   * 工具栏上的「← 文件夹名」。只在「从看板点进预览之后」出现。
   * 一屏往往有十几条目，点开一个才发现不是要找的那个是常事——
   * 没有退回入口的话，只能回左边把那一层重新点开、再把清单重新看一遍。
   */
  function renderBoardBackBtn() {
    const btn = $('#boardBackBtn');
    if (!btn) return;
    if (!boardBack || dirBoardState) { btn.classList.add('hidden'); return; }  // 人已经站在看板上，不必退给自己
    const nm = (boardBack.board && boardBack.board.name) || (boardBack.entry && boardBack.entry.name) || '看板';
    btn.textContent = `← ${nm}`;
    btn.title = `退回「${nm}」的条目清单`;
    btn.classList.remove('hidden');
  }

  /** 退回看板：把暂存的看板状态重新摆回中间那一屏（连过滤词和排序一起带回来） */
  function backToBoard() {
    if (!boardBack) return;
    dirBoardState = boardBack;
    boardBack = null;
    current = null;
    renderEqBox();
    liveNode = null;
    versions = [];
    curVersion = null; curRel = '';
    notes = [];
    pendingPick = null;
    emptyMsg = null;
    picking = false;
    $('#pickBtn').classList.remove('on');
    compareOn = false;
    $('#compareBtn').classList.remove('on');
    $('#newVerBar').classList.add('hidden');
    $('#diffDrawer').classList.add('hidden');
    if (typeof closeEditor === 'function') closeEditor(true);
    if (typeof stopTextEdit === 'function') stopTextEdit();
    $('#noteText').value = '';
    $('#pickHint').textContent = '';
    setView('project');
    renderTree(); renderTabs(); renderStage(); renderNotes(); renderProps(); renderStatus(); renderPrompts();
  }

  function renderDirBoard() {
    if (!dirBoardState) return;
    const { entry, board } = dirBoardState;
    const q = (dirBoardState.q || '').trim().toLowerCase();
    const kind = dirBoardState.kind || 'all';
    const sort = dirBoardState.sort || 'name';
    const all = board.items || [];
    const rows = boardVisibleRows();

    const badge = (it) => {
      if (it.kind === 'self') return '<span class="db-badge self">本层</span>';
      const c = it.counts || {};
      if (it.kind === 'dir' && !c.html && !c.md && (c.image || c.video)) return '<span class="db-badge pic">图片</span>';
      if (it.kind === 'dir') return '<span class="db-badge dir">文件夹</span>';
      return `<span class="db-badge file k-${it.fileKind || 'other'}">${it.fileKind === 'md' ? 'Markdown' : it.fileKind === 'html' ? 'HTML' : '文件'}</span>`;
    };
    const metaOf = (it) => {
      const c = it.counts || {};
      const bits = [];
      if (c.html) bits.push(`${c.html} 个 HTML`);
      if (c.md) bits.push(`${c.md} 个 Markdown`);
      if (c.image) bits.push(`${c.image} 张图片`);
      if (c.video) bits.push(`${c.video} 段视频`);
      if (!bits.length && it.filesTotal) bits.push(`${it.filesTotal} 个文件`);
      if (it.kind === 'dir' && it.subdirs) bits.push(`${it.subdirs} 个子文件夹`);
      if (it.kind === 'dir' && it.entry) bits.push(`入口 ${escapeHtml(it.entry)}`);
      if (it.mtime) bits.push(agoStr(it.mtime));
      return bits.join(' · ');
    };

    const list = rows.length ? rows.map((it, i) => {
      const c = it.counts || {};
      const pic = it.kind === 'dir' && !c.html && !c.md && (c.image || c.video);
      return `
      <div class="db-row" data-dbi="${i}">
        <span class="db-icon">${it.kind === 'dir' ? (pic ? '▦' : '▣') : it.fileKind === 'md' ? 'M' : 'H'}</span>
        <span class="db-main">
          <span class="db-name">${escapeHtml(it.name)}</span>
          <span class="db-meta">${metaOf(it)}</span>
        </span>
        ${badge(it)}
        <button class="mini primary-ghost" data-dbopen="${i}">预览</button>
      </div>`;
    }).join('')
      : `<div class="db-empty">${all.length ? '没有匹配的条目。换个词，或者把上面的类型切回「全部」。' : '这个文件夹里没有可打开的页面。'}</div>`;

    // 每一类的条数写在按钮上：点了才知道「HTML 只有 2 个」这种事，
    // 比点完发现空空如也更省事。
    const cnt = (k) => boardFilterRows(all, q, k).length;
    const seg = (id, opts, cur) => `<div class="db-seg" id="${id}">` + opts.map((o) => `
      <button data-v="${o.v}" class="${o.v === cur ? 'on' : ''}" title="${o.t || o.label}">${o.label}${o.n == null ? '' : `<span class="db-n">${o.n}</span>`}</button>`).join('') + '</div>';

    $('#dirBoard').innerHTML = `
      <div class="db-head">
        <div class="db-title">${escapeHtml(board.name || entry.name)}
          <span class="db-count">${rows.length === all.length ? `${all.length} 个条目` : `${rows.length} / ${all.length} 个条目`}</span>
          ${board.truncated ? '<span class="db-count warn">（已达上限，仅列前若干条）</span>' : ''}
        </div>
        <div class="db-path" title="${escapeHtml(board.path || entry.path)}">${escapeHtml(board.path || entry.path)}</div>
        <div class="db-tools">
          <input id="dbFilter" class="db-filter" placeholder="过滤名称…（回车打开第一条）" />
          ${seg('dbKind', [
            { v: 'all', label: '全部', n: cnt('all'), t: '文件夹与文件一起列' },
            { v: 'dir', label: '文件夹', n: cnt('dir'), t: '只看子项目文件夹' },
            { v: 'img', label: '图片', n: cnt('img'), t: '只看靠图片 / 视频撑起来的目录' },
            { v: 'html', label: 'HTML', n: cnt('html'), t: '只看本层的网页' },
            { v: 'md', label: 'Markdown', n: cnt('md'), t: '只看本层的文档' },
          ], kind)}
          ${seg('dbSort', [
            { v: 'name', label: '按名称', t: '按名称排列' },
            { v: 'recent', label: '按改动时间', t: '最近改过的排在前面' },
          ], sort)}
          <button class="mini" id="dbRefresh" title="重新扫描这个文件夹（目录里新加了东西时用）">刷新</button>
          <button class="mini" id="dbClose" title="收起看板">关闭</button>
        </div>
      </div>
      <div class="db-list">${list}</div>
      <div class="db-foot">点任意一条打开预览；这时两侧仍是「查看的状态」，不会替你改动目录里的任何文件。</div>`;

    $$('#dirBoard [data-dbi]').forEach((el) => {
      el.onclick = () => previewBoardItem(el.dataset.dbi);
    });
    $$('#dirBoard [data-dbopen]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); previewBoardItem(el.dataset.dbopen); };
    });
    // 整块重绘会打断输入焦点，所以改完状态要把光标放回原处、并接着上一次的位置
    const refocus = (id, selStart) => {
      const again = $(id);
      if (!again) return;
      again.focus();
      try { if (selStart != null) again.setSelectionRange(selStart, selStart); } catch (_) {}
    };
    const fil = $('#dbFilter');
    if (fil) {
      fil.oninput = () => {
        dirBoardState.q = fil.value || '';
        const at = fil.selectionStart;
        renderDirBoard();
        refocus('#dbFilter', at);
      };
      fil.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); previewBoardItem(0); }        // 回车 = 打开第一条
        else if (e.key === 'Escape') { e.preventDefault(); fil.value = ''; fil.oninput(); }
      };
    }
    $$('#dbKind button').forEach((b) => {
      b.onclick = () => { dirBoardState.kind = b.dataset.v; renderDirBoard(); };
    });
    $$('#dbSort button').forEach((b) => {
      b.onclick = () => { dirBoardState.sort = b.dataset.v; renderDirBoard(); };
    });
    const ref = $('#dbRefresh');
    if (ref) ref.onclick = async () => {
      const { entry } = dirBoardState;
      ref.disabled = true; ref.textContent = '扫描中…';
      await openDirBoard(entry, { keep: dirBoardState });
    };
    const closer = $('#dbClose');
    if (closer) closer.onclick = () => { dirBoardState = null; boardBack = null; renderStage(); };
  }

  function previewBoardItem(idx) {
    if (!dirBoardState) return;
    const { entry, board } = dirBoardState;
    const rows = boardVisibleRows();
    const it = rows[Number(idx)];
    if (!it) return;
    // 看板状态先交给 boardBack，工具栏上就能退回这一层；
    // selectLive 默认会清掉它，所以这里必须显式说「这次是从看板点进来的」。
    boardBack = dirBoardState;
    // 已登记项目的「本层」= 版本预览（带版本线 / 批注 / 发布），
    // 其余条目是目录里的真文件，走实时预览。
    if (it.kind === 'self' && entry.projectId) {
      cursorDir = entry.path;   // 「本层」就是这一层，新建落这儿
      selectProject(entry.projectId, { keepBoardBack: true });
      return;
    }
    const node = nodeOfBoardItem(entry, board, it);
    // 光标跟着人走：点进子目录就落到子目录，点开文件就停在它所在的那层。
    // 没有这一步的话，从看板点开文件后 dirBoardState 被清空，下一次新建
    // 就悄悄退回项目根了。
    cursorDir = node.kind === 'dir' ? node.path : entry.path;
    selectLive(node, { keepBoardBack: true });
  }

  /**
   * 把当前实时预览的文件夹导入成项目——从此它就有版本线、能被监听、能写批注。
   * 侧栏树是按真实目录渲染的，所以「看到一个新文件夹」和「给它建版本线」
   * 应该是相邻的两个动作，不该逼用户回去重开导入面板再扫一遍。
   */
  async function trackLiveNode() {
    if (!liveNode || liveNode.kind !== 'dir') return;
    const node = liveNode;
    let d = null;
    try {
      d = await api('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: node.name, path: node.path, group: node.group || null }),
      });
    } catch (e) { return toast('导入失败：' + e.message); }
    if (!d || d.error) return toast('导入失败：' + ((d && d.error) || '未知错误'));
    await loadProjects();
    if (d.project) selectProject(d.project.id);
    toast('已建版本线：' + node.name);
  }

  /**
   * 清空当前选择，中间回到空白画面。
   * 点分组 / 目录这类「灰色、本身没有页面」的行时用——否则中间会一直停在上一个
   * 项目的预览上，看着像「点了没反应」，也容易让人以为那个页面就是刚点的东西。
   * msg 是空白画面里要说的话；不传就按有没有项目给默认提示。
   */
  function clearSelection(msg) {
    current = null;
    renderEqBox();
    liveNode = null;
    dirBoardState = null;
    boardBack = null;
    versions = [];
    curVersion = null; curRel = '';
    notes = [];
    pendingPick = null;
    emptyMsg = msg || null;
    // 顺手退出「点选元素 / 并排对比」这两个只在有页面时才有意义的模式
    picking = false;
    $('#pickBtn').classList.remove('on');
    compareOn = false;
    $('#compareBtn').classList.remove('on');
    $('#frameWrap').classList.remove('hidden');
    $('#compareWrap').classList.add('hidden');
    $('#newVerBar').classList.add('hidden');
    $('#newVerBar').dataset.v = '';
    $('#diffDrawer').classList.add('hidden');
    $('#frame').src = 'about:blank';
    $('#frameA').src = 'about:blank';
    $('#frameB').src = 'about:blank';
    $('#noteText').value = '';
    $('#pickHint').textContent = '';
    // 已经在看板上就别把人拽走——看板本身就是「没有具体页面」的那一屏；
    // 在项目视图下才清成空白，与「选中一个项目」对称。
    if (view !== 'board') setView('project');
    renderTree(); renderTabs(); renderStage(); renderNotes(); renderProps(); renderStatus();
    renderPrompts();
  }

  /**
   * 切视图。返回 false = 那个视图的插件被关掉了，没跳成——
   * 调用方需要知道这件事（比如看板上点热力格子：跳不过去就别再开那天的日记）。
   */
  function switchView(v) {
    // 插件关着还往那边跳（看板格子跳日历、空状态里的「去写日记」这类），
    // 直接静默不跳会像「点了没反应」，所以给一句话再退回去。
    const owner = pluginForView(v);
    if (owner && !plugOn(owner.id)) {
      toast(`「${owner.name}」插件已关闭，可在 设置 → 插件 中启用`);
      return false;
    }
    view = v;
    applyView();
    return true;
  }
  function setView(v) { view = v; applyView(); }

  function applyView() {
    // 兜底：手上这个视图的插件刚好被关掉了（或者启动时读到「上次停在日历」，
    // 而日历已经关了），退回项目详情。放在这里而不是各处调用点上，
    // 是因为「谁把 view 设成了这个值」有七八个入口，堵源头堵不完。
    const owner = pluginForView(view);
    if (owner && !plugOn(owner.id)) view = 'project';

    // 离开日历前先把没落盘的日记补存掉：自动保存是防抖的，
    // 直接切视图会把它掐掉，用户会以为「我明明写了」。
    if (view !== 'calendar' && typeof NT !== 'undefined' && NT.dayTimer) {
      clearTimeout(NT.dayTimer);
      NT.dayTimer = null;
      saveDay(false);
    }
    $('#viewProject').classList.toggle('hidden', view !== 'project');
    // 离开项目详情就别再让预览停在「可编辑」状态：人已经去看别的了，
    // 回来时页面上还挂着一圈蓝框、点哪儿都能改字，会莫名其妙。
    if (view !== 'project' && typeof stopTextEdit === 'function') stopTextEdit();
    $('#viewBoard').classList.toggle('hidden', view !== 'board');
    $('#viewSettings').classList.toggle('hidden', view !== 'settings');
    $('#viewCalendar').classList.toggle('hidden', view !== 'calendar');
    $('#viewNotes').classList.toggle('hidden', view !== 'notes');
    $('#viewPlanner').classList.toggle('hidden', view !== 'planner');
    $('#viewDevlog').classList.toggle('hidden', view !== 'devlog');
    $('#viewQuota').classList.toggle('hidden', view !== 'quota');
    $('#viewLtask').classList.toggle('hidden', view !== 'ltask');
    $('#viewAi').classList.toggle('hidden', view !== 'ai');
    $('#viewJournal').classList.toggle('hidden', view !== 'journal');
    // 设置是整屏的东西；日历、笔记、开发日志、每日额度、长期任务也一样 —— 它们要的是横向空间，
    // 侧栏树和右侧属性面板在这几个视图里只是噪声。
    document.body.classList.toggle('set-mode',
      view === 'settings' || view === 'calendar' || view === 'notes'
      || view === 'devlog' || view === 'quota' || view === 'ltask' || view === 'ai'
      || view === 'journal');
    // 仪表盘要一整屏：右侧那块「当前项目属性」在这儿只会把图挤窄
    document.body.classList.toggle('live-board', view === 'board' && boardTemplate() === 'live');
    // 项目日程要的是整块横向空间：七列格子，少一列就有一个项目名被截断
    document.body.classList.toggle('planner-mode', view === 'planner');
    $$('.rail-btn[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
    if (view === 'settings') renderSettings();
    else if (view === 'board') { applyBoardTemplate(); loadBoard(); }
    else if (view === 'planner') applyPlanner();
    else if (view === 'calendar') renderCalendar();
    else if (view === 'devlog') dlBoot();
    else if (view === 'quota') qpBoot();
    else if (view === 'ltask') ltBoot();
    else if (view === 'ai') aiBoot();
    else if (view === 'journal') jnBoot();
    else if (view === 'notes') loadNotesView();
    else renderProps();
    renderStatus();
  }

  // ============================================================ ① 侧栏树

  function projNodeHtml(p, label, indent) {
    const isCur = current && current.id === p.id;
    // 「光标」：最后点过的那一行。侧栏新建按钮的落点就是它，所以要让人看得见。
    // 和 isCur 不是一回事——isCur 是「正在看这个项目的版本」，光标只是「站在这个目录里」。
    const cursorHere = !!cursorDir && normRoot(cursorDir) === normRoot(p.path);
    // 展开状态走 fsOpen（按真实路径），跟普通目录节点同一套。
    //
    // 这里以前挂的是版本线（v1 / v2 / …），结果是「项目里好像真的有 v1 到 v7
    // 这些文件夹」——快照不是磁盘上的文件，混进目录树会骗人。现在左边一律只
    // 反映磁盘此刻长什么样，版本整体挪到右栏「版本线」。
    const open = fsOpen.has(p.path);
    const alarm = p.pendingNotes;
    return `
      <div class="tree-node proj ${isCur ? 'on' : ''}${cursorHere ? ' cur' : ''}" data-id="${p.id}" style="--indent:${indent}">
        <div class="trow">
          <span class="caret" data-caret="pfs:${escapeHtml(p.path)}">${open ? '▾' : '▸'}</span>
          <span class="ticon">▣</span>
          <span class="tname" title="${escapeHtml(p.path)}">${escapeHtml(label || p.name)}</span>
          <span class="tmeta">${alarm ? `<span class="c-add">✎${alarm}</span>` : ''}${p.versionCount}</span>
          <button class="tdel" data-del="${p.id}" title="移除导入">✕</button>
        </div>
        ${open ? `<div class="tchildren" style="--indent:${indent + 1}">${projKidsHtml(p, indent + 1)}</div>` : ''}
      </div>`;
  }

  /**
   * 项目行下面挂什么：这个文件夹里真实的内容。
   *
   * 和 fsDirRowHtml 的差别只有「外层那个行是项目行」——它带版本数、点它是选中
   * 项目看快照预览，而不是把这一层当普通目录实时预览。里面该列出什么，
   * 完全按磁盘来，跟工作区里的普通目录一个口径。
   */
  function projKidsHtml(p, indent) {
    if (fsLoading.has(p.path)) return '<div class="tnote">读取中…</div>';
    const cached = fsCache.get(p.path);
    if (!cached) { ensureFs(p.path); return '<div class="tnote">读取中…</div>'; }
    if (cached.error) return `<div class="tnote">无法读取：${escapeHtml(cached.error)}</div>`;
    // cached.root 是服务端认定的工作区根，拿它当 group，
    // 这样里面「建版本线 / 导入」时归属不会算错。
    const html = fsChildrenHtml(cached, indent, cached.token, cached.root || p.group || '');
    return html || '<div class="tnote">这个文件夹里没有可显示的内容。</div>';
  }

  // --------------------------------------------- 工作区：按真实目录渲染
  //
  // 需求原话：「里面很多文件夹都没有显示……每个文件夹都应该显示出来」。
  // 所以工作区节点下面不再只列已导入的项目，而是**按需把真实目录拉下来**：
  //   - 所有文件夹都出现，包括空的（空文件夹也得看得见）
  //   - 文件**全都出现**：html / markdown / 图片能直接预览；
  //     pdf / mp4 等（kind:'other'）图标用 ▪、点了原样打开——
  //     只列能显示的曾让一整夹年报 PDF 看起来像「什么都没检测到」
  //   - 已经建过版本线的文件夹仍旧走「项目行」，带版本线
  //   - 其余文件夹 / 文件点了走**实时预览**（直接读真实目录，不经过快照）
  //
  // 工作区节点默认展开（只拉它自己那一层），里面的子目录默认折叠——
  // 一个工作区动辄几十个子目录，全展开会瞬间打出一堆请求。

  const fsIndex = new Map();   // 绝对路径 -> 这一帧渲染时记下的条目信息（点击时要用）
  // 这一帧里「已经作为项目行出现在树里」的项目 id。
  // 用它算「深层已导入项目」小节该补哪些——展开了那一层之后，项目就地出现，
  // 小节里就不该再列一遍（否则同一个项目会在树里出现两次）。
  const renderSeen = new Set();
  // 「深层已导入项目」小节默认是收起的——它是个补充说明，不该一进来就抢主树的注意力。
  // 用独立的集合表示「展开」：collapsed 那套是「默认展开、记下收起的」，语义正好相反，
  // 混用会让默认状态反过来（踩过）。
  const deepOpen = new Set();

  // --------------------------------------------- 展开状态：默认收起 + 记住上次
  //
  // 需求原话：「打开时应该默认收起，并记住上次状态，不要一打开全部都是展开的」。
  // 三个集合在启动时都是空的 = 「文件夹全收起」，之后每次变动往 localStorage 写一份，
  // 下次打开照着还原。没写过（首次运行 / 关掉了记忆）= 干净的收起状态。
  //
  // 存的是**绝对路径 / 项目 id / 分组名**，不是 DOM 位置：目录被删掉、工作区被移除之后，
  // 多出来的那些项匹配不到任何一行，自然失效，不用特地清理。
  const TREE_LS = 'demonotes.tree.v1';
  let treeSaveTimer = null;

  /** 记不记住展开状态（设置里可关；关掉时清空已存的那份） */
  const treeRememberOn = () => !(settings && settings.config && settings.config.rememberTree === false);

  function loadTreeState() {
    if (!treeRememberOn()) return;
    try {
      const d = JSON.parse(localStorage.getItem(TREE_LS) || 'null');
      if (!d) return;
      for (const p of d.fsOpen || []) if (typeof p === 'string') fsOpen.add(p);
      for (const k of d.collapsed || []) if (typeof k === 'string') collapsed.add(k);
      for (const k of d.deepOpen || []) if (typeof k === 'string') deepOpen.add(k);
    } catch (_) { /* 存坏了就当没存过，别让一棵树打不开软件 */ }
  }

  function saveTreeState() {
    if (!treeRememberOn()) return;
    clearTimeout(treeSaveTimer);
    // 防抖：一路展开会连着改几百次，没必要每次都序列化一遍
    treeSaveTimer = setTimeout(() => {
      try {
        localStorage.setItem(TREE_LS, JSON.stringify({
          fsOpen: [...fsOpen].slice(-1500),
          collapsed: [...collapsed].slice(-600),
          deepOpen: [...deepOpen].slice(-300),
        }));
      } catch (_) {}
    }, 400);
  }

  function clearTreeState() {
    clearTimeout(treeSaveTimer);
    try { localStorage.removeItem(TREE_LS); } catch (_) {}
  }

  // 点箭头到底是「只开这一层」还是「一路铺到底」。
  // v0.9.3 为了「二级点不开」改成了一路铺到底，但那样一点就把整棵子树摊开，
  // 看着就是「一打开全都展开了」——所以默认改回只开一层，想要铺到底的在设置里打开。
  const expandDeep = () => !!(settings && settings.config && settings.config.treeExpand === 'all');

  /** 收起一个目录：连同它下面所有已经展开的子目录一起收掉 */
  function collapseSubtree(abs) {
    const base = String(abs).replace(/\/+$/, '');
    const pfx = base + '/';
    fsOpen.delete(base);
    for (const p of [...fsOpen]) if (p.startsWith(pfx)) fsOpen.delete(p);
  }

  /** 展开一个目录（按设置决定开一层还是铺到底），完事重画 */
  function openDir(abs) {
    fsOpen.add(abs);
    saveTreeState();
    if (expandDeep()) {
      expandSubtree(abs, { n: EXPAND_BUDGET }).then(() => { saveTreeState(); renderTree(); });
    } else {
      ensureFs(abs).then(() => renderTree());
    }
  }

  function closeDir(abs) {
    collapseSubtree(abs);
    saveTreeState();
    renderTree();
  }

  /** 一键收干净：全收起 + 把记住的那份也清掉 */
  function collapseAllTree() {
    fsOpen.clear();
    collapsed.clear();
    deepOpen.clear();
    clearTreeState();
    renderTree();
  }

  /**
   * 把整棵树的缓存丢掉重拉。
   * 「隐藏清单」是在服务端过滤的，缓存里那份列表已经是被筛过的——不清掉的话，
   * 就算把隐藏取消了，界面上也不会重新长出那一行。
   */
  function refreshTreeAll() {
    fsCache.clear();
    renderTree();
  }

  // --------------------------------------------- 树与磁盘的自动同步
  //
  // 需求原话：「文件夹里的文件在左边也要显示出来，现在大量缺失」。
  // 排查结论：接口 /api/tree 返回的清单和磁盘逐一比对**并不缺**（忽略的只有
  // ._ / .DS_Store 这类系统垃圾），缺的观感来自前端这层 fsCache——
  // 往文件夹里新拷 / 删除文件后，左侧树纹丝不动，直到手动刷新。
  // watcher 只挂在已导入项目上、且只服务收版，工作区目录的增删没人通知前端。
  //
  // 解法：轮询「当前可见的目录」（已展开的 + 项目行 + 工作区根），拉最新清单、
  // 和缓存比对，有差异才更新重画——没变化时零重绘。窗口切回前台时立即同步一次，
  // 覆盖「在 Finder / 编辑器里改完切回来看」这个最高频场景。
  function fsListingSig(d) {
    return JSON.stringify([
      (d.dirs || []).map((x) => [x.path, x.filesTotal, x.subdirs]),
      (d.files || []).map((x) => [x.path, x.mtime, x.size]),
    ]);
  }
  async function revalidateFs(abs) {
    let d;
    try { d = await api(`/api/tree?path=${encodeURIComponent(abs)}`); }
    catch (_) { return; }               // 网络抖动/盘没醒：保持现状，下一轮再试
    if (!d || d.error) return;
    const old = fsCache.get(abs);
    // 失败过的条目（error 占位）一律替换；正常条目签名没变就不动，避免无谓重绘
    if (old && !old.error && fsListingSig(old) === fsListingSig(d)) return;
    fsCache.set(abs, d);
    renderTree();
  }
  function pollTree() {
    if (document.hidden) return;
    const targets = new Set(fsOpen);
    for (const p of projects) {
      targets.add(p.path);
      if (p.group) targets.add(p.group);
    }
    for (const t of targets) revalidateFs(t);
  }
  setInterval(pollTree, 10000);
  window.addEventListener('focus', pollTree);

  /**
   * 拉某个目录的子项。加载中是异步的，期间先显示「读取中」。
   * **总是返回 Promise**，递归展开要靠它 await。
   *
   * 顺序很讲究：`fsPromises` 必须**在 renderTree 之前**导入。
   * renderTree 里碰到「已展开但还没缓存」的目录会再调一次 ensureFs，
   * 要是这时还没导入，就会 renderTree → ensureFs → renderTree 一路递归，直接爆栈
   * （试过，浏览器只报一句 "Maximum call stack size exceeded"，树整片白掉）。
   */
  const fsPromises = new Map();
  function ensureFs(abs) {
    if (fsCache.has(abs)) return Promise.resolve();
    if (fsPromises.has(abs)) return fsPromises.get(abs);
    const p = api(`/api/tree?path=${encodeURIComponent(abs)}`)
      .then((d) => {
        fsCache.set(abs, (d && !d.error)
          ? d
          : { dirs: [], files: [], counts: { html: 0, md: 0, image: 0 }, error: (d && d.error) || '读取失败' });
      })
      .catch((e) => {
        fsCache.set(abs, { dirs: [], files: [], counts: { html: 0, md: 0, image: 0 }, error: e.message });
      })
      .finally(() => { fsLoading.delete(abs); fsPromises.delete(abs); renderTree(); });
    fsPromises.set(abs, p);
    fsLoading.add(abs);
    renderTree();
    return p;
  }

  // 一次展开最多开这么多目录。纯粹是安全阀：正常项目几十个，真有上万个文件夹的
  // 那种病态目录也不至于点一下就把页面拖死。
  const EXPAND_BUDGET = 300;

  /**
   * 递归展开：点一个箭头，把它下面的文件夹**一路铺到底**。
   *
   * 为什么不是「一次只开一层」：那样每进一层都要再点一次，路径一深就烦；
   * 用户的原话是「文件夹只能打开一级，二级点不开，应该设置成能一直打开」。
   *
   * 为什么不用「只开 N 层」：卡层数会留下够不着的死角——刚好卡在边界那一层的
   * 子文件夹里如果只有文件、没有更深一层，它就没有箭头（点了没东西），
   * 深度又已经用完，里面的文件就永远露不出来，等于把老毛病挪了个位置。
   * 现在改成「一路开到底 + 总数设上限」，不会再出现看得见却打不开的文件夹。
   *
   * 顺带把**只有文件的叶子目录**也开掉（它们同样没有箭头），否则文件和用户之间
   * 永远隔着一层点不开的目录。空目录（无子目录也无文件）跳过——它连箭头都没有。
   */
  // 同一时刻最多几个 /api/tree 在飞。一路 await 串行的话，300 个目录要 8 秒以上
  // （本机每次往返也都是几十毫秒），6 路并发能把这段压到 1 秒量级，
  // 又不会一口气甩几百个请求把本地服务打满。
  const EXPAND_CONCURRENCY = 6;

  async function expandSubtree(abs, budget) {
    // 逐层推进（BFS）而不是一路递归到底：
    // 同层可以并发拉取，深度也不会把调用栈压出问题。
    let level = [abs];
    while (level.length && budget.n > 0) {
      beginTreeBatch();          // 这一层的重画合并成一次（层结束就画，用户立刻看到进展）
      let next = [];
      try {
        for (let i = 0; i < level.length; i += EXPAND_CONCURRENCY) {
          await Promise.all(level.slice(i, i + EXPAND_CONCURRENCY).map((d) => ensureFs(d)));
        }
        for (const dir of level) {
          const cached = fsCache.get(dir);
          if (!cached || cached.error) continue;
          for (const d of cached.dirs || []) {
            if (budget.n <= 0) break;
            const hasSub = (d.subdirs || 0) > 0;
            if (fsOpen.has(d.path)) {        // 之前就开着：接着往下走，但不再算额度
              if (hasSub) next.push(d.path);
              continue;
            }
            // filesTotal 含打不开预览的文件：只有年报 PDF 的文件夹也算「有东西」
            const hasFiles = viewableCount(d.counts) > 0 || (d.filesTotal || 0) > 0;
            if (!hasSub && !hasFiles) continue;  // 空目录：没有箭头，开了也看不到东西
            fsOpen.add(d.path);
            budget.n--;
            if (hasSub) next.push(d.path);
          }
        }
      } finally {
        endTreeBatch();
      }
      level = next;
    }
  }

  function fsFileRowHtml(f, indent) {
    // ▪ = 打不开预览页的文件（pdf / mp4 / 压缩包…）。照样列、照样点：
    // 预览服务按原样下发，浏览器能看 pdf、播 mp4。以前这里直接不列，
    // 一整个文件夹的年报看起来就像「什么都没检测到」。
    const icon = f.kind === 'image' ? '▣' : f.kind === 'md' ? 'M' : f.kind === 'other' ? '▪' : 'H';
    const sel = (liveNode && liveNode.path === f.path) ? ' on' : '';
    fsIndex.set(f.path, {
      kind: 'file', fileKind: f.kind, name: f.name, rel: f.rel,
      token: f.token, group: f.group, path: f.path,
    });
    return `
      <div class="tree-node file k-${f.kind}${sel}" style="--indent:${indent}">
        <div class="trow" data-fsfile="${escapeHtml(f.path)}" title="${escapeHtml(f.path)}">
          <span class="caret"></span>
          <span class="ticon">${icon}</span>
          <span class="tname">${escapeHtml(f.name)}</span>
          <span class="tmeta"></span>
          <button class="tdel" data-fsdel="${escapeHtml(f.path)}" title="删除 / 隐藏">✕</button>
        </div>
      </div>`;
  }

  function fsDirRowHtml(d, indent, token, group) {
    const open = fsOpen.has(d.path);
    const counts = d.counts || { html: 0, md: 0, image: 0 };
    const n = viewableCount(counts);
    const subdirs = typeof d.subdirs === 'number' ? d.subdirs : 0;
    // filesTotal 含打不开预览的文件（pdf 之类）——有它们就不算「空」
    const otherN = Math.max((d.filesTotal || 0) - n, 0);
    const empty = !n && !subdirs && !otherN;
    const sel = (liveNode && liveNode.kind === 'dir' && liveNode.path === d.path) ? ' on' : '';
    // 光标行（侧栏新建的落点）。空文件夹也要能看出来——那种目录点进去只有一句
    // 「本层没有可直接打开的内容」，除了这条竖线没有任何东西告诉人落点变了。
    const cur = cursorDir && normRoot(cursorDir) === normRoot(d.path) ? ' cur' : '';

    fsIndex.set(d.path, {
      kind: 'dir', name: d.name, rel: d.rel, token, group, counts, subdirs, path: d.path,
    });

    let children = '';
    if (open) {
      if (fsLoading.has(d.path)) children = '<div class="tnote">读取中…</div>';
      else {
        const cached = fsCache.get(d.path);
        if (!cached) { children = ''; ensureFs(d.path); }
        else if (cached.error) children = `<div class="tnote">无法读取：${escapeHtml(cached.error)}</div>`;
        else children = fsChildrenHtml(cached, indent + 1, cached.token || token, group);
      }
    }

    // 折叠箭头：**有子目录、有文件（含打不开预览的）**就得有。
    // 之前只数「可显示文件」——一整个文件夹的年报 PDF 既没有箭头又显示「空」，
    // 看起来像这个文件夹没被检测到（用户报的就是这个）。
    const canOpen = subdirs > 0 || n > 0 || (d.filesTotal || 0) > 0;
    const caret = canOpen
      ? `<span class="caret" data-fscaret="${escapeHtml(d.path)}" title="${open ? '收起' : '展开'}">${open ? '▾' : '▸'}</span>`
      : '<span class="caret"></span>';
    // 图标区分四态：能预览 ▣ / 只有子目录或打不开的文件 ▤ / 空的 ·，扫一眼就知道哪个能打开。
    const icon = n ? '▣' : (subdirs || otherN) ? '▤' : '·';

    return `
      <div class="tree-node dir${n ? ' viewable' : ''}${empty ? ' empty' : ''}${sel}${cur}" style="--indent:${indent}">
        <div class="trow" data-fsdir="${escapeHtml(d.path)}" title="${escapeHtml(d.path)}">
          ${caret}
          <span class="ticon">${icon}</span>
          <span class="tname">${escapeHtml(d.name)}</span>
          <span class="tmeta">${n || ''}</span>
          <button class="tdel" data-fsdel="${escapeHtml(d.path)}" title="删除 / 隐藏">✕</button>
        </div>
        ${children}
      </div>`;
  }

  /**
   * 渲染一层的子项。
   * 已导入项目的行渲染时会往 renderSeen 里记账，renderTree 用它算「深层已导入项目」。
   */
  function fsChildrenHtml(listing, indent, token, group) {
    const byPath = new Map();
    for (const p of projects) byPath.set(p.path, p);

    let html = '';
    for (const d of listing.dirs || []) {
      const p = byPath.get(d.path);
      if (p) {
        renderSeen.add(p.id);
        html += projNodeHtml(p, d.name, indent);
      } else {
        html += fsDirRowHtml(d, indent, token, group);
      }
    }
    for (const f of listing.files || []) {
      html += fsFileRowHtml({ ...f, token, group }, indent);
    }
    return html;
  }

  // 批量展开期间先别一有动静就重画。
  // 原因：渲染一次的代价是「把整棵树重新拼一遍 HTML」——目录一多就是几百行、
  // 上千个节点。递归展开会连续拉几十上百个目录，若每拉完一个就整树重画一次，
  // 光是重画就能吃掉好几秒（实测 300 个目录：不批处理 8.5s，按层批处理 1s 出头），
  // 而且用户根本看不到中间那些帧。这里改成「一层画一次」。
  let treeBatch = 0;
  let treeDirty = false;
  function beginTreeBatch() { treeBatch++; }
  function endTreeBatch() {
    treeBatch--;
    if (treeBatch <= 0) { treeBatch = 0; if (treeDirty) { treeDirty = false; renderTreeNow(); } }
  }
  function renderTree() {
    if (treeBatch > 0) { treeDirty = true; return; }
    renderTreeNow();
  }

  function renderTreeNow() {
    fsIndex.clear();    // 每一帧重建：点击时靠它把 DOM 上的路径还原成条目信息
    renderSeen.clear(); // 同上：记录这一帧哪些项目行已经画出来了
    if (!projects.length) {
      $('#tree').innerHTML = '<div class="props-empty" style="padding:12px">还没有项目。<br>点击左下角 ＋，导入一个 agent 工作目录。</div>';
      $('#sideCount').textContent = '';
      return;
    }
    $('#sideCount').textContent = projects.length + ' 个';

    // 有 group 的收进「工作区」，没 group 的照旧平铺
    const groups = new Map();
    const loose = [];
    for (const p of projects) {
      if (p.group) {
        if (!groups.has(p.group)) groups.set(p.group, []);
        groups.get(p.group).push(p);
      } else {
        loose.push(p);
      }
    }
    loose.sort((a, b) => String(a.name).localeCompare(String(b.name)));

    // 工作区节点本身也可能被登记成项目（早期「新建落工作根目录」会自动登记）。
    // 那样同一目录在树里出现两次：一次项目行、一次工作区节点。只留工作区节点。
    const groupKeys = new Set([...groups.keys()].map((g) => normRoot(g)));
    const flat = loose.filter((p) => !groupKeys.has(normRoot(p.path)));

    let html = flat.map((p) => projNodeHtml(p, p.name, 0)).join('');

    for (const g of [...groups.keys()].sort()) {
      const list = groups.get(g);
      const open = !collapsed.has('g:' + g);
      const gname = g.split(/[\\/]/).filter(Boolean).pop() || g;
      let inner = '';
      if (open) {
        const cached = fsCache.get(g);
        if (!cached) { inner = '<div class="tnote">读取中…</div>'; ensureFs(g); }
        else if (cached.error) {
          // 目录本身读不到（权限 / 已被删掉）时别把树清空——
          // 退回「只列已导入项目」，至少还能用。
          inner = `<div class="tnote">无法读取目录：${escapeHtml(cached.error)}</div>`
            + list.map((p) => projNodeHtml(p, p.name, 1)).join('');
        } else {
          inner = fsChildrenHtml(cached, 1, cached.token, g);
          if (!inner) inner = '<div class="tnote">这个工作区里没有可显示的内容。</div>';
          // 导入在更深层目录里的项目，不展开那一层就看不到。
          // 单独收在一个默认折叠的小节里，保证「导入过的东西不会凭空消失」；
          // 一旦那一层被展开、项目行已经就地画出来了，就从小节里去掉，避免同一个项目出现两次。
          const deep = list.filter((p) => !renderSeen.has(p.id));
          if (deep.length) {
            const dOpen = deepOpen.has(g);
            inner += `
              <div class="tree-node deep" style="--indent:1">
                <div class="trow" data-deep="${escapeHtml(g)}">
                  <span class="caret">${dOpen ? '▾' : '▸'}</span>
                  <span class="ticon">▣</span>
                  <span class="tname">深层已导入项目</span>
                  <span class="tmeta">${deep.length}</span>
                </div>
                ${dOpen ? deep.map((p) => projNodeHtml(p, p.name, 2)).join('') : ''}
              </div>`;
          }
        }
      }
      html += `
        <div class="tree-node group" style="--indent:0">
          <div class="trow" data-group="${escapeHtml(g)}" title="${escapeHtml(g)}">
            <span class="caret" data-gcaret="${escapeHtml(g)}">${open ? '▾' : '▸'}</span>
            <span class="ticon g">▤</span>
            <span class="tname">${escapeHtml(gname)}</span>
            <span class="tmeta">${list.length}</span>
          </div>
          ${open ? inner : ''}
        </div>`;
    }

    $('#tree').innerHTML = html;
    bindTree();
  }

  function bindTree() {
    $$('#tree .tree-node.proj > .trow').forEach((row) => {
      row.onclick = (e) => {
        if (e.target.dataset.del || e.target.dataset.caret) return;
        const id = row.parentElement.dataset.id;
        const p = projects.find((x) => x.id === id);
        if (!p) return;
        // 点项目同样先出看板：项目目录里往往不止一个页面（index + 若干 md +
        // 子项目文件夹），直接把入口页摆出来等于替人选了一个。
        // 看板里点「本层」才进版本预览（右栏版本线 / 批注都在那儿）。
        // 折叠 / 展开一律走行首的箭头，不再让「点行」身兼两职——
        // 身兼两职的代价是：已经选中的项目再也点不出看板。
        cursorDir = p.path;   // 侧栏新建的落点：光标停在项目根
        openDirBoard({
          kind: 'dir', name: p.name, path: p.path, rel: '', token: '',
          group: p.group || null, counts: null, subdirs: 0, projectId: id,
        });
        if (!fsOpen.has(p.path)) openDir(p.path);   // 顺手展开，让人看见它在哪
      };
    });
    const toggle = (key) => {
      // 项目行的箭头：按真实路径展开这一层文件夹（openDir / closeDir 自带重画）
      if (key.startsWith('pfs:')) {
        const dir = key.slice(4);
        if (fsOpen.has(dir)) closeDir(dir); else openDir(dir);
        return;
      }
      if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
      saveTreeState();
      renderTree();
    };
    $$('#tree [data-caret]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); toggle(el.dataset.caret); };
    });

    // ---- 工作区 / 真实目录 ----
    //
    // 三类行，三种语义，别混：
    //   1. 折叠箭头（[data-gcaret] / [data-fscaret] / [data-deep]）：**只**展开收起，
    //      在树里翻找时不该把中间正在看的页面清掉。
    //   2. 有内容的文件夹（.tree-node.dir.viewable）：点它 → 中间出它的看板清单，
    //      在里面挑一条才预览。
    //   3. 容器行（工作区 / 本层没内容的文件夹）：本身没有页面，点它 → 折叠切换，
    //      同时把中间清成空白画面 + 一句说明。否则会一直挂着上一个项目的预览，
    //      看起来像「点了没反应」，也容易让人误以为那页面属于刚点的东西。
    $$('#tree [data-gcaret], #tree [data-fscaret], #tree [data-deep]').forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        if (el.dataset.deep) {
          const g = el.dataset.deep;
          if (deepOpen.has(g)) deepOpen.delete(g); else deepOpen.add(g);
          saveTreeState();
          renderTree();
        } else if (el.dataset.gcaret) toggle('g:' + el.dataset.gcaret);
        else {
          // 箭头只管展开 / 收起：收起时连带把整棵子树收掉，
          // 否则收掉外层、里层还各自记着「开着」，再展开时会一次性弹出一大片。
          const p = el.dataset.fscaret;
          // 只点箭头展开也算「指了指这个文件夹」：新建落点跟着光标走。
          // 先重画一次把高亮挪过来——不重画的话界面上看不出落点已经变了。
          if (cursorDir !== p) { cursorDir = p; renderTree(); }
          if (fsOpen.has(p)) closeDir(p); else openDir(p);
        }
      };
    });

    // 工作区行：容器
    $$('#tree [data-group]').forEach((row) => {
      row.onclick = () => {
        const nameEl = row.querySelector('.tname');
        const name = nameEl ? nameEl.textContent.trim() : '';
        const node = fsCache.get(row.dataset.group);
        const n = node ? (node.dirs || []).length : 0;
        const msg = containerMsgOf(name, '工作区', n);   // 先取文案：clearSelection 会换掉这段 DOM
        toggle('g:' + row.dataset.group);
        clearSelection(msg);
      };
    });

    // 真实目录行
    $$('#tree [data-fsdir]').forEach((row) => {
      const entry = fsIndex.get(row.dataset.fsdir);
      row.onclick = (e) => {
        if (e.target.dataset.fsdel) return;   // 点的是删除按钮，别顺手把预览也换了
        if (!entry) return;
        // 光标挪到这个文件夹：此后按「新建」就落在这儿（设置里选了「项目根目录」除外）。
        // 空文件夹也记 —— 那恰恰是最需要新建的地方，而它进不了看板。
        cursorDir = entry.path;
        // 单击 = 展开 / 收起，**所有文件夹一律如此**。
        // 以前是「本层有 html / md / 图片的行只出预览、不展开」，于是同一列里
        // 有的点得开、有的点不开，想展开只能精确去点那个 6px 的小三角——
        // 用户报的就是这个。现在展开永远生效，有内容的再顺带把预览摆上，
        // 两件事互不占位，也不用记「哪种文件夹点哪」。
        if (fsOpen.has(entry.path)) closeDir(entry.path); else openDir(entry.path);
        // 有内容（本层有页面或下面有文件夹）→ 先看板，由人在清单里挑一个再预览。
        // 不再「内部替你挑一个文件打开」：同层可能躺着十几份 html / md，
        // 打开的那个常常不是想要的那个，而人看不出来自己是被随机挑了。
        if (viewableCount(entry.counts) > 0 || (entry.subdirs || 0) > 0) {
          openDirBoard(entry);
          return;
        }
        // 本层没内容 → 中间清成空白 + 一句说明，否则会一直挂着上一个项目的预览
        clearSelection(containerMsgOf(entry.name, '文件夹', entry.subdirs || 0));
      };
    });

    // 文件行：html / markdown / 图片，点了都走实时预览
    $$('#tree [data-fsfile]').forEach((row) => {
      const entry = fsIndex.get(row.dataset.fsfile);
      row.onclick = (e) => {
        if (e.target.dataset.fsdel) return;
        if (entry) selectLive(entry);
      };
    });

    // 真实文件 / 文件夹的「✕」：删除，或者只从侧栏藏起来
    $$('#tree [data-fsdel]').forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        const entry = fsIndex.get(el.dataset.fsdel);
        if (entry) deleteEntry(entry);
        else {
          const isDir = !!el.closest('.tree-node.dir');
          deleteEntry({
            kind: isDir ? 'dir' : 'file', name: baseName(el.dataset.fsdel),
            path: el.dataset.fsdel, token: '', counts: null, subdirs: 0,
          });
        }
      };
    });

    $$('#tree [data-del]').forEach((el) => {
      el.onclick = async (e) => {
        e.stopPropagation();
        const id = el.dataset.del;
        const node = el.closest('.tree-node');
        const nameEl = node && node.querySelector('.tname');
        const name = nameEl ? nameEl.textContent.trim() : id;
        // 两种「不要了」，后果差得很远，所以拆成两个按钮摆出来：
        //   删除记录 —— 列表里不显示，档案还在，重新导入同一目录就接回来
        //   删除     —— 档案（所有版本）跟着进废纸篓，不可从列表里恢复
        const choice = await askChoice(
          `「${name}」\n\n`
          + '删除记录 —— 只在列表里隐藏。档案还留在磁盘上，以后重新导入同一目录，版本线原样接回来。\n\n'
          + '删除 —— 把这份档案（所有版本）移进废纸篓，版本线一起没了。工作目录里的原文件不动。',
          { title: '移除项目', okLabel: '删除记录', altLabel: '删除', altDanger: true }
        );
        if (!choice) return;
        const purge = choice === 'alt';
        let d = null;
        try { d = await api(`/api/projects/${id}${purge ? '?purge=1' : ''}`, { method: 'DELETE' }); }
        catch (err) { return toast((purge ? '删除' : '移除') + '失败：' + err.message); }
        if (d && d.error) return toast('删除失败：' + d.error);
        if (current && current.id === id) {
          openTabs = openTabs.filter((x) => x !== id);
          // 走 clearSelection，标签高亮 / 状态栏 / 右侧面板一次全部对齐；
          // 之前只重绘了属性与舞台，标签栏会短暂留着已经删掉的项目。
          clearSelection(`「${escapeHtml(name)}」已${purge ? '删除' : '从列表移除'}。`
            + (purge
              ? `<br><span>档案已移入废纸篓（${escapeHtml(baseName(d && d.trash || '') || '废纸篓')}），需要的话可以从那里捞回来。</span>`
              : '<br><span>档案仍在磁盘上，重新导入同一目录即可恢复原来的版本线。</span>')
            + '<div class="empty-act"><button class="mini" id="emptyToBoard">打开中台看板</button></div>');
        }
        await loadProjects();
        toast(purge ? `已删除「${name}」，档案在废纸篓里` : `已移除「${name}」，档案还在`);
      };
    });
    $$('#tree [data-diff]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); openDiff(el.dataset.diff); };
    });
  }

  /**
   * 删一个真实文件 / 文件夹（侧栏行上的 ✕）。
   *
   * 三条规矩，都是「宁可麻烦一点也别删错」：
   *   1. 先把里面**原样**有什么列出来（走 /api/peek，不筛类型），
   *      连 .git、node_modules 这种平时不显示的也要看见；
   *   2. 两个出口分清楚，别含糊：「移到废纸篓」才是真的删（还留在废纸篓里，能捞回来）；
   *      「只从侧栏隐藏」磁盘一个字节都不动；
   *   3. 服务端拿这份名单当核对依据，界面上看到的和磁盘此刻的不一致就拒绝删（409）。
   */
  async function deleteEntry(entry) {
    const isDir = entry.kind === 'dir';
    let pk = null;
    if (isDir) {
      pk = await api('/api/peek?path=' + encodeURIComponent(entry.path));
      if (pk && pk.error) return toast('无法读取：' + pk.error);
    }
    const shown = (pk && pk.names) || [];
    const list = shown.length
      ? `<div class="del-list">${shown.map((n) => escapeHtml(n)).join('<br>')}</div>`
      : '';
    const more = pk && pk.total > shown.length ? `<div class="del-more">仅列出前 ${shown.length} 项，共 ${pk.total} 项</div>` : '';
    const body =
      `<div>待处理项为 <b>${escapeHtml(entry.name)}</b>${isDir ? '（文件夹）' : '（文件）'}</div>`
      + `<div class="del-path">${escapeHtml(entry.path)}</div>`
      + (isDir
        ? `<div style="margin-top:10px">里面此刻有 <b>${pk.total}</b> 项（文件夹 ${pk.dirs} 个 · 文件 ${pk.files} 个）：</div>`
          + list + more
        : '')
      + '<div style="margin-top:10px;line-height:1.8">'
      + '「移到废纸篓」= 从工作目录删除，文件仍保留在废纸篓中，可随时恢复。<br>'
      + '「只从侧栏隐藏」= 不改动磁盘内容，仅在侧栏中不再显示。</div>';
    const i = await uiPanel({
      title: isDir ? '删除文件夹' : '删除文件',
      body,
      buttons: [
        { label: '移到废纸篓', primary: true, danger: true },
        { label: '只从侧栏隐藏' },
        { label: '取消' },
      ],
    });
    if (i === 2 || i < 0) return;

    const url = isDir ? '/api/tree' : '/api/file';
    const payload = i === 1
      ? { path: entry.path, hide: true }
      : { path: entry.path, expectFiles: pk ? pk.bare : undefined };

    let d = null;
    try {
      d = await api(url, { method: 'DELETE', headers: JSON_HEAD, body: JSON.stringify(payload) });
    } catch (err) { return toast('操作失败：' + err.message); }
    if (!d || d.error) return toast(d.error || '操作失败');

    // 隐藏清单在服务端配置里，前端那份 settings 还是旧的：
    // 不重读一遍，设置里的「恢复显示隐藏项」会一直不出现（设置页读到的是旧快照）。
    if (i === 1) await loadSettings();

    // 状态收尾：这一项（以及它下面所有展开过的目录）从树上摘掉，父目录重新拉一遍
    if (liveNode && isUnder(liveNode.path, entry.path)) {
      clearSelection(`「${escapeHtml(entry.name)}」${i === 1 ? '已从侧栏隐藏' : '已移到废纸篓'}。`
        + '<div class="empty-act"><button class="mini" id="emptyToBoard">打开中台看板</button></div>');
    }
    collapseSubtree(entry.path);
    const parent = parentDir(entry.path);
    fsCache.delete(entry.path);
    if (parent && parent !== entry.path) fsCache.delete(parent);
    saveTreeState();
    renderTree();
    if (parent && parent !== entry.path) ensureFs(parent).then(() => renderTree());

    if (i === 1) { toast('已从侧栏隐藏：' + entry.name); return; }
    if (d.registered && d.registered.length) {
      toast(`已移到废纸篓；「${d.registered.join('、')}」的导入与档案仍保留，仅不再监听`);
      await loadProjects();
    } else toast('已移到废纸篓，可从废纸篓恢复');
  }

  // ============================================================ 标签栏
  function renderTabs() {
    const tabs = openTabs.map((id) => projects.find((p) => p.id === id)).filter(Boolean);
    // 实时预览（没建版本线的文件夹/文件）也给一个标签，
    // 否则中间明明开着东西，标签栏却是空的，看着像状态错乱
    const liveTab = liveNode
      ? `<div class="tab on live" title="${escapeHtml(liveNode.path)}">
           <span class="tdot live"></span><span class="tab-name">${escapeHtml(liveNode.name)}</span></div>`
      : '';
    if (!tabs.length && !liveTab) {
      $('#tabbar').innerHTML = '<div class="tab-empty">还没有打开的项目</div>';
      return;
    }
    $('#tabbar').innerHTML = liveTab + tabs.map((p) => {
      const on = current && current.id === p.id;
      const v = on && curVersion ? ' · ' + curVersion : '';
      return `<div class="tab ${on ? 'on' : ''}" data-tab="${p.id}">
        <span class="tdot"></span><span class="tab-name">${escapeHtml(p.name)}${v}</span></div>`;
    }).join('');
    $$('#tabbar .tab[data-tab]').forEach((el) => {
      el.onclick = () => selectProject(el.dataset.tab);
    });
  }

  function renderStage() {
    const hasBoard = !!dirBoardState;
    const has = (!!(current && versions.length) || !!liveNode) && !hasBoard;
    $('#emptyMain').classList.toggle('hidden', has || hasBoard);
    $('#frames').classList.toggle('hidden', !has);
    $('#dirBoard').classList.toggle('hidden', !hasBoard);
    renderBoardBackBtn();
    if (hasBoard) {
      renderDirBoard();
      $('#frame').src = 'about:blank';
      return;
    }
    if (!has) {
      if (!current && emptyMsg) {
        $('#emptyMain').innerHTML = emptyMsg;
        const go = $('#emptyToBoard');
        if (go) go.onclick = () => switchView('board');
      } else {
        $('#emptyMain').innerHTML = current
          ? '这个项目还没有产物。<br><span>监听已开启，agent 写出文件后会自动收一版。</span>'
          : (projects.length
            ? '左边选一个项目看预览。<br><span>灰色分组与目录本身没有页面，点击后仅清空此处内容。</span>'
            : '左边先导入一个 agent 的工作目录。<br><span>工具将持续监听该目录，agent 每次写入文件即自动收一版。</span>');
      }
      $('#frame').src = 'about:blank';
      return;
    }
    if (liveNode) {
      // 实时预览：直接读真实目录（不经过快照）。
      // 先比一下 URL 再赋值——否则每次重绘都重设 src，iframe 会不停重新加载。
      const want = withStamp(liveUrl(liveNode.token, liveNode.rel, liveNode.kind === 'dir'));
      if ($('#frame').getAttribute('src') !== want) $('#frame').src = want;
    }
  }

  /**
   * 把当前预览重新拉一次（换风格 / 改阅读宽度之后用）。
   * 不能调 contentWindow.location.reload()——预览是**另一个 origin**（7701 端口），
   * 跨域拿 contentWindow 只会抛异常。
   */
  function reloadPreview() {
    frameStamp++;
    if (liveNode) { renderStage(); return; }
    if (!current || !curVersion) return;
    if (compareOn) {
      $('#frameA').src = previewUrlS(current.id, $('#cmpA').value || curVersion);
      $('#frameB').src = previewUrlS(current.id, $('#cmpB').value || curVersion);
    } else {
      $('#frame').src = previewUrlS(current.id, curVersion);
    }
  }

  // ============================================================ 版本切换

  function showVersion(v) {
    if (!current) return;
    curVersion = v;
    if (!compareOn) {
      $('#frame').src = curRel
        ? withStamp(`${previewOrigin()}/p/${current.id}/${v}/${curRel.split('/').map(encodeURIComponent).join('/')}`)
        : previewUrlS(current.id, v);
    }
    const latest = versions.length ? versions[versions.length - 1].version : null;
    if (v === latest) $('#newVerBar').classList.add('hidden');
    renderTree(); renderTabs(); renderProps(); renderStatus();
  }

  function versionOf(v) { return versions.find((x) => x.version === v) || null; }

  /**
   * 在项目预览里打开**某一个具体文件**，而不是入口页。
   *
   * 新建之后必须「直接看见刚建的那个东西」：入口是 index.html 的项目里新建
   * `新目录/页1.html`，如果只 showVersion(入口)，屏幕上还是别人的页面，
   * 人看不见自己刚建的文件，自然以为「没建成 / 目录没有了」。
   *
   * 用最新版本的地址拼具体路径：档案里每个文件都有真副本，所以刚建、
   * 还没进版本的文件也能打开；同时「编辑」要求「预览 == 工作目录现在」，
   * 用最新版正好满足。
   *
   * @returns {Promise<boolean>} 打不开（连一版都没有）时 false，调用方好退回源码。
   */
  async function previewProjectFile(proj, rel, opt) {
    if (!proj || !rel) return false;
    if (!current || current.id !== proj.id) selectProject(proj.id);
    if (!versions.length) await loadVersions();
    const latest = versions.length ? versions[versions.length - 1].version : null;
    if (!latest) return false;

    curVersion = latest;
    curRel = String(rel);
    liveNode = null;
    dirBoardState = null;
    if (!(opt && opt.keepBoardBack)) boardBack = null;
    emptyMsg = null;
    compareOn = false;
    $('#compareBtn').classList.remove('on');
    $('#compareWrap').classList.add('hidden');
    $('#frameWrap').classList.remove('hidden');
    $('#dirBoard').classList.add('hidden');
    $('#newVerBar').classList.add('hidden');
    showVersion(latest);       // 走同一条路：curRel 已经记下，切到哪版都停在这个文件上
    renderStage();
    return true;
  }

  /**
   * 把某个路径在左树里「亮出来」：逐级展开祖先、丢掉那几层缓存、滚到它。
   *
   * 需求原话：「新建之后，重新更新软件后，目录没有了」——文件其实好好躺在磁盘上，
   * 只是项目行是收起的、列表缓存还是新建之前那一份，屏幕上一点动静都没有。
   * 新建完不把这一行走出来，等于没建成。
   */
  async function revealInTree(absTarget) {
    const abs = normRoot(absTarget);
    if (!abs) return;
    // 归属：最近的已导入项目；没有再退到工作区分组
    let root = '';
    let bestLen = -1;
    for (const p of projects) {
      const r = normRoot(p.path);
      if (r && isUnder(abs, r) && r.length > bestLen) { root = r; bestLen = r.length; }
    }
    if (!root) {
      for (const p of projects) {
        const g = p.group ? normRoot(p.group) : '';
        if (g && isUnder(abs, g) && g.length > bestLen) { root = g; bestLen = g.length; }
      }
    }
    if (!root) return;

    // 从根一路开到目标（含它自己），中间任何一层收起，新行都不会出现在屏幕上
    const chain = [];
    let cur = abs;
    while (cur && cur.length > root.length) {
      chain.unshift(cur);
      const up = parentDir(cur);
      if (!up || up === cur) break;
      cur = up;
    }
    const dirs = [root, ...chain];
    for (const d of dirs) fsOpen.add(d);
    // 缓存必须作废：那一层是「建文件之前」的清单，里面不可能有它
    for (const d of dirs) { fsCache.delete(d); fsPromises.delete(d); }
    saveTreeState();
    await Promise.all(dirs.map((d) => ensureFs(d)));
    renderTree();

    const row = document.querySelector(`[data-fsfile="${CSS.escape(abs)}"], [data-fsdir="${CSS.escape(abs)}"]`);
    const node = row && row.closest('.tree-node');
    if (!node) return;
    try { node.scrollIntoView({ block: 'center' }); } catch (_) {}
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1200);
  }

  // ============================================================ ④ 右侧属性面板

  /**
   * 右栏「版本线」：这个项目历次收的快照。
   *
   * 原来这些 v1 / v2 / … 是挂在左边项目节点下面的，用户因此以为项目里真有
   * 这些文件夹。快照不是磁盘上的文件，混在目录树里会骗人，所以整条线挪到右边，
   * 左边只反映文件夹的真实情况。
   *
   * 每一行点一下就看那一版的预览；「最新」标在最后一版上；
   * 当前正在看的那版高亮，一眼能看出「我现在看的是哪版」。
   */
  function renderVerLine() {
    const head = $('#verLineCount');
    const box = $('#verLine');
    if (!head || !box) return;
    // 只有真的选中了一个项目才谈版本线：看板是全局总览，实时预览的文件夹
    // 压根没建过版本线，这两种情况下这块留一句说明就够了。
    const on = !!current && !liveNode && view !== 'board';
    if (!on) {
      head.classList.add('hidden');
      box.innerHTML = '<div class="vl-idle">'
        + (view === 'board' ? '看板是全局总览，选中具体项目后显示它的版本线。'
          : liveNode ? '该文件夹为实时预览，尚未建立版本线。'
            : '选中左侧一个项目后显示它的版本线。')
        + '</div>';
      return;
    }
    head.textContent = versions.length ? versions.length + ' 版' : '';
    head.classList.toggle('hidden', !versions.length);
    if (!versions.length) {
      box.innerHTML = '<div class="vl-idle">尚未创建版本，点击「收一版」保存首个版本。</div>';
      return;
    }
    const latest = versions[versions.length - 1].version;
    box.innerHTML = versions.slice().reverse().map((v) => {
      const cur = v.version === curVersion;
      const src = ({
        auto: '自动', manual: '手动', init: '初始', edit: '手动修改',
        'before-rollback': '回滚前', rollback: '回滚后', import: '导入',
      }[v.source] || v.source || '');
      return `
        <div class="vl-row${cur ? ' on' : ''}" data-v="${v.version}" title="看这一版的预览">
          <span class="vl-mark${cur ? ' on' : ''}"></span>
          <span class="vl-name">${escapeHtml(v.version)}</span>
          ${v.version === latest ? '<span class="vl-tag">最新</span>' : ''}
          <span class="vl-when" title="${escapeHtml(timeStr(v.time))}">${escapeHtml(agoStr(v.time))}</span>
          ${src ? `<span class="vl-src">${escapeHtml(src)}</span>` : ''}
          <span class="vl-chg">${v.changed ? chgHtml(v.changed.counts) : '<span class="dim">首个版本</span>'}</span>
          ${v.note ? `<div class="vl-note">${escapeHtml(v.note)}</div>` : ''}
        </div>`;
    }).join('');
    $$('#verLine .vl-row').forEach((row) => {
      row.onclick = () => showVersion(row.dataset.v);
    });
  }

  /**
   * 右栏「工作进程」：这个项目每天用哪些模型、干了什么、多少量。
   *
   * 一个项目自称「用的 glm」其实不够用：真实情况是今天用 glm 改代码、明天用
   * deepseek 查资料、后天又换了别家来重构，甚至同一天里来回切。libsessions 给的
   * 总体结论抹平了这些，这里按天摊开。
   *
   * 工作量是**估算**：日志里没记真实用量，只能按文本长度换算（中文一个字约一个
   * token，英文四五个字符一个），目的是让日子里能互相比较「今天干得多不多」，
   * 不追求跟结算账单对得上。
   *
   * 「动作」是从工具调用名翻出来的（Bash→跑命令、Edit→改文件…），
   * 「涉及」是那天的动作里提到的属于这个项目的文件。
   */
  function renderTimeline() {
    const box = $('#timeline');
    if (!box) return;
    const on = !!current && !liveNode && view !== 'board';
    if (!on) {
      box.innerHTML = '<div class="tl-idle">' + (view === 'board'
        ? '看板是全局总览，选中具体项目后显示工作进程。'
        : liveNode ? '该文件夹为实时预览，其工作记录将在建立版本线后显示。'
          : '选中左侧一个项目后显示它的工作进程。') + '</div>';
      return;
    }
    const days = $('#tlDays') ? $('#tlDays').value : 14;
    const key = current.id;
    box.innerHTML = '<div class="tl-idle">正在读取会话日志…</div>';
    api(`/api/who/timeline?pid=${encodeURIComponent(key)}&days=${days}`)
      .then((d) => {
        // 慢请求回来时人可能已经切走了，认准当时那个项目再画
        if (!current || current.id !== key) return;
        paintTimeline(box, d);
      })
      .catch((e) => {
        box.innerHTML = `<div class="tl-idle">读取会话日志失败：${escapeHtml(e.message || '')}</div>`;
      });
  }

  function paintTimeline(box, d) {
    const list = (d && d.days) || [];
    if (!list.length) {
      box.innerHTML = '<div class="tl-idle">该时间段内未查询到与之相关的会话记录。</div>';
      return;
    }
    const totalTok = list.reduce((s, x) => s + x.tokens, 0);
    const allModels = new Map();
    for (const x of list) for (const m of (x.models || [])) allModels.set(m.model, (allModels.get(m.model) || 0) + m.count);
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    box.innerHTML = `<div class="tl-sum">共 ${list.length} 天有活动 · ${allModels.size} 个模型`
      + (totalTok ? ` · ≈${escapeHtml(kNum(totalTok))} token` : '')
      + (d.fromCache ? '' : ' <span class="dim">（刚重算）</span>') + '</div>'
      + list.map((x) => {
        const max = Math.max(1, ...x.models.map((m) => m.tokens || m.count));
        const modRows = x.models.slice(0, 4).map((m) => {
          const w = Math.max(4, Math.round(((m.tokens || m.count) / max) * 100));
          return `<span class="tl-mod" title="${escapeHtml(m.model)}：${m.count} 条"><span class="tl-mbar" style="width:${w}%"></span>`
            + `<span class="tl-mname">${escapeHtml(m.model)}</span><span class="tl-mc">${m.count}</span></span>`;
        }).join('');
        const metrics = [
          x.tokens ? `≈${escapeHtml(kNum(x.tokens))} token` : '',
          x.calls ? `${x.calls} 次工具` : '',
          x.fileCount ? `${x.fileCount} 个文件` : '',
          x.mentions && !x.calls ? `${x.mentions} 次提到` : '',
        ].filter(Boolean).join(' · ');
        const doings = x.tools.length
          ? x.tools.map((t) => `${escapeHtml(t.label)} ${t.count}`).join(' · ')
          : '';
        const files = x.files.length ? escapeHtml(x.files.join('、')) : '';
        const dt = new Date(x.day + 'T00:00:00');
        const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
        const isToday = x.day === todayKey;
        return `<div class="tl-row${isToday ? ' today' : ''}">
          <div class="tl-day"><b>${escapeHtml(x.day.slice(5))}</b><span class="tl-wd">${wd}</span>${isToday ? '<span class="tl-tag">今天</span>' : ''}</div>
          <div class="tl-mods">${modRows || '<span class="dim">未记录模型名称</span>'}</div>
          ${metrics ? `<div class="tl-metrics">${metrics}</div>` : ''}
          ${doings ? `<div class="tl-do">${doings}</div>` : ''}
          ${files ? `<div class="tl-files" title="${files}">${files}</div>` : ''}
        </div>`;
      }).join('');
  }

  /** 1234 → 1.2k，专门给 token 那种四位数以上的数字用的 */
  function kNum(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k';
    return String(n);
  }

  function renderProps() {
    renderVerLine();   // 版本线跟属性面板同拍重画，两处说的永远是同一件事
    renderTimeline();  // 工作进程同理
    anaRender();   // 右栏「完整度」跟属性面板同拍重画（结果有缓存，重画不发请求）
    $('#propsHead').textContent = view === 'board' ? '看板总览' : '版本属性';
    // 看板视图下，右面板切成平台级总览，别拿单个项目的属性误导人
    if (view === 'board') {
      if (!boardCache) {
        $('#props').innerHTML = '<div class="props-empty">正在汇总…</div>';
        return;
      }
      const { cards, activity, pending } = boardCache;
      const totalVers = cards.reduce((s, c) => s + c.versionCount, 0);
      const notesWaiting = (pending || []).filter((p) => p.type === 'notes').length;
      const awaiting = (pending || []).filter((p) => p.type === 'feedback' && !p.resolved).length;
      const rows = [
        ['项目数', cards.length + ' 个'],
        ['版本总数', totalVers + ' 版'],
        ['监听中', cards.filter((c) => c.watching).length + ' / ' + cards.length],
        ['最近收版', activity[0] ? escapeHtml(agoStr(activity[0].time)) : '—'],
        ['待生成反馈', notesWaiting ? `<span class="c-mod">${notesWaiting} 个项目</span>` : '无'],
        ['待 agent 修改', awaiting ? `<span class="c-mod">${awaiting} 个项目</span>` : '无'],
        ['数据目录', `<span class="mono dim">${escapeHtml(STATE.home || '')}</span>`],
      ];
      $('#props').innerHTML = rows.map(([k, val]) =>
        `<div class="prow"><span class="pk">${k}</span><span class="pv">${val}</span></div>`).join('');
      return;
    }

    // 实时预览：没有版本线，属性面板改成「这个东西是什么」而不是「第几版」
    if (liveNode) {
      const c = liveNode.counts || { html: 0, md: 0, image: 0 };
      const fk = liveNode.fileKind;
      const typeLabel = liveNode.kind === 'dir'
        ? '文件夹'
        : (fk === 'md' ? 'Markdown 文档'
          : fk === 'image' ? '图片'
            : fk === 'other' ? '文件（无预览，原样打开）' : 'HTML 页面');
      const inside = liveNode.kind === 'dir'
        ? [c.html && `html ${c.html}`, c.md && `markdown ${c.md}`, c.image && `图片 ${c.image}`]
          .filter(Boolean).join(' · ') || '本层没有可显示的文件'
        : '—';
      const canTrack = liveNode.kind === 'dir' && viewableCount(c) > 0;
      const rows = [
        ['名称', escapeHtml(liveNode.name)],
        ['类型', typeLabel],
        ['完整路径', `<span class="mono dim">${escapeHtml(liveNode.path)}</span>`],
        ['本层内容', escapeHtml(inside)],
        ['版本线', canTrack || liveNode.kind === 'file'
          ? (canTrack ? '<button class="mini primary" id="propsTrack">＋ 建版本线</button>'
            : '<span class="dim">文件不单独建版本线</span>')
          : '<span class="dim">本层没有可显示内容</span>'],
        ['预览方式', '<span class="c-mod">实时读取（工作目录）</span>'],
      ];
      $('#props').innerHTML = rows.map(([k, val]) =>
        `<div class="prow"><span class="pk">${k}</span><span class="pv">${val}</span></div>`).join('');
      const btn = $('#propsTrack');
      if (btn) btn.onclick = () => trackLiveNode();
      return;
    }

    if (!current) {
      $('#props').innerHTML = '<div class="props-empty">选中左侧项目后显示版本属性。</div>';
      return;
    }
    const v = curVersion ? versionOf(curVersion) : null;
    const srcLabel = v ? ({ auto: '自动收版', manual: '手动收版', init: '初始版本', edit: '手动修改（在编辑器中保存）', 'before-rollback': '回滚前保底', rollback: '回滚后' }[v.source] || v.source) : '';
    const rows = [
      ['项目', escapeHtml(current.name)],
      ['工作目录', `<span class="mono dim">${escapeHtml(current.path)}</span>`],
      ['当前版本', v ? `<b>${escapeHtml(v.version)}</b>` : '<span class="dim">—</span>'],
      ['收版时间', v ? escapeHtml(timeStr(v.time)) + ' <span class="dim">（' + agoStr(v.time) + '）</span>' : '—'],
      ['来源', srcLabel || '—'],
      ['入口文件', v && v.entry ? `<span class="mono">${escapeHtml(v.entry)}</span>` : '—'],
      ['文件数', v ? ((v.fileCount != null ? v.fileCount : (v.files || []).length) + ' 个') : '—'],
      // 这一版到底存了什么：现在都是真文件；老版本可能是「只记清单」的轻量快照
      ['这一版存了', v ? snapStoreCell(v) : '—'],
      // 「这一版是谁写的」——自动识别 + 人工填写，见 lib/agent.js
      ['用哪个 agent', whoCell(current, 'agent')],
      ['用哪个基模', whoCell(current, 'model')
        + ' <button class="mini" id="propsRedetect" title="按目录里的痕迹文件再认一次（人工填的不动）">↻</button>'],
      ['本次变更', v && v.changed
        ? chgHtml(v.changed.counts) + ` <button class="mini" id="propsDiff" data-v="${v.version}">查看 diff</button>`
        : '<span class="dim">首个版本</span>'],
      ['版本总数', versions.length + ' 版'],
      ['回滚', (v && versions.length && v.version !== versions[versions.length - 1].version)
        ? `<button class="mini" id="propsRollback" data-v="${v.version}">↩ 回到这一版</button>`
        : '<span class="dim">已是当前最新</span>'],
      ['监听', current.watching ? '<span class="c-add">● 开启</span>' : '<span class="c-del">● 未监听</span>'],
    ];
    if (v && v.note) rows.splice(4, 0, ['备注', escapeHtml(v.note)]);
    $('#props').innerHTML = rows.map(([k, val]) =>
      `<div class="prow"><span class="pk">${k}</span><span class="pv">${val}</span></div>`).join('');

    const pd = $('#propsDiff');
    if (pd) pd.onclick = () => openDiff(pd.dataset.v);
    const rb = $('#propsRollback');
    if (rb) rb.onclick = () => doRollback(rb.dataset.v);
    $$('#props [data-who]').forEach((b) => { b.onclick = () => editWho(); });
    $$('#props [data-whomore]').forEach((b) => { b.onclick = () => showWhoDetail(); });
    const rdb = $('#propsRedetect');
    if (rdb) rdb.onclick = () => redetectWho();
  }

  /**
   * 「这一版存了」这一格：说清楚档案里到底装了什么，别让人以为文件被搬走了。
   * 现在每版都是真文件（versions/vN/files/）；老的 lite 版本只有小文本，
   * 仍然要能读出来——历史数据的口径不能被新版本改掉。
   */
  function snapStoreCell(v) {
    const mb = (n) => (Number(n) || 0) / 1048576;
    if (v.mode === 'full') {
      // 右栏拿到的是**索引摘要**（listVersions），里面只有 fileCount，没有 files[]。
      // 所以别按 files.length 算——那会一直显示 0，看着像「这一版什么都没存」。
      const n = Number(v.fileCount) || (Array.isArray(v.files) ? v.files.length : 0);
      const skipped = Array.isArray(v.files) ? v.files.filter((f) => f.skipped).length : 0;
      const size = Number.isFinite(Number(v.copiedBytes)) ? ` · ${mb(v.copiedBytes).toFixed(0)}MB` : '';
      return `<span class="c-add">档案 · ${n - skipped} 个文件${size}</span>`
        + (skipped ? ` <span class="dim">（${skipped} 个超出预算，只记了清单）</span>` : '');
    }
    const n = v.storedFiles || 0;
    return `<span class="c-mod">旧版轻量 · 只记清单</span>`
      + `<div class="dim" style="margin-top:2px">不复制文件；另存 ${n} 个小文本` // eslint-disable-line
      + `${n ? `（${mb(v.storedBytes).toFixed(1)}MB）` : ''}，可用于 diff / 对比 / 回滚</div>`;
  }

  /**
   * 「用哪个 agent / 哪个基模」这一格怎么画。
   * 三种状态要说清楚，不能都糊成一个值：
   *   人工填过 → 直接显示 + 标「人工」（它压过自动识别）
   *   只识别到 → 显示 + 标「自动识别」，并留一个兜底的手改入口
   *   啥都没有 → 显示「未识别」+「填一下」，别让人以为这格坏了
   */
  function whoCell(proj, kind) {
    const manual = proj[kind + 'Manual'] || '';
    const auto = proj[kind] || '';
    const val = manual || auto;
    const btn = `<button class="mini" data-who="${kind}">${val ? '改' : '填写'}</button>`;
    if (!val) return `<span class="who-val"><span class="dim">未识别</span>${btn}</span>`;
    const more = (!manual && kind === 'model' && (proj.modelList || []).length > 1)
      ? `<button class="mini" data-whomore="1" title="查看该项目使用过的全部模型">共 ${proj.modelList.length} 个</button>`
      : '';
    if (manual) return `<span class="who-val"><span>${escapeHtml(val)}</span><span class="who-tag manual">人工</span>${btn}</span>`;
    // 自动值要说明是哪来的：会话账本（查本机对话记录）比目录痕迹（看招牌文件）硬得多，
    // 标出来是为了让人知道该信几分，也知道为什么有的项目认得出来、有的认不出来。
    const src = proj.agentSource === 'session' ? '会话账本'
      : proj.agentSource === 'doc' ? '项目档案'
        : proj.agentSource === 'marks' ? '目录痕迹' : '自动识别';
    return `<span class="who-val"><span>${escapeHtml(val)}</span><span class="who-tag">${src}</span>${more}${btn}</span>`;
  }

  /** 只读弹窗：给「明细」这类只想看一眼的内容用，没有输入框 */
  function uiInfoBox({ title, html, okLabel }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'modal';
      wrap.innerHTML = `
        <div class="modal-box dlg-box" role="dialog" aria-modal="true">
          <div class="modal-head">${escapeHtml(title)}</div>
          <div class="modal-body">${html}</div>
          <div class="modal-foot">
            <button class="mini" data-act="rescan">全部重新查找</button>
            <button class="mini primary" data-act="ok">${escapeHtml(okLabel || '确定')}</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
      };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('[data-act="ok"]').onclick = () => done(null);
      wrap.querySelector('[data-act="rescan"]').onclick = () => done('rescan');
      wrap.onclick = (e) => { if (e.target === wrap) done(null); };
    });
  }

  /**
   * 「这个项目用过哪几个模型」的明细。
   * 数据来自本机各家的会话日志（lib/sessions.js），不是猜的：每个模型后面那个
   * 数字是**提到这个项目时**那条消息用的模型出现了多少次，所以主模型往往一眼可见。
   */
  async function showWhoDetail() {
    if (!current) return;
    for (;;) {
      const d = await api(`/api/who/detail?pid=${encodeURIComponent(current.id)}`);
      const hit = d && d.hit;
      const list = (hit && hit.models) || [];
      const total = list.reduce((s, m) => s + m.count, 0) || 1;
      const rows = list.length
        ? list.map((m) => {
          const pct = Math.round((m.count / total) * 100);
          return `<div class="whod-row">
            <span class="whod-name mono">${escapeHtml(m.model)}</span>
            <span class="whod-bar"><i style="width:${Math.max(pct, 2)}%"></i></span>
            <span class="whod-num">${m.count} 次 · ${pct}%</span>
          </div>`;
        }).join('')
        : '<div class="dim">账本中没有该项目的记录，可能并非在本机 agent 会话中产生。</div>';
      const meta = hit
        ? `<div class="whod-meta">${escapeHtml(hit.agent)} · ${hit.sessionCount} 个会话 · 提到 ${hit.mentions} 次`
          + `${hit.lastAt ? ` · 最近 ${new Date(hit.lastAt).toISOString().slice(0, 10)}` : ''}`
          + `（${hit.via === 'cwd' ? '有会话在该目录中执行' : '会话正文中提及该路径'}）</div>`
        : '';
      // 项目自带的档案：这台机器上查不到的项目（换机器、没干过活）就靠它显示。
      // 把落点路径也写出来，是想让人知道答案记在哪、想删可以自己删。
      const doc = d && d.doc;
      const docLine = doc
        ? `<div class="whod-doc">项目档案：<span class="mono">${escapeHtml(String(d.docPath || ''))}</span>`
          + ` 记于 ${escapeHtml((doc.updatedAt || '').slice(0, 10))}`
          + `（来源：${escapeHtml((doc.evidence && doc.evidence.source) === 'manual' ? '手填' : '上次自动识别')}）</div>`
        : '<div class="whod-doc">该项目尚未写入档案（自动识别与手动填写均无结果时出现）</div>';
      const r = await uiInfoBox({
        title: `「${current.name}」用过的模型`,
        html: `<div class="whod">${rows}</div>${meta}`
          + '<div class="dim" style="margin-top:8px">来源：本机 agent 的会话日志（只读，不联网）。'
          + '数字为提及该项目时所用模型的计数，若中途切换模型则会出现多个。</div>'
          + docLine,
      });
      if (r !== 'rescan') return;
      await rescanAllWho();
    }
  }

  /** 全部项目重查一遍会话账本（force：连索引一起重建） */
  async function rescanAllWho() {
    toast('正在查会话账本…');
    const d = await postJson('/api/who/rescan', { force: true });
    if (!d || d.error) return toast('查找失败：' + ((d && d.error) || '未知错误'));
    await loadProjects();
    const id = current && current.id;
    current = projects.find((x) => x.id === id) || current;
    renderProps();
    renderTree();
    toast(`已识别 ${d.fromSession}/${d.count} 个项目（${d.ms}ms）`);
  }

  /** 手填 agent / 基模（两个一起填，省得开两次弹窗） */
  async function editWho() {
    if (!current) return;
    const id = current.id;
    const r = await uiForm({
      title: '该版本产出方',
      message: `自动识别依据两类信息：目录里的痕迹文件（CLAUDE.md / AGENTS.md / .cursor 之类）判断 agent，`
        + `配置文件和正文里的型号字面量判断基模。两者均无结果时留空，可在此手动填写。\n`
        + `手填的值将始终覆盖自动识别结果，留空则回退为自动值。\n\n项目：${current.name}`,
      fields: [
        { key: 'agent', label: 'agent', value: current.agentManual || current.agent || '', placeholder: '例如 Claude Code / Codex / Cursor' },
        { key: 'model', label: '基模', value: current.modelManual || current.model || '', placeholder: '例如 claude-opus-4-6 / gpt-5' },
      ],
    });
    if (!r) return;
    // 输入框是拿「手填值 || 自动值」预填的，人一个字没改就点保存的话，
    // 会把自动认出来的答案洗成「人工写的」，以后自动值更新了也压不回来。
    // 所以：提交值跟自动值一样、而且本来没有手填值 —— 就当没填，留空退回自动。
    const keep = (v, manualV, autoV) => (
      (!manualV && v && v === autoV) ? '' : v
    );
    const agent = keep(r.agent, current.agentManual, current.agent);
    const model = keep(r.model, current.modelManual, current.model);
    const d = await postJson(`/api/projects/${id}/agent`, { agent, model });
    if (d && d.error) return toast('保存失败：' + d.error);
    await loadProjects();
    current = projects.find((x) => x.id === id) || current;
    renderProps();
    renderTree();
    toast('已记录');
  }

  /** 重新识别一次（人工填过的不动） */
  async function redetectWho() {
    if (!current) return;
    const id = current.id;
    const d = await postJson(`/api/projects/${id}/agent`, { redetect: true });
    if (d && d.error) return toast('识别失败：' + d.error);
    await loadProjects();
    current = projects.find((x) => x.id === id) || current;
    renderProps();
    const p = current;
    toast(p.agent || p.model
      ? `识别到：${p.agent || '—'} · ${p.model || '—'}`
      : '未发现痕迹文件，也未扫描到型号，请手动填写');
  }

  // ============================================================ 完整度
  //
  // 「这一版缺不缺东西」。三种算法共用右栏一块面板：
  //   简单计算 —— 前端拿 v.files 做纯算术：数文件、查入口、找说明文档。
  //               不发请求不联网，是默认档；
  //   本地 API —— 服务端转发到 OpenAI 兼容接口（Ollama / LM Studio / MLX…，
  //               Mac mini M4 的内置模型就是跑在这类服务上）；
  //   线上 API —— 同一条转发路，地址换成线上、多带一个 Key（Key 只存本机配置）。
  // 结果按「项目|版本|方式」缓存在内存：切走再切回来不重算、不再花钱。
  // 为什么要走服务端转发而不是浏览器直连：CORS 会拦掉大多数线上接口，
  // 而且 Key 放服务端配置里，比塞在页面里踏实。

  const ANA = { map: new Map(), busy: false, err: '', key: '' };
  const anaCfg = () => ((settings && settings.config) || {}).analyze || {};
  const anaMode = () => anaCfg().mode || 'simple';
  // 每种方式各自一个「选中就自动分析」开关。默认只有简单计算自动——它纯本地、
  // 零成本、秒出；本地/线上 API 要花时间（线上还花钱），默认等用户点「分析」。
  const anaAuto = (mode) => {
    const c = anaCfg();
    if (mode === 'local') return c.autoLocal === true;
    if (mode === 'online') return c.autoOnline === true;
    return c.autoSimple !== false;
  };
  const anaKey = () => liveNode
    ? 'live|' + liveNode.path
    : (current && curVersion ? current.id + '|' + curVersion : '');

  /** 缓存只留最近 24 份：完整度结果不值得占内存 */
  function anaCache(key, data) {
    ANA.map.set(key, { at: Date.now(), data });
    if (ANA.map.size > 24) ANA.map.delete(ANA.map.keys().next().value);
  }

  /**
   * 简单计算：把版本清单过一遍体检项。
   * 评的是「作为产出物 / 资料包像不像个完整的东西」——入口、主文档、说明、
   * 目录分层、超大文件。规则刻意简单，每一条都能在界面上说清为什么。
   */
  function anaCalcSimple(v) {
    const files = (v && v.files) || [];
    const rels = new Set(files.map((f) => f.relPath));
    const n = files.length;
    const rows = [];
    const has = (re) => files.some((f) => re.test(f.relPath));

    // ① 文件数：空版本是硬伤，1~2 个文件多半是半成品
    if (!n) rows.push({ st: 'bad', t: '空版本', d: '该版本不包含任何文件' });
    else if (n < 3) rows.push({ st: 'warn', t: `只有 ${n} 个文件`, d: '内容偏少，可能是半成品' });
    else rows.push({ st: 'ok', t: `${n} 个文件`, d: '' });

    // ② 入口文件：版本线挑过入口就验一下它还在不在清单里
    if (v.entry) {
      rows.push(rels.has(v.entry)
        ? { st: 'ok', t: '入口文件存在', d: v.entry }
        : { st: 'bad', t: '入口文件缺失', d: `记录的入口 ${v.entry} 不在该版本清单中` });
    } else {
      rows.push({ st: 'warn', t: '没有入口文件', d: '网页类项目建议有 index.html' });
    }

    // ③ 主文档：html 或 markdown 至少占一样
    const nHtml = files.filter((f) => /\.html?$/i.test(f.relPath)).length;
    const nMd = files.filter((f) => /\.(md|markdown)$/i.test(f.relPath)).length;
    if (nHtml) rows.push({ st: 'ok', t: `html 页面 ${nHtml} 个`, d: '' });
    else if (nMd) rows.push({ st: 'ok', t: `markdown 文档 ${nMd} 篇`, d: '' });
    else rows.push({ st: 'warn', t: '没有 html / markdown', d: '仅包含图片或其它文件，无法打开正文' });

    // ④ 说明文档：README / 说明 有则加分，没有只是提醒
    if (has(/(^|\/)(readme|说明|介绍|manual)\.[^/]+$/i)) {
      rows.push({ st: 'ok', t: '有说明文档', d: '' });
    } else {
      rows.push({ st: 'warn', t: '没有说明文档', d: '缺少 README / 说明，日后难以辨识该版本内容' });
    }

    // ⑤ 目录分层：平铺不算错，但东西多就该分层
    const deep = files.filter((f) => f.relPath.includes('/')).length;
    if (n >= 8 && !deep) rows.push({ st: 'warn', t: '全部平铺在根目录', d: `${n} 个文件集中于同一层，建议按目录分类` });
    else if (deep) rows.push({ st: 'ok', t: '有子目录分层', d: '' });

    // ⑥ 超大文件：收版时没算哈希的那几个
    const over = files.filter((f) => f.oversize).length;
    if (over) rows.push({ st: 'warn', t: `${over} 个超大文件`, d: '超出大小上限，未计算哈希，diff 无法识别其变更' });

    let score = 100;
    for (const r of rows) score -= r.st === 'bad' ? 25 : r.st === 'warn' ? 8 : 0;
    return { score: Math.max(0, score), summary: '', issues: rows, simple: true };
  }

  /** 分数条颜色：≥80 绿、≥50 黄、其余红 */
  const anaScoreCls = (s) => (s >= 80 ? 'good' : s >= 50 ? 'mid' : 'low');

  function anaPaintResult(r) {
    let html = '';
    if (r.score !== null && r.score !== undefined) {
      html += `<div class="ana-score"><b>${r.score}</b>`
        + `<span class="ana-scorebar ${anaScoreCls(r.score)}"><i style="width:${r.score}%"></i></span></div>`;
    }
    if (r.summary) html += `<div class="ana-sum">${escapeHtml(r.summary)}</div>`;
    for (const it of (r.issues || [])) {
      html += `<div class="ana-item st-${it.st || it.level || 'info'}">`
        + `<div class="ana-t"><span class="dot">●</span>${escapeHtml(it.t || it.title || '')}</div>`
        + (it.d || it.detail ? `<div class="ana-d">${escapeHtml(it.d || it.detail || '')}</div>` : '')
        + '</div>';
    }
    if (r.model) html += `<div class="ana-meta">${escapeHtml(r.model)} · AI 分析</div>`;
    if (r.simple) html += '<div class="ana-meta">简单计算 · 纯本地，未联网</div>';
    return html;
  }

  /** local / online 时在 seg 下面摊几行迷你配置（改完立即生效，和设置页同一个键） */
  function anaPaintCfg(mode) {
    const box = $('#anaCfg');
    if (mode === 'simple') { box.innerHTML = ''; return; }
    const c = anaCfg();
    const fields = mode === 'local'
      ? [['localUrl', '地址', c.localUrl || '', 'http://127.0.0.1:11434'],
        ['localModel', '模型', c.localModel || '', 'qwen3:8b']]
      : [['onlineUrl', '地址', c.onlineUrl || '', 'https://api.openai.com/v1'],
        ['onlineModel', '模型', c.onlineModel || '', 'gpt-4o-mini'],
        ['onlineKey', 'Key', c.onlineKey || '', 'sk-…']];
    box.innerHTML = fields.map(([k, l, val, ph]) =>
      `<label class="ana-cfg"><span>${l}</span>`
      + `<input data-k="${k}" type="${k === 'onlineKey' ? 'password' : 'text'}" value="${escapeHtml(val)}"`
      + ` placeholder="${ph}" spellcheck="false"></label>`).join('')
      + `<div class="ana-cfg-tip">${mode === 'local'
        ? 'OpenAI 兼容本地服务（Ollama / LM Studio / MLX）。Mac mini M4 内置模型跑在哪台机器上，就填它的地址。'
        : 'OpenAI 兼容线上接口；Key 明文存本机 config.json，不经过任何第三方。'}</div>`;
    box.querySelectorAll('input').forEach((inp) => {
      const commit = async () => {
        const v = inp.value.trim();
        if (v === (anaCfg()[inp.dataset.k] || '')) return;
        // 换了地址 / 模型，旧结果就不是这个接口说的了，作废重算
        ANA.map.clear();
        await saveConfig({ analyze: { [inp.dataset.k]: v } });
        anaRender();
      };
      inp.onblur = commit;
      inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
    });
  }

  function anaRender() {
    const mode = anaMode();
    $$('#anaSeg button').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
    const badge = $('#anaBadge');
    const out = $('#anaOut');
    badge.classList.add('hidden');

    // 三种「这块用不上」的场合：说清楚为什么，别留一块死面板
    if (view === 'board') {
      $('#anaCfg').innerHTML = '';
      out.innerHTML = '<div class="ana-idle">看板视图下没有单一版本，回到项目再分析。</div>';
      return;
    }
    if (liveNode && liveNode.kind !== 'dir') {
      $('#anaCfg').innerHTML = '';
      out.innerHTML = '<div class="ana-idle">单个文件没有完整度可评，选一个文件夹再分析。</div>';
      return;
    }
    if (!liveNode && (!current || !curVersion)) {
      $('#anaCfg').innerHTML = '';
      out.innerHTML = '<div class="ana-idle">选中版本后点「分析」。</div>';
      return;
    }

    anaPaintCfg(mode);
    const key = anaKey() + '|' + mode;
    if (ANA.busy && ANA.key === key) {
      const busyTxt = mode === 'simple' ? '正在扫目录…'
        : (mode === 'local' ? '本地模型正在读清单…' : '线上接口正在读清单…');
      out.innerHTML = `<div class="ana-idle">${busyTxt}</div>`;
      return;
    }
    if (ANA.err && ANA.key === key) {
      out.innerHTML = `<div class="ana-err">${escapeHtml(ANA.err)}</div>`;
      return;
    }
    const cached = ANA.map.get(key);
    if (cached) {
      out.innerHTML = anaPaintResult(cached.data);
      const s = cached.data.score;
      if (s !== null && s !== undefined) {
        badge.textContent = s;
        badge.classList.remove('hidden');
      }
      return;
    }
    // 有另一条分析在跑（多半是刚切了版本）：别把别人的半成品画进来，等它
    // 跑完那次 anaRender 会再进到这里，把当前这份自动补跑出来。
    if (ANA.busy) {
      out.innerHTML = '<div class="ana-idle">另一项分析正在进行，请稍候…</div>';
      return;
    }
    // 该方式开了「自动分析」就直接跑，不再等用户点「分析」。
    // anaRun 自己会把 busy 置上再调回来，这里不会造成递归死循环。
    if (anaAuto(mode)) { anaRun(); return; }
    out.innerHTML = `<div class="ana-idle">${mode === 'simple'
      ? (liveNode ? '点击「分析」扫描该目录（纯本地，不联网）。' : '点击「分析」检查该版本缺失项（纯本地，不联网）。')
      : '点击「分析」，将清单提交 AI 检查。'}</div>`;
  }

  async function anaRun() {
    if (ANA.busy) return;
    const mode = anaMode();

    // 实时预览的文件夹：没有版本快照，就地扫一份轻量清单来算
    if (liveNode) {
      if (liveNode.kind !== 'dir') return;
      const key = anaKey() + '|' + mode;
      if (ANA.map.get(key)) { ANA.err = ''; anaRender(); return; }
      ANA.busy = true; ANA.err = ''; ANA.key = key;
      anaRender();
      let data;
      try {
        if (mode === 'simple') {
          const d = await api('/api/livedir?path=' + encodeURIComponent(liveNode.path));
          if (d && d.error) throw new Error(d.error);
          data = anaCalcSimple({ files: (d && d.files) || [] });
          if (d && d.truncated) data.issues.push({ st: 'warn', t: '文件数量过多，仅扫描前 5000 个', d: '目录过大，清单已截断' });
        } else {
          const d = await postJson('/api/analyze', { dir: liveNode.path, mode });
          if (d && d.error) throw new Error(d.error);
          data = d;
        }
      } catch (e) {
        ANA.busy = false; ANA.err = e.message; ANA.key = key;
        anaRender();
        return;
      }
      ANA.busy = false; ANA.err = '';
      anaCache(key, data);
      anaRender();
      return;
    }

    if (!current || !curVersion) return;
    const v = versionOf(curVersion);
    if (!v) return;
    const key = anaKey() + '|' + mode;
    if (ANA.map.get(key)) { ANA.err = ''; anaRender(); return; }   // 有缓存直接看
    if (mode === 'simple') {
      // 版本线为了快已经不再随身带文件清单（见 lib/store.js 的 index.json），
      // 完整度要算「入口在不在、有没有说明文档」，只能按需拉一次明细。
      // 这是懒加载：不打开完整度面板就永远不发这个请求。
      let vv = v;
      if (!Array.isArray(vv.files)) {
        try {
          const d = await api(`/api/projects/${current.id}/versions/${curVersion}`);
          vv = { ...v, files: ((d && d.version) || {}).files || [] };
        } catch (_) { vv = { ...v, files: [] }; }
      }
      anaCache(key, anaCalcSimple(vv));
      ANA.err = '';
      anaRender();
      return;
    }
    ANA.busy = true; ANA.err = ''; ANA.key = key;
    anaRender();
    let d;
    try {
      d = await postJson('/api/analyze', { projectId: current.id, version: curVersion, mode });
    } catch (e) { d = { error: e.message }; }
    ANA.busy = false;
    if (d && d.error) { ANA.err = d.error; ANA.key = key; anaRender(); return; }
    ANA.err = '';
    anaCache(key, d);
    anaRender();
  }

  // 三选一切换 + 分析按钮。写的是设置里同一个 analyze.mode，两处永远一致。
  $('#anaSeg').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-m]');
    if (!b || b.dataset.m === anaMode()) return;
    await saveConfig({ analyze: { mode: b.dataset.m } });
    anaRender();
  });
  $('#anaGo').onclick = () => anaRun();

  // ============================================================ 批注

  function renderNotes() {
    const n = notes.length;
    const badge = $('#noteCount');
    badge.textContent = n;
    badge.classList.toggle('hidden', !n);

    $('#noteList').innerHTML = n ? notes.map((x, i) => `
      <div class="note-item">
        <button class="note-del" data-i="${i}" title="删除">×</button>
        <div class="ntext">${escapeHtml(x.text)}</div>
        ${x.selector ? `<div class="nloc">${escapeHtml(x.position || '')} · ${escapeHtml(x.selector)}</div>` : ''}
      </div>`).join('') : '<div style="color:var(--fg3);font-size:11.5px">还没有批注</div>';

    $$('#noteList .note-del').forEach((b) => {
      b.onclick = () => {
        notes.splice(Number(b.dataset.i), 1);
        renderNotes(); saveNotes();
      };
    });
  }

  $('#addNote').onclick = () => {
    const t = $('#noteText').value.trim();
    if (!t) return toast('请先输入内容');
    notes.push({
      text: t,
      selector: pendingPick ? pendingPick.selector : '',
      position: pendingPick ? pendingPick.position : '',
      text2: pendingPick ? pendingPick.text : '',
      version: curVersion || '',
    });
    pendingPick = null;
    $('#noteText').value = '';
    $('#pickHint').textContent = '';
    renderNotes(); saveNotes();
  };

  // ============================================================ 点选定位

  // 从文件夹看板点进预览之后的退回入口
  $('#boardBackBtn').onclick = () => backToBoard();

  $('#pickBtn').onclick = () => {
    if (!current || !curVersion) return toast('请先选择一个项目与版本');
    if (weOn) stopTextEdit();            // 两种模式互斥，别让点击同时被两边抢
    picking = !picking;
    $('#pickBtn').classList.toggle('on', picking);
    $('#pickHint').textContent = picking ? '在预览中点击待修改的元素…' : '';
    const msg = { __demonotes: true, type: picking ? 'enable' : 'disable' };
    try { $('#frame').contentWindow.postMessage(msg, previewOrigin()); } catch (_) {}
  };

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || !d.__demonotes) return;
    if (e.origin !== previewOrigin()) return; // 只认预览服务（不同端口 = 不同 origin）
    if (d.type === 'pick') {
      pendingPick = d;
      $('#pickHint').textContent = `已选中 ${d.tag} · ${d.position} · ${d.selector}`;
      picking = false;
      $('#pickBtn').classList.remove('on');
      try { $('#frame').contentWindow.postMessage({ __demonotes: true, type: 'disable' }, previewOrigin()); } catch (_) {}
      if (!$('#noteText').value.trim()) $('#noteText').focus();
    }
    // 改文字模式：页面重新加载（换版、刷新）之后注入脚本是新的一份，
    // 得把模式再告诉它一次，否则用户看到的是「点了没反应」。
    if (d.type === 'ready' && weOn) wePost({ type: 'edit-on' });
    if (d.type === 'edit-count') {
      // 计数只用于「这次会话到底改过没有」，不往界面上摆数字：
      // Office 里没有人盯着「改了 3 处」看，状态栏只有「已保存」。
      if (d.n) weSession.dirty = d.n;
    }
    if (d.type === 'edit-hint') {
      if (d.done) $('#weHint').textContent = '这一段改完了 · 点别的段落继续，或按「完成」';
      else if (d.msg) $('#weHint').textContent = d.msg;
    }
    // ⌘S 落在页面里（焦点在 iframe 上）：Office 里这个键永远可用，
    // 只是这里「存」早就不需要人按了，按一下等于「立刻存，别等那 900ms」。
    if (d.type === 'cmd-s') { weCollect(); }
    if (d.type === 'edit-items') {
      applyTextEdits(d.items || [], d.path || '', d.rid);
    }
    // 页面里按 Esc 退出编辑：这边先把没落盘的存掉，再真的退出。
    if (d.type === 'edit-escape') { stopTextEdit(); }
  });

  // ============================================================ 视口 / 对比

  $$('#vpSwitch button').forEach((b) => {
    b.onclick = () => {
      $$('#vpSwitch button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      $('#frameWrap').dataset.vp = b.dataset.vp;
    };
  });

  $('#compareBtn').onclick = () => {
    compareOn = !compareOn;
    $('#compareBtn').classList.toggle('on', compareOn);
    $('#frameWrap').classList.toggle('hidden', compareOn);
    $('#compareWrap').classList.toggle('hidden', !compareOn);
    if (compareOn && current && curVersion) {
      $('#frameA').src = previewUrlS(current.id, $('#cmpA').value || curVersion);
      $('#frameB').src = previewUrlS(current.id, $('#cmpB').value || curVersion);
    }
  };

  $('#cmpA').onchange = () => { if (current) $('#frameA').src = previewUrlS(current.id, $('#cmpA').value); };
  $('#cmpB').onchange = () => { if (current) $('#frameB').src = previewUrlS(current.id, $('#cmpB').value); };

  function fillCompareSelects() {
    const opts = versions.map((v) => `<option value="${v.version}">${v.version} · ${timeStr(v.time)}</option>`).join('');
    $('#cmpA').innerHTML = opts;
    $('#cmpB').innerHTML = opts;
    if (versions.length >= 2) {
      $('#cmpA').value = versions[versions.length - 2].version;
      $('#cmpB').value = versions[versions.length - 1].version;
    } else if (versions.length === 1) {
      $('#cmpA').value = $('#cmpB').value = versions[0].version;
    }
  }

  // ============================================================ 变更可见（改了啥）

  function openDiff(v) {
    if (!current) return;
    const ch = (versionOf(v) || {}).changed;
    $('#diffTitle').textContent = `${v} 相对上一版的改动`;
    if (!ch || !ch.changes.length) {
      $('#diffFiles').innerHTML = '';
      $('#diffBody').innerHTML = '<div class="diff-empty">这一版没有文件变化</div>';
    } else {
      const mark = { added: '+', modified: '~', removed: '-' };
      $('#diffFiles').innerHTML = ch.changes.map((c) =>
        `<button class="dchip ${c.status}" data-path="${escapeHtml(c.relPath)}">${mark[c.status]} ${escapeHtml(c.relPath)}</button>`
      ).join('');
      $$('#diffFiles .dchip').forEach((el) => {
        el.onclick = () => loadPatch(v, el.dataset.path);
      });
      loadPatch(v, ch.changes[0].relPath);
    }
    $('#diffDrawer').classList.remove('hidden');
  }

  async function loadPatch(v, relPath) {
    $$('#diffFiles .dchip').forEach((el) => el.classList.toggle('on', el.dataset.path === relPath));
    $('#diffBody').innerHTML = '<div class="diff-empty">加载中…</div>';
    const d = await api(`/api/projects/${current.id}/patch?v=${encodeURIComponent(v)}&path=${encodeURIComponent(relPath)}`);
    if (d.error) {
      $('#diffBody').innerHTML = `<div class="diff-empty">${escapeHtml(d.error)}</div>`;
      return;
    }
    renderPatch(d);
  }

  /** 把整段 diff 折叠成「改动周边 ctx 行 + 省略段」 */
  function foldLines(lines, ctx) {
    const keep = new Set();
    lines.forEach((l, i) => {
      if (l.t === ' ') return;
      for (let k = Math.max(0, i - ctx); k <= Math.min(lines.length - 1, i + ctx); k++) keep.add(k);
    });
    if (!keep.size) return lines.length ? [{ fold: true, n: lines.length }] : [];
    const out = [];
    let i = 0;
    while (i < lines.length) {
      if (keep.has(i)) { out.push(lines[i]); i++; continue; }
      let j = i;
      while (j < lines.length && !keep.has(j)) j++;
      out.push({ fold: true, n: j - i });
      i = j;
    }
    return out;
  }

  function renderPatch(d) {
    const label = { added: '新增', modified: '修改', removed: '删除' }[d.status] || '';
    const meta = `<div class="diff-meta">${escapeHtml(d.relPath)} · ${label} · `
      + `<span class="c-add">+${d.stats.add}</span> <span class="c-del">-${d.stats.del}</span>`
      + ` · 对比 ${escapeHtml(d.prevVersion)} → ${escapeHtml(d.version)}</div>`;
    const rows = foldLines(d.lines, 3).map((l) => {
      if (l.fold) return `<div class="dfold">⋯ 省略 ${l.n} 行未改动 ⋯</div>`;
      const cls = l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'ctx';
      const no = l.t === '-' ? l.oldNo : l.newNo;
      return `<div class="dl ${cls}"><span class="dlno">${no || ''}</span>`
        + `<span class="dlsign">${l.t === ' ' ? '' : l.t}</span>`
        + `<span class="dlt">${escapeHtml(l.s)}</span></div>`;
    }).join('');
    $('#diffBody').innerHTML = meta
      + `<div class="diff-lines">${rows || '<div class="diff-empty">无差异</div>'}</div>`;
  }

  $('#diffClose').onclick = () => $('#diffDrawer').classList.add('hidden');

  // ============================================================ 手动编辑
  //
  // 「点选元素」是给 AI 攒批注用的；这里是自己动手改。
  //
  // 改的是**工作目录里的真源**（服务端 GET 会先找 root，再退回快照），
  // 保存后立刻收一版 —— 这样改完那一刻预览就是新版本，不用再去猜「到底改上没改上」。
  // 只在快照里存在的文件（源文件已删/改名）只读，界面上必须说清楚，
  // 否则用户会以为改了这里就等于改了那个页面。
  let editPath = null;       // 当前打开的相对路径
  let editOrig = '';         // 打开时的内容，用来判「改没改」
  let editWritable = false;
  // 抽屉这份文件属于**哪个项目 / 哪个版本**。
  // 不能直接用 current：从文件夹看板里新建完文件当场打开编辑器时，current 是空的
  // （看板不是项目预览态），而文件确实属于那个项目。原来硬用 current 会撞 null，
  // 于是「建完不跳编辑器」—— 用户只看到一个空壳文件，不知道内容往哪写。
  let editPid = null;
  let editVer = '';          // 空串 = 不按版本读，直接读工作目录里的那份

  const editDirtyNow = () => !$('#editDrawer').classList.contains('hidden')
    && editPath !== null && $('#editText').value !== editOrig;

  /** 行号：跟正文同字号同行高，滚动靠 scrollTop 同步（比重建 DOM 便宜得多） */
  function paintGutter() {
    const n = $('#editText').value.split('\n').length;
    const g = $('#editGutter');
    let s = '';
    for (let i = 1; i <= n; i++) s += i + '\n';
    g.textContent = s;
    g.scrollTop = $('#editText').scrollTop;
  }

  function paintEditDirty() {
    const dirty = editDirtyNow();
    $('#editDirty').classList.toggle('hidden', !dirty);
    $('#editSave').disabled = !dirty || !editWritable;
  }

  /** 文件清单：工作目录现有的 + 当前版本里有的（合并，见服务端 editables 的注释） */
  async function loadEditFiles() {
    const q = editVer ? `?v=${encodeURIComponent(editVer)}` : '';
    const d = await api(`/api/projects/${editPid}/editables${q}`);
    return d.files || [];
  }

  async function loadEditFile(rel) {
    $$('#editFiles .dchip').forEach((el) => el.classList.toggle('on', el.dataset.path === rel));
    $('#editFoot').textContent = '读取中…';
    const q = `?path=${encodeURIComponent(rel)}${editVer ? '&v=' + encodeURIComponent(editVer) : ''}`;
    const d = await api(`/api/projects/${editPid}/file${q}`);
    if (d.error) {
      $('#editText').value = '';
      $('#editText').readOnly = true;
      editPath = null;
      editOrig = '';
      editWritable = false;
      paintGutter(); paintEditDirty();
      $('#editTitle').textContent = '编辑 · ' + rel;
      $('#editFoot').innerHTML = `<span class="c-del">${escapeHtml(d.error)}</span>`;
      return;
    }
    editPath = d.path;
    editOrig = d.text || '';
    editWritable = !!d.writable;
    $('#editTitle').textContent = '编辑 · ' + d.path;
    $('#editText').value = editOrig;
    $('#editText').readOnly = !editWritable;
    $('#editText').scrollTop = 0;
    paintGutter(); paintEditDirty();
    $('#editFoot').innerHTML = [
      `<span class="mono">${escapeHtml(String(editOrig.split('\n').length))} 行 · ${Math.max(1, Math.round(d.size / 1024))} KB</span>`,
      editWritable
        ? `<span class="c-mod">写回工作目录：${escapeHtml(d.abs || '')}</span>`
        : '<span class="edit-ro">该文件已不在工作目录中，仅可查看</span>',
      editWritable ? '<span class="dim">保存后立刻收一版</span>' : '',
    ].filter(Boolean).join('<span class="dim"> · </span>');
  }

  /**
   * 打开编辑器抽屉。
   * @param {object} [opt]
   * @param {string} [opt.pid]        打开哪个项目，默认当前预览的那个
   * @param {string} [opt.ver]        按哪个版本读（空 = 直接读工作目录）
   * @param {string} [opt.open]       直接落到哪个文件上，不传就按版本入口文件挑
   * @param {boolean} [opt.allowNoVersion] 没有版本也允许（新建完当场写就属于这种）
   */
  async function openEditor(opt) {
    const o = opt || {};
    const pid = o.pid || (current && current.id) || null;
    if (!pid) return toast('请先选择项目');

    const sameProject = !!(current && current.id === pid);
    const ver = o.ver !== undefined ? o.ver : (sameProject ? curVersion : '');
    // 老规矩：当前项目的版本线是空的，说明还没收过版，先收一版再说。
    // 但「另一个项目里刚新建的文件」没有这个约束 —— 它读到的是工作目录里的真文件。
    if (sameProject && !ver && !o.allowNoVersion) return toast('该项目尚无版本，请先收一版');

    // 改源码和改文字是两条路，开一条就关另一条。
    // 等它把没落盘的那批写完再读文件列表，否则抽屉里是旧内容。
    if (weOn) await stopTextEdit();
    editPid = pid;
    editVer = ver || '';
    const list = await loadEditFiles();
    if (!list.length) return toast('这个项目里没有可编辑的文本文件');

    $('#editDrawer').classList.remove('hidden');
    syncModeSwitch();
    $('#editFiles').innerHTML = list.map((f) => (f.inRoot
      ? `<button class="dchip" data-path="${escapeHtml(f.relPath)}">${escapeHtml(f.relPath)}</button>`
      // 只读的标一下：点开才发现「只能看」比事先知道更烦
      : `<button class="dchip ro" data-path="${escapeHtml(f.relPath)}" title="已不在工作目录中，仅可查看">${escapeHtml(f.relPath)}</button>`
    )).join('');
    $$('#editFiles .dchip').forEach((el) => {
      el.onclick = async () => {
        // 用自绘的确认框，不用原生 confirm（这个软件里所有确认都长一个样）
        if (editDirtyNow()) {
          const yes = await askConfirm(`「${editPath}」存在未保存的修改，切换后将丢失。是否继续切换？`, {
            title: '还有没保存的改动', okLabel: '放弃并切换', cancelLabel: '返回', danger: true,
          });
          if (!yes) return;
        }
        loadEditFile(el.dataset.path);
      };
    });

    // 指定了文件就直接落上去（新建完那条路），否则按版本入口文件挑
    if (o.open) return loadEditFile(o.open);

    // 默认打开入口文件，没有就第一个能写的，再没有就第一个
    const entry = (versionOf(editVer) || {}).entry;
    const first = (entry && list.some((f) => f.relPath === entry && f.inRoot))
      ? entry
      : (list.find((f) => f.inRoot) || list[0]).relPath;
    await loadEditFile(first);
  }

  /**
   * 关抽屉。返回**是否真的关掉了** —— 用户选了「回去保存」时要能把这个「不」
   * 传回给调用方（比如「改文字」得先关抽屉再进模式，人没同意就别硬闯）。
   */
  async function closeEditor(force) {
    if (!force && editDirtyNow()) {
      const yes = await askConfirm(`「${editPath}」存在未保存的修改，关闭后本次修改将丢失。`, {
        title: '还有没保存的改动', okLabel: '放弃并关闭', cancelLabel: '返回保存', danger: true,
      });
      if (!yes) return false;
    }
    $('#editDrawer').classList.add('hidden');
    editPath = null; editOrig = ''; editWritable = false;
    editPid = null; editVer = '';
    syncModeSwitch();
    return true;
  }

  async function saveEditFile() {
    if (!editPath) return;
    if (!editWritable) return toast('该文件仅可查看，无法编辑');
    const text = $('#editText').value;
    if (text === editOrig) { paintEditDirty(); return; }

    $('#editSave').disabled = true;
    $('#editFoot').textContent = '保存中…';
    const d = await api(`/api/projects/${editPid}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: editPath, text }),
    });
    if (d.error) {
      $('#editFoot').innerHTML = `<span class="c-del">保存失败：${escapeHtml(d.error)}</span>`;
      $('#editSave').disabled = false;
      return;
    }

    editOrig = text;
    paintEditDirty();

    // 立刻收一版：不这么做的话，屏幕上还是老版本，用户得等 watcher 的防抖
    // （默认 3 秒）才看到变化，中间那几秒足够让人以为「保存没生效」。
    let ver = null;
    const sn = await api(`/api/projects/${editPid}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '手改 · ' + editPath, source: 'edit' }),
    });
    if (sn && sn.ok && sn.version) ver = sn.version.version || sn.version;

    // 版本线是「当前预览的那个项目」的界面。在别处（文件夹看板 / 另一个项目）
    // 打开抽屉写文件时，这一版只属于 editPid —— 不能拿它去改 current 的屏幕，
    // 否则人正看着 A 的版本线，忽然被换成 B 的。
    const onCurrent = !!(current && current.id === editPid);
    if (onCurrent) {
      await loadVersions();
      if (ver) {
        showVersion(ver);
        $('#newVerBar').classList.add('hidden');
        toast(`已保存并收版 ${ver}`);
      } else {
        toast('已保存（内容与上一版相同，没有产生新版本）');
      }
    } else if (ver) {
      toast(`已保存并收版 ${ver}`);
    } else {
      toast('已保存');
    }
    $('#editFoot').innerHTML = [
      `<span class="c-add">已保存</span>`,
      `<span class="mono">${escapeHtml(editPath)}</span>`,
      d.backup ? `<span class="dim">原文件备份在 ${escapeHtml(d.backup)}</span>` : '<span class="dim">（备份未生成）</span>',
      ver ? `<span class="dim">新版本 ${escapeHtml(ver)}</span>` : '',
    ].filter(Boolean).join('<span class="dim"> · </span>');
  }

  $('#editClose').onclick = () => closeEditor();
  $('#editSave').onclick = () => saveEditFile();

  $('#editText').addEventListener('input', () => { paintGutter(); paintEditDirty(); });
  $('#editText').addEventListener('scroll', () => { $('#editGutter').scrollTop = $('#editText').scrollTop; });
  // Tab 在 textarea 里默认是「跳走焦点」，改代码时几乎是灾难。插两个空格。
  $('#editText').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const ta = e.target;
    const s = ta.selectionStart, t = ta.selectionEnd;
    if (s !== t) {                                   // 有选区就整体缩进
      const head = ta.value.slice(0, s).lastIndexOf('\n') + 1;
      const block = ta.value.slice(head, t).split('\n').map((l) => '  ' + l).join('\n');
      ta.setRangeText(block, head, t, 'select');
    } else {
      ta.setRangeText('  ', s, t, 'end');
    }
    paintGutter(); paintEditDirty();
  });

  $('#newVerGo').onclick = () => {
    const v = $('#newVerBar').dataset.v;
    if (v) showVersion(v);
  };
  $('#newVerX').onclick = () => $('#newVerBar').classList.add('hidden');

  // ============================================================ 直接改文字（在预览里改）
  //
  // 和上面「改源码」是两条路，按场合选：
  //   改源码 —— 改结构、加样式、看上下文；
  //   改文字 —— 就改一句话，不想在几百行里找它。
  //
  // 保存时**不整份回写 outerHTML**：预览里的 DOM 是浏览器解析 + 脚本跑过之后的
  // 样子，回写等于把运行时状态烤进源文件。所以只把「原文 → 新文」这一对发给
  // 服务端做纯文本替换，源码里别的地方一个字节都不动（见 server.js 的 /replace）。

  // 声明成 function 而不是 const 箭头：stopTextEdit 在 applyView 里也会被调到，
  // 而 applyView 在启动阶段就跑，那时 const 还没初始化完。
  function wePost(msg) {
    try { $('#frame').contentWindow.postMessage({ __demonotes: true, ...msg }, previewOrigin()); } catch (_) {}
  }

  /** `/p/<id>/v12/sub/page.html` 或 `/live/<token>/sub/page.html` → `sub/page.html`；认不出就空串 */
  function relFromPreviewPath(pn) {
    const m = String(pn || '').match(/^\/(?:p\/[a-f0-9]+\/v\d+|live\/[A-Za-z0-9_-]+)\/(.*)$/);
    if (!m) return '';
    try { return decodeURIComponent(m[1] || ''); } catch (_) { return ''; }
  }

  /** 路径 / 目录名 → base64url，给 /live/ 的 token 用（中文和空格直接进 URL 会出事） */
  function b64url(s) {
    return btoa(unescape(encodeURIComponent(String(s)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** 从 iframe 的 src 里读出「现在看的是哪个文件」（查参数要剥掉，否则会算进文件名） */
  function relFromFrameSrc(src) {
    try {
      const u = new URL(String(src || ''));
      return relFromPreviewPath(u.pathname) || '';
    } catch (_) { return ''; }
  }

  // ------------------------------------------------------------ 自动保存
  //
  // 参照任何 Office / 笔记软件：**没有「保存」这个动作**。
  // 改完就是改了，打字停一下自己写进文件，状态栏只剩一行「已保存」。
  // 版本不是每敲一下就收一个 —— 那会把版本线塞满只差一个字的版本。
  // 一次编辑会话攒成一个版本，在点「完成」时收。
  //
  // 这条链有三个必须的环节，少一个就退化成「点了没反应」：
  //   1. 注入端按「上次落盘的基线」比差异（不是按最初打开时的内容），
  //      否则第二次保存会拿已经不存在的老文字去源码里找，必然失败；
  //   2. 父页面写盘成功要回执（edit-ack），注入端收到才把基线往前挪；
  //   3. 写盘时按住 watcher（服务端 /replace 里 mute），
  //      否则每存一次它自己就收一版，跟「一次会话一个版本」打架。
  let weSession = { saved: 0, files: new Set(), savedAt: 0 };
  const weWaiters = new Map();
  let weReqSeq = 0;
  let weFailDetail = [];

  function hhmm() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /** 浮条右侧那一格状态：已保存 ＋ 时间 / 正在保存 / 没存上。 */
  function weState(text, kind) {
    const el = $('#weState');
    if (!el) return;
    el.textContent = text;
    el.className = 'we-state' + (kind ? ' ' + kind : '');
    el.title = kind === 'err' && weFailDetail.length ? weFailDetail.join('\n') : '';
    el.onclick = kind === 'err' && weFailDetail.length ? () => {
      uiDialog({
        title: '这些地方没能写回文件',
        message: weFailDetail.join('\n') + '\n\n多半是这段文字由脚本生成、或源码里夹了别的标签。可以切「源码」手动改。',
        okLabel: '知道了',
      });
    } : null;
  }

  /** 请注入端把没落盘的改动交出来，并等它存完。ok=false 表示没成功/超时。 */
  function weCollect(timeout) {
    return new Promise((resolve) => {
      const rid = 'c' + (++weReqSeq);
      let done = false;
      let timer = null;
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        weWaiters.delete(rid);
        resolve(ok);
      };
      weWaiters.set(rid, finish);
      wePost({ type: 'edit-collect', rid });
      timer = setTimeout(() => finish(false), timeout || 6000);
    });
  }

  async function startTextEdit() {
    if (!current) return toast('请先选择项目');
    if (!curVersion) return toast('该项目尚无版本，请先收一版');
    // 改源码的抽屉是盖在预览右半边上的。开着它进改文字，等于在一块被遮住的
    // 页面上点字。反过来 openEditor 也会关掉这边，两条路只能走一条。
    if (!$('#editDrawer').classList.contains('hidden')) {
      const closed = await closeEditor(false);
      if (!closed) return;                   // 人选择回去保存了，就别进这一边
    }
    // 改的是**工作目录里现在的文件**，预览却可能是旧版本：
    // 两边内容对不上，回写时就会「找不到这段文字」。先切到最新版对齐。
    weOn = true;
    weProject = current;
    weSession = { saved: 0, files: new Set(), savedAt: 0 };
    weFailDetail = [];
    syncModeSwitch();
    $('#weBar').classList.remove('hidden');
    weState('已保存', 'saved');
    $('#weHint').textContent = '点要改的文字直接改';

    // 改的是**工作目录里现在的文件**。预览平时看的是某一版档案（/p/<id>/vN），
    // 两者不是同一份东西：agent 刚写完还没收版的那几秒，档案里还是上一版。
    // 这时候点字改，服务端在文件里找不到那段文字，保存必然失败。
    // 所以进「编辑」就把预览切到工作目录本身（/live/<项目根>）：
    // 看到的就是要改的那份文件，一个字都不会错位。
    const rel = relFromFrameSrc($('#frame').src);
    const liveWanted = current.path
      ? withStamp(liveUrl(b64url(current.path), rel))
      : null;
    const sameLive = liveWanted
      && String($('#frame').src || '').split('?')[0].startsWith(liveWanted.split('?')[0]);

    if (liveWanted && !sameLive) {
      $('#frame').src = liveWanted;
      // 换了 src，注入脚本是新的一份，edit-on 由 ready 消息触发。
      weOn = true;
      return;
    }
    wePost({ type: 'edit-on' });
  }

  /**
   * 退出编辑。跟 Office 一样：退出不问你「要不要保存」，
   * 因为一路上已经在存了；这里只把最后没来得及存的那一批兜住。
   */
  async function stopTextEdit() {
    if (!weOn) return;                 // 没开着就别去碰 iframe（启动阶段会被调到）
    const proj = weProject || current;
    await weCollect();
    wePost({ type: 'edit-off' });
    weOn = false;
    syncModeSwitch();
    $('#weBar').classList.add('hidden');

    const s = weSession;
    weSession = { saved: 0, files: new Set(), savedAt: 0 };
    if (!proj || !s || !s.saved) { weProject = null; return; }

    // 一次会话一个版本。note 写清「改的哪个文件」，
    // 以后在版本线里一眼能认出这一版是人手改的。
    const files = [...s.files].join('、');
    // 先记下「这一版是我自己收的」：广播可能比这次响应先到，
    // 到时候 refreshVersions 得认得出它。
    justSnapped = 'pending';
    const sn = await api(`/api/projects/${proj.id}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: `改文字 · ${files}`, source: 'edit' }),
    });
    const ver = (sn && sn.ok && sn.version) ? (sn.version.version || sn.version) : null;
    weProject = null;
    justSnapped = ver || null;
    if (!ver) return;
    // 收版收在别的项目上（人已经切走了）：别去动当前画面
    if (!current || current.id !== proj.id) return;

    // 不能走 loadVersions：它会 showVersion() 重载 iframe。
    // 页面里显示的本来就是刚存进去的内容，重载只会闪一下，
    // 还把刚改的那段滚出视野 —— 人以为自己点错了。
    const d = await api(`/api/projects/${proj.id}/versions`);
    versions = d.versions || [];
    curVersion = ver;
    renderTree(); renderTabs(); renderProps(); renderStatus();
    toast(`已收版 ${ver}（${files}）`);
    // 兜底：广播若没来（比如事件流断了），这个标记不能一直挂着，
    // 否则下一次 agent 产出的新版本会被当成「自己的」而不跳过去。
    setTimeout(() => { if (justSnapped === ver) justSnapped = null; }, 3000);
  }

  async function applyTextEdits(items, previewPath, rid) {
    // 不管成没成，先让注入端知道这一批有结论了：
    // 成功才把基线往前挪，失败就留着下次重试 —— 没有回执它会一直等下去。
    const answer = (ok, reason) => {
      wePost(ok
        ? { type: 'edit-ack', rid }
        : { type: 'edit-nak', rid, reason: reason || '' });
      const w = weWaiters.get(rid);
      if (w) w(ok);
    };

    const proj = weProject || current;
    if (!proj) return answer(false, '没有选中的项目');
    if (!items.length) return answer(true);

    const rel = relFromPreviewPath(previewPath);
    if (!rel) { weState('认不出改的是哪个文件', 'err'); return answer(false, '预览地址无效'); }

    weState('正在保存…', 'saving');
    let d;
    try {
      d = await api(`/api/projects/${proj.id}/replace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: rel, items }),
      });
    } catch (err) {
      weState('没存上 · 点这里看原因', 'err');
      weFailDetail = [String(err.message || err)];
      return answer(false, String(err.message || err));
    }

    if (d.error) {
      weFailDetail = [d.error];
      weState('没存上 · 点这里看原因', 'err');
      return answer(false, d.error);
    }

    // 有一处对不上就一处都不写（服务端是原子的）。
    // 自动保存不该弹窗打断人，把原因收进状态格，需要时点开看。
    if (!d.ok) {
      weFailDetail = (d.failures || []).map((f) =>
        `「${String(f.before).slice(0, 24)}」：${f.reason}`);
      weState(`有 ${weFailDetail.length} 处没存上 · 点这里看原因`, 'err');
      return answer(false, '有位置对不上');
    }

    weSession.saved += items.length;
    weSession.files.add(rel);
    weSession.savedAt = Date.now();
    weFailDetail = [];
    weState('已保存 ' + hhmm(), 'saved');
    answer(true);
  }

  // ------------------------------------------------------------ 三种看法：查看 / 编辑 / 源码
  //
  // 同一份预览的三种用法，一个时刻只有一种：
  //   查看       纯 iframe，点链接照常跳；
  //   编辑       注入脚本把页面上的文字变成可编辑，保存写回工作目录里的源文件；
  //   源码       右侧抽屉里直接改文本文件。
  //
  // 为什么必须互斥：改文字靠的是「页面上这段字 == 文件里这段字」，抽屉一开就盖住
  // 半个页面，人点不准；反过来在改文字时开抽屉，未保存的改动就无声地丢了。
  // 以前是两个各自为政的按钮，看不出「我现在在哪个模式」，所以并成一个分段开关。
  function curMode() {
    if (!$('#editDrawer').classList.contains('hidden')) return 'code';
    return weOn ? 'wysiwyg' : 'view';
  }
  function syncModeSwitch() {
    const m = curMode();
    $$('#modeSwitch [data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    // 浮条只在「编辑」下有用，切走就收掉——留着会挡住页面底部
    if (m !== 'wysiwyg' && !weOn) $('#weBar').classList.add('hidden');
  }
  /** 这个绝对路径属于哪个已导入项目（取最深的那层），以及它在项目里的相对路径。 */
  function projectForPath(abs) {
    const target = normRoot(abs);
    if (!target) return null;
    let best = null;
    let bestLen = -1;
    for (const p of projects) {
      const r = normRoot(p.path);
      if (r && isUnder(target, r) && r.length > bestLen) { best = p; bestLen = r.length; }
    }
    if (!best) return null;
    return { proj: best, rel: relInProject(best, target) || '' };
  }

  /**
   * 实时预览（侧栏直接点文件）是「没有项目上下文」的只读视图 —— 它读的是真实目录，
   * 跟版本线无关。想在里面改东西，得先把它换到项目预览态：那里才有 pid 和版本，
   * 保存（/replace、/file）才知道该写哪个项目的哪个文件。
   * 换不过去（这个文件夹压根没导入）就明说，别让人对着页面点半天没反应。
   */
  async function enterProjectPreviewForEdit() {
    if (current && curVersion) return true;
    if (!liveNode || liveNode.kind !== 'file' || !liveNode.path) return false;
    const hit = projectForPath(liveNode.path);
    if (!hit) {
      toast('这个文件夹还没导入成项目，先在侧栏把它导入，才能在页面上直接改');
      return false;
    }
    const ok = await previewProjectFile(hit.proj, hit.rel);
    if (!ok) toast('这个项目还没有版本，没法在预览里改');
    return ok;
  }

  async function setMode(m) {
    if (m === 'view') {
      if (weOn) stopTextEdit();             // 切走之前先把没落盘的存掉，别偷偷丢改动
      if (!$('#editDrawer').classList.contains('hidden')) {
        const closed = await closeEditor(false);
        if (!closed) { syncModeSwitch(); return; }
      }
      syncModeSwitch();
      return;
    }
    if (m === 'wysiwyg') {
      if (!(await enterProjectPreviewForEdit())) { syncModeSwitch(); return; }
      await startTextEdit();
      syncModeSwitch();
      return;
    }
    if (m === 'code') {
      // 必须等它把没落盘的那一批写完再开抽屉：抽屉里读的是文件，
      // 不等的话打开来还是改之前的旧内容，人以为自己的修改丢了。
      if (weOn) await stopTextEdit();
      // 实时预览里点「源码」也要能改：先把归属算出来，直接开那个项目的这个文件
      if ((!current || !curVersion) && liveNode && liveNode.kind === 'file' && liveNode.path) {
        const hit = projectForPath(liveNode.path);
        if (hit) {
          await openEditor({ pid: hit.proj.id, ver: '', open: hit.rel, allowNoVersion: true });
          syncModeSwitch();
          return;
        }
      }
      await openEditor();
      syncModeSwitch();
    }
  }
  $$('#modeSwitch [data-mode]').forEach((b) => {
    b.onclick = () => setMode(b.dataset.mode);
  });

  // 「完成」= 退出编辑 + 收一版。没有「保存」按钮：
  // 一路上每次停顿都写进文件了，到这儿只剩收版这一件正经事。
  $('#weDone').onclick = () => stopTextEdit();
  // ⌘S 仍然可用（人的肌肉记忆），但它不再是「唯一的保存机会」。
  // 焦点在 iframe 里时按键落在 iframe 上，那边也会拦一次并 post 回来。
  document.addEventListener('keydown', (e) => {
    if (!weOn) return;
    if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 's') {
      e.preventDefault();
      weCollect();
      return;
    }
    // 焦点不在页面里（比如刚点完顶栏按钮）时按 Esc 也该退出。
    // 焦点在页面里那一路由注入脚本处理（那边拦不到父页面的键盘事件）。
    // 有弹窗时让弹窗先吃这一下，否则「Esc 关弹窗」会变成「Esc 退出编辑」。
    // 注意：弹窗是常驻 DOM、靠 .hidden 收起来的，不能只用选择器判断存在，
    // 得问「现在真的看得见吗」——否则永远有一个隐形的 .modal 挡着。
    if (e.key === 'Escape') {
      const modalOpen = [...document.querySelectorAll('.modal')]
        .some((el) => el.getBoundingClientRect().height > 0);
      if (modalOpen) return;
      e.preventDefault();
      stopTextEdit();
    }
  }, true);

  // ============================================================ 批注交出去

  $('#genFeedback').onclick = async () => {
    if (!current) return toast('请先选择项目');
    if (!notes.length) return toast('请先添加批注');
    const d = await api(`/api/projects/${current.id}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: curVersion, notes }),
    });
    if (d.error) return toast(d.error);
    $('#fbPrompt').textContent = d.prompt;
    $('#fbFile').textContent = '已写入：' + d.file;
    $('#fbModal').classList.remove('hidden');
    copy(d.prompt);
    notes = [];                 // 服务端已清空草稿
    renderNotes();
    await loadProjects();
  };

  $('#fbCopy').onclick = () => { copy($('#fbPrompt').textContent); toast('已复制'); };
  $('#fbClose').onclick = () => $('#fbModal').classList.add('hidden');
  // 点遮罩关掉。以前只有捕获/发布/档案这么做，反馈和模板漏了，
  // 于是「点空白处没反应」——用户会以为界面卡住了。
  $('#fbModal').onclick = (e) => { if (e.target.id === 'fbModal') $('#fbClose').click(); };

  // ============================================================ 提示词
  //
  // 三条是硬要求，实现里别绕开：
  //   1. **文件就是接口。** 提示词落进项目档案目录里的 `daily.md`「## 提示词」，
  //      agent 打开就能读，不做任何后端协议（原话：「其实不用接口，直接 ai agent 读文件就好了」）。
  //   2. **只能勾，不能删。** 一条效果不好时要能翻回去重发，所以界面上压根没有删除按钮，
  //      已勾的折进「已归档」，只给一个「重新启用」把它翻回待办。
  //   3. 勾 = AI 已经读过并动过手（正常由 AI 自己改 `[ ]` → `[x]`）。界面**不代它勾**，
  //      手动勾只是给人留一条「我确认过了」的路。

  /** 某个项目的提示词（顺序沿用服务端：未勾在前、按时间倒序） */
  const promptsOf = (pid) => ((promptsCache && promptsCache.items) || [])
    .filter((x) => x.projectId === pid);

  async function loadPrompts() {
    try { promptsCache = await api('/api/prompts'); } catch (_) { promptsCache = null; }
    return promptsCache;
  }

  /** 整段重写某个项目的提示词。勾选 / 取消勾选 / 重新启用都走这一条。 */
  async function savePrompts(pid, items) {
    const r = await api('/api/docs/' + pid, {
      method: 'POST', headers: JSON_HEAD,
      body: JSON.stringify({ action: 'prompts', items }),
    });
    if (r.error) { toast(r.error); return false; }
    await loadPrompts();
    renderPrompts(); renderBoard();
    return true;
  }

  /** 把一批提示词整理成一段能直接粘给 AI 的话（剪贴板用，和文件里的内容对得上） */
  function promptsToClip(name, list) {
    const body = list.map((x, i) => `${i + 1}. ${x.text}`).join('\n');
    return `继续做「${name}」，这一轮的提示词：\n\n${body}\n\n`
      + '均写在该项目的工作日志中（「## 提示词」一节，未勾选的即为待处理项）。'
      + '做完请把对应的 `- [ ]` 改成 `- [x]`，并在「## 日志」末尾追加一行。'
      + '无需删除已勾选项，保留以备后续查阅。';
  }

  // ---------------------------------------------------------- 右侧面板

  function renderPrompts() {
    const el = $('#promptList');
    if (!el) return;
    const badge = $('#promptOpenCount');

    if (!current) {
      el.innerHTML = '<div class="pr-empty">选中一个项目后显示它的提示词。</div>';
      badge.classList.add('hidden');
      return;
    }

    const all = promptsOf(current.id);
    const open = all.filter((x) => !x.done);
    const arch = all.filter((x) => x.done);
    badge.textContent = open.length;
    badge.classList.toggle('hidden', !open.length);

    if (!all.length) {
      el.innerHTML = '<div class="pr-empty">尚未添加提示词。可在下方输入，AI 将从此处读取。</div>';
      return;
    }

    // 待做的全列出来，已归档只报个数——右栏是「现在该干什么」的地方，
    // 不是账本；账本在项目档案里。
    const row = (x, i) => `
      <div class="pr-row ${x.done ? 'done' : ''}">
        <input type="checkbox" ${x.done ? 'checked' : ''} data-pr="${i}">
        <div class="pr-t">${escapeHtml(x.text)}
          ${x.stamp ? `<span class="pr-stamp">${escapeHtml(x.stamp)}</span>` : ''}</div>
      </div>`;

    const shown = open.slice(0, 6);
    el.innerHTML = (shown.length ? shown.map((x) => row(x, all.indexOf(x))).join('')
      : '<div class="pr-empty">没有待做的了。</div>')
      + (open.length > shown.length ? `<div class="pr-more">还有 ${open.length - shown.length} 条待处理，可在项目档案中查看</div>` : '')
      + (arch.length ? `<div class="pr-more" data-open-docs="1">${arch.length} 条已归档（不删，可重新启用）</div>` : '');

    $$('#promptList [data-pr]').forEach((cb) => {
      cb.onchange = () => {
        const i = Number(cb.dataset.pr);
        savePrompts(current.id, all.map((x, k) => ({
          text: x.text, stamp: x.stamp, done: k === i ? cb.checked : x.done,
        })));
      };
    });
    $$('#promptList [data-open-docs]').forEach((b) => {
      b.onclick = () => openDocs(current.id);
    });
  }

  $('#promptAdd').onclick = async () => {
    if (!current) return toast('请先选择项目');
    const t = $('#promptText').value.trim();
    if (!t) return toast('请先输入内容');
    const r = await api('/api/docs/' + current.id, {
      method: 'POST', headers: JSON_HEAD,
      body: JSON.stringify({ action: 'prompt', text: t }),
    });
    if (r.error) return toast(r.error);
    $('#promptText').value = '';
    toast('已写入「' + current.name + '」的工作日志');
    await loadPrompts();
    renderPrompts(); renderBoard();
  };

  // ⌘/Ctrl + Enter 直接发，省一次点按钮
  $('#promptText').onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') $('#promptAdd').click();
  };

  $('#promptToBoard').onclick = () => {
    if (!switchView('board')) return;
    const sec = $('#bsecPrompts');
    if (sec) sec.scrollIntoView({ block: 'center' });
    const t = $('#promptText');
    if (t && t.value.trim()) { $('#pmText').value = t.value; updatePmFoot(); t.value = ''; }
  };

  // ============================================================ 手动收版 / 导入项目

  async function manualSnapshot() {
    if (!current) return toast('请先选择项目');
    const defNote = (settings && settings.config && settings.config.snapshotNote) || '';
    const note = await askText('这一版的备注（可留空）', defNote, { title: '手动收一版', okLabel: '存一版' });
    if (note === null) return; // 取消了
    const d = await api(`/api/projects/${current.id}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note, source: 'manual' }),
    });
    if (d.error) return toast(d.error);
    if (d.ok === false) return toast(d.message);
    toast('已存为 ' + d.version.version);
    $('#newVerBar').dataset.v = d.version.version;
    await loadVersions();
    showVersion(d.version.version);
    await loadProjects();
  }

  $('#snapBtn').onclick = () => manualSnapshot();
  // 右栏版本线那颗「＋ 收一版」：版本都挪到右边了，收版的入口也该在旁边
  const verSnapBtn = $('#verSnap');
  if (verSnapBtn) verSnapBtn.onclick = () => manualSnapshot();

  // 右栏版本线那颗「⇩ 本地」：把当前这一版落地成一个**真实的目录**。
  //
  // 为什么不是「导出 zip」：zip 解压完还是躺在下载文件夹里，而这里要的是
  // git worktree 那种感觉 —— 某一版就在磁盘上有一份，Finder 里能翻、
  // 编辑器能改、另一个 AI 能直接把它当输入目录。
  //
  // 落地目标由服务端决定（数据目录里的 projects/<id>/worktrees/<v>）：
  // 不能放在项目工作目录旁边，否则监听器会把它当成「项目新增了几千个文件」，
  // 一晚上能收出几十个垃圾版本。
  const verWtBtn = $('#verWorktree');
  if (verWtBtn) verWtBtn.onclick = async () => {
    if (!current) return toast('先在左侧选中一个项目');
    if (!curVersion) return toast('这个项目还没有版本，先收一版');
    verWtBtn.disabled = true;
    try {
      const r = await postJson(`/api/projects/${current.id}/worktree`, { version: curVersion });
      if (r.error) return toast(r.error);
      // 说清楚「这一次是真的拷了一份，还是打开已有的那份」：
      // 前者要等几秒，后者是瞬时的，用户得知道自己在等什么。
      const tail = r.skipped ? `，另有 ${r.skipped} 个文件这一版没存内容未写出` : '';
      toast(r.reused
        ? `已有 ${r.version} 的本地副本，已打开（${r.files} 个文件${tail}）`
        : `已生成 ${r.version} 的本地目录：${r.files} 个文件${tail}`);
      openSys(r.path, false);
    } catch (e) {
      toast('生成本地目录失败：' + (e.message || ''));
    } finally {
      verWtBtn.disabled = false;
    }
  };
  // 侧栏头部「⟳」：丢掉缓存强制重读磁盘。轮询是兜底，这颗是用户等不及时的手动挡。
  const treeRefreshBtn = $('#treeRefresh');
  if (treeRefreshBtn) treeRefreshBtn.onclick = () => { refreshTreeAll(); toast('已重新读取磁盘'); };

  // 侧栏头部三个「新建」：HTML / Markdown / SQLite。
  //
  // 建完**当场把新文件打开** —— 新建一个文件却要再点两下才能开始写，
  // 那这个按钮就只是「在磁盘上留了个空壳」，没帮上任何忙。
  // SQLite 是二进制，不进文本编辑器（进去只会是一屏乱码），建完只提示路径。
  // ---------------------------------------------------------------- 新建 HTML 项目
  //
  // 一个页面 = 一个独立文件夹 = 一条独立版本线。
  //
  // 以前「新建 HTML」是往**当前项目**里加一个 index.html。写第一个页面没问题，
  // 写第二个就撞名，写到第五个就分不清谁是谁；版本线也被搅在一起，明明是两个
  // 不相干的产出，diff 里却显示「改了一个文件」。
  //
  // 现在的形态跟 Obsidian 的一个 vault 装一堆笔记一样：
  //   <工作根目录>/<项目名>/index.html + README.md
  // 每建一个 = 新项目 + 收首版 + 立刻打开预览。
  const TPL_KEY = 'dn.tplCollapsed';
  let TPL_LIST = [];
  let EQ_META = null;      // 股权投资项目那份元信息（含可勾选的整理件），见 /api/templates

  function tplCollapsed() {
    try { return localStorage.getItem(TPL_KEY) === '1'; } catch (_) { return false; }
  }

  function renderTplBox() {
    const box = $('#tplBox');
    if (!box) return;
    const closed = tplCollapsed();
    const btn = $('#tplToggle');
    if (btn) btn.textContent = closed ? '模板 ▸' : '模板 ▾';
    box.classList.toggle('hidden', closed);
    if (closed) { box.innerHTML = ''; return; }
    if (!TPL_LIST.length && !EQ_META) { box.innerHTML = '<div class="newpage-hint">正在读取模板…</div>'; return; }

    // 股权项目单独占一整行：它不是「再来一个页面」，而是另一种东西。
    // 混在 10 个小卡片里、只多一个圆点，人根本注意不到。
    const eqCard = EQ_META ? `
      <button class="newpage-card eqrow" data-tpl="__equity"
              title="股权投资项目 · ${escapeHtml(EQ_META.desc || '')}">
        <span class="eq-logo">${EQ_LOGO}</span>
        <span class="eq-txt">
          <span class="nm">股权投资项目</span>
          <span class="eq-sub">资料 / 整理稿 / 信息表 / AI 指令 / 抽取脚本</span>
        </span>
      </button>` : '';

    box.innerHTML =
      '<div class="newpage-grid">'
      + eqCard
      + TPL_LIST.map((t) => `
        <button class="newpage-card" data-tpl="${escapeHtml(t.id)}"
                title="${escapeHtml(t.name)} · ${escapeHtml(t.desc || '')}">
          <span class="dot" style="background:${escapeHtml(t.tone || '#8b93a6')}"></span>
          <span class="nm">${escapeHtml(t.name)}</span>
        </button>`).join('')
      + '</div>'
      + '<div class="newpage-hint">模板 = 一个独立文件夹，各占一条版本线。股权项目会一次建出整套工作目录。</div>';
    $$('#tplBox [data-tpl]').forEach((b) => {
      b.onclick = () => (b.dataset.tpl === '__equity' ? newEquityProject() : newHtmlProject(b.dataset.tpl));
    });
  }

  // 跟服务端 lib/equity.js 的 logo() 是同一个图形：圆饼 + 切块 + 箭头
  // 跟服务端 lib/equity.js 的 logo() 是同一个图形：饼图 + 切出来的一块
  const EQ_LOGO = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">'
    + '<circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.7"/>'
    + '<path d="M12 12V4a8 8 0 0 1 8 8Z" fill="currentColor"/>'
    + '</svg>';

  async function loadTemplates() {
    try {
      const d = await api('/api/templates');
      TPL_LIST = Array.isArray(d.templates) ? d.templates : [];
      EQ_META = d.equity || null;
    } catch (_) { TPL_LIST = []; EQ_META = null; }
    renderTplBox();
  }

  /**
   * 默认项目名就是今天：`2026-12-03`。
   * 一天里建第二个就往后排 `2026-12-03 2` —— 日期当名字最省心，
   * 人不用先想标题才敢点「创建」，事后 rename 也不心疼。
   */
  function freeUntitled() {
    const root = normRoot((settings && settings.derived && settings.derived.inboxDir) || '');
    const used = new Set();
    for (const p of projects) {
      const g = p.group ? normRoot(p.group) : '';
      if (!root || g === root) used.add(p.name);
    }
    const d = new Date();
    const base = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!used.has(base)) return base;
    for (let i = 2; i < 500; i++) if (!used.has(base + ' ' + i)) return base + ' ' + i;
    return base + ' ' + Date.now();
  }

  /** 在左树里把这个项目那一行滚出来（工作区节点可能正收着）。 */
  async function revealProjectRow(id) {
    const p = projects.find((x) => x.id === id);
    if (!p) return;
    if (p.group) {
      const g = normRoot(p.group);
      if (collapsed.has('g:' + g)) { collapsed.delete('g:' + g); saveTreeState(); }
      // 工作区那一层的清单是「建这个项目之前」读的，里面不可能有它。
      // 不作废就会走进兜底的「深层已导入项目」小节 —— 明明就在根下，却像藏在深处。
      fsCache.delete(g);
      fsPromises.delete(g);
      try { await ensureFs(g); } catch (_) {}
    }
    // 项目自身那层也展开：新项目里就两个文件，展开着才像「笔记」
    if (!fsOpen.has(p.path)) { fsOpen.add(p.path); saveTreeState(); }
    renderTree();
    const node = document.querySelector(`#tree .tree-node.proj[data-id="${id}"]`);
    if (!node) return;
    try { node.scrollIntoView({ block: 'center' }); } catch (_) {}
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1200);
  }

  async function openHtmlProject(p) {
    if (!p) return;
    const hit = projects.find((x) => x.id === p.id) || p;
    selectProject(hit.id);
    await revealProjectRow(hit.id);
    // 新页面第一眼该是「长什么样」，不是一张属性表
    const shown = await previewProjectFile(hit, 'index.html');
    if (shown) await setMode('wysiwyg');
  }

  async function newHtmlProject(tplId) {
    const tpl = TPL_LIST.find((x) => x.id === tplId)
      || { id: tplId || 'blank', name: '空白页', desc: '' };
    const root = (settings && settings.derived && settings.derived.inboxDir) || '';
    const got = await uiForm({
      title: '新建页面 · ' + tpl.name,
      message: `会在工作根目录（${root}）下建一个独立文件夹，里面有 index.html 和 README.md。`
        + '每个页面各占一条版本线，互不干扰。',
      fields: [{ key: 'name', label: '项目名', value: freeUntitled(), placeholder: '例如 2026Q1 复盘' }],
      okLabel: '创建',
      cancelLabel: '取消',
    });
    if (got === null) return;
    const name = String(got.name || '').trim();
    if (!name) return toast('项目名不能为空');

    const r = await api('/api/newhtml', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, template: tpl.id }),
    });
    if (r.error) {
      // 撞名时服务端会把已有的那条项目带回来，直接「打开它」比让人去左边找强
      if (r.project) {
        const yes = await askConfirm(`${r.error}，要打开它吗？`, {
          title: '已经有了', okLabel: '打开它', cancelLabel: '算了',
        });
        if (yes) { await loadProjects(); await openHtmlProject(r.project); }
      } else toast(r.error);
      return;
    }
    await loadProjects();
    await openHtmlProject(r.project);
    toast(`已新建「${r.project.name}」· ${tpl.name}`);
  }

  /**
   * 新建股权投资项目。
   *
   * 跟「新建页面」的区别：这里建出来的是一个**目录**（资料 / 整理稿 / 表单 / 指令 / 脚本），
   * 所以要多问一句「生成哪些整理件」。默认把最常用的三个勾上，其余留空 ——
   * 一次全生成，文件夹里十几份空 md，反而不知道从哪下手。
   */
  function freeEquityName() {
    const root = normRoot((settings && settings.derived && settings.derived.inboxDir) || '');
    const used = new Set();
    for (const p of projects) {
      const g = p.group ? normRoot(p.group) : '';
      if (!root || g === root) used.add(p.name);
    }
    const d = new Date();
    const base = `股权-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!used.has(base)) return base;
    for (let i = 2; i < 500; i++) if (!used.has(base + ' ' + i)) return base + ' ' + i;
    return base + ' ' + Date.now();
  }

  function eqNewDialog(root) {
    return new Promise((resolve) => {
      const items = (EQ_META.items || []).map((it) => `
        <label class="eq-item${it.always ? ' lock' : ''}">
          <input type="checkbox" data-id="${escapeHtml(it.id)}"
                 ${it.always || it.def ? 'checked' : ''} ${it.always ? 'disabled' : ''}>
          <span class="eq-it">
            <span class="eq-nm">${escapeHtml(it.name)}</span>
            <span class="eq-ds">${escapeHtml(it.desc || '')}</span>
          </span>
        </label>`).join('');

      const wrap = document.createElement('div');
      wrap.className = 'modal';
      wrap.innerHTML = `
        <div class="modal-box dlg-box eq-dlg" role="dialog" aria-modal="true">
          <div class="modal-head">新建股权投资项目</div>
          <div class="modal-body">
            <div class="dlg-msg">会在 <b>${escapeHtml(root || '工作根目录')}</b> 下建一个文件夹：
              资料放 <code>00-资料</code>，整理稿放 <code>01-整理</code>，
              根上是可填的信息表和给 AI 的指令。</div>
            <label class="dlg-field">
              <span class="dlg-label">项目名（也是文件夹名）</span>
              <input class="dlg-input" data-k="name" spellcheck="false" value="${escapeHtml(freeEquityName())}">
            </label>
            <div class="eq-pick-head">要生成哪些整理件<span class="eq-pick-hint">信息表必选，其它按需</span></div>
            <div class="eq-items">${items}</div>
            <div class="eq-note">建完之后把 BP、审计报告、订单台账拖进 <code>00-资料</code>，
              点右栏「从 00-资料 抽取并回填」，或者直接让 AI 按 <code>AI填写指令.md</code> 填。</div>
          </div>
          <div class="modal-foot">
            <button class="mini" data-act="cancel">取消</button>
            <button class="mini primary" data-act="ok">创建</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);

      const read = () => {
        const name = String((wrap.querySelector('[data-k="name"]') || {}).value || '').trim();
        const picked = ['info'];
        wrap.querySelectorAll('.eq-items input[data-id]').forEach((i) => {
          if (i.checked && !picked.includes(i.dataset.id)) picked.push(i.dataset.id);
        });
        return { name, items: picked };
      };
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
        else if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') {
          e.preventDefault(); e.stopPropagation(); done(read());
        }
      };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('[data-act="cancel"]').onclick = () => done(null);
      wrap.querySelector('[data-act="ok"]').onclick = () => done(read());
      wrap.onclick = (e) => { if (e.target === wrap) done(null); };
      setTimeout(() => { const f = wrap.querySelector('[data-k="name"]'); if (f) { f.focus(); f.select(); } }, 0);
    });
  }

  async function newEquityProject() {
    if (!EQ_META) return toast('模板还没读到，稍等一下再点');
    const root = (settings && settings.derived && settings.derived.inboxDir) || '';
    const got = await eqNewDialog(root);
    if (!got) return;
    if (!got.name) return toast('项目名不能为空');

    const r = await api('/api/equity/new', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: got.name, items: got.items }),
    });
    if (r.error) {
      if (r.project) {
        const yes = await askConfirm(`${r.error}，要打开它吗？`, {
          title: '已经有了', okLabel: '打开它', cancelLabel: '算了',
        });
        if (yes) { await loadProjects(); await openEquityProject(r.project); }
      } else toast(r.error);
      return;
    }
    await loadProjects();
    // 股权项目**不进「编辑」模式**：这一页全是输入框，点一下是想打字，
    // 不是想改文案。进了编辑模式，页面会被套上一层可编辑描边，
    // 点哪儿都在挑段落，反而不能填表。
    await openEquityProject(r.project);
    toast(`已建好「${r.project.name}」· ${(r.items || []).length} 个文件`);
  }

  async function openEquityProject(p) {
    if (!p) return;
    const hit = projects.find((x) => x.id === p.id) || p;
    selectProject(hit.id);
    await revealProjectRow(hit.id);
    const shown = await previewProjectFile(hit, 'index.html');
    if (shown) await setMode('view');
    renderEqBox();
  }

  /**
   * 右栏「股权整理」块：只在当前项目里真有 00-资料 的时候出现。
   *
   * 为什么按目录判而不是按「项目是不是股权项目」判：股权项目被整理过（改名、
   * 换位置、重新导入）之后，光看名字认不出来；而 00-资料 这个目录是它自带的，
   * 删掉就意味着「这已经不是股权项目的工作方式了」，正好该把按钮收起来。
   */
  async function renderEqBox() {
    const head = $('#eqHead');
    const box = $('#eqBox');
    if (!head || !box) return;
    const p = current;
    if (!p) { head.classList.add('hidden'); box.classList.add('hidden'); return; }
    const abs = normRoot(p.path);
    let node = fsCache.get(abs);
    if (!node) {
      try { node = await api(`/api/tree?path=${encodeURIComponent(abs)}`); fsCache.set(abs, node); } catch (_) { node = null; }
    }
    const has = !!(node && Array.isArray(node.dirs) && node.dirs.some((d) => d.name === '00-资料'));
    head.classList.toggle('hidden', !has);
    box.classList.toggle('hidden', !has);
    if (!has) { box.innerHTML = ''; return; }

    box.innerHTML = `
      <div class="eq-act">
        <button class="mini primary" id="eqExtract">从 00-资料 抽取并回填</button>
        <button class="mini" id="eqForm">打开信息表</button>
      </div>
      <div class="eq-hint">抽取只填空格子，人填过的不动；摘录写到 <code>01-整理/_原文摘录.md</code>。</div>`;
    const go = $('#eqExtract');
    if (go) go.onclick = runEquityExtract;
    const fm = $('#eqForm');
    if (fm) fm.onclick = () => openHtmlProject(p);
  }

  async function runEquityExtract() {    const btn = $('#eqExtract');
    if (!btn || btn.disabled) return;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '正在抽取…';
    let r;
    try {
      r = await api('/api/equity/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: current.id }),
      });
    } catch (e) { r = { error: e.message }; }
    btn.disabled = false;
    btn.textContent = old;

    if (r.error) {
      if (Array.isArray(r.skipped) && r.skipped.length) {
        console.warn('跳过的文件', r.skipped);
      }
      return toast(r.error);
    }
    // 抽完立刻把预览刷成新表单：不然人看着的还是旧的那一版，以为没成功
    try { await loadVersions(); } catch (_) {}
    await previewProjectFile(current, 'index.html');
    toast(`抽出 ${r.files}/${r.total} 个文件 · 回填 ${r.filled} 个字段`);
    if (r.skipped && r.skipped.length) {
      toast(`有 ${r.skipped.length} 个文件没抽出来（PDF / .doc 要另存为 docx）`);
    }
  }

  /**
   * 表单页把「我改了」这件事通过 postMessage 发上来，这里替它写进文件。
   *
   * 为什么要绕这一圈：预览是 7701、接口在 7700，中间隔着同源策略。
   * 让 iframe 直接 fetch 会 404，改成页面 → 父窗口 → 接口，三跳但都在自己家里。
   *
   * 只认当前项目：切走之后旧 iframe 还活着，它再发消息过来也不能往
   * 新项目的 index.html 里写。
   */
  let eqSaving = false;
  let eqSaveAgain = null;
  window.addEventListener('message', async (e) => {
    const d = e.data;
    if (!d || d.dn !== 'eq-save' || !current) return;
    // 只认本机预览端口来的：别的网页如果能往这里 postMessage，就等于能改项目文件。
    // （file:// 打开时 origin 是 "null"，这条也会把它挡在外面。）
    if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(String(e.origin || ''))) return;
    if (!d.fields || typeof d.fields !== 'object') return;
    if (eqSaving) { eqSaveAgain = d.fields; return; }   // 后到的覆盖先到的，别排队
    eqSaving = true;
    try {
      const r = await api('/api/equity/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: current.id, fields: d.fields }),
      });
      if (r.error) toast(r.error);
    } catch (_) { /* 网络抖动就算了，下一次输入会再发 */ }
    eqSaving = false;
    if (eqSaveAgain) {
      const again = eqSaveAgain;
      eqSaveAgain = null;
      window.postMessage({ dn: 'eq-save', fields: again }, '*');
    }
  });

  const NEWFILE_KINDS = {
    // html 不在这张表里：它不是「在项目里添一个文件」，而是新建一整个项目。
    // 入口见上面的 newHtmlProject（侧栏按钮和右栏模板卡片都走它）。
    md: { label: 'Markdown', def: 'note.md' },
    sqlite: { label: 'SQLite 数据库', def: 'data.sqlite' },
  };

  /**
   * 新建该落到「哪个项目 + 哪一层子目录」。
   *
   * 三个来源，从准到不准：
   *   1. `cursorDir` —— 左侧树里最后点过的那个文件夹（点行、点展开箭头都算）。
   *      它是唯一能表达「空文件夹」的：空目录进不了看板，dirBoardState 会被清掉，
   *      只有光标还记着它。站在空文件夹里按新建却建到项目根，是最容易被骂的那种。
   *   2. 看板 / 预览里的目录 —— 从看板点进一个文件之后，看板被挪到 boardBack，
   *      人在哪个目录里仍然看得出来。
   *   3. `current` —— 什么都不选时退回当前项目，落项目根。
   *
   * 「项目」不从光标硬猜：光标可能停在一个**没有导入**的工作区子目录里，
   * 这时往回找最近的已导入祖先；一个都没有才退到 current。
   *
   * @returns {{proj: object, dir: string}|null} dir 是相对项目根的路径，
   *          根目录时为空串（接口那边也认空串）。
   */
  /** 工作根目录那个「容器项目」：有就用，没有就当场导进来（幂等）。
   *
   *  为什么新建要绕着项目走：这个软件的最小单位是「项目 + 版本线」，一份没有
   *  归属的文件既不会自动收版，也进不了任何时间线。所以「新建落在工作根目录」
   *  实际是「工作根目录本身也是一条项目」——第一次用时自动登记，之后就一直复用。 */
  async function ensureWorkspaceProject() {
    const root = normRoot((settings && settings.derived && settings.derived.inboxDir) || '');
    if (!root) return null;
    const hit = () => projects.find((x) => normRoot(x.path) === root) || null;
    if (hit()) return hit();
    const d = await postJson('/api/projects', { path: root, name: '工作根目录' });
    if (d.error) { toast('工作根目录登记失败：' + d.error); return null; }
    await loadProjects();
    return hit();
  }

  async function newFilePlace() {
    const mode = (settings && settings.config && settings.config.newFileDir) || 'current';
    const board = dirBoardState || boardBack;
    const bentry = (board && board.entry) || null;

    let here = cursorDir || (bentry && bentry.path) || '';
    // 正在预览一个文件：落点退到它所在的目录（不然文件预览态下新建只剩「项目根」一个选择）
    if (!here && liveNode && liveNode.kind === 'file' && liveNode.path) here = parentDir(liveNode.path);
    here = here ? normRoot(here) : '';

    // 「工作根目录」：产出落在自己的工作目录里，不管此刻站在哪个 agent 项目里。
    // 光标如果本来就在工作根目录内部，就尊重它（比如刚在工作根里点过 site/）。
    if (mode === 'workspace') {
      const wp = await ensureWorkspaceProject();
      if (!wp) return null;
      const dir = (here && isUnder(here, normRoot(wp.path))) ? (relInProject(wp, here) || '') : '';
      return { proj: wp, dir };
    }

    let proj = null;
    // 项目行点开的看板直接带着 projectId，最准，先用它
    if (bentry && bentry.projectId) proj = projects.find((x) => x.id === bentry.projectId) || null;
    // 否则找「包含 here、且最深」的已导入项目
    if (!proj && here) {
      let bestLen = -1;
      for (const x of projects) {
        const root = normRoot(x.path);
        if (!root || !isUnder(here, root)) continue;
        if (root.length > bestLen) { proj = x; bestLen = root.length; }
      }
    }
    if (!proj) proj = current || null;
    if (!proj) return null;

    let dir = '';
    if (mode === 'current' && here) dir = relInProject(proj, here) || '';
    return { proj, dir };
  }

  $$('[data-newfile]').forEach((btn) => {
    btn.onclick = async () => {
      const kind = btn.dataset.newfile;
      // HTML：不是「往当前项目里加一个 index.html」，而是新建一个独立项目
      if (kind === 'html') return newHtmlProject('blank');
      const k = NEWFILE_KINDS[kind];
      if (!k) return;
      const place = await newFilePlace();
      if (!place) return toast('请先选择一个项目');
      const target = place.proj;
      if (!target.path) return toast('这个项目没有工作目录，不能在里面新建文件');

      // 弹窗把「建在哪」**摆出来**，而不是只写在说明里。
      // 落点是跟着左侧光标走的（点行、点箭头、点看板条目都算），这事不写出来
      // 就等于让人猜：明明心里想着 `site/`，一问「新建」只看到项目名，就会觉得
      // 「位置没了」。真正想换地方的时候，当场改这一栏也比先回左边点文件夹快。
      const got = await uiForm({
        title: '新建 ' + k.label,
        message: `建在项目「${target.name}」里。位置一栏可以改：留空 = 项目根；`
          + '要往深处放就写相对路径（如 site/css），那一层必须已经存在。',
        fields: [
          { key: 'name', label: '文件名', value: k.def, placeholder: k.def },
          { key: 'dir', label: '位置（相对项目根）', value: place.dir || '', placeholder: '留空 = 项目根' },
        ],
        okLabel: '创建',
        cancelLabel: '取消',
      });
      if (got === null) return;
      const name = String(got.name || '').trim();
      if (!name) return toast('文件名不能为空');
      // 名字里带路径 = 在落点下面再开一层，不必先回左边点文件夹。
      // 只拆到最后一个 `/` 为止，前面的一段段当子目录；`..` 一律拒绝
      // （别让人按错键盘就把文件写到项目外）。
      // 拆出来的这段和落点是两回事：落点必须已经存在（光标可能停在一个刚删掉的目录上），
      // 而名字里写的子路径是当场的意思表示，允许服务端一并建出来。
      const segs = name.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
      if (segs.some((s) => s === '..')) return toast('文件名里不能带 ..');
      const base = segs.pop() || k.def;
      const sub = segs.join('/');
      // 弹窗里填的位置（可能是空串 = 项目根，也可能是一串子目录）
      const dirIn = String(got.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (dirIn.split('/').some((s) => s === '..')) return toast('位置里不能带 ..');

      btn.disabled = true;
      const r = await api(`/api/projects/${target.id}/newfile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, name: base, dir: dirIn, sub }),
      });
      btn.disabled = false;
      if (r.error) {
        // 重名是最常见的一次「没建成」：项目里本来就有 index.html。
        // 光弹一句「已经存在同名文件」等于把人丢在原地 —— 他想要的多半就是那份文件，
        // 顺势打开它才是他这一刻的目的。
        if (/已经存在同名文件/.test(r.error)) {
          const rel = [dirIn, sub, base].filter(Boolean).join('/');
          const yes = await askConfirm(`${rel} 已经存在了，要打开它继续改吗？`, {
            title: '文件已存在', okLabel: '打开它', cancelLabel: '算了',
          });
          if (yes) {
            // HTML 也一样：直接看着改，别又把人塞进代码抽屉
            if (kind === 'html' && await previewProjectFile(target, rel)) {
              await setMode('wysiwyg');
              return;
            }
            await openEditor({ pid: target.id, ver: '', open: rel, allowNoVersion: true });
          }
          return;
        }
        return toast(r.error);
      }

      // 先把新文件所在那层展开，再丢缓存重读树。
      // 顺序反了会先看到一帧「读取中…」：refreshTreeAll 清掉 fsCache 时，那颗
      // 目录已经记在 fsOpen 里，于是行是展开的、内容是空的。
      if (r.abs) {
        cursorDir = normRoot(parentDir(r.abs));  // 落点跟着走：左侧那一行会画竖线
        await revealInTree(r.abs);               // 逐级展开到它，不然屏幕上一点动静都没有
      } else {
        refreshTreeAll();
      }
      toast('已新建 ' + r.path);
      if (kind === 'sqlite') return;

      // 建完**当场把这份文件打开**。原来只在「正在预览这个项目」时才跳编辑器，
      // 站在文件夹看板里新建就只弹一句「已新建」——文件是空了，内容往哪写没人说，
      // 等于让人自己去翻。现在抽屉认「项目」而不是「当前预览」，在哪儿新建都能写。
      // HTML 新建完**直接看**，不进代码抽屉：
      //   先在项目预览里把这个具体文件打开（入口若是 index.html，不这么做根本看不见它），
      //   再切到「编辑」——点页面上的字就能改，保存写回工作目录。
      // 预览不出来（项目连一版都还没有）才退回源码抽屉，至少能写。
      if (kind === 'html') {
        const shown = await previewProjectFile(target, r.path);
        if (shown) return setMode('wysiwyg');
      }
      await openEditor({ pid: target.id, ver: '', open: r.path, allowNoVersion: true });
    };
  });
  // 右栏「工作进程」的档位和 ↻：换天数只是重画缓存，↻ 才真的去重扫一遍会话日志
  const tlDaysSel = $('#tlDays');
  if (tlDaysSel) tlDaysSel.onchange = () => renderTimeline();
  const tlRefreshBtn = $('#tlRefresh');
  if (tlRefreshBtn) tlRefreshBtn.onclick = async () => {
    if (!current) return;
    tlRefreshBtn.disabled = true;
    try {
      await api(`/api/who/timeline?pid=${encodeURIComponent(current.id)}&force=1`);
      renderTimeline();
      toast('已重扫会话日志');
    } catch (e) {
      toast('重扫失败：' + (e.message || ''));
    } finally {
      tlRefreshBtn.disabled = false;
    }
  };

  // ---------------------------------------------------------- 导入目录
  //
  // 默认动作是「导入整个文件夹」：连同里面所有子文件夹一起收进来，
  // 递归穿透到底。原来默认是先扫子项目让用户挑——实测用户拿它导入
  // 一个 22GB 的资料大目录时，只被引导着挑了个小子文件夹，
  // 「明明导入了一整个文件夹」和实际收进来的东西对不上。
  // 挑子项目降级为可选动作（「挑里面的子项目…」按钮），想分开建线再用。

  let scanResult = null;      // 当前目录的扫描结果，目标一变就作废
  let scanChecked = new Set();

  function clearScan() {
    scanResult = null;
    scanChecked = new Set();
    $('#scanBox').classList.add('hidden');
    updateScanOk();
  }

  function updateScanOk() {
    const b = $('#scanOk');
    if (!b) return;
    b.textContent = `导入选中的 ${scanChecked.size} 个`;
    b.disabled = scanChecked.size === 0;
  }

  /** 「全选」那颗按钮的两种身份：还有没勾的就写「全选」，全勾上了就写「全不选」 */
  function paintScanAll() {
    const b = $('#scanAll');
    if (!b) return;
    const total = scanResult ? scanResult.list.length : 0;
    b.classList.toggle('hidden', !total);
    b.textContent = total && scanChecked.size >= total ? '全不选' : '全选';
    b.title = b.textContent === '全选'
      ? '勾选当前全部项目（包括没有可预览页面的）'
      : '全部取消勾选';
  }

  function scanToggleAll() {
    if (!scanResult) return;
    const all = scanResult.list.map((c) => c.path);
    // 已经全勾上 → 变成全清；否则全勾（含疑似、含没有页面的）
    scanChecked = new Set(scanChecked.size >= all.length ? [] : all);
    $$('#scanList input[type=checkbox]').forEach((el) => { el.checked = scanChecked.has(el.dataset.p); });
    paintScanAll();
    updateScanOk();
  }

  /** 面包屑：每一段都能点着往回跳 */
  function renderCrumb(absPath) {
    if (!absPath) { $('#crumbBar').innerHTML = ''; return; }
    const win = absPath.includes('\\');
    const sep = win ? '\\' : '/';
    const parts = absPath.split(/[\\/]/).filter(Boolean);
    const html = parts.map((seg, i) => {
      const upto = (win ? '' : sep) + parts.slice(0, i + 1).join(sep);
      return `<a class="cr-seg" data-p="${escapeHtml(upto)}" title="${escapeHtml(upto)}">${escapeHtml(seg)}</a>`;
    }).join(`<span class="cr-sep">${sep}</span>`);
    // POSIX 路径补一个根斜杠，否则显示成 "Users/..." 看着不像绝对路径
    $('#crumbBar').innerHTML = (win ? '' : `<span class="cr-sep">${sep}</span>`) + html;
    $$('#crumbBar .cr-seg').forEach((el) => { el.onclick = () => browse(el.dataset.p); });
  }

  async function browse(p) {
    const d = await api('/api/browse?path=' + encodeURIComponent(p || ''));
    if (d.error) return toast(d.error);
    $('#pathInput').value = d.current;
    renderCrumb(d.current);
    const up = `<div class="dir-item up" data-p="${escapeHtml(d.parent)}"><span class="di-ico">↑</span>上一级</div>`;
    $('#dirList').innerHTML = up + d.dirs.map((x) =>
      `<div class="dir-item" data-p="${escapeHtml(x.path)}"><span class="di-ico">▸</span>${escapeHtml(x.name)}</div>`).join('');
    // 单击就进入。原来是「单击只填路径、双击才进入」——双击没人猜得到，
    // 实际用起来就是「点了没反应」。
    $$('#dirList .dir-item').forEach((el) => {
      el.onclick = () => browse(el.dataset.p);
    });
    clearScan(); // 换了目标，上一次扫出来的结果作废
  }

  /** 扫描当前目录，列出里面可以单独建版本线的子项目 */
  async function runScan() {
    const p = $('#pathInput').value.trim();
    if (!p) { toast('请填写路径'); return null; }
    const d = await api('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: p }),
    });
    if (d.error) { toast(d.error); return null; }

    const list = [];
    if (d.rootProject) list.push({ ...d.rootProject, isRoot: true });
    list.push(...d.candidates);
    scanResult = { ...d, list };
    // 默认只勾「像项目」的。疑似项照样列出来但不勾——
    // 藏起来会让人以为扫漏了，默认勾上又会收进一堆模板碎片。
    scanChecked = new Set(list.filter((c) => c.strong).map((c) => c.path));
    renderScan();
    return scanResult;
  }

  function renderScan() {
    const r = scanResult;
    if (!r) return;
    // 「项目」不再只认 html：只有 markdown、只有图片的文件夹同样是能打开看的产出物。
    // 连一张图都没有的（视频、PDF、压缩包、源码）也列——打不开不等于不能导入。
    const kindMeta = (c) => {
      const parts = [];
      if (c.htmlCount) parts.push(`${c.htmlCount} 个 html`);
      if (c.mdCount) parts.push(`${c.mdCount} 个 markdown`);
      if (c.imageCount) parts.push(`${c.imageCount} 张图`);
      if (!parts.length) return c.files ? '没有可预览的页面' : '空文件夹';
      return parts.join(' · ');
    };
    $('#scanBox').classList.remove('hidden');
    $('#scanTitle').textContent = `${r.name} 里有 ${r.list.length} 个可以导入的项目`;
    $('#scanList').innerHTML = r.list.map((c) => `
      <label class="scan-item${c.plain ? ' plain' : (c.strong ? '' : ' weak')}">
        <input type="checkbox" data-p="${escapeHtml(c.path)}"${scanChecked.has(c.path) ? ' checked' : ''}>
        <span class="si-main">
          <span class="si-name" title="${escapeHtml(c.path)}">${escapeHtml(c.relPath || (r.name + '（本目录）'))}</span>
          <span class="si-meta">${kindMeta(c)} · 共 ${c.files} 个文件${c.hasIndex ? ' · 有首页' : ''}${c.strong || c.plain ? '' : ' · 疑似'}</span>
        </span>
      </label>`).join('');
    $$('#scanList input[type=checkbox]').forEach((el) => {
      el.onchange = () => {
        if (el.checked) scanChecked.add(el.dataset.p); else scanChecked.delete(el.dataset.p);
        updateScanOk();
        paintScanAll();
      };
    });
    const weak = r.list.filter((c) => !c.strong && !c.plain).length;
    const plain = r.list.filter((c) => c.plain).length;
    $('#scanNote').textContent = [
      weak ? `${weak} 个疑似项目（文件很少）默认未勾选` : '',
      plain ? `${plain} 个没有可预览的页面，如需一并导入请勾选` : '',
    ].filter(Boolean).join('；');
    paintScanAll();
    updateScanOk();
  }

  async function registerSingle(p) {
    const d = await api('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: p, name: $('#nameInput').value.trim() }),
    });
    if (d.error) return toast(d.error);
    $('#addPanel').classList.add('hidden');
    $('#nameInput').value = '';
    clearScan();
    if (d.snapshot && d.snapshot.partial) {
      toast('已导入，初始版本仅保存了小文件的内容（大文件过多，超出单版复制预算）');
    } else if (d.snapshot && d.snapshot.mode === 'lite') {
      toast(`已导入（项目本身不复制，只记清单），初始版本 ${d.snapshot.version} 共 ${d.snapshot.files.length} 个文件`);
    } else {
      toast('已导入' + (d.snapshot ? '，并收取初始版本 ' + d.snapshot.version : '，等待 agent 产出'));
    }
    await loadProjects();
    selectProject(d.project.id);
  }

  $('#addToggle').onclick = () => {
    const hidden = $('#addPanel').classList.contains('hidden');
    $('#addPanel').classList.toggle('hidden', !hidden);
    if (hidden) browse('');
  };
  $('#addCancel').onclick = () => { $('#addPanel').classList.add('hidden'); clearScan(); };
  const _scanAllBtn = $('#scanAll');
  if (_scanAllBtn) _scanAllBtn.onclick = scanToggleAll;

  // 「浏览」= 用系统的选文件夹面板。没外壳时退回自绘列表（原来就是这个行为）。
  // 选中后走 browse()：路径、面包屑、子目录列表一起换到那一层 ——
  // 只把路径填进输入框而不换列表的话，人会以为「选了但没进去」。
  $('#pickDir').onclick = async () => {
    const cur = $('#pathInput').value.trim();
    const p = await dnPickFolder(cur, '选一个要导入的工作目录');
    if (p === undefined) { browse(cur); return; }
    if (!p) return;
    await browse(p);
  };
  // 按钮上的字是「浏览」，但两套壳弹出来的东西不一样：应用里是访达那张脸，
  // 网页版只能自己画。悬停时说清楚，免得在网页版上点出一个自绘列表还以为坏了。
  if (dnCanPickFolder()) $('#pickDir').title = '打开系统的选文件夹面板';

  // 手动改路径 = 换了目标，上一次的扫描结果立刻作废。
  // 不这么做的话会出现很难理解的错：扫完 A 目录、把路径改成 B、再点「导入」，
  // 会把 A 的子项目全部导入到 B 这个工作区名下（第二次点击走的是批量导入分支）。
  $('#pathInput').oninput = () => {
    if (scanResult && $('#pathInput').value.trim() !== scanResult.root) clearScan();
  };

  // 导入整个文件夹 = 默认动作，一步到位，不做任何「先扫一眼再挑」的弯路。
  // 收首版在服务端同步做，大目录会慢一点（有复制预算兜底，不会再卡死）。
  $('#addOk').onclick = async () => {
    const p = $('#pathInput').value.trim();
    if (!p) return toast('请填写路径');
    return registerSingle(p);
  };

  // 挑子项目 = 可选动作：扫一遍里面的候选，勾着分开建线
  $('#addScan').onclick = async () => {
    const p = $('#pathInput').value.trim();
    if (!p) return toast('请填写路径');
    const r = await runScan();
    if (r && !r.list.length) {
      toast('未扫描到可单独建立版本线的子项目，请直接点击「导入整个文件夹」');
      $('#scanBox').classList.add('hidden');
    }
  };
  $('#scanCancel').onclick = () => clearScan();
  $('#scanOk').onclick = async () => {
    const p = $('#pathInput').value.trim();
    if (!p) return toast('请填写路径');
    // 把勾选的批量导入，统一挂到当前目录这个工作区下面
    const paths = [...scanChecked];
    if (!paths.length) return toast('未勾选项目');
    const d = await api('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths, group: p }),
    });
    if (d.error) return toast(d.error);
    const n = (d.projects || []).length;
    $('#addPanel').classList.add('hidden');
    clearScan();
    toast(`已导入 ${n} 个子项目` + (d.failed && d.failed.length ? `，${d.failed.length} 个失败` : ''));
    await loadProjects();
    if (d.projects && d.projects.length) selectProject(d.projects[0].id);
  };

  // ============================================================ 中台看板

  async function loadBoard() {
    boardCache = await api('/api/board');
    try { activityCache = await api('/api/activity'); } catch (_) { activityCache = null; }
    // 提示词单独一组接口：它不在 board 里，因为「谁提了什么」这件事
    // 对每个项目都是可写可读的，不该被看板的缓存周期绑住。
    await loadPrompts();
    renderBoard();
    renderProps();
    renderPrompts();
    try { heatCache = await api('/api/heat'); } catch (_) { heatCache = null; }
    renderHeatmap();
    try { tokenCache = await api('/api/tokens'); } catch (_) { tokenCache = null; }
    renderTokens();
  }

  function heatLevel(n) {
    if (!n) return '';
    if (n >= 7) return 'l4';
    if (n >= 4) return 'l3';
    if (n >= 2) return 'l2';
    return 'l1';
  }

  // 版本来源的中文名与环形图配色：两处共用一份，改颜色只改这里
  const SRC_CN = {
    auto: '自动收版', manual: '手动收版', init: '初始版本',
    rollback: '回滚后', 'before-rollback': '回滚前保底',
  };
  const SRC_COLOR = ['var(--acc)', 'var(--blue)', 'var(--mod)', 'var(--acc2)', 'var(--fg2)'];

  function pctInt(n, d) { return d > 0 ? Math.round((n / d) * 100) : 0; }

  function renderBoard() {
    const b = boardCache;
    if (!b) return;
    const { cards, activity, pending } = b;
    const s = b.stats || { projects: cards.length, versions: 0, week: { now: 0, prev: 0 }, idleProjects: 0, sources: {}, funnel: { registered: 0, hasVersion: 0, closed: 0, stable: 0 } };
    const pendAll = pending || [];
    // 待办里的「批注 / 反馈」只放真的还悬着的。已经闭环的那几条在跟进表里就有状态，
    // 再列一遍是重复，还会让「待回」两个字不成立。闭环数单独收成一行小字。
    const pend = pendAll.filter((p) => !p.resolved);
    const doneCount = pendAll.length - pend.length;
    const totalVers = s.versions || cards.reduce((x, c) => x + c.versionCount, 0);

    // 提示词：未勾的就是「这轮还悬着的事」，和「等 agent 改的反馈」不是一回事，
    // 但都是「该有人动手」，所以并排出现在待办里。
    const allPrompts = (promptsCache && promptsCache.items) || [];
    const openPrompts = allPrompts.filter((x) => !x.done);
    const openProj = new Set(openPrompts.map((x) => x.projectId)).size;

    $('#boardSub').textContent = cards.length
      ? `${cards.length} 个项目 · ${totalVers} 个版本`
        + (activity[0] ? ` · 最近收版 ${agoStr(activity[0].time)}` : '')
      : '还没有导入任何项目';

    // ① 指标带 ------------------------------------------------------------
    // 环比只在「上周有数」时给差值；上周是 0 就直接说 0，免得出现 +∞%。
    const wk = s.week || { now: 0, prev: 0 };
    const diff = wk.now - wk.prev;
    const wow = !wk.prev
      ? (wk.now ? '上周 0 版' : '上周亦无')
      : (diff === 0 ? '与上周持平' : (diff > 0 ? `较上周 +${diff}` : `较上周 ${diff}`));

    // 前四格全是**版本口径**（收版才有数）。第五项「今日在动」是**文件口径**
    // （读了文件就算，不需要收版），所以它不做成卡片，单独一条横条挂在下面。
    // 两把尺子必须同时在场：用户看到「今日进度」写着十几个目录在动、上面却是
    // 「项目 1 / 近 7 天收版 0」，第一反应是「统计坏了」——界面得先自己说清楚。
    $('#boardKpis').innerHTML = [
      { k: '项目', v: s.projects, sub: s.idleProjects ? `${s.idleProjects} 个停滞` : '均活跃', cls: s.idleProjects ? 'warn' : '' },
      { k: '版本', v: totalVers, sub: s.projects ? `均 ${(totalVers / s.projects).toFixed(1)} 版/个` : '还没开始', cls: '' },
      { k: '近 7 天收版', v: wk.now, sub: wow, cls: diff > 0 ? 'up' : '' },
      { k: '待办提示词', v: openPrompts.length, sub: openPrompts.length ? `${openProj} 个项目还没做完` : '已清空', cls: openPrompts.length ? 'warn' : '' },
    ].map((c) => `<div class="kpi ${c.cls}">
        <div class="kpi-k">${c.k}</div>
        <div class="kpi-v">${c.v}</div>
        <div class="kpi-sub" title="${escapeHtml(c.sub)}">${escapeHtml(c.sub)}</div>
      </div>`).join('');

    // ② 今日在动：来自活动账本（activity.json），和版本线无关
    const actItems = ((activityCache && activityCache.items) || []).filter((x) => x.level !== 2);
    const actDirs = actItems.length;
    const actFiles = actItems.reduce((n, x) => n + (x.files || 0), 0);
    const actBytes = actItems.reduce((n, x) => n + (x.bytes || 0), 0);
    const actUnreg = actItems.filter((x) => !x.registered).length;
    const actEl = $('#boardAct');
    if (actEl) {
      // 整理（整片文件换位置）**单独说一句**，不并进上面的文件数：
      // 那些文件一个字节都没改，算进去就成了「今天改了两万个文件」，正好是假的。
      const tidyToday = (activityCache && activityCache.moves) || [];
      const tidyTip = tidyToday.map((m) => `${m.from} → ${m.to}`).join('\n');
      const tidyBit = tidyToday.length
        ? ` <span class="kpi-act-note" title="${escapeHtml(tidyTip)}">· 整理 ${tidyToday.length} 次</span>`
        : '';
      // 不做成 flex 里一串可伸缩的小块：主列只有 ~350px，多几个块就会把
      // 「8.7 GB」拆成两行、「看明细」竖着断成两个字。当一段普通文字写，
      // 窄了就自然换行，宽了就是一行，怎么都不难看。
      actEl.innerHTML = actDirs
        ? `<span class="kpi-act-k">今日在动</span>
           <b>${actDirs}</b> 个目录 · ${actFiles} 个文件 · ${fmtBytes(actBytes)}
           <span class="kpi-act-note">（${actUnreg ? `其中 ${actUnreg} 个尚未纳入项目` : '全部已纳入项目'}）</span>${tidyBit}`
        : `<span class="kpi-act-k">今日在动</span><span class="kpi-act-note">今日未检测到改动</span>${tidyBit}`;
    }

    // ③ 漏斗 --------------------------------------------------------------
    // 四层是严格嵌套的（后一层是前一层子集），所以宽度只会往下收，
    // 不会出现「下宽上窄」那种一眼错的图。
    const f = s.funnel || { registered: 0, hasVersion: 0, closed: 0, stable: 0 };
    const stages = [
      { n: f.registered, t: '导入项目', c: 'var(--fg2)' },
      { n: f.hasVersion, t: '已有版本线', c: 'var(--blue)' },
      { n: f.closed, t: '反馈闭过环', c: 'var(--mod)' },
      { n: f.stable, t: '稳定迭代', c: 'var(--acc)' },
    ];
    $('#boardFunnel').innerHTML = f.registered ? stages.map((st) => {
      const w = Math.max(16, pctInt(st.n, f.registered));
      return `<div class="fn-row">
        <div class="fn-bar" style="width:${w}%;background:${st.c}">
          <span class="fn-t">${st.t}</span><span class="fn-n">${st.n}</span>
        </div>
        <span class="fn-p">${pctInt(st.n, f.registered)}%</span>
      </div>`;
    }).join('') : '<div class="pendempty">还没有导入项目</div>';

    // ④ 阶段转化 ----------------------------------------------------------
    const conv = [
      { t: '收版率', a: f.hasVersion, b: f.registered, hint: '导入后已产生版本' },
      { t: '闭环率', a: f.closed, b: f.hasVersion, hint: '提交反馈后 agent 已完成修改' },
      { t: '稳定率', a: f.stable, b: f.closed, hint: '修改后仍能持续迭代' },
    ];
    $('#boardConv').innerHTML = conv.map((c) => {
      const p = pctInt(c.a, c.b);
      const lv = !c.b ? '' : (p >= 60 ? 'good' : p >= 30 ? 'mid' : 'bad');
      return `<div class="cv-row">
        <div class="cv-top"><span>${c.t}</span><b class="${lv}">${c.b ? p + '%' : '—'}</b></div>
        <div class="cv-bar"><i class="${lv}" style="width:${c.b ? p : 0}%"></i></div>
        <div class="cv-sub">${c.b ? `${c.a} / ${c.b}` : '还没有基数'} · ${c.hint}</div>
      </div>`;
    }).join('');

    // ⑤ 项目跟进表 --------------------------------------------------------
    // 排序就是「该谁动手」：你得动手 → 没人动 → 等 agent → 正常。
    // 同一档里按停滞天数从多到少，放最上面的永远是最该点开的那条。
    // 用 pendAll 建索引：判断「已闭环」要能看到那条 resolved 的反馈记录，
    // 而清单里已经不显示它了。
    const pendBy = {};
    pendAll.forEach((p) => { (pendBy[p.projectId] = pendBy[p.projectId] || []).push(p); });

    function rowState(c) {
      const ps = pendBy[c.id] || [];
      const hasNotes = ps.some((x) => x.type === 'notes');
      const fb = ps.find((x) => x.type === 'feedback');
      if (hasNotes) return { k: 'act', t: '批注待反馈', rank: 0 };
      if (!c.versionCount) return { k: 'new', t: '未入版', rank: 1 };
      if (c.daysIdle !== null && c.daysIdle !== undefined && c.daysIdle >= 7) {
        return { k: 'idle', t: `停滞 ${c.daysIdle} 天`, rank: 1 };
      }
      if (fb && !fb.resolved) return { k: 'wait', t: '待 agent 修改', rank: 2 };
      if (fb && fb.resolved) return { k: 'done', t: '已闭环', rank: 3 };
      return { k: 'ok', t: '正常', rank: 3 };
    }

    const rows = cards.map((c) => ({ c, st: rowState(c) }))
      .sort((x, y) => (x.st.rank - y.st.rank)
        || ((y.c.daysIdle === null || y.c.daysIdle === undefined ? -1 : y.c.daysIdle)
          - (x.c.daysIdle === null || x.c.daysIdle === undefined ? -1 : x.c.daysIdle)));

    // 每个项目还有几条没做的提示词，挂在名字后面——一眼看出该点谁
    const pmCount = {};
    openPrompts.forEach((x) => { pmCount[x.projectId] = (pmCount[x.projectId] || 0) + 1; });

    $('#boardTable').innerHTML = rows.length ? `<div class="ft-head">
        <span>项目</span><span>状态</span><span>最新版本</span><span>上次变动</span>
        <span class="ft-heat">版本节奏</span><span class="ft-num">版本数</span>
      </div>` + rows.map(({ c, st }) => `
      <div class="ft-row" data-id="${c.id}" title="${escapeHtml(c.path)}">
        <span class="ft-name"><i class="dot-live ${c.watching ? '' : 'off'}"></i>${escapeHtml(c.name)}${
          pmCount[c.id] ? `<i class="pm-badge" title="${pmCount[c.id]} 条提示词待处理">${pmCount[c.id]}</i>` : ''}</span>
        <span><i class="st st-${st.k}">${escapeHtml(st.t)}</i></span>
        <span class="mono">${c.latest ? escapeHtml(c.latest.version) : '—'}</span>
        <span class="ft-dim">${c.latest ? escapeHtml(agoStr(c.latest.time)) : '—'}</span>
        <span class="heatmini">${c.heat.slice(-12).map((h) => `<i class="hb ${heatLevel(h.changes)}"
          title="${escapeHtml(h.version)} · ${timeStr(h.time)} · 变动 ${h.changes} 个文件"></i>`).join('')
          || '<i class="heatnone">—</i>'}</span>
        <span class="ft-dim ft-num">${c.versionCount}</span>
      </div>`).join('') : '<div class="pendempty">还没有导入项目</div>';

    $$('#boardTable .ft-row').forEach((el) => {
      el.onclick = () => selectProject(el.dataset.id);
    });

    // ⑥ 版本来源环形图 ----------------------------------------------------
    const srcKeys = Object.keys(s.sources || {}).sort((a, b2) => s.sources[b2] - s.sources[a]);
    const totalSrc = srcKeys.reduce((x, k) => x + s.sources[k], 0);
    if (!totalSrc) {
      $('#boardDonut').innerHTML = '<div class="pendempty">还没有版本</div>';
    } else {
      const R = 34, CX = 46, C = 2 * Math.PI * R;
      let off = 0;
      const segs = srcKeys.map((k, i) => {
        const len = (s.sources[k] / totalSrc) * C;
        const seg = `<circle r="${R}" cx="${CX}" cy="${CX}" fill="none"
          stroke="${SRC_COLOR[i % SRC_COLOR.length]}" stroke-width="11"
          stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}"
          stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 ${CX} ${CX})"></circle>`;
        off += len;
        return seg;
      }).join('');
      $('#boardDonut').innerHTML = `
        <svg class="dn" width="92" height="92" viewBox="0 0 92 92">
          <circle r="${R}" cx="${CX}" cy="${CX}" fill="none" stroke="var(--bg4)" stroke-width="11"></circle>
          ${segs}
          <text x="${CX}" y="${CX - 2}" text-anchor="middle" class="dn-total">${totalSrc}</text>
          <text x="${CX}" y="${CX + 12}" text-anchor="middle" class="dn-unit">版</text>
        </svg>
        <div class="dn-legend">${srcKeys.map((k, i) => `
          <div class="dn-item">
            <i style="background:${SRC_COLOR[i % SRC_COLOR.length]}"></i>
            <span class="dn-k">${escapeHtml(SRC_CN[k] || k)}</span>
            <b>${s.sources[k]}</b><span class="dn-p">${pctInt(s.sources[k], totalSrc)}%</span>
          </div>`).join('')}</div>`;
    }

    // ⑦ 待办 --------------------------------------------------------------
    // 先列没勾的提示词——那是「这轮还没做的事」，比反馈状态更该先看到。
    // 已勾的一条都没删，只是不进这里（它们去项目档案的「已归档」里躺着）。
    const promptShown = openPrompts.slice(0, 6);
    const promptRows = promptShown.map((x) => `
      <div class="pendrow" data-docs2="${x.projectId}" style="cursor:pointer">
        <span class="pendtag prompt">提示词</span>
        <div class="pendbody"><b>${escapeHtml(x.projectName)}</b>
          <div class="pendsub">${escapeHtml(x.text)}${x.stamp ? ` · ${escapeHtml(x.stamp)}` : ''}</div>
        </div>
      </div>`).join('')
      + (openPrompts.length > promptShown.length
        ? `<div class="pendmore">还有 ${openPrompts.length - promptShown.length} 条待做提示词</div>` : '');

    const pendRows = pend.map((p) => {
      if (p.type === 'notes') {
        return `<div class="pendrow">
          <span class="pendtag notes">批注</span>
          <div class="pendbody"><b>${escapeHtml(p.projectName)}</b>
            <div class="pendsub">${p.count} 条批注尚未生成反馈${p.sample ? ' · 最近一条：' + escapeHtml(p.sample) : ''}</div>
          </div>
          <button class="mini" data-go="${p.projectId}">去处理</button>
        </div>`;
      }
      return `<div class="pendrow">
        <span class="pendtag ${p.resolved ? 'done' : 'feedback'}">${p.resolved ? '已闭环' : '待回改'}</span>
        <div class="pendbody"><b>${escapeHtml(p.projectName)}</b>
          <div class="pendsub">${p.resolved
            ? `feedback.md 之后 agent 已写出 ${escapeHtml(p.version || '')}，可进行核对`
            : `feedback.md 已生成（${p.count} 条批注）· ${escapeHtml(agoStr(p.time))}，待 agent 修改`}</div>
        </div>
        <button class="mini" data-go="${p.projectId}">查看</button>
      </div>`;
    }).join('');

    const todoN = openPrompts.length + pend.length;
    $('#boardPendCount').textContent = todoN;
    $('#boardPendCount').classList.toggle('hidden', !todoN);
    const donePrompts = allPrompts.length - openPrompts.length;
    $('#boardPending').innerHTML = (promptRows + pendRows) || '<div class="pendempty">暂无待处理事项。</div>';
    // 两个「已解决」的池子分开报数：提示词勾掉是 AI 做过，反馈闭环是改回来了
    if (donePrompts || doneCount) {
      $('#boardPending').insertAdjacentHTML('beforeend',
        `<div class="pendmore">${donePrompts ? `${donePrompts} 条提示词已归档` : ''}`
        + `${donePrompts && doneCount ? ' · ' : ''}${doneCount ? `${doneCount} 条反馈已闭环` : ''}（均不删除）</div>`);
    }

    $$('#boardPending [data-go]').forEach((el) => {
      el.onclick = () => selectProject(el.dataset.go);
    });
    $$('#boardPending [data-docs2]').forEach((el) => {
      el.onclick = () => openDocs(el.dataset.docs2);
    });

    // 4) 全局动态流
    $('#boardFeed').innerHTML = activity.length ? activity.map((a) => `
      <div class="feedrow" data-go="${a.projectId}" style="cursor:pointer">
        <span class="feedtime">${escapeHtml(timeStr(a.time))}</span>
        <span class="feedtxt"><b>${escapeHtml(a.projectName)}</b> 已收 <span class="vb">${escapeHtml(a.version)}</span>`
          + ` ${chgHtml(a.counts)} <span style="color:var(--fg3)">· ${a.fileCount} 个文件</span></span>
      </div>`).join('') : '<div class="feedempty">还没有收版记录</div>';

    $$('#boardFeed .feedrow').forEach((el) => {
      el.onclick = () => selectProject(el.dataset.go);
    });

    renderPromptsPicks();
    renderBoardToday();
    applyBoardToggles();
  }

  // ---------------------------------------------------------------- 看板 · 提示词
  //
  // 「不用跳进项目页面也能写」是这块唯一的理由。所以这里只有三件事：
  // 一个输入框、一排项目勾选、一个发送。勾选状态留在内存里，刷新就回到「全不选」,
  // 因为「上次勾了哪几个项目」不能当默认值——写错项目的代价太大。

  function renderPromptsPicks() {
    const el = $('#pmPicks');
    if (!el) return;
    const cards = (boardCache && boardCache.cards) || [];
    // 项目消失了就把勾选一起清掉，否则会往一个不存在的 id 上写
    const alive = new Set(cards.map((c) => c.id));
    Array.from(pmSel).forEach((id) => { if (!alive.has(id)) pmSel.delete(id); });

    el.innerHTML = cards.length ? cards.map((c) => {
      const n = promptsOf(c.id).filter((x) => !x.done).length;
      const on = pmSel.has(c.id);
      return `<label class="pm-chip ${on ? 'on' : ''}" data-id="${c.id}"
        title="${escapeHtml(c.path)}${n ? ' · ' + n + ' 条待处理' : ''}">
        <input type="checkbox" ${on ? 'checked' : ''}>
        <span>${escapeHtml(c.name)}</span>${n ? `<i class="pm-n">${n}</i>` : ''}
      </label>`;
    }).join('') : '<span class="pm-hint">还没有导入项目</span>';

    $$('#pmPicks .pm-chip').forEach((chip) => {
      chip.onclick = (e) => {
        // 让整块 label 都可点，但别让原生 checkbox 抢先 toggle（会和重渲染打架）
        e.preventDefault();
        const id = chip.dataset.id;
        if (pmSel.has(id)) pmSel.delete(id); else pmSel.add(id);
        renderPromptsPicks(); updatePmFoot();
      };
    });
  }

  function updatePmFoot() {
    const n = pmSel.size;
    const txt = ($('#pmText') ? $('#pmText').value : '').trim();
    const btn = $('#pmSend');
    btn.textContent = `写入 ${n} 个项目`;
    btn.disabled = !n || !txt;
    const hint = $('#pmHint');
    if (!n) hint.textContent = '尚未选择项目';
    else if (!txt) hint.textContent = '请在上方输入内容';
    else hint.textContent = `同一内容将分别写入各项目，互不覆盖`;
  }

  $('#pmText').oninput = () => updatePmFoot();
  $('#pmText').onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') $('#pmSend').click();
  };

  $('#pmAll').onclick = () => {
    ((boardCache && boardCache.cards) || []).forEach((c) => pmSel.add(c.id));
    renderPromptsPicks(); updatePmFoot();
  };
  $('#pmNone').onclick = () => {
    pmSel.clear(); renderPromptsPicks(); updatePmFoot();
  };

  $('#pmToggle').onclick = () => {
    pmOpen = !pmOpen;
    $('#pmBody').classList.toggle('hidden', !pmOpen);
    $('#pmToggle').textContent = pmOpen ? '收起' : '展开';
  };

  $('#pmSend').onclick = async () => {
    const t = $('#pmText').value.trim();
    if (!t) return toast('请先输入内容');
    if (!pmSel.size) return toast('请先选择项目');
    const btn = $('#pmSend');
    btn.disabled = true;
    try {
      const r = await api('/api/prompts', {
        method: 'POST', headers: JSON_HEAD,
        body: JSON.stringify({ ids: Array.from(pmSel), text: t }),
      });
      if (r.error) return toast(r.error);
      toast(`已写入 ${r.count} 个项目` + (r.skipped && r.skipped.length ? `，${r.skipped.length} 个未能写入` : ''));
      $('#pmText').value = '';
      await loadPrompts();
      renderBoard();
      renderPrompts();
    } catch (e) {
      toast('写入失败：' + e.message);
    } finally {
      btn.disabled = false;
      updatePmFoot();
    }
  };

  $('#boardRefresh').onclick = () => {
    // 仪表盘模板的数据是它自己拉的，刷新按钮得同时叫上它，否则点了"没反应"
    if (boardTemplate() === 'live' && window.DNLive && liveMounted) window.DNLive.refresh();
    loadBoard();
  };

  // 中台顶栏那对模板按钮：在这一屏上直接换画法，不用回设置里绕。
  //
  // 点了**写进设置**，不是只改内存 —— 「我上次看的是哪套」应该跟着人走，
  // 换个窗口、第二天再进来还是那套。saveConfig 内部会走 loadSettings →
  // applyBoardTemplate，所以这里不需要自己再调一次渲染。
  $$('#boardTplSwitch button').forEach((b) => {
    b.onclick = async () => {
      const tpl = b.dataset.tpl === 'live' ? 'live' : 'classic';
      if (boardTemplate() === tpl) return;   // 已经是这套了，别白发一次请求
      b.classList.add('on');                 // 先亮起来：本地写盘虽快，手上得先有反馈
      const ok = await saveConfig({ boardTemplate: tpl });
      // 存失败就照实回退 —— 按钮亮着但界面没换，比不亮更让人怀疑自己点错了
      if (!ok) applyBoardTplSwitch();
    };
  });

  // ============================================================ 看板：热力 / 今日 / 额度
  //
  // 这三块各自一个接口，不塞进 /api/board：
  //   * 热力要一年数据，塞进去会让「刷新」变慢；
  //   * 免费额度是随时会点的小状态，塞进去等于点一下要重算整个看板。

  let heatCache = null;
  let tokenCache = null;

  // 设置里的三个开关只影响「显示不显示」，不改数据——
  // 关掉只是不画，文件照旧在项目目录里，重新打开还在。
  //
  // 现在改成了「模块清单」：每一块都有自己的 id、文案和落点元素，
  // 设置页照着这张表长出来的，加一块只要在这里加一行 + 在 index.html 里给个 id。
  // legacy 那几项是给老配置留的后门：以前只有 showHeat/showToday/showToken 三个键，
  // 用户已经关掉的东西不能因为换了存储结构就又冒出来。
  const CLASSIC_BLOCKS = [
    {
      id: 'kpis', el: 'boardKpis', name: '指标带',
      desc: '顶部四项指标（项目 / 版本 / 今日活跃 / 闭环率）。数据全部来自版本线，无估算值。',
    },
    {
      id: 'heat', el: 'bsecHeat', legacy: 'showHeat', name: '工作热力格子图',
      desc: '一年中每日收版数量，每格代表一天，与 GitHub 贡献图类似。点击格子可跳转至当日日记。',
    },
    {
      id: 'today', el: 'bsecToday', legacy: 'showToday', name: '今日进度',
      desc: '展示各项目今日的日志条数与规划完成度。',
    },
    {
      id: 'flow', el: 'bsecFlow', name: '推进漏斗 + 阶段转化',
      desc: '左侧显示「剩余数量」，右侧显示「各阶段流失情况」。两块内容相关，合并为一个开关。',
    },
    {
      id: 'prompts', el: 'bsecPrompts', name: '提示词（批量写）',
      desc: '无需进入项目页面，可在此一次性写入多个项目，内容保存至各自的工作日志（`docs/<项目>/daily.md`）。',
    },
    {
      id: 'table', el: 'bsecTable', name: '项目跟进表',
      desc: '按「待处理优先级」排序，首条即为当前最需关注的项目。',
    },
    {
      id: 'pending', el: 'bsecPending', name: '待办',
      desc: '未勾选的提示词与尚未闭环的反馈，位于右栏首位。',
    },
    {
      id: 'tokens', el: 'bsecTokens', legacy: 'showToken', name: '免费额度提醒',
      desc: '一份「今天领过了没有」的清单，点一下记下来，第二天自动重置。'
        + '**它不查询余额**：各服务商均未公开接口，只能抓取页面，稳定性差且需保存凭据。',
    },
    {
      id: 'donut', el: 'bsecDonut', name: '版本来源分布',
      desc: '自动收版与手动收版的占比环形图。自动收版占多数，说明 agent 正在运行。',
    },
    {
      id: 'feed', el: 'bsecFeed', name: '最近动态',
      desc: '右栏底部的最新收版记录流水。',
    },
  ];

  const CLASSIC_LEGACY = { heat: 'showHeat', today: 'showToday', tokens: 'showToken' };

  function classicBlockOn(b) {
    const m = (settings && settings.config && settings.config.classicBlocks) || {};
    if (m[b.id] !== undefined) return m[b.id] !== false;
    // 没写过新键才回退到老键，否则老用户的「关掉」会被默认值盖回去
    const legacy = b.legacy || CLASSIC_LEGACY[b.id];
    if (legacy) return !(settings && settings.config && settings.config[legacy] === false);
    return true;
  }

  function applyBoardToggles() {
    for (const b of CLASSIC_BLOCKS) {
      const el = $('#' + b.el);
      if (el) el.classList.toggle('hidden', !classicBlockOn(b));
    }
  }

  // ============================================================ 中台模板
  //
  // 中台有三套模板，读的是同一份数据，只是画法不同：
  //   classic —— 块状看板（漏斗、跟进表、待办…），信息密度高，适合干活
  //   live    —— 实时交易仪表盘，一屏看走势，适合「现在什么状况」
  //   cal     —— 项目日历，一张月历，一处看「哪天哪个项目动了多少」
  // 切换只切 DOM，不重算数据；DNLive / DNCal 自己拉它要的那几份。
  const LIVE_BLOCKS = [
    { id: 'top', name: '顶部状态栏', desc: '实时时钟（本地 + UTC）、连接状态灯、API 往返延迟、扫描线。' },
    { id: 'hero', name: '大号累计数字', desc: '窗口内的累计净行数（+新增 −删除），数值滚动显示，仅在变化时闪烁。' },
    {
      id: 'chart', name: '主图（版本日线）',
      desc: '每根代表一天：开盘价为前一日结束时的累计值，收盘价为当日结束时的累计值，'
        + '最高与最低取当日每次收版后的极值（影线由数据生成，非手工绘制）。包含 MA5 / MA10 与十字光标。',
    },
    { id: 'vol', name: '每日收版柱状图', desc: '一天一根，高度 = 当天收了几版；悬停看增删改的具体行数。' },
    { id: 'net', name: '项目网络', desc: '节点 = 项目，大小 = 版本数，弧线 = 最近几条收版流向中台。位置由力导向算法计算，非手动排布。' },
    { id: 'matrix', name: '活跃矩阵', desc: '行 = 项目，列 = 天，越亮当天收得越多。颜色只表示「多少」，这里没有价格，所以不套红绿涨跌。' },
    { id: 'side', name: '右侧数值面板', desc: '收版率 / 闭环率 / 稳定率三个环 + 每日收版 sparkline + 几个关键数。' },
    { id: 'tape', name: '底部流水', desc: '最近收版记录横向滚动，鼠标悬停时暂停。' },
  ];

  const boardTemplate = () => {
    const v = settings && settings.config && settings.config.boardTemplate;
    // 'cal' 是老配置里「项目日历」那一档。它现在搬出去做独立插件了，
    // 读到就按经典中台处理——不能返回 'cal'，那会让中台两边都不挂、白屏。
    return v === 'live' ? 'live' : 'classic';
  };
  // 项目日历的两项设置
  const calMax = () => {
    const n = Number(settings && settings.config && settings.config.calMax);
    return Number.isFinite(n) && n >= 1 ? Math.min(8, Math.round(n)) : 4;
  };
  const calWeekStart = () => ((settings && settings.config && settings.config.calWeekStart) === 'sun' ? 'sun' : 'mon');
  /**
   * 横条的粒度。
   *   0 = 按大类目录（`行业研究` 一整根，看「哪个方向在动」）
   *   1 = 再往里一层（`行业研究/xxx` 各自一根，看「具体哪个项目在动」）
   *   2 = 和 1 同一套分组，但每根前面写上大类（`行业研究 / xxx`，两级都看得见）
   * 三套归属都由服务端算（`?deep=`），这里只管把选择传下去。
   * **1 和 2 的数字必须完全一样**：它们只差标签，不该差数字。
   */
  const calDepth = () => {
    const n = Number(settings && settings.config && settings.config.calDepth);
    return n === 1 || n === 2 ? n : 0;
  };
  const CAL_DEPTH_TIP = { 0: '横条已切换为「大类目录」', 1: '横条已切换为「具体项目」', 2: '横条已切换为「两级」：大类 / 项目' };

  // 项目日历里可以关掉的几块。格子本身不能关——关了就剩一张空月历，没意义。
  const CAL_BLOCKS = [
    {
      id: 'sub', name: '顶部合计',
      desc: '「本月有改动的天数 · 收版数 · 文件次合计」。如只需查看格子，可关闭此项。',
    },
    {
      id: 'hint', name: '右上角提示',
      desc: '「圆圈 = 当天修改的文件数」说明行。如觉占用空间可关闭，移动端默认不显示。',
    },
    {
      id: 'legend', name: '底部图例',
      desc: '颜色 ↔ 项目名的对照表。**窄屏下横条不显示项目名，需借助此表识别**，建议移动端保留。',
    },
  ];
  const calBlockOn = (id) => {
    const m = (settings && settings.config && settings.config.calBlocks) || {};
    return m[id] !== false;
  };
  const calBlockMap = () => Object.fromEntries(CAL_BLOCKS.map((b) => [b.id, calBlockOn(b.id)]));
  const liveRange = () => {
    const n = Number(settings && settings.config && settings.config.liveRange);
    return Number.isFinite(n) && n >= 7 ? Math.min(120, Math.round(n)) : 30;
  };
  // 系统级「减少动态效果」。少数老 WebView 没有 matchMedia，一律当没开。
  const reduceMotion = () => {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) { return false; }
  };
  // 只认「用户真的选过」的那一档。没这个键 = 没选过。
  const liveFxRaw = () => {
    const v = settings && settings.config && settings.config.liveFx;
    return ['full', 'calm', 'off'].includes(v) ? v : null;
  };
  // 没选过就跟着系统走：开了「减少动态效果」自动降到克制档。
  // 选过就以用户为准 —— 有人系统里开了全局减少动效，但就想看这个仪表盘动，不能替他决定。
  const liveFx = () => liveFxRaw() || (reduceMotion() ? 'calm' : 'full');
  const liveBg = () => !(settings && settings.config && settings.config.liveBg === false);
  const liveBlockOn = (id) => {
    const b = (settings && settings.config && settings.config.liveBlocks) || {};
    return b[id] !== false;
  };

  let liveMounted = false;
  let plannerMounted = false;

  /**
   * 按当前设置把中台切成对应的模板。
   *
   * 每次调用都从「设置」重新读一遍，所以它同时充当：
   * 切模板（设置里那个下拉 / 顶栏那对按钮）、改板块开关、改数据窗口、改动效强度
   * —— 这几个入口都调它一个。
   * DNLive 的 update 足够聪明，值没变的时候不会重拉数据。
   *
   * 注意：项目日程**不在这里**。它是独立插件（applyPlanner），
   * 中台只负责 classic / live 两套。
   */
  /**
   * 让中台顶栏那对「经典 / 仪表盘」按钮跟着当前模板走。
   *
   * 两个入口改同一个键（顶栏按钮、设置 → 中台 → 用哪套模板），所以**只能有一处
   * 负责画按钮状态**：谁改的都不重要，画的时候一律重新读一遍设置。
   * 只在点击处改 class 的话，从设置里换模板回来，按钮会停在旧的那个上。
   */
  function applyBoardTplSwitch() {
    const tpl = boardTemplate();
    $$('#boardTplSwitch button').forEach((b) => {
      const v = b.dataset.tpl === 'live' ? 'live' : 'classic';
      b.classList.toggle('on', v === tpl);
    });
  }

  function applyBoardTemplate() {
    const classic = $('#boardClassic');
    const host = $('#boardLive');
    if (!classic || !host) return;
    const tpl = boardTemplate();
    const onBoard = view === 'board';
    const isLive = tpl === 'live';

    applyBoardTplSwitch();

    classic.classList.toggle('hidden', isLive);
    host.classList.toggle('hidden', !isLive);
    // 在设置里直接把模板切过来时不会走 applyView，这行要自己补上
    document.body.classList.toggle('live-board', isLive && onBoard);

    // 离开仪表盘就销毁：canvas 和 SSE 都不该在后台白跑
    if (!isLive && liveMounted && window.DNLive) {
      window.DNLive.destroy();
      liveMounted = false;
    }

    if (!isLive) return;
    if (!window.DNLive) return;          // live.js 没加载出来：退回块状看板，别留一屏空白
    if (!liveMounted) {
      window.DNLive.mount(host, {
        range: liveRange(), fx: liveFx(), bg: liveBg(),
        blocks: Object.fromEntries(LIVE_BLOCKS.map((b) => [b.id, liveBlockOn(b.id)])),
      });
      liveMounted = true;
    } else {
      window.DNLive.update({
        range: liveRange(), fx: liveFx(), bg: liveBg(),
        blocks: Object.fromEntries(LIVE_BLOCKS.map((b) => [b.id, liveBlockOn(b.id)])),
      });
      // 从别的视图转回来时，canvas 在隐藏状态下量到的尺寸是 0，
      // 不主动刷一次会看到一张被压扁的图。
      if (onBoard) window.DNLive.refresh();
    }
  }

  /**
   * 项目日程：独立的一屏，自己挂 DNCal。
   *
   * 跟中台拆开之后，它不在 board 视图里，所以隐藏时量到的宽度是 0 ——
   * 每次转回来都要 refresh 一次，否则格子会被挤成一条。
   */
  function applyPlanner() {
    const host = $('#plannerHost');
    if (!host) return;

    if (view !== 'planner') {
      if (plannerMounted && window.DNCal) {
        window.DNCal.destroy();
        plannerMounted = false;
      }
      plStopAuto();
      return;
    }
    if (!window.DNCal) return;           // calendar.js 没加载出来：别留一屏空白

    if (!plannerMounted) {
      window.DNCal.mount(host, {
        maxBars: calMax(), weekStart: calWeekStart(), blocks: calBlockMap(),
        dir: PL.scope, depth: calDepth(),
      });
      plannerMounted = true;
    } else {
      window.DNCal.update({
        maxBars: calMax(), weekStart: calWeekStart(), blocks: calBlockMap(),
        dir: PL.scope, depth: calDepth(),
      });
      window.DNCal.refresh();
    }
    plBoot();
    // 下拉的当前值要跟着设置走。设置是异步到的：`paintPlanner` 可能先画了一遍
    // （那时 `settings` 还是空的，读出来是全 0），月历那边由 `update()` 纠正过来了，
    // 下拉却停在「大类目录」上 —— 两处对同一件事说两个答案，比不显示更糟。
    const dpNow = $('#plDepth');
    if (dpNow) dpNow.value = String(calDepth());
  }

  // ---------------------------------------------------------------- 项目日程 · 右栏
  //
  // 月历一格只说得清「哪天动了多少」，说不清「动了什么」。这一栏专门摊开后者：
  // 鼠标停在一条横条上 → 换成那天那个目录的文件清单；不悬停 → 本月概要。
  //
  // 顶上三样是这一屏的入口：范围（总文件夹）、手动刷新、自动刷新间隔。
  // 范围**由服务端算**（`/api/cal?dir=`）：项目怎么归属、哪些文件算谁的，判据都在服务端，
  // 前端再筛一遍等于写第二套判据，两边迟早给出两个答案——这个项目已经为此付过代价。
  const PL = {
    scope: '', scopeList: null, timer: 0, hover: null, dseq: 0, at: 0, day: '',
    split: false,    // 当天详情：合计 / 按 AI 分开
    last: null,      // 上一次取到的当天详情，翻开关时直接重画
  };
  const PL_AUTO = [0, 30, 60, 180, 600];
  let plBound = false;

  /** 自动刷新的间隔（秒），0 = 不自动。默认 1 分钟：文件改动不产生 SSE，不轮询就永远是旧的。 */
  function plAutoSec() {
    const raw = settings && settings.config ? settings.config.calAuto : undefined;
    // 没存过 = 用默认（1 分钟）。**不能**把「没存过」当成 0：
    // 0 是「用户明确关掉」，两者混起来，这个开关第一次就是关的，等于没做。
    if (raw === undefined || raw === null || raw === '') return 60;
    const n = Number(raw);
    return PL_AUTO.includes(n) ? n : 60;
  }

  // ------------------------------------------------ 项目日程 · 「什么算一个项目」
  //
  // 右上那个「横条按」选的是**按哪一层看**，这里调的是**哪一层才配叫一层**（服务端 `calRule`）。
  // 真实的目录是「分类夹 → 项目夹 → 真项目」套三层，而中间那两层往往一个项目标记文件都没有，
  // 只能靠「里面有没有东西在动」来判断 —— 于是「几个子目录才算一个分类夹」没有唯一答案，
  // 那就交给人调，而不是替他定死。
  //
  // 三件事必须做到，否则这个面板就是「看着能调、调了不知道有没有用」：
  //   1. 改完立刻重画月历（服务端缓存在 PUT /api/config 里清，前端这里要强制重拉）；
  //   2. 「N 条横条」是**现算的**（`/api/cal/rule`），不是估的；
  //   3. 收起时摘要行也看得出当前是什么规矩。
  function calRuleCfg() {
    const r = (settings && settings.config && settings.config.calRule) || {};
    const int = (v, lo, hi, def) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) && n >= lo && n <= hi ? n : def;
    };
    return {
      rounds: int(r.rounds, 1, 4, 3),
      minKids: int(r.minKids, 2, 6, 2),
      noSplitMarked: r.noSplitMarked !== false,
    };
  }

  const plRuleSumText = (R) => '往里 ' + R.rounds + ' 层 · ≥' + R.minKids + ' 个子目录'
    + (R.noSplitMarked ? ' · 真项目不拆' : '');

  /** 把控件和摘要刷成当前值（不请求）。 */
  function paintPlRule() {
    const R = calRuleCfg();
    const sum = $('#plRuleSum');
    if (sum) sum.textContent = plRuleSumText(R);
    const rd = $('#plRounds'); if (rd) rd.value = String(R.rounds);
    const mk = $('#plMinKids'); if (mk) mk.value = String(R.minKids);
    const nm = $('#plNoMarked'); if (nm) nm.checked = R.noSplitMarked;
    const mx = $('#plMax'); if (mx) mx.value = String(calMax());
  }

  /**
   * 「按现在这套规则，最后会分成几条」——现问服务端。
   * 不在这边自己算：判据（哪个目录算有内容、哪个带标记）全在服务端，
   * 前端再写一份，两边迟早给出两个数。
   */
  async function plRulePreview() {
    const cnt = $('#plRuleCount');
    if (!cnt) return;
    cnt.textContent = '…';
    try {
      const d = await api('/api/cal/rule?dir=' + encodeURIComponent(PL.scope || '')
        + '&deep=' + calDepth());
      if (!d || d.error) throw new Error((d && d.error) || '无法读取');
      cnt.textContent = String(d.count);
      const box = $('#plRuleNames');
      if (box && !box.classList.contains('hidden')) {
        box.innerHTML = (d.rows || []).map((r) =>
          `<span class="pl-rule-n" title="${escapeHtml(r.rel)}">${escapeHtml(r.name)}</span>`).join('')
          || '<span class="pl-dim">（无匹配项）</span>';
      }
    } catch (_) {
      cnt.textContent = '?';
    }
  }

  async function plRuleSave(patch) {
    const R = Object.assign({}, calRuleCfg(), patch);
    try {
      await saveConfig({ calRule: R });
    } catch (e) {
      // 存不上也得让这一屏按新规则画：否则滑了一下又弹回去，人会以为控件坏了
      toast('规则未能保存（' + ((e && e.message) || '未知错误') + '），仅在当前页面生效');
    }
    if (settings && settings.config) settings.config.calRule = R;
    paintPlRule();
    if (window.DNCal && plannerMounted) {
      // `update` 看不出规则变了（规则不在它能看到的参数里），所以必须显式 force
      window.DNCal.update({ dir: PL.scope, depth: calDepth() });
      window.DNCal.refresh(true);
    }
    plRulePreview();
  }

  async function plScopeItems() {
    if (PL.scopeList) return PL.scopeList;
    let items = [];
    try {
      const d = await api('/api/folder/list');
      items = (d && d.items) || [];
    } catch (_) { items = []; }
    PL.scopeList = items;
    return items;
  }

  async function paintPlScope() {
    const sel = $('#plScope');
    if (!sel) return;
    const items = (await plScopeItems()).filter((it) => it.kind !== 'all');
    if (!items.length) { sel.innerHTML = '<option value="">全部文件夹</option>'; return; }
    // 和右栏那个选择器同一个口径：只放「扫描根 / 够格单列一档的分类目录 / 已导入项目」。
    // 把四十多个一级目录全塞进来，等于没有选择器。
    const opts = ['<option value="">全部文件夹</option>'];
    for (const it of items) {
      const pre = it.kind === 'root' ? '文件夹 · ' : it.kind === 'project' ? '项目 · ' : '';
      const n = it.kind === 'group' && it.projects ? `（${it.projects} 个项目）` : '';
      opts.push('<option value="' + escapeHtml(it.path) + '">'
        + escapeHtml(pre + it.name + n) + '</option>');
    }
    sel.innerHTML = opts.join('');
    sel.value = items.some((it) => it.path === PL.scope) ? PL.scope : '';
    sel.classList.toggle('on', !!PL.scope);
  }

  /**
   * 上次刷新的时间戳。
   *
   * **要带秒**。间隔最短是 30 秒，只写 hh:mm 的话，自动刷新连续触发两次都落在同一分钟里，
   * 文字一动不动 —— 用户看着像没在刷，回头又来问「定时刷新是不是没生效」。
   * 秒是这里唯一的「它还活着」的证据，别为了省两个字符去掉。
   */
  function paintPlStamp() {
    const el = $('#plStamp');
    if (!el) return;
    if (!PL.at) { el.textContent = '—'; return; }
    const d = new Date(PL.at);
    const p2 = (n) => String(n).padStart(2, '0');
    el.textContent = p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()) + ' 刷新';
  }

  function plStopAuto() {
    if (PL.timer) { clearInterval(PL.timer); PL.timer = 0; }
  }

  /** 某个月的第一天 / 最后一天。month 形如 '2026-10'，没给就用当月 */
  function plMonthRange(month) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    const y = m ? Number(m[1]) : new Date().getFullYear();
    const mo = m ? Number(m[2]) : new Date().getMonth() + 1;
    const last = new Date(y, mo, 0).getDate();
    return [y + '-' + pad2(mo) + '-01', y + '-' + pad2(mo) + '-' + pad2(last)];
  }

  /** 「导出」按钮旁边那句：会导出哪个月、哪个范围。不说清楚，点下去才发现导错了段 */
  function paintPlExpNote() {
    const el = $('#plExpNote');
    if (!el) return;
    const st = window.DNCal && window.DNCal.peek ? window.DNCal.peek() : null;
    const m = st && st.month ? String(st.month).replace('-', ' 年 ') + ' 月' : '本月';
    const sc = PL.scope
      ? (($('#plScope') && $('#plScope').selectedOptions[0])
        ? $('#plScope').selectedOptions[0].textContent.replace(/^（?\d+ 个项目）?/, '') : PL.scope)
      : '';
    el.textContent = m + (sc ? ' · ' + sc : ' · 全部');
    el.title = sc || '全部文件夹';
  }

  /**
   * 定时刷新。
   *
   * 只在「这一屏看得见 + 窗口在前台」时刷：在别的视图上每 60 秒扫一遍全盘是纯浪费，
   * 笔记本上还会被风扇听见。间隔取设置里的 `calAuto`，0 = 关。
   */
  function plStartAuto() {
    plStopAuto();
    const sec = plAutoSec();
    if (!sec) return;
    PL.timer = setInterval(() => {
      if (view !== 'planner' || document.hidden) return;
      if (window.DNCal) window.DNCal.refresh();
    }, sec * 1000);
  }

  function plRefreshNow() {
    if (window.DNCal) window.DNCal.refresh();
  }

  async function plSetScope(v) {
    PL.scope = v || '';
    const sel = $('#plScope');
    if (sel) sel.classList.toggle('on', !!PL.scope);
    PL.hover = null;
    paintPlExpNote();
    const body = $('#plBody');
    if (body) body.innerHTML = '<div class="pl-empty">正在统计…</div>';
    if (window.DNCal) window.DNCal.update({ dir: PL.scope });
  }

  // ---------------------------------------------------------------- 右栏内容

  function plOverviewHtml() {
    const st = window.DNCal && window.DNCal.peek ? window.DNCal.peek() : null;
    const d = st && st.data;
    if (!d) return '<div class="pl-empty">读取中…</div>';

    // 本月每一项的合计：一格一格加起来。同一个项目在几天里出现就累加几次，
    // 这正是「这个月它干了多少」的本意，不需要去重。
    const tot = new Map();
    let days = 0;
    for (const day of Object.keys(d.days || {})) {
      const rows = d.days[day] || [];
      if (rows.length) days += 1;
      for (const x of rows) {
        const o = tot.get(x.id) || { name: x.name, up: x.up || '', files: 0, kind: x.kind || 'ver' };
        o.files += x.files || 0;
        if (!o.up && x.up) o.up = x.up;
        tot.set(x.id, o);
      }
    }
    const list = [...tot.values()].sort((a, b) => b.files - a.files);
    const dirN = list.filter((x) => x.kind === 'dir').length;
    const projN = list.length - dirN;
    const sum = list.reduce((s, x) => s + x.files, 0);
    // 和月历表头同一个说法：项目是项目、目录是目录。
    // 这里原来一律写成「N 个项目」，把两个目录也算进去了 —— 那正是这一屏要改掉的毛病。
    const head = '<div class="pl-h"><b>本月概要</b><span class="pl-day">'
      + escapeHtml(String(d.month || '').replace('-', ' 年 ') + ' 月') + '</span></div>'
      + '<div class="pl-stats">' + projN + ' 个项目'
      + (dirN ? '<i>·</i>' + dirN + ' 个目录' : '')
      + '<i>·</i>' + days + ' 天有改动<i>·</i>合计 ' + sum + ' 个文件次</div>';
    if (!list.length) {
      return head + '<div class="pl-empty">这个月没有检测到文件改动。</div>';
    }
    const rows = list.slice(0, 10).map((x) =>
      '<div class="pl-f pl-fp"><span class="pl-fn">'
      // 「两级」模式下带上大类：这一栏和格子里的横条必须叫同一个名字，
      // 否则同一件事在两处两个叫法，用户没法对上。
      + (x.up ? '<i class="pl-fup">' + escapeHtml(x.up) + '</i>' : '')
      + escapeHtml(x.name) + '</span>'
      + (x.kind === 'dir' ? '<em class="pl-round" title="该条目为目录，并非项目">目录</em>' : '')
      + '<span class="pl-fs">' + x.files + '</span></div>'
    ).join('');
    return head + rows
      + (list.length > 10 ? '<div class="pl-more">另有 ' + (list.length - 10) + ' 项</div>' : '')
      + '<div class="pl-tip">将鼠标悬停于格子中的横条，此栏将显示当日改动的文件。</div>';
  }

  function plPaintOverview() {
    const box = $('#plBody');
    if (!box) return;
    PL.hover = null;
    box.innerHTML = plOverviewHtml();
  }

  /**
   * 「这一天到底是谁在动」—— 点格子时右栏摊开的东西。
   *
   * 点格子原来会**整屏跳到日历视图**（那天的日记），这个问题上一轮修过一次没修干净：
   * 用户此刻的问题是「10-28 这 13 个文件次是谁的」，而答案就在刚离开的那张月历上，
   * 把它换成一屏日记等于把问题带走。所以就地摊开：
   * 这一天动过的每一项一行，点进去才是那天的文件清单（那是下一层问题）。
   *
   * 数全部来自 `DNCal.peek().data.days` —— 和格子里的横条同一个来源、同一批数字。
   * 在这里再算一套（比如重新按 mtime 数）就会和格子上写的对不上，
   * 而这栏存在的意义正是「解释格子上那个数」。
   */
  function plDayHtml(day) {
    const st = window.DNCal && window.DNCal.peek ? window.DNCal.peek() : null;
    const d = st && st.data;
    const rows = ((d && d.days && d.days[day]) || []).slice();
    const [y, mo, dd] = String(day).split('-').map(Number);
    const wd = '日一二三四五六'[new Date(y, mo - 1, dd).getDay()] || '';
    const sum = rows.reduce((s, x) => s + (x.files || 0), 0);
    const projN = rows.filter((x) => x.kind !== 'dir').length;
    const dirN = rows.length - projN;
    const verN = rows.reduce((s, x) => s + (x.versions || 0), 0);

    const head = '<div class="pl-back" data-pl-overview="1">← 本月概要</div>'
      + '<div class="pl-h"><b>' + (mo || '') + ' 月 ' + (dd || '') + ' 日</b>'
      + '<span class="pl-day">周' + wd + ' · ' + sum + ' 个文件次</span></div>'
      // 空的那天不画这行：一行「0 个项目」是在说一件没发生的事
      + (rows.length
        ? '<div class="pl-stats">' + projN + ' 个项目'
          + (dirN ? '<i>·</i>' + dirN + ' 个目录' : '')
          + (verN ? '<i>·</i>' + verN + ' 版' : '')
          + '</div>'
        : '');

    if (!rows.length) {
      return head
        + '<div class="pl-empty">这天在这个范围里没有检测到改动。</div>'
        + plDayFoot(day);
    }

    // 导出这一天：范围用右栏顶上的「总文件夹」，和月历看到的范围是同一个。
    // 位置放头部，理由同详情栏 —— 下面能列十几行，放末尾等于看不见。
    const exp = '<div class="pl-exp2 dl-entry"><button class="mini ghost" data-pl-exp="'
      + escapeHtml(day) + '" data-pl-root="' + escapeHtml(PL.scope || '') + '"'
      + ' title="把这一天、当前范围的开发日志导出成 markdown">导出这一天</button></div>';

    const lines = rows.map((x) => {
      const isDir = x.kind === 'dir';
      // 颜色只用来「对上格子里的那根横条」，所以必须问 calendar.js 要，
      // 不能在这儿按 hash 重算（撞色时它那边会顺延，两边算出来就不是一个色了）。
      const col = isDir ? '#8b93a1'
        : (window.DNCal && window.DNCal.colorOf ? window.DNCal.colorOf(x.id) : 'var(--acc)');
      // 名字带上大类，"行业研究 / 某投放项目…" —— 和格子、和本月概要同一个叫法
      const name = x.up ? x.up + ' / ' + x.name : x.name;
      const root = x.root || x.path || '';
      const attrs = root
        ? ' data-pl-row="' + escapeHtml(root) + '" data-pl-name="' + escapeHtml(name)
          + '" data-pl-files="' + (x.files || 0) + '"'
        : '';
      return '<div class="pl-f pl-fd' + (root ? ' go' : '') + '"' + attrs
        + ' title="' + escapeHtml(name + (root ? '\n' + root : '')) + '">'
        + '<i class="pl-dot" style="background:' + col + '"></i>'
        + '<span class="pl-fn">'
        + (x.up ? '<i class="pl-fup">' + escapeHtml(x.up) + '</i>' : '')
        + escapeHtml(x.name) + '</span>'
        + (isDir ? '<em class="pl-round" title="该条目为目录，并非项目">目录</em>' : '')
        + '<span class="pl-fs">' + (x.files || 0) + '</span></div>';
    }).join('');

    return head + exp
      + '<div class="pl-sec">这天动了 ' + rows.length + ' 项</div>'
      + lines
      + '<div class="pl-tip">点击一行查看当日改动的文件。</div>'
      + plDayFoot(day);
  }

  /**
   * 当天视图底部那条出口。
   *
   * 「去日历看这天的日记」**留着**：点格子不再跳日历，不代表这个去处没有了 ——
   * 那是另一件事（那天的日记 / 时间线），只是不该抢「这天谁在动」的位置。
   */
  function plDayFoot(day) {
    return '<div class="pl-dayfoot"><button class="mini ghost" data-pl-gocal="'
      + escapeHtml(day) + '">在日历中查看当天日记 →</button></div>';
  }

  function plPaintDay() {
    const box = $('#plBody');
    if (!box || !PL.day) return;
    PL.hover = null;
    box.innerHTML = plDayHtml(PL.day);
  }

  /** 选中某天：右栏摊开，格子上留记号。别的视图叫它也会先切回项目日程。 */
  function plShowDay(day) {
    if (!day) return;
    PL.day = String(day);
    if (view !== 'planner') switchView('planner');
    plPaintDay();
    plRevealSide();
  }

  /**
   * 窄屏（<980px）时右栏在月历**下面**，点格子后内容画好了却在视口外 ——
   * 用户看到的就是「点了没反应」。用坐标量，别猜：只有它真的在屏幕外才滚。
   * 宽屏右栏就在右边，这时候什么都不做。
   */
  function plRevealSide() {
    const side = document.querySelector('.pl-side');
    if (!side) return;
    const r = side.getBoundingClientRect();
    if (r.top < window.innerHeight - 80) return;
    // 对齐到底边而不是顶边：这一栏上方还有「范围 / 刷新 / 导出」那几条工具行，
    // 顶边挪进视口时真正的清单还在屏幕外，等于白滚。
    try { side.scrollIntoView({ block: 'end', behavior: 'smooth' }); }
    catch (_) { side.scrollIntoView(); }
  }

  /**
   * 长路径从**左边**截。
   *
   * 文件名和它所在的那层目录在右边，那才是「这条是哪一条」的关键。CSS 的
   * `text-overflow:ellipsis` 只会截右边，十条路径会显示成一模一样的前缀
   * （实测就是十行 `下载缓存/中、大圈/上海/大圈/浦东…`，完全分不出谁是谁）。
   */
  function plPathShort(rel, max) {
    const s = String(rel || '');
    const n = max || 26;
    return s.length > n ? '…' + s.slice(s.length - n + 1) : s;
  }

  function plDetailHtml(d, h) {
    const home = (d.dir || '').replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
    const vers = d.versions || [];
    // 头条那个数字用**横条上的**，不是重新数出来的：
    // 横条上写 25、点开写 0，用户第一反应是这功能坏了。
    // 已导入项目的 25 是「那一版里有 25 个文件」，和按 mtime 数是两回事，下面分开列。
    const bits = [(h && h.files ? h.files : d.total) + ' 个文件'];
    if (d.bytes) bits.push(fmtBytes(d.bytes));
    if (vers.length) bits.push(vers.length + ' 版');
    // agent 和 model 谁有就写谁：只有一个的时候别留一个孤零零的「 · 」
    if (d.agent || d.model) bits.push([d.agent, d.model].filter(Boolean).join(' · '));
    // 当天换过 AI 就在头部标一句：**不分成两行**（横条上那一条已经把总和给出来了），
    // 只是告诉人「这天不止一个口径」，想拆开看再点下面那个开关。
    const segsAll = (d.segs || []).filter((s) => s.files || s.versions.length);
    const segWho = [...new Set(segsAll.map((s) => [s.agent, s.model].filter(Boolean).join(' · ')).filter(Boolean))];
    if (segWho.length > 1) {
      bits.push(segWho.length + ' 个 AI');
    }

    // 返回条回哪儿：从「某天的清单」点进来的，就该回那天；否则回本月概要。
    // 一律回概要的话，用户点开第五个文件清单后想比较另一个项目，得重新点一次格子。
    const back = PL.day
      ? '<div class="pl-back" data-pl-dayback="1">← ' + escapeHtml(PL.day) + ' 这天的全部</div>'
      : '<div class="pl-back" data-pl-overview="1">← 本月概要</div>';
    const out = [back,
      '<div class="pl-h"><b>' + escapeHtml(h.name) + '</b>'
      + '<span class="pl-day">' + escapeHtml(h.day) + '</span></div>',
      '<div class="pl-path" title="' + escapeHtml(d.dir) + '"><span>' + escapeHtml(home)
      + '</span>' + (d.registered ? '' : '<em class="pl-tag">未导入</em>') + '</div>',
      '<div class="pl-stats">' + bits.map(escapeHtml).join('<i>·</i>') + '</div>'];

    // 导出这一天：跟着悬停的那条横条走，范围就是它那个目录（不是整个「总文件夹」）。
    // 位置放在头部而不是文末 —— 下面能列 40 个文件，放末尾等于看不见。
    out.push('<div class="pl-exp2 dl-entry"><button class="mini ghost" data-pl-exp="'
      + escapeHtml(h.day) + '" data-pl-root="' + escapeHtml(h.root || PL.scope || '') + '"'
      + ' title="把这一天、这个目录的开发日志导出成 markdown">导出这一天</button></div>');

    // ---------------------------------------------------------- 按 AI 分开
    //
    // 默认这一栏是**合计**：这天这个项目一共动了多少文件，就是上面那个数。
    // 同一天换过 AI 才给开关——收版时刻把当天切成几段，每段带当时的口径，
    // 各段加起来正好等于合计（每个文件按修改时间落进唯一一段，不重不漏）。
    if (segsAll.length > 1) {
      out.push('<div class="pl-splitsw"><button class="mini" data-pl-split="1"'
        + ' title="按收版时刻把这天切成几段，各段加起来等于合计">'
        + (PL.split ? '看合计' : '按 AI 分开（' + segsAll.length + ' 段）') + '</button>'
        + '<span class="pl-hint">' + (PL.split ? '当前为分开显示' : '当前为合计') + '</span></div>');
      if (PL.split) {
        out.push('<div class="pl-sec">这天按 AI 分成 ' + segsAll.length + ' 段</div>');
        for (let si = 0; si < segsAll.length; si++) {
          const s = segsAll[si];
          const label = [s.agent || '待确认', s.model].filter(Boolean).join(' · ');
          const vb = s.versions && s.versions.length ? ' · ' + s.versions.join(' ') : '';
          // 最后一段的终点是当天 24:00，直接印出来会是「17:29–00:00」，像倒着走
          const toTxt = si === segsAll.length - 1 ? '结束' : fmtTime(s.to);
          out.push('<div class="pl-seg">'
            + '<div class="pl-segh"><b>' + escapeHtml(label) + '</b>'
            + '<span class="pl-segt">' + escapeHtml(fmtTime(s.from)) + '–' + escapeHtml(toTxt) + '</span>'
            + '<span class="pl-segn">' + s.files + ' 个文件'
            + (s.bytes ? ' · ' + fmtBytes(s.bytes) : '') + vb + '</span></div>');
          const mine = (d.files || []).filter((f) => f.seg === si);
          if (mine.length) {
            out.push(mine.map((f) =>
              '<div class="pl-f" title="' + escapeHtml(f.rel) + '">'
              + '<span class="pl-fn">' + escapeHtml(plPathShort(f.rel)) + '</span>'
              + (f.rounds > 1 ? '<em class="pl-round">' + f.rounds + '×</em>' : '')
              + '<span class="pl-fs">' + fmtBytes(f.size) + '</span>'
              + '<span class="pl-ft">' + fmtTime(f.mtime) + '</span></div>').join(''));
          }
          if (s.files > mine.length) {
            out.push('<div class="pl-more">这一段还有 ' + (s.files - mine.length) + ' 个文件未列出</div>');
          }
          if (s.nosnap) {
            out.push('<div class="pl-more">当日未收版，整段按项目当前口径统计。</div>');
          }
          out.push('</div>');
        }
        // 分开看的时候就不重复列一遍合并的文件清单了——那两份是对着同一批文件说话
        return out.join('');
      }
    }

    if (vers.length) {
      out.push('<div class="pl-sec">这天收的版本</div>');
      for (const v of vers) {
        const c = v.counts;
        out.push('<div class="pl-v"><b>' + escapeHtml(v.version) + '</b>'
          + '<span>' + escapeHtml(v.note || '（无说明）') + '</span>'
          + (c ? '<em class="pl-cnt"><i class="pl-ca">+' + c.added + '</i>'
            + '<i class="pl-cm">~' + c.modified + '</i>'
            + '<i class="pl-cr">−' + c.removed + '</i></em>' : '')
          + '</div>');
        if (v.changes && v.changes.length) {
          out.push(v.changes.map((ch) => {
            const sym = ch.status === 'added' ? '+' : ch.status === 'removed' ? '−' : '~';
            const cls = ch.status === 'added' ? 'ca' : ch.status === 'removed' ? 'cr' : 'cm';
            return '<div class="pl-f pl-fc" title="' + escapeHtml(ch.relPath) + '">'
              + '<em class="pl-cs ' + cls + '">' + sym + '</em>'
              + '<span class="pl-fn">' + escapeHtml(plPathShort(ch.relPath, 24)) + '</span></div>';
          }).join(''));
          if (v.changeTotal > v.changes.length) {
            out.push('<div class="pl-more">这一版还有 ' + (v.changeTotal - v.changes.length) + ' 处改动</div>');
          }
        }
      }
    }

    if (d.files && d.files.length) {
      out.push('<div class="pl-sec">按修改时间，这天动了 ' + d.total + ' 个文件</div>');
      out.push(d.files.map((f) =>
        '<div class="pl-f" title="' + escapeHtml(f.rel) + '">'
        + '<span class="pl-fn">' + escapeHtml(plPathShort(f.rel)) + '</span>'
        // 改了几遍放在文件名后面：同一批文件里，回炉三次的那个才是真正花时间的
        + (f.rounds > 1 ? '<em class="pl-round" title="这天改了 ' + f.rounds + ' 遍">' + f.rounds + '×</em>' : '')
        + '<span class="pl-fs">' + fmtBytes(f.size) + '</span>'
        + '<span class="pl-ft">' + fmtTime(f.mtime) + '</span></div>').join(''));
      if (d.total > d.files.length) {
        out.push('<div class="pl-more">还有 ' + (d.total - d.files.length) + ' 个文件未列出</div>');
      }
    }

    if (!vers.length && (!d.files || !d.files.length)) {
      out.push('<div class="pl-empty">这天这个目录没有改动记录。</div>');
    }
    return out.join('');
  }

  async function plShowDetail(h) {
    const box = $('#plBody');
    if (!box || !h) return;
    if (!h.root) { plPaintOverview(); return; }
    PL.hover = h;
    const seq = ++PL.dseq;
    box.innerHTML = '<div class="pl-h"><b>' + escapeHtml(h.name) + '</b>'
      + '<span class="pl-day">' + escapeHtml(h.day) + '</span></div>'
      + '<div class="pl-empty">正在读取当日改动内容…</div>';
    let d = null;
    try {
      d = await api('/api/detail?dir=' + encodeURIComponent(h.root)
        + '&day=' + encodeURIComponent(h.day));
    } catch (e) {
      if (seq === PL.dseq && box) box.innerHTML = '<div class="pl-empty">读取失败：' + escapeHtml(e.message) + '</div>';
      return;
    }
    // 期间鼠标已经挪到别的横条上了：这次的结果作废，否则会把后一次覆盖掉
    if (seq !== PL.dseq || !box) return;
    // `api()` 对 4xx/5xx 不抛异常，它照样把 `{error}` 解析回来 —— 不在这儿拦一下，
    // 分支就会一路走到 plDetailHtml，把「目录已经不在了」渲染成「这天没有改动记录」。
    if (d && d.error) {
      box.innerHTML = '<div class="pl-h"><b>' + escapeHtml(h.name) + '</b>'
        + '<span class="pl-day">' + escapeHtml(h.day) + '</span></div>'
        + '<div class="pl-empty">' + escapeHtml(d.error) + '</div>';
      return;
    }
    PL.last = d;                     // 留住：「按 AI 分开」那个开关只翻状态，不重取
    box.innerHTML = plDetailHtml(d, h);
  }

  function plBoot() {
    if (!plBound) {
      plBound = true;
      const sel = $('#plScope');
      if (sel) sel.onchange = () => plSetScope(sel.value);
      const btn = $('#plRefresh');
      if (btn) btn.onclick = plRefreshNow;
      // 导出这一屏当前的范围：月和「总文件夹」都是屏幕上写着的那个
      const ex = $('#plExport');
      if (ex) ex.onclick = () => {
        const st = window.DNCal && window.DNCal.peek ? window.DNCal.peek() : null;
        const r = plMonthRange(st && st.month);
        dlQuickExport(r[0], r[1], PL.scope, '本月');
      };
      const au = $('#plAuto');
      if (au) {
        au.value = String(plAutoSec());
        au.onchange = async () => {
          const v = Number(au.value) || 0;
          try { await saveConfig({ calAuto: v }); } catch (_) { /* 存不上也只影响下次启动 */ }
          if (settings && settings.config) settings.config.calAuto = v;
          plStartAuto();
        };
      }
      // 横条按哪一层分组。改完立刻重取一次（`DNCal.update` 看到 depth 变了会清缓存重拉）。
      // **开关只放这一个地方**：设置页里也放一份，两处就能各说各话，
      // 而这个开关改的是「你正在看的这张月历」，就该待在它旁边。
      const dp = $('#plDepth');
      if (dp) {
        dp.value = String(calDepth());
        dp.onchange = async () => {
          const raw = Number(dp.value);
          const v = raw === 1 || raw === 2 ? raw : 0;
          try { await saveConfig({ calDepth: v }); } catch (_) { /* 同上 */ }
          if (settings && settings.config) settings.config.calDepth = v;
          if (window.DNCal && plannerMounted) window.DNCal.update({ depth: v });
          toast(CAL_DEPTH_TIP[v] || CAL_DEPTH_TIP[0]);
          // 粒度换了，规则算出来的条数也变了（大类 3 条 / 具体项目 184 条）
          plRulePreview();
        };
      }
      // 规则面板：收起时只占一行。
      const rt = $('#plRuleToggle');
      if (rt) {
        rt.onclick = () => {
          const box = $('#plRuleBody');
          if (!box) return;
          const hidden = box.classList.toggle('hidden');   // hidden = 现在是收起的
          rt.setAttribute('aria-expanded', hidden ? 'false' : 'true');
          const wrap = $('#plRule');
          if (wrap) wrap.classList.toggle('open', !hidden);
          if (!hidden) plRulePreview();
        };
      }
      const rd = $('#plRounds');
      if (rd) rd.onchange = () => plRuleSave({ rounds: Number(rd.value) || 3 });
      const mk = $('#plMinKids');
      if (mk) mk.onchange = () => plRuleSave({ minKids: Number(mk.value) || 2 });
      const nm = $('#plNoMarked');
      if (nm) nm.onchange = () => plRuleSave({ noSplitMarked: !!nm.checked });
      // 「一格放几条」不算分组规则，但它和分组是同一个问题：拆细了，格子就装不下。
      const mx = $('#plMax');
      if (mx) mx.onchange = async () => {
        const v = Number(mx.value) || 3;
        try { await saveConfig({ calMax: v }); } catch (_) { /* 存不上只影响下次启动 */ }
        if (settings && settings.config) settings.config.calMax = v;
        if (window.DNCal && plannerMounted) window.DNCal.update({ maxBars: v });
        paintPlRule();
      };
      const rl = $('#plRuleList');
      if (rl) rl.onclick = () => {
        const box = $('#plRuleNames');
        if (!box) return;
        box.classList.toggle('hidden');
        plRulePreview();
      };
      paintPlRule();
      plRulePreview();
      const body = $('#plBody');
      if (body) {
        body.onclick = (e) => {
          const q = (sel) => (e.target.closest ? e.target.closest(sel) : null);
          // 回本月概要：顺手把格子上的选中记号也擦掉 —— 记号留在那儿但下面写着
          // 「本月概要」，就是在说两件事。
          if (q('[data-pl-overview]')) {
            PL.day = '';
            PL.hover = null;
            if (window.DNCal && window.DNCal.markDay) window.DNCal.markDay('');
            plPaintOverview();
            return;
          }
          // 从某天的清单点进来的详情，「返回」回的是那天，不是本月概要
          if (q('[data-pl-dayback]')) { plPaintDay(); return; }
          // 当天「合计 / 按 AI 分开」：只翻一个开关，数据已经在手上了，不用重新请求
          if (q('[data-pl-split]')) {
            PL.split = !PL.split;
            // 数据就在手上（同一天、同一个目录），重画一遍就行，不必再跑一趟接口
            if (PL.hover && PL.last && PL.last.dir === PL.hover.root) {
              const box = $('#plBody');
              if (box) box.innerHTML = plDetailHtml(PL.last, PL.hover);
            } else if (PL.hover) plShowDetail(PL.hover);
            return;
          }
          // 当天视图里的一行 = 那天那个目录 → 换成它的文件清单
          const row = q('[data-pl-row]');
          if (row) {
            plShowDetail({
              day: PL.day,
              name: row.dataset.plName || '',
              root: row.dataset.plRow || '',
              files: Number(row.dataset.plFiles) || 0,
            });
            return;
          }
          // 另一件事的出口：这天的日记在日历视图里
          const gc = q('[data-pl-gocal]');
          if (gc) {
            if (switchView('calendar') && typeof openDay === 'function') {
              openDay(gc.dataset.plGocal, true);
            }
            return;
          }
          const ex = q('[data-pl-exp]');
          if (ex) dlQuickExport(ex.dataset.plExp, ex.dataset.plExp, ex.dataset.plRoot || PL.scope, '这天');
        };
      }
    }
    paintPlScope();
    paintPlStamp();
    paintPlExpNote();
    // 回到这一屏时把上次停的地方接上：详情的横条 → 那天；点开过的格子 → 那天。
    if (PL.hover) plShowDetail(PL.hover);
    else if (PL.day) plPaintDay();
    else plPaintOverview();
    plStartAuto();
  }

  // ============================================================ 开发日志导出
  //
  // 导出的东西是**一份 markdown**，所以这一屏的主体是「预览」而不是表单：
  // 要能看见会导出什么、能挑毛病，用户才敢点那个「导出」。
  //
  // 正文一律由服务端拼（`/api/devlog`）。按天分节、按项目归属、版本说明、
  // 工作日志全是那边同一套数——前端再算一遍只会算出第二套数字，
  // 而这个功能的全部价值就是「数字和看板对得上」。
  const DL = {
    from: '', to: '', scope: '', text: '', name: '',
    seq: 0, timer: 0, busy: false, booted: false, list: null,
  };

  const dlYmd = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  const dlShift = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dlYmd(d); };

  /** 快捷范围。'month' 到**今天**为止，不到月底 —— 未来的日子没有东西可导 */
  function dlRangeOf(kind) {
    const today = dlYmd(new Date());
    if (kind === 'today') return [today, today];
    if (kind === '7') return [dlShift(-6), today];
    if (kind === '30') return [dlShift(-29), today];
    const d = new Date();
    return [d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-01', today];
  }

  function dlMarkQuick(kind) {
    $$('#dlQuick [data-dl-span]').forEach((b) => b.classList.toggle('on', b.dataset.dlSpan === kind));
  }

  function dlSetRange(kind, quiet) {
    const r = dlRangeOf(kind);
    DL.from = r[0];
    DL.to = r[1];
    const a = $('#dlFrom');
    const b = $('#dlTo');
    if (a) a.value = DL.from;
    if (b) b.value = DL.to;
    dlMarkQuick(kind);
    if (!quiet) dlSchedule();
  }

  function dlSchedule() {
    if (DL.timer) clearTimeout(DL.timer);
    DL.timer = setTimeout(() => { DL.timer = 0; dlPull(); }, 380);
  }

  // 这一栏的合计会到两万上下，写全了挤掉别的；和月历那个 fmtCount 一个规则
  // （calendar.js 里那份在自己的闭包里，拿不到，所以这里留一份最小的）
  const dlNum = (n) => (n < 10000 ? String(n) : (n / 1000).toFixed(n < 100000 ? 1 : 0) + 'k');

  function dlStatHtml(d) {
    if (!d) return DL.busy ? '正在统计…' : '—';
    const s = d.stats || {};
    const bits = [d.from === d.to ? d.from : d.from + ' → ' + d.to];
    if (s.activeDays !== undefined) bits.push(s.activeDays + '/' + s.days + ' 天有改动');
    if (s.projN !== undefined) bits.push(s.projN + ' 个项目');
    if (s.dirN) bits.push(s.dirN + ' 个目录');
    if (s.files !== undefined) bits.push(dlNum(s.files) + ' 个文件次');
    if (s.versions) bits.push(s.versions + ' 版');
    if (s.logs) bits.push(s.logs + ' 条日志');
    return bits.map(escapeHtml).join(' · ');
  }

  async function dlPull() {
    const prev = $('#dlPrev');
    if (!prev) return;
    const seq = ++DL.seq;
    DL.busy = true;
    const st = $('#dlStat');
    if (st) st.textContent = '正在统计…';
    let qs = '/api/devlog?from=' + encodeURIComponent(DL.from) + '&to=' + encodeURIComponent(DL.to);
    if (DL.scope) qs += '&dir=' + encodeURIComponent(DL.scope);
    let d;
    try { d = await api(qs); } catch (e) { d = { error: e.message }; }
    if (seq !== DL.seq) return;              // 改得快的时候只认最后一次
    DL.busy = false;
    // `api()` 对 400 不抛异常，照样把 {error} 解析回来。
    // 不显式拦一下，就会把「范围太长」渲染成一份空日志，看着像那天真的没干活。
    if (!d || d.error) {
      DL.text = '';
      DL.name = '';
      prev.classList.add('dl-err');
      prev.textContent = (d && d.error) || '读取失败';
      if (st) st.textContent = '—';
      return;
    }
    prev.classList.remove('dl-err');
    DL.text = d.text || '';
    DL.name = d.name || '';
    prev.textContent = DL.text;
    prev.scrollTop = 0;
    if (st) st.textContent = dlStatHtml(d);
    const sub = $('#dlSub');
    if (sub) sub.textContent = DL.name;
  }

  async function dlHist() {
    const box = $('#dlHist');
    if (!box) return;
    let d;
    try { d = await api('/api/devlog/list'); } catch (e) { d = null; }
    const items = (d && d.items) || [];
    const n = $('#dlHistN');
    if (n) n.textContent = items.length ? '（' + items.length + '）' : '';
    if (!items.length) {
      box.innerHTML = '<div class="dl-empty">暂无导出记录。导出的文件将保存在导出目录。</div>';
      return;
    }
    box.innerHTML = items.slice(0, 12).map((it) => {
      const dt = new Date(it.mtime);
      return '<div class="dl-hi" data-dl-file="' + escapeHtml((d.dir || '') + '/' + it.name) + '"'
        + ' title="' + escapeHtml(it.name) + '">'
        + '<span class="dl-hn2">' + escapeHtml(plPathShort(it.name, 22)) + '</span>'
        + '<span class="dl-hm">' + escapeHtml(fmtBytes(it.size)) + ' · '
        + escapeHtml(pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()) + ' '
          + pad2(dt.getHours()) + ':' + pad2(dt.getMinutes())) + '</span></div>';
    }).join('');
  }

  async function dlExport() {
    if (!DL.from || !DL.to) return;
    const box = $('#dlPrev');
    if (box && !DL.text) { toast('还没有可导出的内容'); return; }
    const btn = $('#dlExport');
    if (btn) btn.disabled = true;
    const d = await api('/api/devlog', {
      method: 'POST', headers: JSON_HEAD,
      body: JSON.stringify({ from: DL.from, to: DL.to, dir: DL.scope || '' }),
    });
    if (btn) btn.disabled = false;
    if (!d || d.error) { toast('导出失败：' + ((d && d.error) || '未知错误')); return; }
    // 写成功就把出口一起给：只弹一句「已导出」，用户还得自己去翻目录
    toast('已导出 ' + d.name + '（' + fmtBytes(d.bytes || 0) + '），在导出目录里');
    dlHist();
  }

  /** 别的视图（日历 / 项目日程）右栏那个快捷导出，走的也是这个接口 */
  async function dlQuickExport(from, to, scope, label) {
    if (!plugOn('devlog')) {
      toast('「开发日志导出」插件已关闭，请在 设置 → 插件 中启用');
      return;
    }
    toast('正在生成' + (label || '') + '开发日志…');
    const d = await api('/api/devlog', {
      method: 'POST', headers: JSON_HEAD,
      body: JSON.stringify({ from, to, dir: scope || '' }),
    });
    if (!d || d.error) { toast('导出失败：' + ((d && d.error) || '未知错误')); return; }
    toast('已导出 ' + d.name + '（' + fmtBytes(d.bytes || 0) + '）→ 导出目录');
  }

  async function paintDlScope() {
    const sel = $('#dlScope');
    if (!sel) return;
    let items = [];
    try { items = (await plScopeItems()).filter((it) => it.kind !== 'all'); } catch (_) { items = []; }
    const opts = ['<option value="">全部文件夹</option>'];
    for (const it of items) {
      const pre = it.kind === 'root' ? '文件夹 · ' : it.kind === 'project' ? '项目 · ' : '';
      const n = it.kind === 'group' && it.projects ? `（${it.projects} 个项目）` : '';
      opts.push('<option value="' + escapeHtml(it.path) + '">'
        + escapeHtml(pre + it.name + n) + '</option>');
    }
    sel.innerHTML = opts.join('');
    sel.value = items.some((it) => it.path === DL.scope) ? DL.scope : '';
    sel.classList.toggle('on', !!DL.scope);
  }

  function dlBoot() {
    if (!DL.booted) {
      DL.booted = true;
      const a = $('#dlFrom');
      const b = $('#dlTo');
      const onDate = () => {
        DL.from = (a && a.value) || DL.from;
        DL.to = (b && b.value) || DL.to;
        // 反了就地翻过来，不弹窗打断：日期输入框本来就可以随便点
        if (DL.from > DL.to) {
          const t = DL.from; DL.from = DL.to; DL.to = t;
          if (a) a.value = DL.from;
          if (b) b.value = DL.to;
        }
        dlMarkQuick('');
        dlSchedule();
      };
      if (a) a.onchange = onDate;
      if (b) b.onchange = onDate;
      const sc = $('#dlScope');
      if (sc) sc.onchange = () => {
        DL.scope = sc.value || '';
        sc.classList.toggle('on', !!DL.scope);
        dlSchedule();
      };
      const q = $('#dlQuick');
      if (q) q.onclick = (e) => {
        const t = e.target.closest('[data-dl-span]');
        if (t) dlSetRange(t.dataset.dlSpan);
      };
      const ex = $('#dlExport');
      if (ex) ex.onclick = dlExport;
      const op = $('#dlOpen');
      if (op) op.onclick = () => { if (settings) openSys(settings.derived.exportDir); };
      const hb = $('#dlHist');
      if (hb) hb.onclick = (e) => {
        const t = e.target.closest('[data-dl-file]');
        if (t) openSys(t.dataset.dlFile);
      };
    }
    if (!DL.from) dlSetRange('month', true);      // 默认本月，且别排一次多余的活儿
    else {
      const a = $('#dlFrom');
      const b = $('#dlTo');
      if (a) a.value = DL.from;
      if (b) b.value = DL.to;
    }
    paintDlScope();
    dlPull();
    dlHist();
  }

  // ============================================================ 每日额度
  //
  // 这一屏不是「记一笔待办」，是**去做一件事，然后等下一天**：
  // 有的 agent 每天就领 100 token，领完继续干活，第二天从头再来。
  // 所以主体是「今天领了没有」+ 一颗「全部领取」，而不是一张导入表。
  //
  // 「点一下」发生在**应用内的领取窗口**里（macOS 外壳注入脚本，见
  // macos/build/main.swift 的 kClaimDetector）。这个选择值得写清楚：
  //   * 只有自己创建的 WKWebView 才能注入脚本，也才能知道「那个按钮到底点到了没有」；
  //   * 丢给系统浏览器，我们唯一能确认的事实是「打开了」——那还是得人自己点，等于没做。
  // 代价也照实说：每个站点要配一条「按钮怎么找」的规则，页面改版就可能失效；
  // 登录态在应用里单独存一份（和 Safari 不共享），第一次要在领取窗口里登一次。
  //
  // **网页版没有外壳**：那里只能替你打开页面，绝不假装领到。这条界限不能模糊 ——
  // 「已领」会被拿来判断今天够不够用，猜出来的数字比没有更糟。

  const QP = {
    data: null,        // GET /api/tokens 的原样返回（items / sum / today）
    seq: 0,
    busy: false,
    booted: false,
    timer: 0,          // 下一个「每天几点」
    bootTimer: 0,      // 启动后那一次
    waiter: null,      // 正在等外壳回报的那一项 { id, finish }
    autoRan: '',       // 今天自动跑过没有（'YYYY-MM-DD'）
    autoLog: '',       // 今天那一趟的结果，一句话，给页脚看
    skipped: '',       // 定时那趟撞上「窗口在后台」，记下来等人回来补
    allBusy: false,
    bootDone: false,   // 启动后那一趟排过没有（每次开应用只排一次）
  };

  const qpCfg = () => (settings && settings.config) || {};
  // 默认**关**。装好就自己弹窗、抢焦点，是很讨厌的一件事；
  // 要自动化的人点一次开关，不要的人这辈子都不会被打扰。
  const qpCase = () => qpCfg().quotaAuto === true;
  const qpOnBoot = () => qpCfg().quotaOnBoot === true;
  const qpAutoClose = () => qpCfg().quotaAutoClose !== false;   // 这个默认开：领完留着窗口没用
  const qpAt = () => {
    const t = String(qpCfg().quotaAt || '09:00');
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : '09:00';
  };
  const qpToday = () => dlYmd(new Date());

  /** 有应用外壳吗（macOS 的 Swift 壳会挂这个 messageHandler） */
  function dnHasShell() {
    return !!(window.webkit && window.webkit.messageHandlers
      && window.webkit.messageHandlers.demonotesClaimCmd);
  }

  /** 让外壳替我点。'sent' = 已经交给外壳；'opened' = 只打开了页面（网页版） */
  function dnClaim(o) {
    if (dnHasShell()) {
      window.webkit.messageHandlers.demonotesClaimCmd.postMessage(JSON.stringify(o));
      return 'sent';
    }
    try { window.open(o.url, '_blank'); } catch (_) { /* 弹窗被拦：下面如实说 */ }
    return 'opened';
  }

  /**
   * 规则字符串 → `{ sel, text }`（外壳那边就吃这两个键）。
   * 写法：`sel: .claim-btn | text: 领取`。**没写前缀就整串当字样** ——
   * 只想点「领取」两个字的人不该被迫先学 CSS 选择器。
   */
  function qpRule(s) {
    const raw = String(s || '').trim();
    if (!raw) return {};
    const out = {};
    let hit = false;
    for (const p of raw.split('|')) {
      const m = p.match(/^\s*(sel|text)\s*[:：]\s*([\s\S]+)$/i);
      if (m) { out[m[1].toLowerCase()] = m[2].trim(); hit = true; }
    }
    return hit ? out : { text: raw };
  }

  const qpFind = (id) => ((QP.data && QP.data.items) || []).find((x) => x.id === id) || null;

  /**
   * 这一项的「领取」能不能由外壳**代点**：只有填了「按钮怎么找」(`rule`) 又有网址才算。
   *
   * 只配了本机软件 (`app`) 的项不算 —— 原生软件里的按钮外壳碰不到，硬走网页那条路
   * 只会打开一个「下载本站软件」的官网首页（WorkBuddy 就是），页面上根本没有领取按钮，
   * 装模作样等十秒再报「没找到」。那种情况下唯一真实的动作是**把软件打开**。
   */
  function qpIsWeb(it) {
    return !!(it && it.url && Object.keys(qpRule(it.rule)).length);
  }

  function qpRowHtml(it) {
    const q = it.quota > 0 ? dlNum(it.quota) + ' ' + it.unit : '不记量';
    // 「打开」去本机软件（app），没有才退回网址。两者都空就不给按钮，别留一个点了没反应的。
    const target = it.app || it.url;
    const tip = it.app ? '打开本机软件：' + it.app : '在浏览器里打开';
    const web = qpIsWeb(it);
    const id = escapeHtml(it.id);
    // 主按钮 = **你真正要做的那件事**：
    //   能替你点网页 → 「领取」；只能把软件打开 → 「打开」。
    // 两颗都 primary 等于没有 primary，所以次要那颗降成 ghost。
    const openBtn = target
      ? `<button class="mini ${web ? 'ghost' : 'primary'}" data-qp-open="${id}"
           title="${escapeHtml(tip)}">打开</button>`
      : '';
    const actBtn = web
      ? `<button class="mini ${it.done ? '' : 'primary'}" data-qp-go="${id}"
                title="${it.done ? '点击撤销今日本次领取' : '打开应用内窗口，自动点击领取按钮'}">${it.done ? '已领' : '领取'}</button>`
      : `<button class="mini ${it.done || target ? 'ghost' : 'primary'}" data-qp-mark="${id}"
                title="${it.done ? '点击撤销今日本次领取' : '在软件中完成领取后，点击此处记录'}">${it.done ? '已领' : '记录'}</button>`;
    return `
      <div class="qp-row${it.done ? ' done' : ''}" data-qp="${id}">
        <i class="qp-dot"></i>
        <button class="qp-name" data-qp-edit="${id}"
                title="改名字、领取页地址、额度、按钮怎么找">${escapeHtml(it.name)}</button>
        <span class="qp-cy">${it.cycle === 'monthly' ? '每月' : '每日'}</span>
        <span class="qp-qty">${escapeHtml(q)}</span>
        ${it.auto ? '' : '<span class="qp-tag" title="这一项不参与自动领取">手动</span>'}
        <div class="spacer"></div>
        ${openBtn}${actBtn}
        <button class="qp-del" data-qp-del="${id}" title="删掉这一项">✕</button>
      </div>`;
  }

  function paintQuota() {
    const box = $('#qpList');
    if (!box) return;
    const sub = $('#qpSub');
    const big = $('#qpBig');
    const line = $('#qpLine');
    const reset = $('#qpReset');
    const d = QP.data;

    if (!d || d.error) {
      if (sub) sub.textContent = '';
      if (big) big.textContent = '—';
      if (line) line.textContent = '未读取到清单';
      if (reset) reset.textContent = '';
      box.innerHTML = '<div class="qp-empty">读取失败。服务可能刚重启，返回此视图将自动重试。</div>';
      qpPaintFoot();
      return;
    }

    const items = d.items || [];
    // 一颗项都轮不到代点时，「全部领取」就是个按不动的摆设 —— 收起来，
    // 免得人点完发现什么也没发生还以为坏了。
    const allBtn = $('#qpAll');
    if (allBtn) allBtn.style.display = items.some(qpIsWeb) ? '' : 'none';
    const s = d.sum || { n: items.length, done: 0, quota: 0, got: 0 };
    // 单位只在「所有记量的项都同一个单位」时才写在总和后面，
    // 混着 token 和次的时候写哪个都是错的。
    const units = new Set(items.filter((x) => x.quota > 0).map((x) => x.unit));
    const unit = units.size === 1 ? [...units][0] : '';

    if (big) {
      big.innerHTML = s.quota > 0
        ? `<b>${s.got}</b><span class="qp-sl"> / ${s.quota}</span><span class="qp-u"> ${escapeHtml(unit)}</span>`
        : `<b>${s.done}</b><span class="qp-sl"> / ${s.n}</span><span class="qp-u"> 项</span>`;
    }
    if (line) {
      const bits = [`${s.done}/${s.n} 项已领`];
      if (s.done < s.n) bits.push(`剩余 ${s.n - s.done} 项`);
      else if (s.n) bits.push('今日已完成');
      const pendQ = (s.quota || 0) - (s.doneQuota || 0);
      if (pendQ > 0) bits.push(`未领取 ${pendQ} ${unit || ''}`.trim());
      line.textContent = bits.join(' · ');
    }
    if (sub) {
      // 只摆「项」。没有哪一项填了数量时别再写一句「0/0」—— 那是个不存在的分数，
      // 用户会以为统计坏了（和开发日志里「17 个项目 18 个未导入」同一类错）。
      const bits = s.n ? [`${s.done}/${s.n} 项`] : [];
      if (s.quota > 0) bits.push(`${s.got}/${s.quota} ${unit}`.trim());
      sub.textContent = bits.join(' · ');
    }

    if (reset) {
      const now = new Date();
      const mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
      const mins = Math.max(0, Math.round((mid - now) / 60000));
      const hasMon = items.some((x) => x.cycle === 'monthly');
      reset.textContent = `明日 00:00 重置 · 剩余 ${Math.floor(mins / 60)} 小时 ${mins % 60} 分`
        + (hasMon ? '（「每月」项将于下月 1 日重置）' : '');
    }

    box.innerHTML = items.length
      ? items.map(qpRowHtml).join('')
      : '<div class="qp-empty">清单为空。点击右上角「加一项」，添加需要每日领取的项目。</div>';
    qpPaintFoot();
  }

  function qpPaintFoot() {
    const el = $('#qpFoot');
    if (!el) return;
    const rows = [];
    if (!dnHasShell()) {
      rows.push('当前为网页版：仅支持打开领取页，领取按钮需手动点击。'
        + '如需自动点击，请使用 macOS 应用（领取窗口为应用内 WKWebView，支持脚本注入）。');
    } else if (qpCase()) {
      rows.push(`自动领取：每天 ${qpAt()} 跑一次`
        + (qpOnBoot() ? ' · 启动后补一次' : '')
        + (qpAutoClose() ? ' · 领完自动关窗口' : ' · 窗口留着不关')
        + '　<button class="qp-link" data-qp-set>改</button>');
    } else {
      rows.push('自动领取：关　<button class="qp-link" data-qp-set>前往设置启用</button>');
    }
    // 一项都轮不到代点时，把「真实动作」说明白：这是开软件，不是替你点
    const its = (QP.data && QP.data.items) || [];
    if (its.length && !its.some(qpIsWeb)) {
      rows.push('当前各项均无支持自动点击的网页：请点击「打开」启动软件，完成领取后返回并点击「记上」。'
        + '如需自动点击，请在该项中填写「按钮怎么找」。');
    }
    if (QP.autoLog) rows.push(escapeHtml(QP.autoLog));
    if (QP.skipped) rows.push('到点时间窗口处于后台，已跳过本次执行 —— 返回窗口后将补跑一次。');
    rows.push('自动点击时：若未找到按钮将如实提示「未找到」，<b>不会代为记录</b>。'
      + '页面改版导致按钮位置变更时，修改「按钮怎么找」即可。');
    el.innerHTML = rows.map((r) => '<div class="qp-fr">' + r + '</div>').join('');
  }

  async function qpLoad() {
    const seq = ++QP.seq;
    let d;
    try { d = await api('/api/tokens'); } catch (e) { d = { error: e.message }; }
    if (seq !== QP.seq) return;
    // `api()` 对 400 不抛异常，照样把 {error} 解析回来。不拦一下，
    // QP.data 会被写成 {error}，后面每一次 paintQuota 都在读一个没有 items 的对象。
    QP.data = d && !d.error ? d : null;
    paintQuota();
  }

  /** 记一笔（done:true 是「记上」，不是「翻转」—— 见 /api/tokens 那段注释） */
  async function qpMark(id, done) {
    let r;
    try {
      r = await api('/api/tokens', {
        method: 'POST', headers: JSON_HEAD,
        body: JSON.stringify({ id, done: !!done }),
      });
    } catch (e) { r = { error: e.message }; }
    if (!r || r.error) { toast('记录失败：' + ((r && r.error) || '未知错误')); return false; }
    QP.data = r;
    paintQuota();
    return true;
  }

  /** 等外壳把「点到了没有」报回来。页面里那个 dcl result 回调认这一个 waiter */
  function qpWait(it, ms) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok, msg) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        if (QP.waiter && QP.waiter.id === it.id) QP.waiter = null;
        resolve({ ok, msg });
      };
      const t = setTimeout(() => finish(false, '未获取到结果'), ms || 25000);
      QP.waiter = { id: it.id, finish };
    });
  }

  /**
   * 领一项。返回 { ok, msg }。
   * ok:true 只代表**外壳确认点到了那个按钮**，不代表服务端记账成功（那是 qpMark 的事）。
   */
  async function qpClaim(id, quiet) {
    const it = qpFind(id);
    if (!it) return { ok: false, msg: '未找到该项' };
    if (it.done) return { ok: true, msg: '已领取' };
    if (!it.url) {
      if (!quiet) toast('该项未填写领取页地址，请点击名称补充');
      return { ok: false, msg: '未提供地址' };
    }
    const r = dnClaim({ id: it.id, url: it.url, rule: qpRule(it.rule), autoClose: qpAutoClose() });
    if (r === 'opened') {
      // 网页版：只打开了页面。**不记账** —— 没替你点就不能说领到了
      if (!quiet) toast('「' + it.name + '」已在浏览器中打开，领取按钮需手动点击');
      return { ok: false, msg: '仅打开页面' };
    }
    const w = await qpWait(it);
    if (!w.ok) {
      if (!quiet) toast('点击失败：' + w.msg + '（窗口保持打开，可手动点击）');
      return w;
    }
    await qpMark(it.id, true);
    if (!quiet) toast('已领' + (w.msg ? '：已点击「' + w.msg + '」' : '') + '，已记录');
    return w;
  }

  async function qpClaimAll() {
    if (QP.allBusy) return;
    const all = ((QP.data && QP.data.items) || []).filter((x) => !x.done);
    if (!all.length) { toast('今日均已领取'); return; }
    // 只有配了「按钮怎么找」的项才轮得到外壳代点；只配了软件的那几项开了软件就行，
    // 硬走网页只会打开一堆「下载本站软件」的首页 —— 那上面没有领取按钮。
    const items = all.filter(qpIsWeb);
    const manual = all.length - items.length;
    if (!items.length) {
      toast(`这 ${manual} 项需在软件中点击：完成后点击「记上」即可`);
      return;
    }
    if (!dnHasShell()) { toast('自动点击按钮需要应用外壳；网页版仅支持逐项打开'); return; }
    const btn = $('#qpAll');
    const label = btn ? btn.textContent : '全部领取';
    QP.allBusy = true;
    if (btn) btn.disabled = true;
    let ok = 0;
    const bad = [];
    for (let i = 0; i < items.length; i++) {
      if (btn) btn.textContent = `领取中 ${i + 1}/${items.length}`;
      // 一次只开一个窗口：外壳那边同时只留一个，连着发只会把上一个关掉，
      // 而那个窗口里的人可能正在输账号密码。
      const r = await qpClaim(items[i].id, true);
      if (r.ok) ok++; else bad.push(items[i].name);
    }
    QP.allBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = label; }
    paintQuota();
    const tail = manual ? `，另有 ${manual} 项需在软件中点击` : '';
    if (!bad.length) toast(`领到 ${ok} 项${tail || '，今日已完成'}`);
    else toast(`领到 ${ok} 项${tail}，${bad.length} 项未成功：` + bad.slice(0, 3).join('、'));
  }

  /** 自动跑一趟。同一个自然日只跑一次（qpRunAuto 自己就是那道闸） */
  async function qpRunAuto(reason) {
    const day = qpToday();
    if (QP.autoRan === day) return 0;
    QP.autoRan = day;
    let d;
    try { d = await api('/api/tokens'); } catch (_) { d = null; }
    if (!d || d.error) {
      QP.autoLog = `今日「${reason}」本次未执行：无法读取清单`;
      if (view === 'quota') { paintQuota(); } else { toast(QP.autoLog); }
      return 0;
    }
    QP.data = d;
    const items = (d.items || []).filter((x) => !x.done && x.auto && qpIsWeb(x));
    if (!items.length) {
      const skipped = (d.items || []).filter((x) => !x.done && x.auto && !qpIsWeb(x)).length;
      QP.autoLog = skipped
        ? `今日「${reason}」：仍有 ${skipped} 项需在软件中手动领取，自动领取不适用`
        : `今日「${reason}」：暂无需自动领取的项目`;
      if (view === 'quota') paintQuota();
      return 0;
    }
    let ok = 0;
    for (const it of items) {
      const r = await qpClaim(it.id, true);
      if (r.ok) ok++;
    }
    QP.autoLog = `今日「${reason}」：已自动领取 ${ok}/${items.length} 项`;
    if (view === 'quota') paintQuota(); else toast(QP.autoLog);
    return ok;
  }

  function qpStartTimer() {
    if (QP.timer) { clearTimeout(QP.timer); QP.timer = 0; }
    if (!qpCase()) return;
    const now = new Date();
    const hm = qpAt().split(':');
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(),
      Number(hm[0]), Number(hm[1]), 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    // setTimeout 的毫秒上限是 2^31-1，一天才 8.6e7，够用；夹一下纯粹是防手滑
    QP.timer = setTimeout(qpTimerFire, Math.min(next - now, 2147483000));
  }

  function qpTimerFire() {
    QP.timer = 0;
    // 窗口在后台就别弹：领取窗口会 NSApp.activate 抢焦点，把人正干着的事一脚踢走，
    // 比「晚点领」糟得多。记下来，人切回来再补。
    if (document.hidden) {
      QP.skipped = qpToday();
      if (view === 'quota') paintQuota();
    } else {
      qpRunAuto('定时');
    }
    qpStartTimer();
  }

  /**
   * 启动后补一次。
   * 为什么等 3 分钟：应用刚开，人正在看「今天干了什么」，这时候一个窗口跳到脸上
   * 抢走焦点比晚三分钟不领糟得多。留出「先看两眼」的余量。
   */
  function qpBootArm() {
    if (!qpOnBoot() || QP.bootTimer || QP.bootDone) return;
    QP.bootTimer = setTimeout(() => {
      QP.bootTimer = 0;
      // 只挨一次：不然每存一次设置都重排一只三分钟的闹钟，用户改十项设置就排十次
      QP.bootDone = true;
      if (document.hidden) { QP.skipped = qpToday(); return; }
      qpRunAuto('启动');
    }, 180000);
  }

  /** 设置一变就重排定时器（挂在 loadSettings 里，只有一个口子，不会漏） */
  function qpApplyCfg() { qpStartTimer(); qpBootArm(); }

  // 定时那趟撞上「窗口在后台」记了 QP.skipped：人回到窗口就把这一次补上。
  // 只补当天、只补一次 —— qpRunAuto 里有「今天跑过就不再跑」的闸。
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!QP.skipped || QP.skipped !== qpToday()) return;
    QP.skipped = '';
    if (qpCase()) qpRunAuto('补跑');
  });

  // 外壳把「点到了没有」送回这里。外壳不碰数据，记不记账由页面决定 ——
  // 所以这条路径和手动点「领取」走的是同一个 qpMark。
  window.dnClaimResult = (p) => {
    if (!p || !p.id) return;
    if (p.ok === true) {
      if (QP.waiter && QP.waiter.id === p.id) QP.waiter.finish(true, p.label || '');
      else { qpMark(p.id, true); toast('已领' + (p.label ? '：已点击「' + p.label + '」' : '')); }
    } else {
      const msg = p.reason || p.msg || '页面中未找到领取按钮';
      if (QP.waiter && QP.waiter.id === p.id) QP.waiter.finish(false, msg);
      else toast('点击失败：' + msg);
    }
  };

  async function qpEdit(id) {
    const it = id ? qpFind(id) : null;
    const curApp = it ? (it.app || '') : '';
    // 「打开」去哪：本机软件优先。这里列 /Applications 里装了什么，让人**挑**而不是背名字。
    // 列表读不到（老后端 / 目录不可读）也不挡路，退回手填 + 只开网址。
    let apps = [];
    try { apps = ((await api('/api/app/list')) || {}).items || []; } catch (_) { apps = []; }
    const appOpts = [{ v: '', l: apps.length ? '（不指定：在浏览器里打开上面的网址）' : '（读不到本机软件列表）' }]
      .concat(apps.map((n) => ({ v: n, l: n })));
    // 手填过的值（比如 http://127.0.0.1:18789、或某个不在 /Applications 的软件）不能被列表吞掉
    if (curApp && !apps.includes(curApp)) appOpts.push({ v: curApp, l: curApp + '（手填的）' });

    const v = await uiForm({
      title: it ? '改这一项' : '加一项额度',
      message: '「打开」优先启动本机软件（请在下方一栏选择）。'
        + '「按钮怎么找」决定该按钮显示为「领取」还是「记上」：'
        + '**填写后**，才会出现「领取」步骤 —— 应用内窗口将自动在该网页上点击按钮；'
        + '**不填写**，则仅有「打开」+「记上」：启动软件后手动完成领取，再返回记录。'
        + '（若官网仅提供下载页（如 WorkBuddy），网页上无领取按钮，填写后仍无法点击。）'
        + '写法：可使用选择器，如 sel: #claim-btn；也可直接填写按钮文字「领取」。',
      okLabel: it ? '保存' : '加上',
      fields: [
        { key: 'name', label: '名字', value: it ? it.name : '', placeholder: '例：Kimi 每日额度' },
        { key: 'url', label: '领取页地址（http/https）', value: it ? it.url : '', placeholder: 'https://' },
        { key: 'app', label: '「打开」目标：本机软件 / 本地地址', value: curApp, options: appOpts },
        {
          key: 'cycle', label: '重置周期', value: it ? it.cycle : 'daily',
          options: [{ v: 'daily', l: '每天重置' }, { v: 'monthly', l: '每月重置' }],
        },
        { key: 'quota', label: '每次能领多少（0 = 不记数）', value: it ? String(it.quota || 0) : '100' },
        { key: 'unit', label: '单位', value: it ? it.unit : 'token', placeholder: 'token' },
        { key: 'rule', label: '按钮怎么找（空 = 只开软件，不点网页）', value: it ? it.rule : '', placeholder: 'sel: .claim-btn | text: 领取' },
        {
          key: 'auto', label: '自动领取', value: it ? (it.auto ? '1' : '0') : '1',
          options: [{ v: '1', l: '参与自动领取' }, { v: '0', l: '仅手动' }],
        },
      ],
    });
    if (!v) return;
    if (!v.name) { toast('名字不能空'); return; }
    // 地址只收 http/https。外壳那边也只认这两种 scheme（这个入口是页面能直接
    // 指挥外壳的地方，不能什么 URL 都往里灌），在这里挡一次比等外壳静默拒绝好：
    // 静默拒绝的表现是「点了没反应，25 秒后超时」。
    if (v.url && !/^https?:\/\//i.test(v.url)) { toast('领取页地址要以 http:// 或 https:// 开头'); return; }
    const items = ((QP.data && QP.data.items) || []).map((x) => ({ ...x }));
    const rec = {
      id: it ? it.id : 'tk' + Date.now().toString(36),
      name: v.name,
      url: v.url,
      app: v.app || '',
      cycle: v.cycle === 'monthly' ? 'monthly' : 'daily',
      quota: Number(v.quota) || 0,
      unit: v.unit || 'token',
      rule: v.rule,
      auto: v.auto !== '0',
      last: it ? it.last : '',
      amount: it ? it.amount : 0,
    };
    const i = items.findIndex((x) => x.id === rec.id);
    if (i >= 0) items[i] = rec; else items.push(rec);
    if (await qpSave(items)) {
      toast(it ? '改好了' : '已添加。点击「领取」将打开应用内窗口自动点击按钮');
    }
  }

  async function qpSave(items) {
    let r;
    try {
      r = await api('/api/tokens', { method: 'POST', headers: JSON_HEAD, body: JSON.stringify({ items }) });
    } catch (e) { r = { error: e.message }; }
    if (!r || r.error) { toast('保存失败：' + ((r && r.error) || '未知错误')); return false; }
    QP.data = r;
    paintQuota();
    return true;
  }

  async function qpDelete(id) {
    const it = qpFind(id);
    if (!it) return;
    if (!(await askConfirm(`删除「${it.name}」这一项？仅删除该条记录，不会影响账号。`,
      { title: '删掉这一项', okLabel: '删掉', danger: true }))) return;
    const items = ((QP.data && QP.data.items) || []).filter((x) => x.id !== id);
    if (await qpSave(items)) toast('删掉了');
  }

  /** 「设置」不另画一屏：额度这件事的设置在设置页里有自己的类目，跳过去就行 */
  function qpOpenSettings() {
    setCat = 'quota';
    setQuery = '';
    navTouched = true;
    switchView('settings');
  }

  function qpBoot() {
    if (!QP.booted) {
      QP.booted = true;
      const on = (sel, fn) => { const b = $(sel); if (b) b.onclick = fn; };
      on('#qpAdd', () => qpEdit(null));
      on('#qpSet', qpOpenSettings);
      on('#qpAll', qpClaimAll);
      const list = $('#qpList');
      if (list) {
        list.onclick = (e) => {
          const ed = e.target.closest('[data-qp-edit]');
          if (ed) { qpEdit(ed.dataset.qpEdit); return; }
          const del = e.target.closest('[data-qp-del]');
          if (del) { qpDelete(del.dataset.qpDel); return; }
          const op = e.target.closest('[data-qp-open]');
          if (op) {
            const it = qpFind(op.dataset.qpOpen);
            if (!it) return;
            if (it.app) openApp(it.app, it.name);
            else if (it.url) window.open(it.url, '_blank');
            return;
          }
          const go = e.target.closest('[data-qp-go]');
          if (go) {
            const it = qpFind(go.dataset.qpGo);
            if (!it) return;
            if (it.done) { qpMark(it.id, false).then((ok) => { if (ok) toast('已撤销，今日重新计为未领取'); }); }
            else qpClaim(go.dataset.qpGo);
            return;
          }
          // 「记上 / 已领」：给那些外壳碰不到按钮、只能自己开软件点一下的项
          const mark = e.target.closest('[data-qp-mark]');
          if (mark) {
            const it = qpFind(mark.dataset.qpMark);
            if (!it) return;
            const was = it.done;
            qpMark(it.id, !was).then((ok) => { if (ok) toast(was ? '撤销了，今天重新算未领' : '记上了'); });
          }
        };
      }
      const foot = $('#qpFoot');
      if (foot) foot.onclick = (e) => { if (e.target.closest('[data-qp-set]')) qpOpenSettings(); };
    }
    qpLoad();
  }

  // ============================================================ 长期任务
  //
  // 一类特殊的 agent：不是「有事才开」，而是**每天开一次，把当天那点免费额度用掉，
  // 顺手把一件长期的事往前推一小步**。这类事一次做不完，所以 prompt 必须写死三件事：
  // 先读进度文件、只做最小的一块、做完写回。不写的话 agent 会一次铺开，
  // 额度花完了产出还是半成品——那正是「每天白嫖 100 token」最容易踩的坑。
  //
  // 数据挂在「每日额度」那份 agent 清单上（同一行里既有「今天领没领」又有「在做什么」），
  // 不另开一份名单：两份名单迟早对不上，而这两件事本来就是同一个 agent 的两面。

  const LT = { data: null, seq: 0, booted: false, tplOpen: false, genFor: '' };

  const ltToday = () => (LT.data && LT.data.today) || '';
  const ltFind = (id) => ((LT.data && LT.data.items) || []).find((x) => x.id === id) || null;

  /** 今天这一句（「每天更新一点」的流水，一天一条） */
  function ltNoteOf(it) {
    const d = ltToday();
    const x = (it.log || []).find((y) => y.day === d);
    return x ? x.text : '';
  }

  function ltStateHtml(it) {
    if (!it.done) return '<span class="lt-s lt-s-no">今日未领取</span>';
    if (it.usedNow === 'full') return '<span class="lt-s lt-s-full">领了 · 用完</span>';
    if (it.usedNow === 'part') return '<span class="lt-s lt-s-part">领了 · 用了些</span>';
    return '<span class="lt-s lt-s-got">领了 · 还没用</span>';
  }

  /**
   * 额度三态循环：没用 → 用了些 → 用完 →（回到）没用。
   * 写成函数而不是映射表：第三档的目标值是空串，拿 `{full:''}` 去取再 `|| 'part'`
   * 会把空串当假值兜底成 'part' ——「用完」就再也回不到「没用」。
   */
  const ltUsedNext = (cur) => (cur === 'part' ? 'full' : cur === 'full' ? '' : 'part');

  async function ltLoad() {
    const seq = ++LT.seq;
    let d;
    try { d = await api('/api/ltask'); } catch (e) { d = { error: e.message }; }
    if (seq !== LT.seq) return;
    if (!d || d.error) {
      const l = $('#ltList');
      if (l) l.innerHTML = '<div class="lt-empty">读取清单失败：' + escapeHtml((d && d.error) || '') + '</div>';
      return;
    }
    LT.data = d;
    ltPaint();
  }

  function ltPaint() {
    const items = (LT.data && LT.data.items) || [];
    const sum = (LT.data && LT.data.sum) || {};
    const sub = $('#ltSub');
    if (sub) {
      sub.textContent = `${LT.data.today} · 今天 ${sum.done || 0}/${sum.n || 0} 已领`
        + (sum.used ? ` · ${sum.used} 个用完` : '')
        + (sum.tasked ? ` · ${sum.tasked} 个挂着任务` : '');
    }
    const cnt = $('#ltCount');
    if (cnt) cnt.textContent = items.length ? `共 ${items.length} 个 agent` : '';

    const list = $('#ltList');
    if (!list) return;
    if (!items.length) {
      list.innerHTML = '<div class="lt-empty">暂无 agent —— 请在「每日额度」中新增一项，即可在此为其挂载任务。</div>';
    } else {
      list.innerHTML = items.map((it) => {
        const quota = it.quota ? `${it.quota} ${it.unit || 'token'}` : '未填写额度';
        const target = it.app || it.url;
        return `<div class="lt-row ${it.done ? 'done' : ''}" data-id="${escapeHtml(it.id)}">
          <div class="lt-r1">
            <i class="lt-dot"></i>
            <span class="lt-name">${escapeHtml(it.name)}</span>
            <span class="lt-quota">${escapeHtml(quota)}${it.cycle === 'monthly' ? '/月' : '/天'}</span>
            ${ltStateHtml(it)}
            <div class="spacer"></div>
            ${target ? `<button class="mini ghost" data-lt-open="${escapeHtml(it.id)}"
                 title="${it.app ? '打开本机软件：' + escapeHtml(it.app) : '在浏览器里打开'}">打开</button>` : ''}
            <button class="mini ${it.done ? '' : 'primary'}" data-lt-mark="${escapeHtml(it.id)}"
              title="${it.done ? '撤销：今日重新计为未领取' : '今日已领取'}">${it.done ? '已领' : '记录'}</button>
            <button class="mini" data-lt-used="${escapeHtml(it.id)}"
              title="点击切换档位：未使用 → 部分使用 → 已用完">额度·${it.usedNow === 'full' ? '用完' : it.usedNow === 'part' ? '部分' : '未用'}</button>
            <button class="mini ghost" data-lt-gen="${escapeHtml(it.id)}" title="用这个 agent 生成一份长期任务 prompt">生成</button>
          </div>
          <div class="lt-r2">
            <input class="lt-task" data-lt-task="${escapeHtml(it.id)}" value="${escapeHtml(it.task || '')}"
              placeholder="这个 agent 在做的长期任务（一句话）">
            <input class="lt-note" data-lt-note="${escapeHtml(it.id)}" value="${escapeHtml(ltNoteOf(it))}"
              placeholder="今天做了什么（可选，一天一句）">
          </div>
        </div>`;
      }).join('');
    }

    // agent 下拉：只在第一次或选项不够时重填，避免每次刷新把用户选中的那项顶掉
    const sel = $('#ltAgent');
    if (sel) {
      const want = items.map((x) => x.id).join('|');
      if (sel.dataset.for !== want) {
        sel.dataset.for = want;
        sel.innerHTML = items.map((x) =>
          `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)}</option>`).join('');
      }
      if (!ltFind(sel.value) && items.length) sel.value = items[0].id;
    }
    if ($('#ltTpl') && !$('#ltTpl').value && LT.data) $('#ltTpl').value = LT.data.tpl || '';
  }

  /** 改一项（任务 / 今天这一句 / 额度用了多少 / 领没领），统一走 /api/tokens 的补丁 */
  async function ltPatch(id, patch) {
    let r;
    try {
      r = await api('/api/tokens', {
        method: 'POST', headers: JSON_HEAD,
        body: JSON.stringify({ id, ...patch }),
      });
    } catch (e) { r = { error: e.message }; }
    if (!r || r.error) { toast('没存上：' + ((r && r.error) || '未知错误')); return false; }
    // 服务端回的是 decorate 后的全量清单，直接接住，省一次往返
    if (LT.data && r.items) LT.data = { ...LT.data, items: r.items, sum: r.sum || LT.data.sum };
    ltPaint();
    return true;
  }

  /** 套模板：把占位符换成这个 agent 和这条任务的具体值 */
  function ltFill(tpl, it, text) {
    const quota = it.quota ? `${it.quota} ${it.unit || 'token'}` : '当日免费额度';
    return String(tpl || '')
      .replace(/\{\{任务\}\}/g, text || it.task || '（尚未填写具体任务）')
      .replace(/\{\{agent\}\}/g, it.name || '')
      .replace(/\{\{额度\}\}/g, quota)
      .replace(/\{\{日期\}\}/g, ltToday())
      .replace(/\{\{进度文件\}\}/g, (LT.data && LT.data.progressFile) || '进度.md');
  }

  function ltGen() {
    const sel = $('#ltAgent');
    const it = ltFind(sel && sel.value);
    if (!it) { toast('请先选择一个 agent'); return; }
    const text = String(($('#ltTaskText') || {}).value || '').trim();
    if (!text && !it.taskText) { toast('请填写该 agent 需要执行的任务'); return; }
    LT.genFor = it.id;
    const out = $('#ltOut');
    if (out) out.value = ltFill(LT.data.tpl, it, text || it.taskText);
    const tip = $('#ltGenTip');
    if (tip) tip.textContent = `已生成（${it.name}）：复制给 agent 即可开始执行；点击「存到该 agent」，次日沿用同一口径继续。`;
  }

  async function ltSave() {
    const sel = $('#ltAgent');
    const it = ltFind(sel && sel.value);
    if (!it) { toast('先选一个 agent'); return; }
    const text = String(($('#ltTaskText') || {}).value || '').trim();
    const out = $('#ltOut');
    if (!out || !out.value) { toast('请先点「生成」'); return; }
    // 任务名取第一行：清单那一行只放得下一句话，全文留在详情页和 prompt 里
    const one = (text || it.taskText || it.task || '').split('\n')[0].slice(0, 120);
    const ok = await ltPatch(it.id, {
      task: one,
      taskText: text || it.taskText || '',
      taskPrompt: out.value,
      taskAt: ltToday(),
    });
    if (ok) toast(`存到「${it.name}」了`);
  }

  async function ltSaveTpl(tpl) {
    try {
      const r = await api('/api/ltask', {
        method: 'PUT', headers: JSON_HEAD,
        body: JSON.stringify({ tpl }),
      });
      if (r && r.tpl !== undefined) {
        LT.data = { ...(LT.data || {}), tpl: r.tpl, tplIsDefault: r.tplIsDefault };
        const ta = $('#ltTpl');
        if (ta) ta.value = r.tpl;
        toast(tpl ? '模板存好了' : '已恢复默认模板');
        return true;
      }
    } catch (e) { toast('没存上：' + e.message); }
    return false;
  }

  function ltBoot() {
    if (!LT.booted) {
      LT.booted = true;
      const on = (sel, fn) => { const b = $(sel); if (b) b.onclick = fn; };
      on('#ltRefresh', ltLoad);
      on('#ltGen', ltGen);
      on('#ltSave', ltSave);
      on('#ltCopy', () => {
        const out = $('#ltOut');
        if (!out || !out.value) { toast('还没有生成内容'); return; }
        copy(out.value);
        toast('已复制，粘贴给 agent 即可开始执行');
      });
      on('#ltTplToggle', () => {
        LT.tplOpen = !LT.tplOpen;
        const box = $('#ltTplBox');
        if (box) box.classList.toggle('hidden', !LT.tplOpen);
        if (LT.tplOpen && LT.data && $('#ltTpl')) $('#ltTpl').value = LT.data.tpl || '';
      });
      on('#ltTplSave', () => ltSaveTpl(String(($('#ltTpl') || {}).value || '')));
      on('#ltTplReset', () => ltSaveTpl(''));

      const list = $('#ltList');
      if (list) {
        list.onclick = (e) => {
          const id = (e.target.closest('[data-lt-open],[data-lt-mark],[data-lt-used],[data-lt-gen]') || {}).dataset;
          if (!id) return;
          if (id.ltOpen !== undefined) {
            const it = ltFind(id.ltOpen);
            if (!it) return;
            if (it.app) openApp(it.app, it.name);
            else if (it.url) window.open(it.url, '_blank');
            else toast('该项未填写地址');
            return;
          }
          if (id.ltMark !== undefined) {
            const it = ltFind(id.ltMark);
            if (!it) return;
            const was = it.done;
            ltPatch(it.id, { done: !was }).then((ok) => {
              if (ok) toast(was ? '撤销了，今天重新算未领' : '记上了：今天领过了');
            });
            return;
          }
          if (id.ltUsed !== undefined) {
            const it = ltFind(id.ltUsed);
            if (!it) return;
            ltPatch(it.id, { used: ltUsedNext(it.usedNow || '') });
            return;
          }
          if (id.ltGen !== undefined) {
            const it = ltFind(id.ltGen);
            if (!it) return;
            const sel = $('#ltAgent');
            if (sel) sel.value = it.id;
            const ta = $('#ltTaskText');
            // 输入框空着才回填：人已经在写另一件事时，别把他的字盖掉
            if (ta && !String(ta.value || '').trim()) ta.value = it.taskText || it.task || '';
            ltGen();
          }
        };
        // 两个输入框：失焦或回车就存。不每次按键都存——那会在 tokens.json 上写个不停。
        const save = (el, key) => {
          if (!el) return;
          const commit = () => {
            const it = ltFind(el.dataset[key]);
            if (!it) return;
            const v = String(el.value || '').trim();
            const old = key === 'ltTask' ? (it.task || '') : ltNoteOf(it);
            if (v === old) return;
            ltPatch(it.id, key === 'ltTask' ? { task: v } : { note: v });
          };
          el.addEventListener('change', commit);
          el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); el.blur(); } });
        };
        list.querySelectorAll('[data-lt-task]').forEach((el) => save(el, 'ltTask'));
        list.querySelectorAll('[data-lt-note]').forEach((el) => save(el, 'ltNote'));
      }
    }
    ltLoad();
  }

  // ============================================================ AI 口径
  //
  // 同一批项目，按「谁在推」拆开看：按 agent 或按模型分组，看这个月各自推了多少。
  // 为什么要有这一屏：项目日程回答的是「今天谁动了」，回答不了「这个月 Claude 推了
  // 几个项目、Cursor 推了几个」——而换工具、比效果恰恰要的是后面这个数。
  //
  // 归属讲清楚（界面上也这么写）：文件次/活跃天用**项目当前**口径（文件本身不带
  // 「谁改的」这个信息，硬拆就是瞎猜）；版本数用**每版收版那刻记下的**口径，
  // 所以同一个月换过 AI 会各记各的。认不出来的单独归到「待确认」，不藏起来。
  const AI = { by: 'agent', month: '', data: null, open: {}, booted: false };

  function aiMonthNow() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  async function aiLoad() {
    const list = $('#aiList');
    if (!list) return;
    if (!AI.month) AI.month = aiMonthNow();
    const inp = $('#aiMonth');
    if (inp && inp.value !== AI.month) inp.value = AI.month;
    $$('#aiSeg button').forEach((b) => b.classList.toggle('on', b.dataset.m === AI.by));
    list.innerHTML = '<div class="lt-empty">正在按' + (AI.by === 'model' ? '模型' : 'agent') + '汇总…</div>';
    let d = null;
    try {
      d = await api('/api/ai?month=' + encodeURIComponent(AI.month) + '&by=' + AI.by);
    } catch (e) { d = { error: e.message }; }
    if (d && d.error) {
      list.innerHTML = '<div class="lt-empty">' + escapeHtml(d.error) + '</div>';
      return;
    }
    AI.data = d;
    aiPaint();
  }

  /** 占比条：按文件次占全月的比例。没有文件次就按版本数比，全是 0 就不画条。 */
  function aiShare(g, sum) {
    const base = sum.files || sum.versions || 0;
    const mine = base === sum.files ? g.files : (g.versions || 0);
    if (!base || !mine) return 0;
    return Math.max(2, Math.round((mine / base) * 100));
  }

  function aiPaint() {
    const d = AI.data;
    const list = $('#aiList');
    if (!d || !list) return;
    const sub = $('#aiSub');
    if (sub) {
      sub.textContent = d.month + ' · ' + d.sum.projN + ' 个项目 · 合计 '
        + d.sum.files + ' 个文件次 · ' + d.sum.versions + ' 版';
    }
    const cnt = $('#aiCount');
    if (cnt) {
      cnt.textContent = (d.unknownN ? d.unknownN + ' 个项目待确认 · ' : '') + '共 ' + d.groups.length + ' 个口径';
    }
    if (!d.groups.length) {
      list.innerHTML = '<div class="lt-empty">这个月还没有记录。'
        + '项目属性里的 agent / 模型认不出来时标「待确认」，可以手填。</div>';
      return;
    }
    const html = d.groups.map((g) => {
      const open = !!AI.open[g.key];
      const who = [g.agent, g.model].filter(Boolean).join(' · ');
      const share = aiShare(g, d.sum);
      const projs = g.projects.slice(0, open ? 20 : 3);
      const rows = projs.map((x) =>
        '<div class="ai-prow" data-ai-proj="' + escapeHtml(x.id) + '">'
        + '<span class="ai-pname">' + escapeHtml(x.name) + '</span>'
        + '<span class="ai-pnum">' + x.files + ' 次</span>'
        + '<span class="ai-pnum">' + x.days + ' 天</span>'
        + '<span class="ai-pnum">' + (x.versions ? x.versions + ' 版' : '—') + '</span>'
        + '</div>').join('');
      const more = g.projects.length > projs.length
        ? '<div class="ai-pmore">还有 ' + (g.projects.length - projs.length) + ' 个项目</div>' : '';
      return '<div class="ai-row' + (g.unknown ? ' unknown' : '') + '">'
        + '<div class="ai-g" data-ai-open="' + escapeHtml(g.key) + '">'
        + '<i class="ai-caret' + (open ? ' on' : '') + '">▸</i>'
        + '<span class="ai-name">' + escapeHtml(g.label) + '</span>'
        // 名字已经是「待确认」时不再挂第二个同样字样的标签：一行俩「待确认」像结巴
        + (g.unknown && g.label !== '待确认'
          ? '<em class="ai-tag" title="项目属性里没认出来也没填，去那一栏补一下">待确认</em>' : '')
        + '<span class="ai-num">' + g.files + ' 次</span>'
        + '<span class="ai-num">' + g.days + ' 天</span>'
        + '<span class="ai-num">' + g.versions + ' 版</span>'
        + '<span class="ai-num">' + g.projN + ' 项</span>'
        + '</div>'
        + '<div class="ai-bar"><i style="width:' + share + '%"></i></div>'
        + (open ? '<div class="ai-projs">' + rows + more + '</div>' : '')
        + (who && who !== g.label ? '<div class="ai-who">' + escapeHtml(who) + '</div>' : '')
        + '</div>';
    }).join('');
    list.innerHTML = html;
    $$('#aiList [data-ai-open]').forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.aiOpen;
        AI.open[k] = !AI.open[k];
        aiPaint();
      };
    });
  }

  function aiBoot() {
    if (!AI.booted) {
      AI.booted = true;
      const on = (sel, fn) => { const b = $(sel); if (b) b.onclick = fn; };
      on('#aiRefresh', aiLoad);
      const seg = $('#aiSeg');
      if (seg) seg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-m]');
        if (!b || b.dataset.m === AI.by) return;
        AI.by = b.dataset.m;
        AI.open = {};
        aiLoad();
      });
      const inp = $('#aiMonth');
      if (inp) {
        inp.onchange = () => {
          if (!inp.value) return;
          AI.month = inp.value;
          aiLoad();
        };
      }
    }
    aiLoad();
  }


  // ============================================================ 统一日志
  //
  // 这一屏是「发生过什么」这一件事的唯一答案。以前每个功能自己算一套：
  // 版本线记版本、活动账本记文件量、项目档案记流水、整理记录记搬移 ——
  // 结果就是「日历说这天干了活，开发日志里却查不到」，项目一删更是全线断掉。
  const JN = { type: '', dir: '', q: '', data: null, status: null, booted: false };
  // 类型名字 BACKEND 会给（journalLib.TYPES），这里留一份兜底，
  // 免得首屏还没拿到 status 时下拉是空的。
  // touch 是「当天改动」：不是日志里的实体事件，是下面按活动账本合成出来的一行，
  // 所以不在后端的类型字典里，得在这里补上，否则标签会显示成英文。
  const JN_TYPES = { import: '导入', version: '版本', delete: '删除', move: '移动', rollback: '回滚', note: '记录', touch: '改动' };

  function jnTypeName(t) {
    if (!t) return '其它';
    if (JN_TYPES[t]) return JN_TYPES[t];
    if (JN.status && JN.status.types && JN.status.types[t]) return JN.status.types[t];
    return t;
  }

  function jnFillTypes() {
    const sel = $('#jnType');
    if (!sel || sel.dataset.filled) return;
    const map = (JN.status && JN.status.types) || JN_TYPES;
    // touch 由下面额外补：它不是日志里的实体事件，是每天合成出来的「改动」行
    const keys = new Set([...Object.keys(map), 'touch']);
    for (const k of keys) {
      const o = document.createElement('option');
      o.value = k;
      o.textContent = map[k] || (k === 'touch' ? '改动' : k);
      sel.appendChild(o);
    }
    sel.dataset.filled = '1';
  }

  async function jnLoadStatus() {
    let s = null;
    try { s = await api('/api/journal/status'); } catch (_) { s = null; }
    if (!s || s.error) return;
    JN.status = s;
    jnFillTypes();
    jnPaintStore();
  }

  /** 上面那块「日志存在哪」——两份都要说清楚，不然「双保险」只是句广告词 */
  function jnPaintStore() {
    const box = $('#jnStore');
    const s = JN.status;
    if (!box || !s) return;
    const miss = (s.mirrors || []).filter((m) => !m.exists).length;
    const okN = (s.mirrors || []).filter((m) => m.exists).length;
    box.innerHTML = '<div class="jn-store-row"><b>主账</b><code>' + escapeHtml(s.root) + '</code>'
      + '<span class="jn-num">共 ' + s.total + ' 条'
      + (s.first ? '（' + s.first + ' → ' + s.last + '）' : '') + '</span></div>'
      + '<div class="jn-store-row"><b>镜像</b><code>' + escapeHtml(s.mirrorDirName + '/' + s.mirrorFile)
      + '</code><span class="jn-num">已写入 ' + okN + ' 个项目' + (miss ? '，' + miss + ' 个还没生成' : '') + '</span></div>'
      + '<div class="jn-store-row jn-store-tip">每个事件同时写入这两处。项目拷贝给他人 / 数据目录被清空，'
      + '返回后点击上方「找回日志」即可补齐缺失部分。</div>';
  }

  async function jnLoad() {
    jnFillTypes();
    const list = $('#jnList');
    if (!list) return;
    list.innerHTML = '<div class="lt-empty">正在读取日志…</div>';
    const qs = new URLSearchParams();
    const today = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ago = new Date(today.getTime() - 29 * 86400000);
    // 范围：默认最近 30 天。没有范围的话服务端会把整份日志吐出来，
    // 几年的日志一次几百 KB，界面要卡住一下，而人真正想看的也就是最近这些天。
    qs.set('from', today.getFullYear() + '-' + pad(ago.getMonth() + 1) + '-' + pad(ago.getDate()));
    qs.set('to', today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate()));
    if (JN.type) qs.set('type', JN.type);
    if (JN.dir) qs.set('dir', JN.dir);
    if (JN.q) qs.set('q', JN.q);
    qs.set('limit', '600');
    let d = null;
    try { d = await api('/api/journal?' + qs.toString()); } catch (e) { d = { error: e.message }; }
    if (d && d.error) { list.innerHTML = '<div class="lt-empty">' + escapeHtml(d.error) + '</div>'; return; }
    JN.data = d;
    jnPaint();
  }

  function jnBadgeClass(type) {
    return 'jn-tag t-' + (type || 'other');
  }

  function jnPaint() {
    const d = JN.data;
    const list = $('#jnList');
    if (!d || !list) return;
    const sub = $('#jnSub');
    if (sub) sub.textContent = d.from + ' → ' + d.to;
    const cnt = $('#jnCount');
    if (cnt) {
      const hidden = d.virtualHidden ? '（每天仅列出改动最大的 8 个目录，当日另有 ' + d.virtualHidden + ' 笔未列出）' : '';
      cnt.textContent = (d.real ? d.real + ' 条事件' : '没有事件')
        + (d.virtual ? ' + ' + d.virtual + ' 笔当天改动' : '') + hidden;
    }

    if (!d.events.length) {
      list.innerHTML = '<div class="lt-empty">这段时间没有记录。'
        + '导入项目后（即使是早期导入的项目，启动时也会自动回填其历史版本），此处即会显示记录。</div>';
      return;
    }

    // 按天分组。同一天一堆版本插着看不出重点，日期头把它们收成一段一段。
    const byDay = new Map();
    for (const e of d.events) {
      const arr = byDay.get(e.day) || [];
      arr.push(e);
      byDay.set(e.day, arr);
    }
    const html = [...byDay.entries()].map(([day, rows]) => {
      const lines = rows.map((e) => {
        // ts 是 UTC 串，直接 slice(11,16) 会拿成格林尼治的钟点（东八区差 8 小时）。
        // 界面上写着的是「本地几点发生的」，必须转。
        const dt = new Date(e.ts);
        const hm = String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
        const detail = String((e.data && e.data.detail) || '').trim();
        return '<div class="jn-row' + (e.virtual ? ' virtual' : '') + '">'
          + '<span class="jn-time">' + escapeHtml(hm) + '</span>'
          + '<span class="' + jnBadgeClass(e.type) + '">' + escapeHtml(jnTypeName(e.type)) + '</span>'
          + '<span class="jn-name">' + escapeHtml(e.name || '') + '</span>'
          + '<span class="jn-title">' + escapeHtml(e.title || '') + '</span>'
          + (detail ? '<span class="jn-detail">' + escapeHtml(detail) + '</span>' : '')
          + '</div>';
      }).join('');
      return '<div class="jn-day"><div class="jn-day-h">' + escapeHtml(day) + '</div>' + lines + '</div>';
    }).join('');
    list.innerHTML = html;
  }

  async function jnRepair() {
    const btn = $('#jnRepair');
    if (btn) { btn.disabled = true; btn.textContent = '正在恢复…'; }
    try {
      const r = await api('/api/journal/repair', { method: 'POST' });
      if (r && r.error) toast(r.error);
      else toast(r && r.added
        ? '已恢复 ' + r.added + ' 条（扫描 ' + r.scanned + ' 个目录）'
        : '无缺失：主账已完整');
    } catch (e) {
      toast('找回失败：' + e.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '找回日志'; }
      await jnLoad();
      await jnLoadStatus();
    }
  }

  function jnBoot() {
    if (!JN.booted) {
      JN.booted = true;
      const on = (sel, fn) => { const b = $(sel); if (b) b.onclick = fn; };
      on('#jnRefresh', () => { jnLoad(); jnLoadStatus(); });
      on('#jnRepair', jnRepair);
      const ty = $('#jnType');
      if (ty) ty.onchange = () => { JN.type = ty.value; jnLoad(); };
      const dr = $('#jnDir');
      if (dr) dr.onchange = () => { JN.dir = dr.value; jnLoad(); };
      const q = $('#jnQ');
      if (q) {
        let t = null;
        q.oninput = () => {
          clearTimeout(t);
          t = setTimeout(() => { JN.q = q.value.trim(); jnLoad(); }, 300);
        };
      }
    }
    jnFillTypes();
    jnFillDirs();
    jnLoadStatus();
    jnLoad();
  }

  /** 文件夹下拉：和别处那个「挑个文件夹」同一份选项，省得用户学两套名字 */
  async function jnFillDirs() {
    const sel = $('#jnDir');
    if (!sel || sel.dataset.filled) return;
    let items = [];
    try { const d = await api('/api/folder/list'); items = d.items || []; } catch (_) { items = []; }
    for (const it of items) {
      const o = document.createElement('option');
      o.value = it.path || it.dir || '';
      o.textContent = it.name || o.value;
      sel.appendChild(o);
    }
    sel.dataset.filled = '1';
  }

  // 月历那边画完了：报时间；正停在某条横条上就顺手把那天的清单也重取一次
  // （自动刷新时，右栏拿着旧清单比月历新、清单旧更让人糊涂）。
  document.addEventListener('dn-cal-painted', (e) => {
    PL.at = Date.now();
    paintPlStamp();
    paintPlExpNote();
    // 月历那边已经不认那天了（翻了月、换了范围重取），右栏就别再摊着它：
    // 一格看不见的日期配一份清单，用户对不上这是从哪点出来的。
    const sel = (e && e.detail && e.detail.sel) || '';
    if (PL.day && sel !== PL.day) PL.day = '';
    if (PL.hover) plShowDetail(PL.hover);
    // 正摊开着某一天（点过格子）就跟着重画那一天：自动刷新之后，
    // 格子里的数字变了、右栏还停在旧的项目列表，两边就是两个答案。
    else if (PL.day) plPaintDay();
    else plPaintOverview();
  });
  document.addEventListener('dn-bar-hover', (e) => {
    if (view === 'planner') plShowDetail(e.detail || {});
  });

  // 翻月 / 回到今天：月历整个换了一张，右栏正摊开的那天和那条横条都不在上面了。
  // **不靠「鼠标移出横条」来收**：右栏的清单是要读的，鼠标必须能从横条挪到那一栏，
  // 一移开就换掉等于清单永远读不到。
  document.addEventListener('dn-cal-shift', () => {
    if (view !== 'planner') return;
    PL.hover = null;
    PL.day = '';
    // 新月份的数据还在路上（要读几百个 manifest）。这一段空窗里右栏要是还挂着
    // 上个月那一天，等于两张图在说两个月份；明说「正在数」比留着旧内容诚实。
    const box = $('#plBody');
    if (box) box.innerHTML = '<div class="pl-empty">正在数…</div>';
  });

  // 项目日历里的两处点击：横条 → 那个项目，格子 → **就在右栏摊开这一天**。
  // 点格子原来会整屏跳到日历视图（那天的日记）。那是个错位：用户在月历上问的是
  // 「这天谁在忙」，答案就在这一屏，把他送到另一屏等于把问题带走。
  // 日历视图那条路没删，改放在右栏底部那颗按钮上（那是另一个问题：那天写了什么）。
  document.addEventListener('dn-open-day', (e) => {
    const day = e.detail && e.detail.day;
    if (!day) return;
    if (view === 'planner' && window.DNCal && window.DNCal.peek && window.DNCal.peek()) {
      plShowDay(day);
      return;
    }
    if (!switchView('calendar')) return;
    if (typeof openDay === 'function') openDay(day, true);
  });
  document.addEventListener('dn-open-project', (e) => {
    const id = e.detail && e.detail.id;
    if (!id) return;
    selectProject(id);
    switchView('project');
  });

  // 用户在系统设置里中途关掉「减少动态效果」，正在开着的仪表盘要当场跟着变，
  // 不能等下一次重启。只有「没手动选过档位」的时候才接管。
  try {
    const mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq) {
      const onMq = () => { if (!liveFxRaw()) applyBoardTemplate(); };
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    }
  } catch (_) { /* 老浏览器没有 matchMedia：当作系统没开 */ }

  const HEAT_LV = [
    'var(--bg4)',
    'rgba(94,224,138,.22)',
    'rgba(94,224,138,.42)',
    'rgba(94,224,138,.68)',
    'var(--acc)',
  ];

  function renderHeatmap() {
    const el = $('#boardHeatmap');
    if (!el) return;
    if (!heatCache || !heatCache.today) {
      el.innerHTML = '<div class="pendempty">尚未读取</div>';
      return;
    }
    const days = heatCache.days || {};
    // 账本给的「这天有没有改动」：{ 'YYYY-MM-DD': { dirs, files, bytes } }
    // 热力图原来只认版本数，一天没点收版就空白。可人明明改了一整天文件，
    // 图上却像没干活——所以没收版但有改动的日子要单独画出来。
    const act = heatCache.act || {};
    const today = heatCache.today;
    const base = new Date(today + 'T00:00:00');

    // 从「今天所在那一周的周日」往回推 26 周 → 26 列 × 7 行。
    // 为什么是半年不是一整年：看板左栏只有 340px 左右，53 列时一格不到 4px 宽、
    // 却还有 10px 高，看着是一排竖条而不是方格。26 列时每格约 9px，才像张图。
    // 列数固定，所以不管哪天打开宽度都一样，不会跳。
    const start = new Date(base);
    start.setDate(start.getDate() - base.getDay() - 25 * 7);

    const cols = [];
    const months = [];
    let total = 0;
    let actOnly = 0;
    for (let w = 0; w < 26; w++) {
      const col = [];
      for (let d = 0; d < 7; d++) {
        const dt = new Date(start);
        dt.setDate(start.getDate() + w * 7 + d);
        const key = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
        const n = days[key] || 0;
        const a = act[key] || null;
        total += n;
        const lv = n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4;
        // 有版本就按版本深浅画；没版本但有改动 → 「活动格」；
        // 两者都没有 → 空格。顺序不能反：有版本的日子必须还是绿色系，
        // 否则「收了 5 版」和「改了两个文件没收版」在图上一样重，等于抹掉差异。
        const kind = n > 0 ? 'ver' : (a && a.dirs ? 'act' : 'none');
        if (kind === 'act') actOnly += 1;
        col.push({ key, n, lv, kind, a, future: key > today });
      }
      cols.push(col);
      const first = new Date(start);
      first.setDate(start.getDate() + w * 7);
      // 只在「这一列开头进入新月份」时打标，否则标签会挤成一片
      months.push(first.getDate() <= 7 ? `${first.getMonth() + 1}月` : '');
    }

    const cellHtml = (c) => {
      if (c.future) return '<i class="hm-cell hm-future"></i>';
      if (c.kind === 'act') {
        const tip = `${c.key} · 有改动没收版：${c.a.dirs} 个目录 ${c.a.files} 个文件`;
        return `<i class="hm-cell hm-act" data-day="${c.key}" title="${tip}"></i>`;
      }
      return `<i class="hm-cell" style="background:${HEAT_LV[c.lv]}" data-day="${c.key}"
           title="${c.key}${c.n ? ' · ' + c.n + ' 版' : ' · 无改动'}"></i>`;
    };
    const cells = cols.map((col) => col.map(cellHtml).join('')).join('');

    el.innerHTML = `
      <div class="hm-months">${months.map((m) => `<span>${m}</span>`).join('')}</div>
      <div class="hm-grid">${cells}</div>
      <div class="hm-foot">
        <span>近 26 周 ${total} 个版本${actOnly ? ` · ${actOnly} 天有改动没收版` : ''}</span>
        <div class="spacer"></div>
        <span class="hm-scale">少</span>
        ${HEAT_LV.map((c) => `<i class="hm-cell" style="background:${c}"></i>`).join('')}
        <span class="hm-scale">多</span>
        ${actOnly ? '<i class="hm-cell hm-act" title="有文件改动，但当天没点收版"></i><span class="hm-scale">有改动</span>' : ''}
      </div>`;

    $$('#boardHeatmap .hm-cell[data-day]').forEach((c) => {
      c.onclick = () => {
        // switchView 返回 false = 日历插件被关掉了，那就别再去开那一天的日记，
        // 否则会在一个看不见的视图里改状态
        if (!switchView('calendar')) return;
        if (typeof openDay === 'function') openDay(c.dataset.day, true);
      };
    });
  }

  /** 今天 17:20 —— 只显示时分，日期在标题上写着 */
  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function renderBoardToday() {
    const el = $('#boardToday');
    if (!el) return;
    // 标题栏那个按钮是静态 HTML，在这儿绑（每次渲染重绑一次，幂等）
    const syncBtn = $('#todaySync');
    if (syncBtn) syncBtn.onclick = syncToday;

    const items = (activityCache && activityCache.items) || [];
    const head = $('#bsecToday .hint');
    if (head) {
      // 只加一级目录：二级是父目录的明细，一起加会把总量算成两倍
      const total = items.filter((x) => x.level !== 2).reduce((s, x) => s + (x.bytes || 0), 0);
      const tops = items.filter((x) => x.level !== 2).length;
      head.textContent = items.length
        ? `${activityCache.day} · ${tops} 个目录有改动，共 ${fmtBytes(total)}`
        : '今天还没有检测到改动';
    }

    if (!items.length) {
      el.innerHTML = `<div class="pendempty">今天还没有检测到改动。
        <button class="mini" id="docsSyncToday" style="margin-left:6px">更新工作记录</button></div>`;
      const s = $('#docsSyncToday');
      if (s) s.onclick = syncToday;
      return;
    }

    el.innerHTML = items.map((it) => {
      const when = fmtTime(it.lastAt);
      const dep = it.depth || (it.level === 2 ? 1 : 0);
      const kid = dep > 0;
      // 层级由接口给（depth），这里只管缩进——三级以上不再继续往右推，
      // 主列窄的时候再推就顶到数字上了。
      const pad = kid ? ` style="padding-left:${26 + Math.min(dep - 1, 2) * 12}px"` : '';
      // 「未导入」三个字没人看得懂（用户真的问过「这是什么意思」）。
      // 它想说的是「这个目录只被记录，没纳入项目」，所以直接把这个意思写出来，
      // 并且做成可点的：点一下就把路径带进「导入项目」面板，确认后才真的导入。
      // 为什么不直接一键导入：导入会立刻收一个初始版本 = 把整个目录复制一份快照，
      // 十来个 G 的目录点错一次就是十几 G 的副本。必须让人在面板里看一眼体积再确认。
      // 二级目录不挂这个按钮：父目录那行已经有一个，子行再挂一排纯属噪音，
      // 而且子项目本来就该跟着父目录一起纳入。
      const tail = kid
        ? ''
        : (it.registered
          ? `<button class="mini" data-docs="${it.projectId}">档案</button>`
          : `<button class="td-add" data-addpath="${escapeHtml(it.path)}"
               title="该目录仅在「今日进度」中被记录：尚未导入为项目，因此不收版、无版本线与档案。点击可将路径填入「导入项目」面板，确认体积后再执行。">纳入</button>`);
      return `<div class="td-row${kid ? ' td-kidrow' : ''}"${pad}${it.registered ? ` data-id="${it.projectId}"` : ''} data-path="${escapeHtml(it.path)}">
        <span class="td-name" title="${escapeHtml(it.path)}">${kid ? '↳ ' : ''}${escapeHtml(it.name)}</span>
        <span class="td-plan"><span class="td-num">${it.files} 个文件 · ${fmtBytes(it.bytes)}</span></span>
        <span class="td-log">${when ? `${when} · 第 ${it.count} 次` : '—'}</span>
        ${tail}
      </div>`;
    }).join('');

    $$('#boardToday [data-docs]').forEach((b) => {
      b.onclick = (e) => { e.stopPropagation(); openDocs(b.dataset.docs); };
    });
    $$('#boardToday .td-add').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        openAddFor(b.dataset.addpath);
      };
    });
    $$('#boardToday .td-row[data-id]').forEach((r) => {
      r.onclick = () => selectProject(r.dataset.id);
    });
  }

  /**
   * 把一个「还没有纳入项目」的目录送进导入面板：面板打开、路径填好、并列出里面有什么。
   * 不直接调导入接口，是因为导入会立刻收初始版本（整目录复制一份快照）——
   * 灰产研究那种 10GB 的目录，必须让人在面板里看到体积、自己按「纳入项目」。
   */
  async function openAddFor(p) {
    const panel = $('#addPanel');
    panel.classList.remove('hidden');
    // 面板在「今日进度」上面老远的位置，不滚过去的话人点了按钮什么都没变。
    if (panel.scrollIntoView) panel.scrollIntoView({ block: 'center', behavior: 'smooth' });
    clearScan();
    const ni = $('#nameInput');
    if (ni) ni.value = '';
    await browse(p || '');
    // 名字先填成目录名：留个空框在那儿，人得先想一遍「这里要填什么」才敢点。
    // 服务端 name 为空时也是取 basename，所以这里填的只是把默认值显式摆出来。
    if (ni && !ni.value.trim()) ni.value = baseName(p || '');
    const ok = $('#addOk');
    if (ok) ok.focus();
    toast('看一眼路径和体积，确认后点「导入」才算真的纳入');
  }

  function renderTokens() {
    const el = $('#boardTokens');
    if (!el) return;
    const items = (tokenCache && tokenCache.items) || [];
    if (!items.length) { el.innerHTML = '<div class="pendempty">没有要提醒的</div>'; return; }
    el.innerHTML = items.map((t) => {
      // 有 app 就开本机软件，没有才退回浏览器开官网 —— 两者的 button 长得一样，
      // 但 title 要说清楚「等会儿弹出来的是什么」，不然点开一堆浏览器标签才知道。
      const target = t.app || t.url;
      const tip = t.app ? '打开本机软件：' + t.app : '在浏览器里打开' + (t.url ? '' : '（这一项没填地址）');
      return `
      <div class="tk-row ${t.done ? 'done' : ''}" data-id="${escapeHtml(t.id)}">
        <i class="tk-dot"></i>
        <span class="tk-name">${escapeHtml(t.name)}</span>
        <span class="tk-cycle">${t.cycle === 'monthly' ? '每月' : '每日'}</span>
        <div class="spacer"></div>
        ${target ? `<button class="mini ghost" data-open data-app="${escapeHtml(t.app || '')}"
             data-url="${escapeHtml(t.url || '')}" data-name="${escapeHtml(t.name)}"
             title="${escapeHtml(tip)}">打开</button>` : ''}
        <button class="mini ${t.done ? '' : 'primary'}" data-tk="${escapeHtml(t.id)}">${t.done ? '已领' : '记一下'}</button>
      </div>`;
    }).join('');

    $$('#boardTokens [data-tk]').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        try {
          tokenCache = await api('/api/tokens', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: b.dataset.tk }),
          });
          renderTokens();
        } catch (err) { toast('没记上：' + err.message); }
      };
    });
    $$('#boardTokens [data-open]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        // 本机软件优先；没有软件（或名字写错了）才退回网址
        if (b.dataset.app) openApp(b.dataset.app, b.dataset.name);
        else if (b.dataset.url) window.open(b.dataset.url, '_blank');
      };
    });
  }

  // ---------------------------------------------------------------- 项目档案

  let docsProj = null;
  let docsDaily = null;       // 最近一次读到的 daily（「复制待办」要用）
  let docsArchOpen = true;    // 「已归档」默认展开：用户要的就是「哪些 AI 已经做过了」，
                              // 默认折叠等于把它藏起来；嫌长的人自己收一次，状态记在内存里

  async function ensureAllDocs() {
    const cards = (boardCache && boardCache.cards) || [];
    let n = 0;
    for (const c of cards) {
      try {
        const r = await api('/api/docs/' + c.id, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'ensure' }),
        });
        if (r.memory && r.memory.created) n++;
      } catch (_) { /* 单个失败不挡后面 */ }
    }
    toast(n ? `补建了 ${n} 个项目的档案` : '所有项目均已创建档案');
    loadBoard();
  }

  /**
   * 立刻扫一遍工作区，把「今天哪个目录动了」记进账本。
   *
   * 这件事**软件会自己干**：每次启动都会跑一次，之后每 30 分钟再扫一遍。
   * 这个按钮只是「不想等」的时候用手推一下。
   */
  async function syncToday() {
    const btn = $('#todaySync');
    const label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '扫描中…'; }
    try {
      const r = await api('/api/activity/scan', { method: 'POST' });
      const items = r.items || [];
      const fresh = items.filter((x) => x.changed).length;
      const bits = [];
      if (items.length) bits.push(`${items.length} 个目录在动`);
      if (fresh) bits.push(`${fresh} 个有更新`);
      toast(bits.length ? bits.join(' · ') : '今天还没有检测到改动');
      await loadBoard();
    } catch (e) {
      toast('更新失败：' + e.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = label || '更新工作记录'; }
    }
  }

  async function openDocs(id) {
    docsProj = id;
    const name = ((boardCache && boardCache.cards) || []).find((c) => c.id === id);
    $('#docsName').textContent = name ? name.name : id;
    $('#docsModal').classList.remove('hidden');
    await loadDocs();
  }

  async function loadDocs() {
    if (!docsProj) return;
    let d;
    try { d = await api('/api/docs/' + docsProj); } catch (e) { toast('读不出来：' + e.message); return; }
    $('#docsMemory').value = d.memory.text || '';
    $('#docsMemSaved').textContent = d.memory.exists ? '' : '文件还没建';

    // 提示词：未勾的在上，已勾的折进「已归档」。两边都**没有删除按钮**——
    // 一条提示词效果不好时要能原样翻回去重发，删了就等于把最有用的信息扔了。
    docsDaily = d.daily;
    const prs = d.daily.prompts || [];
    const prOpen = prs.filter((x) => !x.done);
    const prArch = prs.filter((x) => x.done);
    $('#docsPromptStat').textContent = prs.length
      ? `${prOpen.length} 条待做 · ${prArch.length} 条已归档` : '';

    const prow = (x, i, done) => `
      <div class="dq-row ${done ? 'done' : ''}">
        <input type="checkbox" ${done ? 'checked' : ''} data-ptick="${i}">
        <div class="dq-t">${escapeHtml(x.text)}
          ${x.stamp ? `<span class="dq-s">${escapeHtml(x.stamp)}</span>` : ''}</div>
        ${done ? `<button class="dp-re" data-pre="${i}" title="移回待办，可再次发送给 AI">重新启用</button>` : ''}
      </div>`;

    $('#docsPrompts').innerHTML = prOpen.length
      ? prOpen.map((x) => prow(x, prs.indexOf(x), false)).join('')
      : '<div class="td-dim" style="padding:6px 4px">没有待做的提示词</div>';

    $('#docsArch').innerHTML = prArch.length ? `<details id="docsArchBox"${docsArchOpen ? ' open' : ''}>
        <summary>已归档 ${prArch.length} 条（不删除，可移回并重发）</summary>
        <div class="docs-prompts">${prArch.map((x) => prow(x, prs.indexOf(x), true)).join('')}</div>
      </details>` : '';

    // 勾 / 取消 / 重新启用，都走「整段重写」这一个入口，状态不会分叉
    const writePr = async (items) => {
      const r = await api('/api/docs/' + docsProj, {
        method: 'POST', headers: JSON_HEAD,
        body: JSON.stringify({ action: 'prompts', items }),
      });
      if (r.error) return toast(r.error);
      await loadDocs();
      await loadPrompts();
      renderPrompts(); renderBoard();
    };
    const rebuild = (i, done) => prs.map((x, k) => ({
      text: x.text, stamp: x.stamp, done: k === i ? done : x.done,
    }));

    $$('#docsPrompts [data-ptick], #docsArch [data-ptick]').forEach((cb) => {
      cb.onchange = () => writePr(rebuild(Number(cb.dataset.ptick), cb.checked));
    });
    $$('#docsArch [data-pre]').forEach((b) => {
      b.onclick = () => writePr(rebuild(Number(b.dataset.pre), false));
    });
    const ab = $('#docsArchBox');
    if (ab) ab.ontoggle = () => { docsArchOpen = ab.open; };

    // 规划
    const plan = d.daily.plan || [];
    $('#docsPlan').innerHTML = plan.length ? plan.map((it, i) => `
      <div class="dp-row" data-i="${i}">
        <input type="checkbox" ${it.done ? 'checked' : ''} data-tick="${i}">
        <span class="${it.done ? 'done' : ''}">${escapeHtml(it.text)}</span>
        <button class="mini ghost-x" data-del="${i}" title="删掉这条">×</button>
      </div>`).join('') : '<div class="td-dim" style="padding:6px 2px">尚未添加规划，可在下方新增</div>';

    // 日志（新的在上）
    const log = (d.daily.log || []).slice().reverse();
    $('#docsLogCount').textContent = log.length ? `${log.length} 条` : '';
    $('#docsLog').innerHTML = log.length ? log.map((l) => `
      <div class="dl-row"><span class="dl-time">${escapeHtml(l.day)} ${escapeHtml(l.time)}</span>
        <span class="dl-text">${escapeHtml(l.text)}</span></div>`).join('')
      : '<div class="td-dim" style="padding:6px 2px">暂无日志。收版后将自动写入一条。</div>';

    // 勾选 / 删除都改成「重写整段规划」——只有一种写入口，状态不会分叉
    const commit = async (items) => {
      await api('/api/docs/' + docsProj, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'plan', items }),
      });
      await loadDocs();
      loadBoard();
    };

    $$('#docsPlan [data-tick]').forEach((cb) => {
      cb.onchange = () => {
        const i = Number(cb.dataset.tick);
        const items = plan.map((it, k) => ({ text: it.text, done: k === i ? cb.checked : it.done }));
        commit(items);
      };
    });
    $$('#docsPlan [data-del]').forEach((b) => {
      b.onclick = () => commit(plan.filter((_, k) => k !== Number(b.dataset.del)));
    });

    $('#docsPlanNew').onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      const v = e.target.value.trim();
      if (!v) return;
      e.target.value = '';
      commit(plan.concat([{ text: v, done: false }]));
    };
  }

  $('#docsClose').onclick = () => { $('#docsModal').classList.add('hidden'); docsProj = null; };
  $('#docsModal').onclick = (e) => { if (e.target.id === 'docsModal') $('#docsClose').click(); };
  $('#docsMemSave').onclick = async () => {
    if (!docsProj) return;
    try {
      await api('/api/docs/' + docsProj, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'memory', text: $('#docsMemory').value }),
      });
      $('#docsMemSaved').textContent = '已保存';
      setTimeout(() => { $('#docsMemSaved').textContent = ''; }, 1500);
      loadBoard();
    } catch (e) { toast('没存上：' + e.message); }
  };
  $('#docsEnsure').onclick = async () => {
    if (!docsProj) return;
    await api('/api/docs/' + docsProj, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ensure' }),
    });
    loadDocs();
    loadBoard();
  };
  $('#docsCopyPrompt').onclick = async () => {
    if (!docsProj) return;
    try {
      const d = await api('/api/docs/' + docsProj);
      await copy(d.prompt || '');
      toast('说明已复制，粘贴给 AI 即可');
    } catch (e) { toast('复制失败：' + e.message); }
  };

  // 档案里加一条提示词：回车就写。写完刷新三处（弹层 / 右栏 / 看板），
  // 否则会出现「档案里有、看板上还没有」的假象。
  $('#docsPromptNew').onkeydown = async (e) => {
    if (e.key !== 'Enter') return;
    const v = e.target.value.trim();
    if (!v || !docsProj) return;
    e.target.value = '';
    const r = await api('/api/docs/' + docsProj, {
      method: 'POST', headers: JSON_HEAD,
      body: JSON.stringify({ action: 'prompt', text: v }),
    });
    if (r.error) return toast(r.error);
    await loadDocs();
    await loadPrompts();
    renderPrompts(); renderBoard();
  };

  // 把没勾的提示词整理成一段话复制走——「文件即接口」之外留的一条捷径，
  // 因为把 markdown 路径念给 AI 听，比直接粘一段话麻烦。
  $('#docsPromptCopy').onclick = () => {
    const open = ((docsDaily && docsDaily.prompts) || []).filter((x) => !x.done);
    if (!open.length) return toast('没有待做的提示词');
    copy(promptsToClip($('#docsName').textContent, open));
    toast(`已复制 ${open.length} 条`);
  };

  // ============================================================ 状态栏

  function renderStatus() {
    // 老配置里可能没有 debounceMs（手写过 config.json 的都会碰到），别显示「undefinedms」
    $('#sbWatch').textContent = `监听 ${STATE.backend} · 防抖 ${STATE.debounceMs || 3000}ms`;
    $('#sbHome').textContent = STATE.home;
    if (view === 'board') {
      $('#sbCur').textContent = '中台看板';
      return;
    }
    if (view === 'settings') {
      $('#sbCur').textContent = '设置';
      $('#crumb').textContent = '设置';
      return;
    }
    $('#crumb').textContent = current
      ? `${current.name} / ${curVersion || '还没有版本'}`
      : (liveNode ? `${liveNode.name} · 实时预览` : '未选择项目');
    $('#sbCur').textContent = current
      ? `${current.name} / ${curVersion || '无版本'} · ${versions.length} 版`
      : (liveNode ? liveNode.path : '未选择项目');
  }

  // ============================================================ 发布
  //
  // 工作流：agent 做 demo → 在这儿翻版本、改批注 → 挑模板 → 导出。
  /**
   * 面板里所有产物信息都来自同一个后端 /api/publish/plan，与实际导出共用同一份渲染，
   * 所以「清单里写着 5 个文件」就一定导出 5 个，不会出现两套人对不上的结果。
   */

  let pub = {
    theme: 'minimal', target: 'dir', inline: true, author: '',
    scope: 'dir', fileSrc: null, dirSrc: null, plan: null,
  };

  const dirOf = (p) => String(p).replace(/[/\\][^/\\]+$/, '');

  /** 当前选中的东西能发布什么：一个文件，还是一个文件夹 */
  function publishSources() {
    if (liveNode) {
      return liveNode.kind === 'file'
        ? { file: liveNode.path, dir: dirOf(liveNode.path) }
        : { file: null, dir: liveNode.path };
    }
    if (current) {
      const v = versionOf(curVersion);
      return { dir: current.path, file: v && v.entry ? `${current.path}/${v.entry}` : null };
    }
    return null;
  }

  const pubSrc = () => (pub.scope === 'file' ? pub.fileSrc : pub.dirSrc);

  async function showPublish() {
    const s = publishSources();
    if (!s) { toast('请先在左侧选择一个项目或文件夹'); return; }
    if (!settings) await loadSettings();
    pub.fileSrc = s.file;
    pub.dirSrc = s.dir;
    if (pub.scope === 'file' && !s.file) pub.scope = 'dir';
    const pc = settings.config.publish || {};
    pub.theme = exportTheme();   // 外观里的「导出」：与界面一致 / 单独指定
    pub.target = ['dir', 'zip', 'single'].includes(pc.target) ? pc.target : 'dir';
    pub.inline = pc.inlineImages !== false;
    pub.author = pc.author || '';
    pub.scope = (pc.scope === 'file' && s.file) ? 'file' : 'dir';
    $('#pubAuthor').value = pub.author;
    $('#pubInline').checked = pub.inline;
    $('#pubPath').textContent = s.dir || '';
    $('#pubDest').textContent = settings.derived.exportDir;
    $('#pubModal').classList.remove('hidden');
    renderPubScope();
    renderThemes();
    renderTarget();
    await runPlan();
    await runPreview();
  }

  function closePublish() {
    $('#pubModal').classList.add('hidden');
    $('#pubFrame').src = 'about:blank';
  }

  function renderPubScope() {
    $$('#pubScope [data-scope]').forEach((b) => {
      const usable = b.dataset.scope === 'file' ? !!pub.fileSrc : !!pub.dirSrc;
      b.disabled = !usable;
      b.classList.toggle('on', b.dataset.scope === pub.scope);
    });
    const name = baseName;
    $('#pubScopeHint').textContent = pub.scope === 'file'
      ? (pub.fileSrc ? `只导出这 ${1} 个文件：${name(pub.fileSrc)}` : '当前没有单独选中文件')
      : `将整个文件夹渲染为一个站点`;
    $('#pubPath').textContent = pub.scope === 'file' ? (pub.fileSrc || '') : (pub.dirSrc || '');
  }

  function renderThemes() {
    const list = themesCache || [];
    $('#pubThemes').innerHTML = list.map((t) => `
      <button class="th-card${t.id === pub.theme ? ' on' : ''}" data-th="${t.id}">
        <span class="th-sw">${t.swatch.map((c) => `<i style="background:${escapeHtml(c)}"></i>`).join('')}</span>
        <span class="th-nm">${escapeHtml(t.name)}</span>
        <span class="th-bl">${escapeHtml(t.blurb)}</span>
      </button>`).join('');
    $$('#pubThemes [data-th]').forEach((b) => {
      b.onclick = async () => {
        pub.theme = b.dataset.th;
        renderThemes();
        await runPlan();
        await runPreview();
      };
    });
  }

  function renderTarget() {
    const one = pub.plan ? pub.plan.pageCount === 1 : false;
    $$('#pubTarget [data-target]').forEach((b) => {
      b.classList.toggle('on', b.dataset.target === pub.target);
      const locked = b.dataset.target === 'single' && !one;
      b.disabled = locked;
      b.title = locked ? '只有一篇 markdown 时才能导出成单文件' : '';
    });
    $('#pubInline').disabled = pub.target !== 'single';
    $('#pubInline').parentNode.style.opacity = pub.target === 'single' ? '1' : '.55';
  }

  const PUB_KIND = { page: '生成', copy: '复制', index: '首页' };

  function renderPlan() {
    const pl = pub.plan;
    if (!pl) {
      $('#pubList').innerHTML = '';
      $('#pubCount').textContent = '';
      $('#pubWarn').classList.add('hidden');
      return;
    }
    $('#pubCount').textContent = `${pl.pageCount} 篇渲染 · ${pl.copyCount} 个原样保留`
      + (pl.drafts ? ` · 跳过 ${pl.drafts} 篇草稿` : '')
      + (pl.bytes ? ` · ${fmtBytes(pl.bytes)}` : '');
    $('#pubList').innerHTML = pl.items.map((it) => `
      <div class="pb-item">
        <span class="k ${escapeHtml(it.kind)}">${escapeHtml(PUB_KIND[it.kind] || it.kind)}</span>
        <span class="n" title="${escapeHtml(it.title || it.from || '')}">${escapeHtml(it.name)}</span>
        <span class="s">${it.size ? fmtBytes(it.size) : ''}</span>
      </div>`).join('') || '<div class="pb-item">（什么都不会产出）</div>';
    if (pl.warnings && pl.warnings.length) {
      $('#pubWarn').innerHTML = pl.warnings.map((w) => escapeHtml(w)).join('<br>');
      $('#pubWarn').classList.remove('hidden');
    } else $('#pubWarn').classList.add('hidden');
    $('#pubTip').textContent = pl.scope === 'file' ? '当前范围：单个文件' : '当前范围：整个文件夹';
    renderTarget();
  }

  async function runPlan() {
    const src = pubSrc();
    if (!src) { pub.plan = null; renderPlan(); return; }
    $('#pubTip').textContent = '正在生成清单…';
    const d = await postJson('/api/publish/plan', {
      path: src, theme: pub.theme, author: pub.author, inlineImages: pub.inline,
    });
    if (d.error) {
      toast(d.error);
      $('#pubTip').textContent = d.error;
      pub.plan = null;
      renderPlan();
      return;
    }
    pub.plan = d.plan;
    renderPlan();
  }

  async function runPreview() {
    const src = pubSrc();
    if (!src) return;
    $('#pubTip').textContent = '正在渲染预览…';
    const d = await postJson('/api/publish/preview', {
      path: src, theme: pub.theme, author: pub.author, inlineImages: pub.inline,
    });
    if (d.error) { $('#pubTip').textContent = d.error; return; }
    $('#pubFrame').src = `${previewOrigin()}/live/${d.token}/${encodeURI(d.index)}`;
    $('#pubTip').textContent = '';
  }

  function downloadBlob(name, bytes, mime) {
    try {
      const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 8000);
      return true;
    } catch (_) { return false; }
  }

  function base64Bytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function runPublish() {
    const src = pubSrc();
    if (!src) { toast('没有可发布的内容'); return; }
    $('#pubGo').disabled = true;
    $('#pubTip').textContent = '正在生成…';
    const d = await postJson('/api/publish/run', {
      path: src, theme: pub.theme, author: pub.author,
      target: pub.target, inlineImages: pub.inline,
    });
    $('#pubGo').disabled = false;
    if (d.error) { toast(d.error); $('#pubTip').textContent = d.error; return; }

    // 这一轮的选择记下来，下次打开面板就是它
    await saveConfig({
      publish: { target: pub.target, inlineImages: pub.inline, author: pub.author },
      // 面板里挑的模板记成「导出风格」——下次打开发布面板和导出都用它
      appearance: { export: pub.theme },
    });

    const line = (t) => `<div style="margin-top:6px">${t}</div>`;
    // 发布后自动打开（设置里开了才做）。产物本来就在导出目录里，这里只是省一次点击；
    // 开了之后就不必再弹结果框了，提示一条就够了——否则等于同件事确认两遍。
    if ((settings.config.publish || {}).openAfter === true) {
      await openSys(d.kind === 'dir' ? d.dir : d.file, d.kind !== 'dir');
      if (d.kind === 'zip') downloadBlob(d.name, base64Bytes(d.data), 'application/zip');
      toast('已发布并在 Finder 中打开');
      $('#pubTip').textContent = '完成';
      return;
    }

    if (d.kind === 'zip') {
      downloadBlob(d.name, base64Bytes(d.data), 'application/zip');
      const i = await uiPanel({
        title: '已生成 ZIP',
        body: `${d.files.length} 个文件 · ${fmtBytes(d.size)}`
          + line(`同时保存了一份：<b>${escapeHtml(d.file)}</b>`)
          + line('<span style="color:var(--fg3)">浏览器同时会触发下载；系统外壳中下载通常无法完成，建议使用上述文件。</span>'),
        buttons: [{ label: '在 Finder 中显示', primary: true }, { label: '关闭' }],
      });
      if (i === 0) await openSys(d.file, true);
    } else if (d.kind === 'single') {
      const i = await uiPanel({
        title: '已导出单文件',
        body: `<b>${escapeHtml(d.name)}</b> · ${fmtBytes(d.size)}`
          + line(`保存位置：<b>${escapeHtml(d.file)}</b>`)
          + line('<span style="color:var(--fg3)">CSS 与图片均已内联，接收方可直接打开。</span>'),
        buttons: [{ label: '在 Finder 中显示', primary: true }, { label: '关闭' }],
      });
      if (i === 0) await openSys(d.file, true);
    } else {
      const i = await uiPanel({
        title: '已导出站点',
        body: `${d.count} 个文件`
          + line(`导出位置：<b>${escapeHtml(d.dir)}</b>`)
          + (d.index ? line(`双击里面的 <b>${escapeHtml(d.index)}</b> 就能看`) : ''),
        buttons: [{ label: '打开这个文件夹', primary: true }, { label: '复制路径' }, { label: '关闭' }],
      });
      if (i === 0) await openSys(d.dir);
      else if (i === 1) { copy(d.dir); toast('路径已复制'); }
    }
    $('#pubTip').textContent = '完成';
  }

  $('#publishBtn').onclick = showPublish;
  $('#pubClose').onclick = closePublish;
  $('#pubModal').addEventListener('click', (e) => { if (e.target.id === 'pubModal') closePublish(); });
  $('#pubPrevRun').onclick = runPreview;
  $('#pubGo').onclick = runPublish;
  $('#pubOpenDir').onclick = async () => { if (settings) await openSys(settings.derived.exportDir); };
  $('#pubAuthor').oninput = (e) => { pub.author = e.target.value; };
  $('#pubInline').onchange = (e) => { pub.inline = e.target.checked; };
  $('#pubDestPick').onclick = async () => {
    const p = await pickFolder(settings.derived.exportDir, '导出目录');
    if (!p) return;
    await saveConfig({ exportDir: p });
    $('#pubDest').textContent = settings.derived.exportDir;
    toast('导出目录已改');
  };

  $$('#pubScope [data-scope]').forEach((b) => {
    b.onclick = async () => {
      pub.scope = b.dataset.scope;
      renderPubScope();
      await runPlan();
      await runPreview();
    };
  });
  $$('#pubTarget [data-target]').forEach((b) => {
    b.onclick = () => { pub.target = b.dataset.target; renderTarget(); };
  });

  // ============================================================ 开始菜单

  (function initStartMenu() {
    const menu = $('#startMenu');
    const btn = $('#startMenuBtn');
    if (!menu || !btn) return;
    btn.onclick = (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); };
    document.addEventListener('click', (e) => {
      if (!menu.classList.contains('hidden') && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
        menu.classList.add('hidden');
      }
    });
    // Esc 关菜单。弹窗（uiDialog）用的是捕获阶段的 keydown 并 stopPropagation，
    // 所以这里用冒泡阶段，二者不会互相抢键。
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
        menu.classList.add('hidden');
        btn.focus();
      }
    });
    $$('#startMenu [data-sm]').forEach((b) => {
      b.onclick = async () => {
        menu.classList.add('hidden');
        const sm = b.dataset.sm;
        if (sm === 'board') { navTouched = true; switchView('board'); }
        else if (sm === 'planner') { navTouched = true; switchView('planner'); }
        else if (sm === 'devlog') { navTouched = true; switchView('devlog'); }
        else if (sm === 'quota') { navTouched = true; switchView('quota'); }
        else if (sm === 'ai') { navTouched = true; switchView('ai'); }
        else if (sm === 'journal') { navTouched = true; switchView('journal'); }
        else if (sm === 'ltask') { navTouched = true; switchView('ltask'); }
        else if (sm === 'calendar') { navTouched = true; switchView('calendar'); }
        else if (sm === 'notes') { navTouched = true; switchView('notes'); }
        else if (sm === 'capture') openCapture();
        else if (sm === 'settings') { setCat = 'about'; setQuery = ''; switchView('settings'); }
        else if (sm === 'inbox') { if (settings) openSys(settings.derived.inboxDir); }
        else if (sm === 'export') { if (settings) openSys(settings.derived.exportDir); }
        else if (sm === 'home') { if (settings) openSys(settings.home); }
        else if (sm === 'quit') {
          // 网页自身关不掉主窗口；外壳里 menu 指令由壳接管，这里只兜底提示
          if (typeof window.close === 'function') window.close();
          toast('请从菜单栏或 Dock 退出应用');
        }
      };
    });
  })();

  // ============================================================ 插件
  //
  // 「插件」= 一个可以整块关掉的功能。照 Obsidian 核心插件那张表的样子做：
  // 左边名字 + 一句说明，右边一个开关。关掉之后入口消失，但**数据一个字节都不动**，
  // 再打开还在原处——这一点必须成立，否则用户不敢关任何东西。
  //
  // 只导入「整屏的视图 / 独立动作」。两样东西刻意不放进来：
  //   * 项目详情 —— 它是底座，关掉之后应用就只剩一个空壳；
  //   * 设置 —— 把进设置的入口关掉，用户就再也点不回来了。
  // 这两条是「可关闭」这个承诺的边界，越过它们就不是自由而是陷阱。
  const PLUGINS = [
    {
      id: 'board', name: '中台看板', view: 'board', rail: true,
      desc: '跨项目总览：指标带、推进漏斗、项目跟进表、工作热力格子图、今日进度、免费额度。',
    },
    {
      id: 'planner', name: '项目日程', view: 'planner', rail: true,
      desc: '一张月历，一天一格：格内横条代表当日有改动的项目，右端圆圈显示改动文件数。'
        + '想回答的是「这个月都干了什么」，和版本线读同一份数据。',
    },
    {
      id: 'ai', name: 'AI 口径', view: 'ai', rail: true,
      desc: '按 agent 或按基模拆开看这个月的进度：各自推了几个项目、多少文件次、收了几版。'
        + '认不出来 agent / 模型的项目归到「待确认」，在项目属性里手填即可。',
    },
    {
      id: 'calendar', name: '日历 · 日记', view: 'calendar', rail: true,
      desc: '每月一屏，可直观查看有记录的日期；点击某日进入编辑，按天存为 markdown。',
    },
    {
      id: 'devlog', name: '开发日志导出', view: 'devlog', rail: true,
      desc: '把一段时间里「哪天动了哪些项目、收了几版、agent 写了什么」导出成一份 markdown。'
        + '开启后，日历和项目日程的右栏也会多出导出入口。',
    },
    {
      id: 'quota', name: '每日额度', view: 'quota', rail: true,
      desc: '每日待领取的免费 token 清单：点击后将打开应用内小窗口，自动点击领取按钮；'
        + '也可设为每日定时自动执行。仅在点击成功后记录；未找到按钮时将如实提示。',
    },
    {
      id: 'ltask', name: '长期任务', view: 'ltask', rail: true,
      desc: '给「每天开一次、用掉当天那点免费额度、推进一小步」的 agent 用的一屏：'
        + '记录每个 agent 正在执行的长期任务、今日是否已领取、额度是否已用完，'
        + '并按模板生成一份「无需紧急处理、每日推进」的 prompt。',
    },
    {
      id: 'journal', name: '统一日志', view: 'journal', rail: true,
      desc: '全站共用的一份「发生过什么」：导入、收版、回滚、搬走、删除、手写记录。'
        + '开发日志和项目日历读的都是它，所以两边不会对不上。每条同时写两处：'
        + '软件数据目录存一份，项目自身的 .demonotes/ 存一份，其中一份丢失时仍可恢复。',
    },
    {
      id: 'notes', name: '数据视图', view: 'notes', rail: true,
      desc: '把带 frontmatter 的笔记按标签、状态汇总成一张表，点标题直接跳到那篇。',
    },
    {
      id: 'capture', name: '快速捕获', view: null, rail: true,
      desc: '提供一个输入框，输入一句即保存为笔记，不打断当前工作（' + CAP_HINT_INLINE + '）。该插件不含独立视图，点击左栏入口仅弹出输入框。',
    },
  ];

  // 默认都是**开**：配置里没有这个键 = 开。所以 JSON 里只会出现「被关掉的那几个」，
  // 一个干净的新用户打开 config.json 不会看到一堆 true。
  const plugOn = (id) => !(settings && settings.config && settings.config.plugins
    && settings.config.plugins[id] === false);
  /** 这个插件要不要出现在最左边的图标栏（只有 rail:true 的插件有这一项） */
  const plugInRail = (id) => !(settings && settings.config && settings.config.railPlugins
    && settings.config.railPlugins[id] === false);
  const pluginForView = (v) => PLUGINS.find((p) => p.view === v) || null;

  /**
   * 按插件开关重画「入口」：左栏图标 + 开始菜单里那一行。
   *
   * 只动入口，不动视图本身。原因是还有别的地方会切到这些视图
   * （看板上点热力格子跳日历、空状态里点「去写日记」），把它们一并封掉
   * 会让那些路径变成「点了没反应」；落点由 switchView 统一兜底。
   */
  function applyPlugins() {
    for (const p of PLUGINS) {
      const on = plugOn(p.id);
      if (p.view) {
        const rb = document.querySelector(`.rail-btn[data-view="${p.view}"]`);
        if (rb) rb.classList.toggle('hidden', !(on && (!p.rail || plugInRail(p.id))));
      } else if (p.rail) {
        // 没有整屏、但有左栏位的插件（快速捕获）：用 data-plug 认，别拿 view 去查
        const rb = document.querySelector(`.rail-btn[data-plug="${p.id}"]`);
        if (rb) rb.classList.toggle('hidden', !(on && plugInRail(p.id)));
      }
      // 开始菜单那份跟插件开关走：插件关着还留着菜单项，点进去会落空
      $$('#startMenu .sm-item').forEach((el) => {
        if (el.dataset.sm === (p.view || p.id)) el.classList.toggle('hidden', !on);
      });
    }
    // 日历 / 项目日程右栏里那几个导出按钮不是「视图」，走不到上面的循环里，
    // 所以给整个 body 挂一个开关类。关掉插件时它们必须一起消失 ——
    // 否则点下去只会弹一句「插件已关闭」，等于留了个坏掉的按钮。
    document.body.classList.toggle('devlog-off', !plugOn('devlog'));
  }

  // ============================================================ 视图切换

  // 启动流程是异步的（要读 /api/state、设置、项目列表）。如果用户在 init 还没跑完时
  // 就点了图标栏，init 结尾的「打开上次的项目 / 按设置打开看板」会把视图抢回去。
  // 记一个标记，init 看到它就不再改视图。
  let navTouched = false;

  $$('.rail-btn[data-view]').forEach((b) => {
    b.onclick = () => { navTouched = true; switchView(b.dataset.view); };
  });

  // 没有整屏的插件（快速捕获）在左栏是一个「唤起」按钮，不是视图切换：
  // 点一下弹输入框，再点一下收起来。插件关着就给一句话，别静默。
  $$('.rail-btn[data-plug]').forEach((b) => {
    b.onclick = () => {
      const p = PLUGINS.find((x) => x.id === b.dataset.plug);
      if (!plugOn(b.dataset.plug)) {
        toast(`「${p ? p.name : '该插件'}」已关闭，请在 设置 → 插件 中启用`);
        return;
      }
      navTouched = true;
      // 已经开着就只把光标放回输入框（openCapture 会清空，别把人家写到一半的字冲掉）；
      // 想关掉走 Esc 或点框外那块背景。
      if ($('#capModal').classList.contains('hidden')) openCapture();
      else $('#capText').focus();
    };
  });

  // ============================================================ 实时联动

  /** 拉一次版本线；有新版本就按「本来就停在最新版吗」决定跟不跟 */
  async function refreshVersions() {
    if (!current) return;
    const d = await api(`/api/projects/${current.id}/versions`);
    const nv = d.versions || [];
    const oldIds = versions.map((v) => v.version);
    const newIds = nv.map((v) => v.version);
    if (JSON.stringify(newIds) === JSON.stringify(oldIds)) return;

    // 本来停在最新版 → 跟着走；正在翻旧版 → 只提示，别抢你的视图
    const wasOnLatest = !curVersion || curVersion === oldIds[oldIds.length - 1];
    const newest = newIds[newIds.length - 1];
    versions = nv;

    // 这一版是「我自己刚收的」（改完文字点完成）。
    // 页面里显示的本来就是刚存进去的内容，再 showVersion 一次等于重载：
    // 闪一下、滚动位置回顶、光标没了 —— 人会觉得「点完成把页面弄乱了」。
    // 只把版本号接上就行。
    if (justSnapped && (justSnapped === newest || justSnapped === 'pending')) {
      justSnapped = null;
      curVersion = newest;
      renderTree(); renderTabs(); renderProps(); renderStatus();
      return;
    }

    if (newest !== curVersion) {
      if (wasOnLatest) {
        showVersion(newest);
        toast('已切到新版 ' + newest);
      } else {
        renderTree();
        $('#newVerText').textContent = newest + ' 已生成';
        $('#newVerBar').dataset.v = newest;
        $('#newVerBar').classList.remove('hidden');
      }
    } else { renderTree(); }
    fillCompareSelects();
    loadProjects();
  }

  /**
   * 用 SSE 而不是轮询：agent 一写出新版本，服务端立刻推过来，界面几乎同步刷新。
   * 轮询最快也要等下一个间隔才看得到（原来 4s，叠加 3s 防抖就是 4–7s 的滞后）。
   * 断线由浏览器自己重连，这里不需要写重试逻辑。
   */
  function connectEvents() {
    const es = new EventSource('/api/events');
    es.addEventListener('snapshot', async (ev) => {
      let d = {};
      try { d = JSON.parse(ev.data); } catch (_) { return; }
      await loadProjects();                 // 项目卡片的版本数、待办角标
      if (view === 'board') { await loadBoard(); return; }
      if (!current || d.projectId !== current.id) return;
      await refreshVersions();
    });
    // 断线交给 EventSource 自动重连，这里什么都不做
    es.addEventListener('error', () => {});
    return es;
  }

  // ============================================================ 设置
  //
  // 布局照 Obsidian：左边一列类目 + 搜索框，右边一组「一行一条」的设置项。
  // 全部条目写成一张声明式的表（SET_SCHEMA），好处有两个：
  //   1. 加一条设置只要往表里加一行，不用再写渲染和绑定；
  //   2. 搜索只要遍历这张表——这也是 Obsidian 那种「边打边筛」手感的来源。
  // 每条改动**立即生效**（和 Obsidian 一样），不需要「保存」按钮，
  // 省掉「以为存了其实没存」这一整类误会。

  let setCat = 'general';
  let setQuery = '';
  let setLoading = false;

  // ---------------------------------------------------------------- 开机（登录）自启
  //
  // 状态存在磁盘上（一个 LaunchAgent plist），不在 config.json 里 —— 所以这一项
  // 得单独读一次，不能像别的行那样从 settings 里同步取。读到了重画一遍，
  // 免得开关先显示「关」再跳成「开」。
  //
  // 为什么不做在 config 里、只在启动时照着写文件：那样「用户在系统设置里删掉了登录项」
  // 和「配置说它是开的」就会各说各话；现在**磁盘上的那个文件就是唯一事实**。
  const AS = { data: null, at: 0 };
  const asReady = () => !!(AS.data && AS.data.supported);
  const asOn = () => !!(AS.data && AS.data.enabled);

  async function autoStartLoad() {
    try {
      AS.data = await api('/api/autostart');
    } catch (e) {
      AS.data = { supported: false, reason: '无法读取本机登录项：' + e.message };
    }
    AS.at = Date.now();
    return AS.data;
  }

  async function autoStartSet(on) {
    let r;
    try { r = await postJson('/api/autostart', { on: !!on }); } catch (e) { r = { error: e.message }; }
    if (!r || r.error) { toast('设置失败：' + ((r && r.error) || '未知错误')); return false; }
    AS.data = r;
    AS.at = Date.now();
    toast(on ? '已设为登录时自动打开（下次登录生效）' : '已取消登录时自动打开');
    return true;
  }

  const pad2 = (n) => String(n).padStart(2, '0');

  // ---------------------------------------------------------------- 整理
  //
  // 这一页只做一件事：把「整片文件换位置」当成**一类任务**。
  // 搬文件、改历史（账本 / 轮次 / 项目导入）都在服务端做，这里只负责
  // 「填两个路径 → 看一眼预演 → 点一下」，以及把「我在访达里搬完了」这条路留给用户。
  const TD = { from: '', to: '', merge: false, delSource: false, plan: null, log: null, file: '', at: 0, busy: false };

  async function tdLoad() {
    try {
      const d = await api('/api/tidy');
      TD.log = (d && d.items) || [];
      TD.file = (d && d.file) || '';
    } catch (_) {
      TD.log = [];
    }
    TD.at = Date.now();
  }

  /** 整理记录的「哪天 · 干了什么」 */
  function tdLogName(i) {
    const x = (TD.log || [])[i];
    if (!x) return '';
    const when = String(x.at || '').slice(0, 10);
    const what = x.kind === 'remap' ? '只改历史'
      : (x.mode === 'merged' ? '合并' : (x.mode === 'copied' ? '跨卷复制' : '搬'));
    return `${when} · ${what}`;
  }

  /** 整理记录的正文：从哪到哪、多少文件、多大 */
  function tdLogText(i) {
    const x = (TD.log || [])[i];
    if (!x) return '';
    return `${baseName(x.from)} → ${x.to} · ${x.files} 个文件 · ${fmtBytes(x.bytes)}`
      + (x.leftInPlace ? ' · 原目录还在（没删）' : '')
      + (x.conflicts ? ` · ${x.conflicts} 个同名文件跳过了` : '');
  }

  function tdPlanText() {
    const p = TD.plan;
    if (!p) return TD.from && TD.to ? '点击「预演」查看待迁移数量' : '两个路径都填上，再点「预演」';
    if (!p.ok) return '无法迁移：' + p.errors[0];
    return `${p.files} 个文件 · ${fmtBytes(p.bytes)}`
      + (p.sameDev ? '（同一个卷，瞬间完成）' : '（跨卷，将实际复制并核对）');
  }

  async function tdPreview() {
    if (!TD.from || !TD.to) { toast('请先填写源路径与「迁移到」路径'); return null; }
    const q = '/api/tidy/plan?from=' + encodeURIComponent(TD.from)
      + '&to=' + encodeURIComponent(TD.to) + (TD.merge ? '&merge=1' : '');
    let p = null;
    try { p = await api(q); } catch (e) { toast('预演失败：' + e.message); return null; }
    TD.plan = p;
    renderSettings();
    return p;
  }

  async function tdGo(mode) {
    if (TD.busy) return;
    if (!TD.from || !TD.to) { toast('先把源和「搬到哪儿」都填上'); return; }
    const p = await tdPreview();
    if (!p) return;
    if (!p.ok) { toast(p.errors[0]); return; }

    const fromName = baseName(TD.from);
    const tail = p.sameDev
      ? '同一个卷，瞬间完成。'
      : `跨卷将实际执行复制，并逐个核对文件数与字节数。核对通过后：${TD.delSource ? '原目录移至废纸篓' : '原目录**保持原状**（确认后再手动删除）'}。`;
    const ok = mode === 'move'
      ? await askConfirm(
        `将「${fromName}」迁移至\n${TD.to}\n\n`
        + `${p.files} 个文件 · ${fmtBytes(p.bytes)}。${tail}\n\n`
        + '迁移完成后会将历史记录（每日账本 / 文件轮次 / 项目导入）更新为新路径，'
        + '只在「整理记录」里记一条，不会给每个项目各记一次「更新」。',
        { title: '开始整理', okLabel: '开始', danger: true })
      : await askConfirm(
        `仅修改历史、不移动文件：将「${fromName}」名下的所有历史记录更新为\n${TD.to}\n。\n\n`
        + '该功能适用于「已在访达中完成迁移」的情况。源目录必须确已移除，否则同一批文件会被重复统计。',
        { title: '改历史', okLabel: '改', danger: true });
    if (!ok) return;

    TD.busy = true;
    try {
      const r = await postJson('/api/tidy', {
        from: TD.from, to: TD.to, merge: TD.merge, mode, deleteSource: !!TD.delSource,
      });
      if (r && r.error) { toast('失败：' + r.error); if (r.plan) { TD.plan = r.plan; renderSettings(); } return; }
      TD.plan = null;
      await tdLoad();
      renderSettings();
      const mv = r.moved || {};
      const rm = (r.remap && (r.remap.activity || 0)) || 0;
      if (mode === 'remap') toast(`历史改完了：${rm} 条`);
      else if (mv.mode === 'copied' && mv.leftInPlace) {
        toast('复制并逐个核对完成；原目录仍保留，历史暂未修改 —— 请删除原目录后再点击「改历史」');
      } else {
        toast(`迁移完成：${(r.plan && r.plan.files) || 0} 个文件 · ${fmtBytes((r.plan && r.plan.bytes) || 0)}`
          + (rm ? `，改写了 ${rm} 条历史` : '')
          + (mv.conflictCount ? `；${mv.conflictCount} 个同名文件未迁移` : ''));
      }
    } finally {
      TD.busy = false;
    }
  }

  const SET_SCHEMA = [
    {
      id: 'general', name: '常规',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M22 19V9a2 2 0 0 0-1-1.7l-7-4.2a2 2 0 0 0-2 0L5 7.3A2 2 0 0 0 4 9v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z"/><path d="M12 22V11"/></svg>',
      lead: '东西放哪儿、界面留白多少。改完立即生效。',
      reset: async () => {
        await saveConfig({
          inboxDir: settings.derived.defaultInboxDir,
          exportDir: settings.derived.defaultExportDir,
          uiDensity: 'comfy',
          treeExpand: 'one',
          rememberTree: true,
          newFileDir: 'current',
        });
      },
      groups: [
        // 「登录时」单独一组放最前面：这一项是要**找到**才用的，压在最底下等于没有。
        {
          title: '登录时', rows: [
            {
              id: 'autostart', type: 'switch', name: '登录 macOS 时自动打开',
              // 还不知道这台机器支不支持时**先不画开关**：画一个「关」再跳成「开」，比晚半秒出现糟。
              // 这时下面那行会显示「正在读…」。
              hidden: () => !asReady(),
              desc: '写在 `~/Library/LaunchAgents/com.demonotes.app.plist`，下次登录由系统拉起。'
                + '**下次登录生效**——启用时不会立即另开窗口（避免遮挡当前屏幕及端口冲突）。'
                + '首次生效前系统可能提示「已添加后台项目」，请在「系统设置 → 通用 → 登录项 → 允许在后台」中允许一次；'
                + '若该项被关闭，本应用将无法自启动（此开关仍显示「开」，仅表示登录项存在）。',
              get: () => asOn(),
              set: (v) => autoStartSet(v),
            },
            {
              // 开关是开的、但 plist 里记的是**旧路径**（应用挪过位置 / 改过名）。
              // 这种「开着却拉不起来」必须说出来，否则用户只会觉得这功能没用。
              id: 'autostartStale', type: 'static', name: '这个登录项指的还是旧位置',
              hidden: () => !(AS.data && AS.data.stale),
              get: () => (AS.data && AS.data.bundle
                ? '它记的路径和现在这个应用对不上（' + AS.data.bundle + '）。关掉再打开一次，就会按现在的位置重写。'
                : ''),
            },
            {
              id: 'autostartWhy', type: 'static', name: '登录 macOS 时自动打开',
              hidden: () => asReady(),
              desc: '这一项要靠 macOS 的登录项，所以只有装好的应用里有；网页版里没有「应用」可以被拉起。',
              get: () => (AS.data ? (AS.data.reason || '这台机器上不可用') : '正在读本机登录项…'),
            },
          ],
        },
        {
          title: '侧栏', rows: [
            {
              id: 'newFileDir', type: 'select', name: '新建文件默认位置',
              desc: '侧栏顶部三个「新建」按钮（HTML / Markdown / SQLite）建在哪里。'
                + '「当前所在的文件夹」= 左侧最后点过的那个文件夹，点行和点展开箭头都算，空文件夹也算；'
                + '「项目根目录」= 永远建在项目最外层，不看此刻站在哪儿；'
                + '「工作根目录」= 建在你自己的产出目录（设置 → 文件夹 里那个），'
                + '不管此刻预览的是哪个 agent 项目——第一次用时它会自动登记成一个项目，好进版本线。'
                + '不论选哪个，创建时都能把路径写进文件名临时改到子文件夹，例如 js/app.html。',
              options: [
                { v: 'current', l: '当前所在的文件夹' },
                { v: 'root', l: '项目根目录' },
                { v: 'workspace', l: '工作根目录' },
              ],
              get: () => (['root', 'workspace'].includes(settings.config.newFileDir)
                ? settings.config.newFileDir : 'current'),
              set: (v) => saveConfig({ newFileDir: v }),
            },
            {
              id: 'treeExpand', type: 'select', name: '展开文件夹时',
              desc: '「只展开这一层」为点击一次展开一级，层级较深时需逐层点击；「一路铺到底」为点击一次展开其下所有文件夹（文件夹较多的项目会连续发起多次读取请求）。',
              options: [{ v: 'one', l: '只展开这一层' }, { v: 'all', l: '一路铺到底' }],
              get: () => settings.config.treeExpand || 'one',
              set: (v) => saveConfig({ treeExpand: v }),
            },
            {
              id: 'rememberTree', type: 'switch', name: '记住展开状态',
              desc: '启动时文件夹默认全部收起；启用后将「记住上次状态」，下次进入时沿用。关闭则每次均从收起状态开始。',
              get: () => settings.config.rememberTree !== false,
              set: async (v) => {
                await saveConfig({ rememberTree: v });
                if (v) saveTreeState(); else clearTreeState();
              },
            },
            {
              id: 'treeCollapseAll', type: 'action', name: '立即全部收起',
              desc: '将侧栏恢复为「展开工作区、收起其中所有文件夹」，并清除已保存的展开状态。',
              get: () => '',
              actions: [{
                label: '全部收起',
                fn: () => { collapseAllTree(); renderSettings(); toast('侧栏已全部收起'); },
              }],
            },
            {
              id: 'treeUnhide', type: 'action',
              name: () => {
                const n = ((settings.config.hiddenPaths) || []).length;
                return n ? `恢复显示隐藏项（${n} 个）` : '恢复显示隐藏项';
              },
              desc: '侧栏行上的 ✕ 用于「仅从侧栏隐藏」——磁盘文件保持原样，仅不再列出。此按钮将恢复全部已隐藏项。',
              hidden: () => !((settings.config.hiddenPaths) || []).length,
              get: () => '',
              actions: [{
                label: '全部恢复',
                fn: async () => {
                  await saveConfig({ hiddenPaths: [] });
                  refreshTreeAll();
                  renderSettings();
                  toast('已全部恢复显示');
                },
              }],
            },
          ],
        },
        {
          title: '文件夹', rows: [
            {
              id: 'inboxDir', type: 'path', name: '工作根目录',
              desc: '新建文件默认落在这里，各类记录（项目档案 memory.md / daily.md）收在下面的「记录」里。'
                + '导入、拖进来的文件夹只登记路径、直接读原文件，不复制一份进去（像 Obsidian 打开 vault）。',
              get: () => settings.derived.inboxDir,
              set: (v) => saveConfig({ inboxDir: v }),
              actions: [
                { label: '打开', fn: () => openSys(settings.derived.inboxDir) },
                { label: '记录', fn: () => openSys(settings.derived.recordsDir || (settings.derived.inboxDir + '/记录')) },
              ],
            },
            {
              id: 'exportDir', type: 'path', name: '导出目录',
              desc: '发布出来的站点文件夹、ZIP、单文件 HTML 都落在这里。默认在下载目录，刻意避开被监听的项目，免得导出又触发收版。',
              get: () => settings.derived.exportDir,
              set: (v) => saveConfig({ exportDir: v }),
              actions: [{ label: '打开', fn: () => openSys(settings.derived.exportDir) }],
            },
          ],
        },
        {
          title: '界面与启动', rows: [
            {
              id: 'uiDensity', type: 'select', name: '界面密度',
              desc: '紧凑模式把树行高、面板留白压到最小，同样的高度能多看一半项目。',
              options: [{ v: 'comfy', l: '舒适' }, { v: 'compact', l: '紧凑' }],
              get: () => settings.config.uiDensity || 'comfy',
              set: (v) => saveConfig({ uiDensity: v }),
            },
            {
              id: 'startView', type: 'select', name: '启动时打开',
              desc: '选「项目」会接着上次看的那个项目；如果那个项目已经被移除，就退回第一个。',
              options: [
                { v: 'project', l: '上次的项目' },
                { v: 'board', l: '中台看板' },
                { v: 'planner', l: '项目日程' },
              ],
              get: () => settings.config.startView || 'project',
              set: (v) => saveConfig({ startView: v }),
            },
          ],
        },
      ],
    },
    {
      id: 'analyze', name: '完整度分析',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 21a9 9 0 1 1 9-9"/><path d="M12 12l4.5-4.5"/><path d="M19 16.5l2-1"/><path d="M21 12h-2.2"/></svg>',
      lead: '右栏「完整度」所采用的算法。默认**简单计算**：纯本地运算，不联网、不产生费用。如需 AI 辅助分析，可接入 API——右栏顶部的三选一切换同样在此配置。',
      reset: async () => {
        await saveConfig({ analyze: { mode: 'simple', localUrl: '', localModel: '', onlineUrl: '', onlineModel: '', onlineKey: '', autoSimple: true, autoLocal: false, autoOnline: false } });
        anaRender();
      },
      groups: [
        {
          title: '方式', rows: [
            {
              id: 'anaMode', type: 'select', name: '分析方式',
              desc: '**简单计算**：拿版本清单数文件、查入口和说明文档，秒出。**本地 API**：清单发给本机或局域网的 OpenAI 兼容服务（Mac mini M4 内置模型跑在 Ollama / LM Studio 这类服务上，就选这个）。**线上 API**：发给线上接口，Key 只存本机。三种都能在右栏顶部直接切。',
              options: [
                { v: 'simple', l: '简单计算（默认）' },
                { v: 'local', l: '本地 API' },
                { v: 'online', l: '线上 API' },
              ],
              get: () => anaCfg().mode || 'simple',
              set: async (v) => { await saveConfig({ analyze: { mode: v } }); anaRender(); },
            },
          ],
        },
        {
          title: '自动分析', rows: [
            {
              id: 'anaAutoSimple', type: 'switch', name: '简单计算 · 自动跑',
              desc: '选中版本或文件夹后立即计算一次，无需点击「分析」。纯本地、零成本，默认开启。',
              get: () => anaCfg().autoSimple !== false,
              set: async (v) => { await saveConfig({ analyze: { autoSimple: v } }); anaRender(); },
            },
            {
              id: 'anaAutoLocal', type: 'switch', name: '本地 API · 自动跑',
              desc: '切换至「本地 API」后，选中即自动发送至本地模型。每次切换版本均会执行一次，设备性能较低时会持续占用资源；默认关闭，如需便捷可开启。',
              get: () => anaCfg().autoLocal === true,
              set: async (v) => { await saveConfig({ analyze: { autoLocal: v } }); anaRender(); },
            },
            {
              id: 'anaAutoOnline', type: 'switch', name: '线上 API · 自动跑',
              desc: '切换至「线上 API」后，选中即自动调用线上接口。**注意每次切换版本均会产生实际费用**，默认关闭，确需批量查看时再开启。',
              get: () => anaCfg().autoOnline === true,
              set: async (v) => { await saveConfig({ analyze: { autoOnline: v } }); anaRender(); },
            },
          ],
        },
        {
          title: '本地 API', rows: [
            {
              id: 'anaLocalUrl', type: 'text', name: '接口地址',
              desc: 'OpenAI 兼容服务。Ollama 默认 `http://127.0.0.1:11434`，LM Studio 默认 `http://127.0.0.1:1234`。跑在另一台机器（比如 Mac mini M4）上就填它的局域网地址，如 `http://192.168.x.x:11434`。',
              get: () => anaCfg().localUrl || '',
              set: (v) => saveConfig({ analyze: { localUrl: v } }),
            },
            {
              id: 'anaLocalModel', type: 'text', name: '模型名',
              desc: 'Ollama 里 `ollama list` 列出的名字，例如 `qwen3:8b`。',
              get: () => anaCfg().localModel || '',
              set: (v) => saveConfig({ analyze: { localModel: v } }),
            },
          ],
        },
        {
          title: '线上 API', rows: [
            {
              id: 'anaOnlineUrl', type: 'text', name: '接口地址',
              desc: '默认 OpenAI 官方 `https://api.openai.com/v1`；其它 OpenAI 兼容服务填对应地址。',
              get: () => anaCfg().onlineUrl || '',
              set: (v) => saveConfig({ analyze: { onlineUrl: v } }),
            },
            {
              id: 'anaOnlineModel', type: 'text', name: '模型名',
              desc: '例如 `gpt-4o-mini`。',
              get: () => anaCfg().onlineModel || '',
              set: (v) => saveConfig({ analyze: { onlineModel: v } }),
            },
            {
              id: 'anaOnlineKey', type: 'text', name: 'API Key',
              desc: '明文存在本机 config.json，只在本软件调接口时使用，不经过任何第三方。',
              get: () => anaCfg().onlineKey || '',
              set: (v) => saveConfig({ analyze: { onlineKey: v } }),
            },
          ],
        },
      ],
    },
    {
      id: 'appearance', name: '外观',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3a9 9 0 1 0 0 18h.5a2.5 2.5 0 0 0 0-5H13a2 2 0 0 1 0-4h5a4 4 0 0 0 0-8h-.5"/><circle cx="7.5" cy="10" r="1.1" fill="currentColor"/><circle cx="10.5" cy="6.5" r="1.1" fill="currentColor"/><circle cx="15" cy="8" r="1.1" fill="currentColor"/></svg>',
      lead: '一套风格贯穿三处：软件界面自己、软件里的预览、以及导出去的页面。默认都跟随界面，想不一样就单独指定。',
      reset: async () => { await saveConfig({ appearance: { ui: 'dark', preview: 'ui', export: 'ui', previewHtml: 'own', accent: '' } }); applyUiTheme(); },
      groups: [
        {
          title: '界面', rows: [
            {
              id: 'uiTheme', type: 'select', name: '界面风格',
              desc: '整个软件（侧栏、面板、按钮）都换成这套颜色。四套导出版风格现在也能直接当界面皮肤用。',
              options: () => (themesCache || []).map((t) => ({ v: t.id, l: t.name })),
              get: () => ((settings && settings.appearance) ? settings.appearance : {}).ui || 'dark',
              set: async (v) => { await saveConfig({ appearance: { ui: v } }); applyUiTheme(); },
            },
            {
              id: 'uiAccent', type: 'swatches', name: '强调色',
              desc: '按钮、选中项、进度这些地方用的那一个颜色。默认**跟随界面风格**；挑一个就固定住，换风格也不变。',
              presets: ['#5ee08a', '#6aa8ff', '#34d3c8', '#b48cff', '#ffa93c', '#ff5a3c', '#ff7ab0', '#e8d44d'],
              get: () => ((settings && settings.appearance) ? settings.appearance.accent : '') || '',
              // 只改界面，不走 saveConfig：那个会顺手重载预览，试色时页面一直闪
              set: (v) => saveConfigUi({ appearance: { accent: v } }),
            },
          ],
        },
        {
          title: '预览', rows: [
            {
              id: 'pvMode', type: 'select', name: '预览风格',
              desc: '这一档统管 markdown 文档、文件夹页面（图片网格 / 目录清单）和 html 产出物三处，改完预览会立刻重来一遍。「保持源文件」= 都不套主题，看它本来的样子。',
              options: [
                { v: 'ui', l: '与界面一致' }, { v: 'own', l: '保持源文件' }, { v: 'custom', l: '单独指定' },
              ],
              get: () => previewMode(),
              set: (v) => saveConfig({ appearance: { preview: v === 'custom' ? previewTheme() : v } }),
            },
            {
              id: 'pvThemeSep', type: 'select', name: '预览用哪套',
              desc: '只在上面选了「单独指定」时出现。',
              hidden: () => previewMode() !== 'custom',
              options: () => (themesCache || []).map((t) => ({ v: t.id, l: t.name })),
              get: () => previewTheme(),
              set: (v) => saveConfig({ appearance: { preview: v } }),
            },
            {
              id: 'pvHtmlTheme', type: 'select', name: 'html 产出物',
              desc: 'html 文件是 agent 自己设计过的页面、自带 CSS，默认原样显示。如需将预览风格应用于 html（底色、字体、文字颜色随之变化），请选择「也套用上面的风格」——页面自身指定颜色的部分仍保持原样。markdown 和文件夹页面始终跟随上面的风格。',
              hidden: () => previewMode() === 'own',
              options: [{ v: 'own', l: '保持它自己的样子' }, { v: 'theme', l: '也套用上面的风格' }],
              get: () => (((settings.appearance || {}).previewHtml === 'theme') ? 'theme' : 'own'),
              set: (v) => saveConfig({ appearance: { previewHtml: v } }),
            },
          ],
        },
        {
          title: '导出', rows: [
            {
              id: 'exMode', type: 'select', name: '导出风格',
              desc: '导出的页面必须应用样式，因此不提供「保持源文件」选项：可跟随界面，或单独指定一套。',
              options: [{ v: 'ui', l: '与界面一致' }, { v: 'custom', l: '单独指定' }],
              get: () => exportMode(),
              set: (v) => saveConfig({ appearance: { export: v === 'custom' ? exportTheme() : 'ui' } }),
            },
            {
              id: 'exThemeSep', type: 'select', name: '导出用哪套',
              desc: '只在上面选了「单独指定」时出现。发布面板里也能临时改，改完会记住。',
              hidden: () => exportMode() !== 'custom',
              options: () => (themesCache || []).map((t) => ({ v: t.id, l: t.name })),
              get: () => exportTheme(),
              set: (v) => saveConfig({ appearance: { export: v } }),
            },
          ],
        },
      ],
    },
    {
      id: 'preview', name: '预览',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
      lead: 'markdown 和目录在软件里怎么显示。默认沿用应用的深色，换成发布模板可以直接预演发出去的效果。',
      reset: async () => {
        await saveConfig({ preview: { theme: 'app', width: 'normal', fontSize: 'normal', codeWrap: false, imgFull: true } });
      },
      groups: [
        {
          title: 'markdown', rows: [
            {
              id: 'pvWidth', type: 'select', name: '阅读宽度',
              desc: '长文用窄一点的栏宽更好读；看表格和宽图就换宽。',
              options: [{ v: 'narrow', l: '窄' }, { v: 'normal', l: '中' }, { v: 'wide', l: '宽' }],
              get: () => (settings.config.preview || {}).width || 'normal',
              set: (v) => saveConfig({ preview: { width: v } }),
            },
            {
              id: 'pvFont', type: 'select', name: '正文字号',
              desc: '只影响 markdown 正文，不影响界面本身。',
              options: [{ v: 'small', l: '小' }, { v: 'normal', l: '中' }, { v: 'large', l: '大' }],
              get: () => (settings.config.preview || {}).fontSize || 'normal',
              set: (v) => saveConfig({ preview: { fontSize: v } }),
            },
          ],
        },
        {
          title: '细节', rows: [
            {
              id: 'pvCodeWrap', type: 'switch', name: '代码块自动换行',
              desc: '默认不换行（长行横向滚动，保留代码排版）。打开后长行折行，不用左右拖。',
              get: () => (settings.config.preview || {}).codeWrap === true,
              set: (v) => saveConfig({ preview: { codeWrap: v } }),
            },
            {
              id: 'pvImgFull', type: 'switch', name: '图片限制在正文宽度',
              desc: '关掉之后图片按原始尺寸显示，超出栏宽会横向溢出——需要看截图细节时有用。',
              get: () => (settings.config.preview || {}).imgFull !== false,
              set: (v) => saveConfig({ preview: { imgFull: v } }),
            },
          ],
        },
      ],
    },
    {
      id: 'versions', name: '版本线',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5"/></svg>',
      lead: 'agent 每写一次文件就自动存一版。这里决定「多久算一次」和「收多深」。',
      reset: async () => {
        await saveConfig({
          autoSnapshot: true, debounceMs: 3000, maxDepth: 12, watchDepth: 6, maxFileSizeMB: 50,
          snapshotNote: '', ignoreExtra: [],
          snapshotMode: 'lite', snapshotTextKB: 256, snapshotInlineMB: 20, snapshotCopyMB: 500,
        });
      },
      groups: [
        {
          title: '收版', rows: [
            {
              id: 'autoSnapshot', type: 'switch', name: '自动收版',
              desc: '关掉之后只有手动点「收一版」才会存版本。改完之后想再改回来，在这儿打开就行，无需重启。',
              get: () => settings.config.autoSnapshot !== false,
              set: (v) => saveConfig({ autoSnapshot: v }),
            },
            {
              id: 'debounceMs', type: 'number', name: '防抖时间', unit: '毫秒',
              desc: 'agent 常连续写入多个文件（html → css → js）。该时间段内的多次改动将合并为一版，避免版本线被大量版本占满。',
              min: 200, max: 60000, step: 100,
              get: () => settings.config.debounceMs || 3000,
              set: (v) => saveConfig({ debounceMs: v }),
            },
            {
              id: 'watchDepth', type: 'number', name: '监听深度', unit: '层',
              desc: '仅影响「监听变化时向内注册的层级数」。设置过大（如 12）会在启动时阻塞事件循环——注册为原生调用，'
                + '包含上万文件的大目录即可导致软件无响应。收版扫描深度由下方「扫描深度」单独决定，不受此项影响。',
              min: 1, max: 12, step: 1,
              get: () => settings.config.watchDepth || 6,
              set: (v) => saveConfig({ watchDepth: v }),
            },
          ],
        },
        {
          title: '范围', rows: [
            {
              id: 'maxDepth', type: 'number', name: '扫描深度', unit: '层',
              desc: '往下最多收几层子目录。放太大会把 node_modules 之类的东西也卷进来（虽然已默认忽略）。',
              min: 1, max: 12, step: 1,
              get: () => settings.config.maxDepth || 6,
              set: (v) => saveConfig({ maxDepth: v }),
            },
            {
              id: 'maxFileSizeMB', type: 'number', name: '单文件上限', unit: 'MB',
              desc: '超过此大小的文件仅记录校验值、不保存内容——预览时将直接读取工作目录中的原文件，仍可正常打开；但该文件无法参与 diff 与回滚。50MB 是为「单文件 HTML + 内嵌 base64 图片」预留的余量。',
              min: 1, max: 500, step: 5,
              get: () => settings.derived.maxFileSizeMB,
              set: (v) => saveConfig({ maxFileSizeMB: v }),
            },
          ],
        },
        {
          title: '档案（每个文件都留一份）', rows: [
            {
              id: 'archiveWhere', type: 'static', name: '存在哪里',
              desc: '每一版的每个文件都是一份**真文件**，落在 `数据目录/projects/<项目>/versions/vN/files/` 下，'
                + '相对路径和你的工作目录一模一样 —— 用 Finder 打开任意一版，看到的就是那一版完整的项目。'
                + '没改动的文件与上一版共用同一份（硬链接），所以收几十版也只多占真正改动过的那几个文件。',
              get: () => settings.home,
              actions: [{ label: '打开', fn: () => openSys(settings.home) }],
            },
            {
              id: 'snapshotCopyMB', type: 'number', name: '单版复制预算', unit: 'MB',
              desc: '一版最多写多少 MB 进档案。超出预算的文件只记清单（路径 / 大小 / 校验值），'
                + '并在版本属性里如实标出「N 个没写出」——不假装完整。0 表示不设上限。',
              min: 0, max: 50000, step: 100,
              get: () => (settings.config.snapshotCopyMB === 0 ? 0 : (settings.config.snapshotCopyMB || 2048)),
              set: (v) => saveConfig({ snapshotCopyMB: v }),
            },
          ],
        },
        {
          title: '忽略规则', rows: [
            {
              id: 'snapshotNote', type: 'text', name: '手动收版的默认备注',
              desc: '点「手动收一版」时输入框里预填的文字。留空就是空白开始。',
              get: () => settings.config.snapshotNote || '',
              set: (v) => saveConfig({ snapshotNote: v }),
            },
            {
              id: 'ignoreExtra', type: 'text', name: '额外忽略',
              desc: '除了内置规则（点开头的文件、node_modules、dist 等）之外，再忽略这些。用逗号分隔，支持 * 通配，例如：`草稿*, *.tmp, scratch-*`。只匹配文件或文件夹的**名字**，不含路径。',
              get: () => (settings.config.ignoreExtra || []).join(', '),
              set: (v) => saveConfig({
                ignoreExtra: String(v).split(/[,，]/).map((s) => s.trim()).filter(Boolean),
              }),
            },
          ],
        },
      ],
    },
    {
      id: 'publish', name: '发布',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
      lead: 'markdown 会按选中的模板渲成网页；文件夹里现成的 html 原样带走。',
      reset: async () => {
        await saveConfig({
          publish: {
            theme: 'minimal', target: 'dir', scope: 'dir',
            inlineImages: true, inlineMaxMB: 1, makeIndex: true, nav: true,
            openAfter: false, author: '',
          },
        });
      },
      groups: [
        {
          title: '默认模板', rows: [
            {
              id: 'pubTarget', type: 'select', name: '默认产物',
              desc: '打开发布面板时默认选中哪一个。面板里随时可以改。',
              options: [
                { v: 'dir', l: '导出到文件夹' }, { v: 'zip', l: '下载 ZIP' }, { v: 'single', l: '单文件 HTML' },
              ],
              get: () => (settings.config.publish || {}).target || 'dir',
              set: (v) => saveConfig({ publish: { target: v } }),
            },
            {
              id: 'pubScope', type: 'select', name: '默认范围',
              desc: '打开发布面板时默认选中「整个文件夹」还是「当前文件」。面板里随时可改。',
              options: [{ v: 'dir', l: '整个文件夹' }, { v: 'file', l: '当前文件' }],
              get: () => (settings.config.publish || {}).scope || 'dir',
              set: (v) => saveConfig({ publish: { scope: v } }),
            },
          ],
        },
        {
          title: '细节', rows: [
            {
              id: 'pubInline', type: 'switch', name: '单文件内联图片',
              desc: '导出单个 HTML 时把引用的本地图片转成 base64 塞进去，一个文件发给谁都能打开。超过 1MB 的图不内联。',
              get: () => (settings.config.publish || {}).inlineImages !== false,
              set: (v) => saveConfig({ publish: { inlineImages: v } }),
            },
            {
              id: 'pubInlineMax', type: 'number', name: '内联图片上限', unit: 'MB',
              desc: '单文件导出时，超过这个体积的本地图片不再内联（改为保留相对路径引用）。设 0 表示一张都不内联。',
              min: 0, max: 64, step: 1,
              get: () => {
                const v = (settings.config.publish || {}).inlineMaxMB;
                return v === undefined ? 1 : v;
              },
              set: (v) => saveConfig({ publish: { inlineMaxMB: v } }),
            },
            {
              id: 'pubAuthor', type: 'text', name: '页脚署名',
              desc: '写进去之后每页底部会出现这行字。留空则不显示页脚。',
              get: () => (settings.config.publish || {}).author || '',
              set: (v) => saveConfig({ publish: { author: v } }),
            },
          ],
        },
        {
          title: '站点结构', rows: [
            {
              id: 'pubIndex', type: 'switch', name: '生成首页目录',
              desc: '多页站点会多一个 index.html 列出所有页面。关掉之后只产出页面本身（页面之间的上下篇还在）。',
              get: () => (settings.config.publish || {}).makeIndex !== false,
              set: (v) => saveConfig({ publish: { makeIndex: v } }),
            },
            {
              id: 'pubNav', type: 'switch', name: '页面底部显示上下篇',
              desc: '每页末尾挂「上一篇 / 目录 / 下一篇」。只导出一篇时可以关掉，页面更干净。',
              get: () => (settings.config.publish || {}).nav !== false,
              set: (v) => saveConfig({ publish: { nav: v } }),
            },
            {
              id: 'pubOpen', type: 'switch', name: '发布后自动打开',
              desc: '导出完直接在 Finder 里弹出产物。产物已经在导出目录里了，这个开关只是省一次点击。',
              get: () => (settings.config.publish || {}).openAfter === true,
              set: (v) => saveConfig({ publish: { openAfter: v } }),
            },
          ],
        },
      ],
    },
  // ---------------------------------------------------------------- 每日额度
  //
  // 「自动领取」这件事的全部设置就在这一张卡里。刻意**不放进插件那张表**：
  // 插件开关管的是「这个功能在不在」，而这里管的是「它在什么条件下自己动手」——
  // 两件事混在一起，用户会以为关掉某个开关就等于把功能关了。
    {
      id: 'quota', name: '每日额度',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H20v9.5a2.5 2.5 0 0 1-2.5 2.5H6.5A2.5 2.5 0 0 1 4 15.5z"/><path d="M4 8.5h13"/><circle cx="15.5" cy="13" r="1.6"/></svg>',
      lead: '「每日领取 token」的自动化设置。自动领取仅在**应用外壳**中可实际代点击按钮'
        + '（该领取窗口为应用内窗口，支持脚本注入并确认按钮点击结果）；网页版仅支持打开页面。',
      reset: async () => {
        await saveConfig({
          quotaAuto: false, quotaOnBoot: false, quotaAutoClose: true, quotaAt: '09:00',
        });
        qpApplyCfg();
      },
      groups: [
        {
          title: '自动领取', rows: [
            {
              id: 'quotaAuto', type: 'switch', name: '每天到点自动领一次',
              desc: '到达设定时间后打开领取窗口，将清单中「参与自动领取」的项逐项点击。'
                + '**窗口处于后台时不弹出**（弹窗会抢占焦点，打断当前操作），改为返回窗口时补执行一次。'
                + '默认关闭：应用启动后自行弹窗会干扰使用。',
              get: () => qpCase(),
              set: async (v) => {
                await saveConfig({ quotaAuto: v });
                if (v) {
                  QP.autoRan = '';          // 刚打开就等今天剩下的那一次，别拿昨天的记录挡着
                  qpStartTimer();
                  toast('自动领取已开：每天 ' + qpAt());
                } else {
                  toast('自动领取已关闭，仅支持手动操作');
                }
              },
            },
            {
              id: 'quotaAt', type: 'text', name: '领取时间（HH:MM）',
              desc: '24 小时制，格式如 `09:00`。格式不符合要求时将回退为 09:00 ——'
                + '否则定时器将计算出永不触发的时刻，界面显示为「已开启但未执行」。',
              get: () => qpAt(),
              set: async (v) => {
                const ok = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '').trim());
                await saveConfig({ quotaAt: ok ? String(v).trim() : '09:00' });
                qpStartTimer();
                if (!ok) toast('时间写不成 HH:MM，已经退回 09:00');
              },
            },
            {
              id: 'quotaOnBoot', type: 'switch', name: '启动后补一次',
              desc: '应用启动三分钟后执行一次（延迟三分钟以避免干扰启动初期的使用）。'
                + '适用于「每日领取 100 token 后继续执行任务」的 agent：启动后按设定时间自动执行即可。',
              get: () => qpOnBoot(),
              set: async (v) => {
                await saveConfig({ quotaOnBoot: v });
                if (v) { QP.autoRan = ''; QP.bootDone = false; qpBootArm(); }
              },
            },
            {
              id: 'quotaAutoClose', type: 'switch', name: '领完自动关窗口',
              desc: '点击成功后窗口保留 1.2 秒以便查看（避免窗口一闪而过，如同未执行），随后自动关闭。'
                + '关闭该选项后窗口保持打开，需手动关闭。',
              get: () => qpAutoClose(),
              set: (v) => saveConfig({ quotaAutoClose: v }),
            },
          ],
        },
        {
          title: '现在', rows: [
            {
              id: 'quotaRun', type: 'action', name: '立刻跑一趟',
              desc: '无需等待设定时间，立即领取清单中未领取的自动项。与定时执行使用同一逻辑。',
              get: () => '',
              actions: [{
                label: '现在领',
                fn: () => {
                  if (!dnHasShell()) { toast('网页版替你按不了按钮，请在应用里用'); return; }
                  QP.autoRan = '';
                  qpRunAuto('手动');
                },
              }],
            },
            {
              id: 'quotaGo', type: 'action', name: '打开清单',
              desc: '清单本身在「每日额度」那一屏：加项、改地址、改「按钮怎么找」都在那里。',
              get: () => '',
              actions: [{
                label: '去清单',
                fn: () => { navTouched = true; switchView('quota'); },
              }],
            },
          ],
        },
      ],
    },
  // ---------------------------------------------------------------- 插件设置
  //
  // 照 Obsidian「核心插件」那张表做的：一行一个，左边名字 + 一句说明，右边一个开关。
  // 每行多一个「左栏」小标，是因为用户把两件事分开说了：
  //   * 插件开不开（功能在不在）
  //   * 它要不要占最左边的一个图标位
  // 一个插件完全可以开着、但只从开始菜单进——左栏就那八十来像素，全摆上太挤。
    {
      id: 'plugins', name: '插件',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/></svg>',
      lead: '每一行是一个可以整块关掉的功能。关掉只是把入口收起来，数据一个字节都不动，再打开还在原处。'
        + '「项目详情」与「设置」不在此列表中——关闭后将无法恢复入口。',
      reset: async () => {
        // 注意不能发空对象：服务端对这两张表是**合并**的（只发改动的那几个键），
        // 发 {} 等于「什么都没说要改」，于是恢复默认会静默失效。
        // 所以这里把所有插件显式写成 true —— 等价于默认值。
        const all = {};
        PLUGINS.forEach((p) => { all[p.id] = true; });
        await saveConfig({
          plugins: all, railPlugins: all,
          // 项目日程的细分也归这张卡（它现在是独立插件，不在中台里了）
          calBlocks: {}, calMax: 4, calWeekStart: 'mon',
        });
        applyPlanner();
      },
      groups: [
        {
          title: '核心插件', rows: PLUGINS.map((p) => ({
            id: 'plug:' + p.id, type: 'plug', plug: p, name: p.name, desc: p.desc,
            get: () => plugOn(p.id),
            set: async (v) => {
              const cur = (settings.config.plugins) || {};
              await saveConfig({ plugins: Object.assign({}, cur, { [p.id]: !!v }) });
              // 关掉的正好是当前这一屏 → 立刻退回项目详情。
              // 不退回的话，界面会停在一个「入口已经没了」的页面上，看着像卡住。
              if (!v && p.view && view === p.view) {
                navTouched = true;
                view = 'project';
                applyView();
              }
            },
            railGet: () => plugInRail(p.id),
            railSet: (v) => saveConfig({
              railPlugins: Object.assign({}, (settings.config.railPlugins) || {}, { [p.id]: !!v }),
            }),
          })),
        },
        {
          // 项目日程自己的细节。挂在「插件」这张卡里而不是「中台」——
          // 它已经不是中台的模板了，设置跟着功能走。
          title: '项目日程 · 显示什么', rows: [
            {
              id: 'calMax', type: 'select', name: '每格最多排几条',
              desc: '当日有改动的项目较多时，格子可能无法容纳。超出部分折叠为「+N」，并显示当日有改动的项目数量。'
                + '排太多会挤掉项目名，只剩一排色块。',
              options: [
                { v: '3', l: '3 条' }, { v: '4', l: '4 条' },
                { v: '5', l: '5 条' }, { v: '6', l: '6 条' },
              ],
              get: () => String(calMax()),
              set: async (v) => { await saveConfig({ calMax: Number(v) }); applyPlanner(); },
            },
            {
              id: 'calWeekStart', type: 'select', name: '一周从哪天开始',
              desc: '只影响表头和时间格子怎么排，不影响任何数据。**周一起**是国内的排法，**周日起**和手机自带日历一致。',
              options: [{ v: 'mon', l: '周一' }, { v: 'sun', l: '周日' }],
              get: () => calWeekStart(),
              set: async (v) => { await saveConfig({ calWeekStart: v }); applyPlanner(); },
            },
          ].concat(CAL_BLOCKS.map((b) => ({
            id: 'calb_' + b.id, type: 'switch', name: b.name,
            desc: b.desc,
            get: () => calBlockOn(b.id),
            set: async (v) => { await saveConfig({ calBlocks: { [b.id]: v } }); applyPlanner(); },
          }))).concat([
            {
              id: 'calNote', type: 'static', name: '圆圈里的数是怎么算的',
              desc: '一天里同一个文件被改了三版，仍然只算 **1 个** —— 否则「改得勤」会冒充「改得多」，'
                + '横条之间就没法比了。第一版没有上一版可比，那份档案里的文件全部算作动过。'
                + '数据来自 `/api/cal?month=`，和版本线是同一份。',
              get: () => '如需核对：将浏览器直接指向 /api/cal?month=YYYY-MM',
            },
          ]),
        },
      ],
    },
  // ---------------------------------------------------------------- 项目档案设置
    {
      id: 'archive', name: '项目档案',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 19.5V6a2 2 0 0 1 2-2h9l5 5v10.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5z"/><path d="M14 4v6h6"/></svg>',
      lead: '两份给 AI 看的文件：记忆（长期，只写结论）和工作日志（每天一行）。'
        + '它们集中放在数据目录里（不会再往项目文件夹里丢东西），复制给 AI 的说明里带着绝对路径。',
      reset: async () => {
        await saveConfig({ autoMemory: true, autoDaily: true, showHeat: true, showToday: true, showToken: true });
      },
      groups: [
        {
          title: '两份文件', rows: [
            {
              id: 'autoMemory', type: 'switch', name: '导入项目时自动放一份记忆',
              desc: '往数据目录的 `docs/<项目>/memory.md` 写一份（已存在就不动）。里面是空模板 + 一段写给 AI 的说明，'
                + '之后的 AI 读了会自己往里补。文件不在项目里，所以项目文件夹永远是干净的。',
              get: () => settings.config.autoMemory !== false,
              set: (v) => saveConfig({ autoMemory: v }),
            },
            {
              id: 'autoDaily', type: 'switch', name: '每次收版自动写工作日志',
              desc: '往 `docs/<项目>/daily.md` 追加一行「什么时候、收了哪一版、动了几个文件」。'
                + 'agent 自己跑出来的版本也会记——因为记录点挂在收版函数里，不在界面上。',
              get: () => settings.config.autoDaily !== false,
              set: (v) => saveConfig({ autoDaily: v }),
            },
            {
              id: 'docsEnsureAll', type: 'action', name: '给已有项目补建',
              desc: '把现在所有已导入项目的这两份文件补齐。已经有的一律不动。',
              get: () => '',
              actions: [{ label: '一键补建', fn: () => ensureAllDocs() }],
            },
            {
              id: 'docsWhere', type: 'static', name: '文件长什么样',
              desc: '记忆：`## 这是什么 / 约定与坑 / 已定的方案 / 下一步`，末尾有一段自动区自动更新版本摘要。'
                + '日志：上面 `## 规划` 是 `- [ ]` 清单，下面 `## 日志` 是流水。',
              get: () => '点看板「今日进度」里的「档案」就能改',
            },
          ],
        },
        {
          title: '中台上显示哪几块', rows: [
            {
              id: 'showHeat', type: 'switch', name: '工作热力格子图',
              desc: '一年里每天收了几版，一格一天，和 GitHub 的贡献图一个意思。点格子跳到那天的日记。',
              get: () => settings.config.showHeat !== false,
              set: async (v) => { await saveConfig({ showHeat: v }); applyBoardToggles(); },
            },
            {
              id: 'showToday', type: 'switch', name: '今日进度',
              desc: '把每个项目今天的日志条数和规划完成度摊在看板上。',
              get: () => settings.config.showToday !== false,
              set: async (v) => { await saveConfig({ showToday: v }); applyBoardToggles(); },
            },
            {
              id: 'showToken', type: 'switch', name: '免费额度提醒',
              desc: '展示「今日是否已领取」的清单，点击即可记录，次日自动重置。'
                + '**不查询余额**——各平台均未提供公开接口，强行查询需抓取页面，既不稳定又需保存凭据。',
              get: () => settings.config.showToken !== false,
              set: async (v) => { await saveConfig({ showToken: v }); applyBoardToggles(); },
            },
          ],
        },
      ],
    },
    {
      id: 'tidy', name: '整理',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 9h18l-2 9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2L3 9z"/><path d="M9 14h6m-2.5-2.5L15 14l-2.5 2.5"/></svg>',
      lead: '整片文件换个位置 —— 改名、归档、并进别的目录、搬到移动硬盘 —— 是**一件**事，'
        + '而非每个项目各自更新一次。在此执行迁移：历史记录随路径同步更新，仅在「整理记录」中记一条。',
      groups: [
        {
          title: '搬到新位置', rows: [
            {
              id: 'tidyFrom', type: 'path', name: '源文件夹',
              desc: '待迁移的目录。可以是单个项目，也可以是某一层归档文件夹。'
                + '**家目录、文稿、桌面、下载、资源库**这几个不允许整个搬走。',
              get: () => TD.from,
              set: (v) => { TD.from = v; TD.plan = null; },
            },
            {
              id: 'tidyTo', type: 'path', name: '迁移到',
              desc: '目标路径。不存在时直接迁移至该路径；已存在时合并进去（需启用下方开关）。',
              get: () => TD.to,
              set: (v) => { TD.to = v; TD.plan = null; },
            },
            {
              id: 'tidyMerge', type: 'switch', name: '目标已存在时并进去',
              desc: '同名**文件不覆盖**，会跳过并列出来；同名目录继续往下合。'
                + '默认关闭 —— 两个目录冲突时，多数为误操作。',
              get: () => !!TD.merge,
              set: (v) => { TD.merge = v; TD.plan = null; },
            },
            {
              id: 'tidyDel', type: 'switch', name: '迁移后清除原目录',
              desc: '同卷搬是改名，原目录自然就没了，这个开关不起作用。'
                + '跨卷（移动硬盘、其他卷）为先复制、核对通过后再询问：**默认不清除**。'
                + '清走是移到废纸篓，不是 `rm` —— 反悔还能捞回来。',
              get: () => !!TD.delSource,
              set: (v) => { TD.delSource = v; TD.plan = null; },
            },
            {
              id: 'tidyPlan', type: 'static', name: '预演',
              desc: '点「预演」只读磁盘算一遍，**不动任何东西**。',
              get: () => tdPlanText(),
            },
            {
              id: 'tidyGo', type: 'action', name: '开工',
              desc: '同卷是改名（瞬间）；跨卷是先复制、逐个核对文件数和字节数，对不上就报错、原目录不动。',
              get: () => '',
              actions: [
                { label: '预演', fn: () => tdPreview() },
                { label: '开始整理', fn: () => tdGo('move') },
              ],
            },
          ],
        },
        {
          title: '仅在访达中完成迁移', rows: [
            {
              id: 'tidyRemapOnly', type: 'action', name: '把历史改到新位置',
              desc: '文件已自行迁移完成，但未同步至应用。此处仅修改账本中的路径，不改动任何文件。'
                + '**源目录仍存在时将拒绝执行** —— 两处均计为「有改动」比历史缺失更难解释。',
              get: () => '',
              actions: [{ label: '改历史', fn: () => tdGo('remap') }],
            },
          ],
        },
        {
          title: '整理记录', rows: [
            {
              id: 'tidyLog0', type: 'static', name: () => tdLogName(0),
              hidden: () => !(TD.log || [])[0],
              get: () => tdLogText(0),
            },
            {
              id: 'tidyLog1', type: 'static', name: () => tdLogName(1),
              hidden: () => !(TD.log || [])[1],
              get: () => tdLogText(1),
            },
            {
              id: 'tidyLog2', type: 'static', name: () => tdLogName(2),
              hidden: () => !(TD.log || [])[2],
              get: () => tdLogText(2),
            },
            {
              id: 'tidyLog3', type: 'static', name: () => tdLogName(3),
              hidden: () => !(TD.log || [])[3],
              get: () => tdLogText(3),
            },
            {
              id: 'tidyLog4', type: 'static', name: () => tdLogName(4),
              hidden: () => !(TD.log || [])[4],
              get: () => tdLogText(4),
            },
            {
              id: 'tidyEmpty', type: 'static', name: '暂无整理记录',
              hidden: () => !!(TD.log || []).length,
              get: () => '搬一次之后这里会多一行。文件在哪儿不重要 —— 它记的是「哪天把什么搬到了哪儿」。',
            },
            {
              id: 'tidyFile', type: 'static', name: '记录位置',
              desc: '和每日账本放在一起，跟着 `DEMONOTES_HOME` 走。',
              get: () => TD.file || '正在读…',
            },
          ],
        },
      ],
    },
    {
      id: 'board', name: '中台',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="11" width="7" height="10" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/></svg>',
      lead: '中台看板长什么样、显示哪些模块。两套模板读的是同一份数据，只是画法不同——切过去不会丢东西。'
        + '下方按模板分为两段，可直接勾选需要显示的模块，**无需先切换模板**。'
        + '（原来的「项目日历」已经搬出去，成了左栏那个独立的**项目日程**插件。）',
      reset: async () => {
        await saveConfig({
          boardTemplate: 'classic', liveRange: 30, liveFx: 'full', liveBg: true,
          liveBlocks: {}, classicBlocks: {},
          showHeat: true, showToday: true, showToken: true,
        });
        applyBoardToggles();
        applyBoardTemplate();
      },
      groups: [
        {
          title: '模板', rows: [
            {
              id: 'boardTemplate', type: 'select', name: '用哪套模板',
              desc: '**经典中台**：漏斗、项目跟进表、待办、热力，信息密度高，适合干活。'
                + '**实时交易仪表盘**：一屏看走势（时钟状态栏、大号累计、版本日线、项目网络、活跃矩阵、流水），适合「现在什么状况」。'
                + '两套读的是同一份版本线数据。'
                + '这一项不必回设置里改 —— 中台顶栏右侧那对「经典 / 仪表盘」按钮直接就能换，'
                + '两边改的是同一个键。',
              options: [
                { v: 'classic', l: '经典中台' },
                { v: 'live', l: '实时交易仪表盘' },
              ],
              get: () => boardTemplate(),
              set: async (v) => { await saveConfig({ boardTemplate: v }); applyBoardTemplate(); },
            },
          ],
        },
        {
          title: '经典中台 · 显示哪几块', rows: CLASSIC_BLOCKS.map((b) => ({
            id: 'cb_' + b.id, type: 'switch', name: b.name,
            desc: b.desc,
            get: () => classicBlockOn(b),
            set: async (v) => { await saveConfig({ classicBlocks: { [b.id]: v } }); applyBoardToggles(); },
          })),
        },
        {
          title: '实时仪表盘', rows: [
            {
              id: 'liveRange', type: 'select', name: '数据窗口',
              desc: '日线、柱状、矩阵、sparkline 都按这个天数取。天数越多，越看得出节奏；越少，越聚焦最近。',
              options: [
                { v: '14', l: '近 14 天' }, { v: '30', l: '近 30 天' },
                { v: '60', l: '近 60 天' }, { v: '90', l: '近 90 天' },
              ],
              get: () => String(liveRange()),
              set: async (v) => { await saveConfig({ liveRange: Number(v) }); applyBoardTemplate(); },
            },
            {
              id: 'liveFx', type: 'select', name: '动效强度',
              desc: '**全开**：粒子、自转、脉冲、跑马灯都动。**克制**：只留数字滚动和十字光标，不跑背景和自转（笔记本风扇会安静很多）。'
                + '**关闭**：一律静止，连时钟都只按分钟刷。系统开了「减少动态效果」时默认按克制处理。',
              options: [{ v: 'full', l: '全开' }, { v: 'calm', l: '克制' }, { v: 'off', l: '关闭' }],
              get: () => liveFx(),
              set: async (v) => { await saveConfig({ liveFx: v }); applyBoardTemplate(); },
            },
            {
              id: 'liveBg', type: 'switch', name: '网格背景 + 粒子',
              desc: '纯装饰，不承载任何数据。关掉只是少一层氛围，上面每一块的数值一个都不变。',
              get: () => liveBg(),
              set: async (v) => { await saveConfig({ liveBg: v }); applyBoardTemplate(); },
            },
          ].concat(LIVE_BLOCKS.map((b) => ({
            id: 'lb_' + b.id, type: 'switch', name: b.name,
            desc: b.desc,
            get: () => liveBlockOn(b.id),
            set: async (v) => { await saveConfig({ liveBlocks: { [b.id]: v } }); applyBoardTemplate(); },
          }))),
        },
        {
          title: '数据口径', rows: [
            {
              id: 'tplNote', type: 'static', name: '仪表盘各项数据的来源',
              desc: '所有数据均为真实值：时钟/延迟取自 `/api/state` 的实际往返，累计净行数 = 所有版本 `+新增 −删除` 之和，'
                + '日线的开高低收取自当天每一版的先后，网络节点大小 = 版本数，矩阵格子 = 那天那个项目收了几版，'
                + '流水 = 实际收版记录。数据缺失时显示 0 或「—」，不会以随机数填充画面。',
              get: () => '想核对：设置 → 中台 → 数据窗口，或直接看 `/api/series`',
            },
          ],
        },
      ],
    },
    {
      id: 'about', name: '关于',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
      lead: '版本、数据放在哪儿、现在用的是哪种监听方式。',
      groups: [
        {
          title: '软件', rows: [
            { id: 'ver', type: 'static', name: '版本', desc: 'Demonotes · AI 产出物的版本主线', get: () => settings.version },
            {
              id: 'home', type: 'static', name: '数据目录',
              desc: '所有版本档案存在这里，**绝不写进被监听的工作目录**。',
              get: () => settings.home,
              actions: [{ label: '打开', fn: () => openSys(settings.home) }],
            },
            {
              id: 'backend', type: 'static', name: '监听后端',
              desc: 'chokidar 跨平台更稳；没装依赖时回退到 Node 原生 fs.watch。',
              get: () => settings.backend,
            },
            {
              id: 'ports', type: 'static', name: '端口',
              desc: '两个端口**必须不同**：预览 iframe 要同时拿到 allow-scripts 和 allow-same-origin，同端口等于把沙箱拆了。',
              get: () => `${settings.config.appPort} / ${settings.config.previewPort}`,
            },
            {
              id: 'libStats', type: 'static', name: '版本库',
              desc: '显示已收录内容总量及占用空间。数据只增不删，「删除记录」不会动档案，「删除」才会把它移进废纸篓。',
              get: () => {
                const s = settings.stats || {};
                return `${s.projects || 0} 个项目 · ${s.versions || 0} 个版本 · ${fmtBytes(s.bytes || 0)}`;
              },
            },
          ],
        },
      ],
    },
  ];

  function allRows() {
    const out = [];
    for (const cat of SET_SCHEMA) {
      for (const g of cat.groups) for (const r of g.rows) out.push(Object.assign({}, r, { cat, group: g.title }));
    }
    return out;
  }

  function rowMatch(r, q) {
    if (!q) return true;
    // name 允许写成函数（少数设置项要带上动态数字，比如「恢复显示隐藏项（3 个）」）
    const nm = typeof r.name === 'function' ? r.name() : r.name;
    return `${nm} ${r.desc || ''} ${r.group} ${r.cat.name}`.toLowerCase().includes(q);
  }

  const optsOf = (r) => (typeof r.options === 'function' ? r.options() : r.options);

  function renderSettings() {
    if (!settings) {
      if (!setLoading) {
        setLoading = true;
        loadSettings().then(() => { setLoading = false; renderSettings(); })
          .catch(() => { setLoading = false; });
      }
      $('#setBody').innerHTML = '<div class="set-lead">读取中…</div>';
      return;
    }
    const q = setQuery.trim().toLowerCase();

    // 开机自启的开关状态不在 config.json 里（它就是磁盘上那个登录项本身），
    // 所以要单独读一次。读到之后重画一遍 —— 否则开关会先显示「关」再跳成「开」。
    // AS.at 先往后推一分钟，是为了让「正在读」这一帧不会再排一次同样的请求。
    if ((setCat === 'general' || q) && Date.now() - AS.at > 30000) {
      AS.at = Date.now() + 60000;
      autoStartLoad().then(() => { if (view === 'settings') renderSettings(); });
    }

    // 整理记录同上：它不在 config 里，是数据目录那份 tidy.json。
    // 先往后推 30 秒再请求，免得「读到 → 重画 → 读到」自转。
    if ((setCat === 'tidy' || q) && Date.now() - TD.at > 15000) {
      TD.at = Date.now() + 30000;
      tdLoad().then(() => { if (view === 'settings') renderSettings(); });
    }

    $('#setNav').innerHTML = SET_SCHEMA.map((c) => `
      <button data-cat="${c.id}" class="${(!q && c.id === setCat) ? 'on' : ''}">${c.icon || ''}<span>${escapeHtml(c.name)}</span></button>`).join('');
    $$('#setNav [data-cat]').forEach((b) => {
      b.onclick = () => { setCat = b.dataset.cat; setQuery = ''; $('#setSearch').value = ''; renderSettings(); };
    });

    // 「插件」这一类再挂一层：每个插件一行，点它滚到那张表里对应的行并闪一下。
    // 为什么只在这类下显示、而不是像 Obsidian 那样常驻：设置左栏只有 170px，
    // 常驻会把八个分类挤成两屏；而插件名在右边那张表里本来就一眼看得见。
    if (!q && setCat === 'plugins') {
      const box = document.createElement('div');
      box.className = 'set-subnav';
      box.innerHTML = PLUGINS.map((p) => `<button data-jump="${p.id}">`
        + `<span class="dot${plugOn(p.id) ? '' : ' off'}"></span>${escapeHtml(p.name)}</button>`).join('');
      $('#setNav').appendChild(box);
      $$('#setNav [data-jump]').forEach((b) => {
        b.onclick = () => {
          const row = $(`#setBody [data-row="plug:${b.dataset.jump}"]`);
          if (!row) return;
          row.scrollIntoView({ block: 'center', behavior: 'smooth' });
          row.classList.add('flash');
          setTimeout(() => row.classList.remove('flash'), 900);
        };
      });
    }

    const cats = q ? SET_SCHEMA : SET_SCHEMA.filter((c) => c.id === setCat);
    // 注意一定要走 allRows()：**只有它带上的 cat / group 才是搜索匹配要用的**。
    // 直接遍历 SET_SCHEMA.groups.rows 拿到的是没有 cat 的原始声明，
    // rowMatch 一读 r.cat.name 就会抛异常（整个右侧区域会停在上一帧）。
    const all = allRows();
    let html = '';
    const rows = [];
    for (const c of cats) {
      const groups = c.groups
        .map((g) => ({
          title: g.title,
          rows: all.filter((r) => r.cat.id === c.id && r.group === g.title && rowMatch(r, q)
            && !(typeof r.hidden === 'function' && r.hidden())),
        }))
        .filter((g) => g.rows.length);
      if (!groups.length) continue;
      html += `<div class="set-h">${escapeHtml(c.name)}</div>`
        + (c.lead ? `<div class="set-lead">${mdInline(c.lead)}</div>` : '');
      for (const g of groups) {
        html += `<div class="set-section-t">${escapeHtml(g.title)}</div>`
          + `<div class="set-card">`;
        for (const r of g.rows) {
          html += rowHtml(r, q);
          rows.push(r);
        }
        html += '</div>';
      }
    }
    if (!html) {
      html = '<div class="set-h">没有匹配的设置</div>'
        + '<div class="set-lead">换个词试试，或者清空左上角的搜索框。</div>';
    }
    $('#setBody').innerHTML = html;
    bindRows(rows);
    $('#setReset').textContent = setQuery.trim()
      ? '恢复默认设置'
      : `恢复「${(SET_SCHEMA.find((c) => c.id === setCat) || {}).name || ''}」为默认值`;
  }

  // 设置里的说明文字允许两个行内记号：**加粗** 和 `代码`。
  // 以前 desc 直接 escapeHtml，页面上就原样露出一堆星号 —— 「**它不查余额**」
  // 看上去像排版坏了。这里先转义再加标记，顺序不能反：先加标记就等于开了个注入口子。
  function mdInline(s) {
    return escapeHtml(String(s == null ? '' : s))
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function rowHtml(r, q) {
    let v = '';
    try { v = r.get(); } catch (_) { v = ''; }
    const nm = typeof r.name === 'function' ? r.name() : r.name;
    let ctl = '';
    if (r.type === 'switch') {
      ctl = `<div class="sw${v ? ' on' : ''}" data-act="sw" role="switch" tabindex="0"
             aria-checked="${!!v}" aria-label="${escapeHtml(nm)}"></div>`;
    } else if (r.type === 'plug') {
      // 「左栏」小标 + 插件开关。插件关着时左栏没有意义，所以压暗并拦住点击——
      // 但它**不跟着自动复位**：关掉插件再打开，原来那个「显示在左栏」的选择还在。
      const onRail = v && r.railGet();
      ctl = (r.plug && r.plug.rail)
        ? `<button class="railflag${onRail ? ' on' : ''}${v ? '' : ' dim'}" data-act="rail"
             title="${v ? (onRail ? '当前显示在左侧图标栏，点击可移除' : '点一下放进左侧图标栏')
              : '插件已关闭，请先启用'}">左栏</button>`
        : '';
      ctl += `<div class="sw${v ? ' on' : ''}" data-act="sw" role="switch" tabindex="0"
             aria-checked="${!!v}" aria-label="${escapeHtml(nm)}"></div>`;
    } else if (r.type === 'select') {
      ctl = `<select data-act="sel">${optsOf(r).map((o) =>
        `<option value="${escapeHtml(o.v)}"${String(o.v) === String(v) ? ' selected' : ''}>${escapeHtml(o.l)}</option>`).join('')}</select>`;
    } else if (r.type === 'number') {
      ctl = `<input type="number" data-act="num" value="${escapeHtml(v)}" min="${r.min}" max="${r.max}" step="${r.step || 1}">`
        + (r.unit ? `<span class="set-unit">${escapeHtml(r.unit)}</span>` : '');
    } else if (r.type === 'path') {
      ctl = `<input type="text" data-act="txt" value="${escapeHtml(v)}" spellcheck="false">`
        + `<button class="mini" data-act="pick">浏览</button>`;
    } else if (r.type === 'text') {
      ctl = `<input type="text" data-act="txt" value="${escapeHtml(v)}" spellcheck="false">`;
    } else if (r.type === 'swatches') {
      // 一排色块 + 一个自选。第一个是「跟随界面风格」（空值），点了就把自定义色清掉。
      const cur = String(v || '').toLowerCase();
      const ps = (r.presets || []).map((c) => String(c).toLowerCase());
      const custom = !!cur && !ps.includes(cur);
      ctl = '<div class="sws" data-act="sws">'
        + `<button class="sw-dot auto${cur ? '' : ' on'}" data-v="" title="跟随界面风格" aria-label="跟随界面风格"></button>`
        + ps.map((c) => `<button class="sw-dot${c === cur ? ' on' : ''}" data-v="${c}"`
          + ` style="--c:${c}" title="${c}" aria-label="${c}"></button>`).join('')
        + `<label class="sw-dot pick${custom ? ' on' : ''}"${custom ? ` style="--c:${escapeHtml(cur)}"` : ''}`
        + ' title="自己挑一个颜色">'
        + `<input type="color" data-act="swc" value="${escapeHtml(cur || '#5ee08a')}" aria-label="自定义强调色"></label>`
        + '</div>';
    } else if (r.type === 'action') {
      ctl = '';   // 只有右边的按钮，没有输入控件
    } else {
      ctl = `<span class="set-static">${escapeHtml(v)}</span>`;
    }
    const acts = (r.actions || []).map((a, i) => {
      const label = typeof a.label === 'function' ? a.label() : a.label;
      return `<button class="mini" data-act="extra" data-i="${i}">${escapeHtml(label)}</button>`;
    }).join('');
    return `<div class="set-row${q ? ' hl' : ''}" data-row="${escapeHtml(r.id)}">
      <div class="set-name"><div class="t">${escapeHtml(nm)}</div>
      ${r.desc ? `<div class="d">${mdInline(r.desc)}</div>` : ''}</div>
      <div class="set-ctl">${ctl}${acts}</div></div>`;
  }

  function bindRows(rows) {
    for (const r of rows) {
      const el = $(`#setBody [data-row="${r.id}"]`);
      if (!el) continue;

      const sw = el.querySelector('[data-act="sw"]');
      if (sw) {
        const flip = async () => { await r.set(!r.get()); renderSettings(); };
        sw.onclick = flip;
        // 这些开关是 role="switch" + tabindex="0"，等于对外承诺了「能用键盘操作」。
        // 之前只挂了 onclick，Tab 过去按空格毫无反应 —— 键能停在那儿却按不动，
        // 比压根不可聚焦更让人迷惑。
        sw.onkeydown = (e) => {
          if (e.key === ' ' || e.key === 'Enter' || e.key === 'Spacebar') {
            e.preventDefault();
            flip();
          }
        };
      }

      // 「左栏」小标：只管「要不要占一个图标位」，和插件开关是两条独立的设置
      const rail = el.querySelector('[data-act="rail"]');
      if (rail) rail.onclick = async (e) => {
        e.stopPropagation();
        if (!r.get()) { toast('先把这个插件打开'); return; }
        await r.railSet(!r.railGet());
        renderSettings();
      };

      const sel = el.querySelector('[data-act="sel"]');
      if (sel) sel.onchange = async () => { await r.set(sel.value); renderSettings(); };

      // 色板：点色块存色，点「自选」开系统取色器。取色器用 change 不用 input ——
      // input 是拖动过程中每一帧都触发，等于一路写盘、一路重画设置页。
      const sws = el.querySelector('[data-act="sws"]');
      if (sws) {
        sws.querySelectorAll('.sw-dot[data-v]').forEach((b) => {
          b.onclick = async () => { await r.set(b.dataset.v); renderSettings(); };
        });
        const c = sws.querySelector('[data-act="swc"]');
        if (c) c.onchange = async () => { const ok = await r.set(c.value); if (ok !== false) renderSettings(); };
      }

      const num = el.querySelector('[data-act="num"]');
      if (num) {
        const commit = async () => {
          const n = Number(num.value);
          if (!Number.isFinite(n)) return renderSettings();
          await r.set(n);
          renderSettings();
        };
        num.onchange = commit;
        num.onkeydown = (e) => { if (e.key === 'Enter') num.blur(); };
      }

      const txt = el.querySelector('[data-act="txt"]');
      if (txt) {
        const commit = async () => {
          const v = txt.value.trim();
          if (!v || v === String(r.get())) return renderSettings();
          await r.set(v);
          renderSettings();
        };
        txt.onblur = commit;
        txt.onkeydown = (e) => { if (e.key === 'Enter') txt.blur(); };
      }

      const pick = el.querySelector('[data-act="pick"]');
      if (pick) pick.onclick = async () => {
        const p = await pickFolder(r.get(), r.name);
        if (p) { await r.set(p); renderSettings(); }
      };

      el.querySelectorAll('[data-act="extra"]').forEach((b) => {
        const a = (r.actions || [])[Number(b.dataset.i)];
        if (a) b.onclick = a.fn;
      });
    }
  }

  $('#setSearch').oninput = (e) => { setQuery = e.target.value; renderSettings(); };
  $('#setReset').onclick = async () => {
    const cat = SET_SCHEMA.find((c) => c.id === setCat);
    const what = setQuery.trim() ? '所有设置' : `「${cat ? cat.name : ''}」`;
    if (!(await askConfirm(`把${what}恢复成默认值？此操作不影响已导入的项目和版本。`,
      { title: '恢复默认', okLabel: '恢复', danger: true }))) return;
    const targets = setQuery.trim() ? SET_SCHEMA : [cat].filter(Boolean);
    for (const c of targets) { if (c.reset) await c.reset(); }
    renderSettings();
    toast('已恢复默认');
  };

  // ============================================================ ⑥ 笔记区
  //
  // 日历（每天写一点）/ 数据视图（按标签状态汇总）/ 快速捕获 / 模板。
  // 四件事共用 lib/notes.js 那一层，落盘全在数据目录的 notes/ 下 ——
  // 被监听的工作目录是 agent 的地盘，这里一个字节都不往里写。

  const dnYmd = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  const DOW_CN = ['日', '一', '二', '三', '四', '五', '六'];

  const NT = {
    anchor: new Date(),        // 日历当前看的月份
    month: {},                 // 'YYYY-MM' -> { 'YYYY-MM-DD': {hasDay,chars,captures,versions} }
    day: null,                 // 当前选中的日期
    dirtyDay: null,            // 已经改动但还没落盘的日期
    dayTimer: null,
    capKind: '想法',
    // 右栏的口径。
    //   ''          按项目 · 全部扫描根（默认）
    //   '某个路径'   按项目 · 只数这个文件夹里的
    //   '__dirs__'  按目录 · 原来那棵目录树
    // 默认是**按项目**：这一栏的标题从一开始就叫「今天哪些项目有更新」，
    // 可它以前列的是目录树（分类夹 → 项目 → 下载目录 三层摊平），
    // 数字层层包含、层与层只差 14 像素，看着像统计坏了。
    scope: '',
    scopeList: null,           // 下拉选项，第一次打开时拉一次
    scopeSeq: 0,               // 连点下拉时只认最后一次
    tpl: [],
    tplSel: null,
    nv: { items: [], facets: { tags: [], statuses: [], types: [] }, sel: null, text: '', q: { tag: '', status: '', text: '' } },
  };

  // ---------------------------------------------------------- 日历

  async function loadMonth(ym) {
    if (NT.month[ym]) return NT.month[ym];
    const d = await api('/api/notes/month?ym=' + encodeURIComponent(ym));
    NT.month[ym] = (d && d.days) || {};
    return NT.month[ym];
  }

  async function renderCalendar() {
    const a = NT.anchor;
    const y = a.getFullYear(), m = a.getMonth();
    $('#calTitle').textContent = y + ' 年 ' + (m + 1) + ' 月';
    const ym = y + '-' + pad2(m + 1);
    if (!NT.day) NT.day = dnYmd(new Date());

    let days = {};
    try { days = await loadMonth(ym); } catch (e) { days = {}; }

    // 周一开头。42 格固定，避免月份切换时行数跳动。
    const lead = (new Date(y, m, 1).getDay() + 6) % 7;
    const start = new Date(y, m, 1 - lead);
    const today = dnYmd(new Date());
    let html = ['一', '二', '三', '四', '五', '六', '日']
      .map((w) => '<div class="cal-dow">' + w + '</div>').join('');
    for (let i = 0; i < 42; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const ds = dnYmd(d);
      const info = days[ds] || {};
      const cls = ['cal-cell'];
      if (d.getMonth() !== m) cls.push('out');
      if (ds === today) cls.push('today');
      if (ds === NT.day) cls.push('sel');
      const dots = [
        info.versions ? '<i class="dt-v" title="' + info.versions + ' 个版本"></i>' : '',
        // 「有改动、没收版」也要有个记号，否则一天干了活、只是没点收版，
        // 日历上就是一个干干净净的空格子，看着像什么都没干。
        info.act ? '<i class="dt-a" title="' + info.act.dirs + ' 个目录有改动（' + info.act.files + ' 个文件）"></i>' : '',
        info.hasDay ? '<i class="dt-n" title="写了日记"></i>' : '',
        info.captures ? '<i class="dt-c" title="' + info.captures + ' 条捕获"></i>' : '',
      ].join('');
      html += '<div class="' + cls.join(' ') + '" data-d="' + ds + '">' +
        '<span class="cal-num">' + d.getDate() + '</span>' +
        (dots ? '<span class="cal-dots">' + dots + '</span>' : '') +
        '</div>';
    }
    const grid = $('#calGrid');
    grid.innerHTML = html;
    grid.querySelectorAll('.cal-cell').forEach((el) => {
      el.onclick = () => openDay(el.dataset.d);
    });

    const mon = Object.keys(days).filter((k) => k.startsWith(ym));
    const vers = mon.reduce((s, k) => s + (days[k].versions || 0), 0);
    const caps = mon.reduce((s, k) => s + (days[k].captures || 0), 0);
    const wrote = mon.filter((k) => days[k].hasDay).length;
    const actDays = mon.filter((k) => days[k].act).length;
    // 这栏的主语是「哪天有项目更新」，所以更新天数排在最前面说；
    // 日记和捕获是附加项，有才提，没有就不占位。
    const bits = [actDays ? `本月 ${actDays} 天有更新` : '本月还没有更新'];
    if (vers) bits.push(`${vers} 个版本`);
    if (wrote) bits.push(`${wrote} 天写了日记`);
    if (caps) bits.push(`${caps} 条捕获`);
    $('#calSub').textContent = bits.join(' · ');

    // 文件夹下拉：进这一屏就悄悄装好（不 await，它只影响一个下拉框，
    // 挡在这里会让日历白等一次目录扫描）。装完会自己重画一次。
    loadScopeList().then(() => paintScopeTitle()).catch(() => {});
    paintScopeTitle();

    if (NT.day) await openDay(NT.day, true);
  }

  async function openDay(d, silent) {
    // 换天之前先把上一天没落盘的存掉，否则那天的字会随着 value 被覆盖而消失
    if (NT.dirtyDay && NT.dirtyDay !== d) await saveDay(false, NT.dirtyDay);
    NT.day = d;
    let info;
    try { info = await api('/api/notes/day?d=' + encodeURIComponent(d)); } catch (e) { return; }
    $('#dayTitle').textContent = d + ' 星期' + (info.weekday || DOW_CN[new Date(d.replace(/-/g, '/')).getDay()]);
    // 关键：用户可能在接口返回之前就已经在打字了（textarea 是静态的，
    // 视图一显示就能输入）。这时候再回填就是把人刚写的字抹掉。
    if (NT.dirtyDay !== d) $('#dayText').value = info.text || '';
    $('#daySaved').textContent = '';
    // 标题旁那行只报**自动检测到的东西**（版本 + 文件改动）。
    // 这栏的定位是「这天各项目有没有更新」，不是日记本——以前这里写「还没写日记」，
    // 用户看到就认定「这天什么都没记」，可下面明明躺着几十个目录的改动。
    const acts = await loadDayAct(d);
    const vers = info.work || [];
    // 这一栏的默认口径是**按项目**（`/api/folder`）：标题写的是「哪些项目有更新」。
    // 「按目录」（`__dirs__`）是退路，走原来的账本目录树。
    const rawMode = NT.scope === '__dirs__';
    const rep = rawMode ? null : await loadFolderDay(d);
    const inScopeVers = rep
      ? (rep.dir ? vers.filter((r) => r.projectPath && isInDir(r.projectPath, rep.dir)) : vers)
      : vers;
    // 统计口径只算一级：一级已经含了它的子目录，二级再算一遍就是两倍。
    // 「23 号改了 22000 个文件」这种数必须是真的，不能因为排版把账算重。
    const tops = acts.filter((x) => x.level !== 2);
    const metaBits = [];
    if (rep) {
      // 项目视图自己就有合计，别再拿目录树的数补一遍——两边口径不同（项目 vs 目录），
      // 拼在一起会出现「8 个项目 · 21765 个文件次」这种谁都对不上的句子。
      if (rep.totals.dayFiles) {
        metaBits.push(`${rep.totals.projects} 个项目动了 · ${rep.totals.dayFiles} 个文件 · ${fmtBytes(rep.totals.dayBytes)}`);
      } else {
        metaBits.push('这天没有项目在动');
      }
      if (inScopeVers.length) metaBits.push(`${inScopeVers.length} 个版本`);
    } else {
      if (vers.length) metaBits.push(`${vers.length} 个版本`);
      if (tops.length) {
        const f = tops.reduce((n, x) => n + (x.files || 0), 0);
        const by = tops.reduce((n, x) => n + (x.bytes || 0), 0);
        // 「目录」不是「项目」：这一格里的一级目录是扫描根的直接子目录
        // （`AI项目`、`生活区`），它们有的是容器、有的才是项目。混着叫
        // 会让表头的「2 个项目」和底下 19 行对不上——这是原来看起来像坏掉的地方。
        metaBits.push(`${tops.length} 个目录有改动 · ${f} 个文件 · ${fmtBytes(by)}`);
      }
    }
    if (!metaBits.length) metaBits.push('这天没有检测到更新');
    $('#dayMeta').textContent = metaBits.join(' · ');
    // 日记的状态搬到折叠条上去（它现在默认收起，标题旁不再提它）
    const dh = $('#dayDiaryHint');
    if (dh) {
      const words = (info.text || '').replace(/\s/g, '').length;
      dh.textContent = words ? `已写 ${words} 字` : '还没写';
    }
    renderDayWork(inScopeVers, acts, rep);
    paintScopeTitle();     // 「今天 / 这天」跟着选中的日期走，别在 10-23 上写「今天」
    // 捕获是另一个文件（捕获/日期.md），得单独拉一次；不拉的话这一天
    // 明明记过东西，日历里却一个字都看不见（以前就是这样）。
    await loadDayCaps(d);
    $$('#calGrid .cal-cell').forEach((el) => el.classList.toggle('sel', el.dataset.d === d));
  }

  // 当天捕获：读的是 捕获/<日期>.md，和日记是两个文件。
  // 以前只写不读（接口早就有，前端一次都没调过），所以「日历里能翻到」是句空话。
  let dayCapsSeq = 0;
  async function loadDayCaps(d) {
    const mine = ++dayCapsSeq;              // 快速连点不同日期时，只认最后一次
    let list = [];
    try {
      const r = await api('/api/notes/captures?d=' + encodeURIComponent(d));
      list = (r && r.items) || [];
    } catch (_) { list = []; }
    if (mine !== dayCapsSeq) return;
    renderDayCaps(d, list);
  }

  function renderDayCaps(d, list) {
    const box = $('#dayCapList');
    const cnt = $('#dayCapCount');
    if (!box) return;
    cnt.textContent = list.length ? list.length + ' 条' : '';
    cnt.classList.toggle('hidden', !list.length);
    if (!list.length) {
      // 空态写一行就够。原来那三行（外加一串「捕获/2026-10-23.md」的路径）在这栏里
      // 把主体列表往下挤，这一栏的主角是「哪些项目有更新」，不是「捕获怎么用」。
      box.innerHTML = '<div class="dc-empty">暂无捕获记录 · ' + CAP_HINT + ' 可随时记录一条</div>';
      return;
    }
    box.innerHTML = list.map((it) => (
      '<div class="dc-item">' +
        '<span class="dc-time">' + escapeHtml(it.time) + '</span>' +
        '<span class="dc-kind">' + escapeHtml(it.kind) + '</span>' +
        '<span class="dc-text">' + escapeHtml(it.text) + '</span>' +
      '</div>'
    )).join('');
  }

  /**
   * 某天的活动账本：这天动过哪些目录、多少文件。
   *
   * 和版本完全是两回事：版本是「手动点出来的一个存档」，账本是「文件 mtime 落在这一天」。
   * 一个人可以改一整天文件一个版本都不收——那天的日历如果没有这一块，就是一片空白，
   * 看着像「这天什么都没干」。
   *
   * 只取一级目录（level !== 2）：二级是父目录的明细，一起列会把总量算成两倍。
   */
  /**
   * 「这个文件是不是在 dir 里面」。
   *
   * 只加一条 `dir + '/'` 前缀是不够的：`/a/bc` 会被 `/a/b` 认成自己的儿子。
   * 必须卡分隔符。这里也顺手不区分大小写 —— macOS 默认大小写不敏感，
   * 后端返回的是磁盘上的真实大小写，两次请求之间用户可能改过目录名。
   */
  function isInDir(p, dir) {
    if (!p || !dir) return false;
    const a = String(p).replace(/\\/g, '/');
    const b = String(dir).replace(/\\/g, '/').replace(/\/+$/, '');
    const low = a.toLowerCase();
    const lowB = b.toLowerCase();
    return low === lowB || low.startsWith(lowB + '/');
  }

  /**
   * 右栏那个「挑个文件夹」的下拉：只拉一次，之后一直用着。
   *
   * 选项里放的是「扫描根 + 根下面够格单列一档的分类目录 + 已导入项目」，
   * 不是整棵树。四十多个一级目录全塞进下拉，等于没有选择器。
   */
  async function loadScopeList() {
    if (NT.scopeList) return NT.scopeList;
    let items = [];
    try {
      const d = await api('/api/folder/list');
      items = (d && d.items) || [];
    } catch (_) { items = []; }
    NT.scopeList = items;
    paintScopeList();
    return items;
  }

  function paintScopeList() {
    const sel = $('#dwScope');
    if (!sel) return;
    const list = (NT.scopeList || []).filter((it) => it.kind !== 'all');
    const keep = NT.scope;
    const opts = ['<option value="">按项目 · 全部</option>'];
    for (const it of list) {
      // 前缀只用来区分「这是个整棵目录」还是「这是个已经导入过的项目」。
      // 三个 WebView 里 emoji 的字重和宽度都不一样，所以用文字不用图标。
      const pre = it.kind === 'root' ? '文件夹 · ' : it.kind === 'project' ? '项目 · ' : '';
      const n = it.kind === 'group' && it.projects ? `（${it.projects} 个项目）` : '';
      opts.push('<option value="' + escapeHtml(it.path) + '">' + escapeHtml(pre + it.name + n) + '</option>');
    }
    // 目录树留作退路，挂在最后。它不是「另一种范围」，是**另一种口径**，
    // 所以文案写「按目录」，而且选了之后标题也跟着改成「哪些目录有更新」——
    // 一个叫「项目」的标题下面列一堆目录，是这个界面最早的那个毛病。
    opts.push('<option value="__dirs__">按目录（原始树）</option>');
    sel.innerHTML = opts.join('');
    const ok = keep === '__dirs__' || keep === '' || list.some((it) => it.path === keep);
    sel.value = ok ? keep : '';
    sel.classList.toggle('on', !!NT.scope && NT.scope !== '');
  }

  async function setScope(path) {
    NT.scope = path || '';
    paintScopeList();
    paintScopeTitle();
    // 换口径要重新扫一遍（全量要一秒左右），先给一行字，否则点完像没反应
    const box = $('#dayWorkList');
    if (box && NT.scope !== '__dirs__') box.innerHTML = '<div class="dw-empty">正在数…</div>';
    // 两个口径的数据源和排序都不一样，不能在前端就地筛，得整屏重画
    if (NT.day) await openDay(NT.day, true);
  }

  function paintScopeTitle() {
    const t = $('#dwHeadTitle');
    const sel = $('#dwScope');
    if (!sel) return;
    if (!t) return;
    // 翻到 10-23 时标题还写「**今天**哪些项目有更新」，那是句假话。
    // 日期就在正上方那行，这里只说「今天 / 这天」。
    const today = dnYmd(new Date());
    const day = NT.day === today ? '今天' : '这天';
    if (NT.scope === '__dirs__') {
      // 底下真是一棵树，标题就老实说「目录」，别写「项目」
      t.textContent = day + '哪些目录有更新';
      t.title = '按目录：每个目录一行，缩进的是它的子目录，数字层层包含';
      return;
    }
    if (!NT.scope) {
      t.textContent = day + '哪些项目有更新';
      t.title = '每个项目一行，数字互不包含：AI项目/健康 不会把它的子目录再算一遍';
      return;
    }
    const hit = (NT.scopeList || []).find((it) => it.path === NT.scope);
    t.textContent = (hit ? hit.name : NT.scope.split('/').pop()) + ' · 各项目工作量';
    t.title = NT.scope;
  }

  /**
   * 某个文件夹在这个日期下的「各项目干活量」。
   *
   * 为什么不在前端拿 `/api/activity` 的结果自己归并：账本只有两层
   * （扫描根的一级 / 它的下一级），而真正的项目常在第三、四层
   * （`Documents/AI项目/工具项目/demonotes`）。层级不在同一边，归并不出来。
   */
  async function loadFolderDay(day) {
    const mine = ++NT.scopeSeq;
    // scope 为空 = 全部扫描根，接口不带 dir 就走这个口径
    const q = '/api/folder?day=' + encodeURIComponent(day)
      + (NT.scope ? '&dir=' + encodeURIComponent(NT.scope) : '');
    try {
      const r = await api(q);
      if (mine !== NT.scopeSeq) return null;      // 换范围换得比返回快，丢掉过期结果
      return r;
    } catch (e) {
      if (mine !== NT.scopeSeq) return null;
      return { error: e.message, dir: NT.scope, projects: [], totals: {}, day: day };
    }
  }

  /** 文件夹视图的行：名字 + 当天文件数 / 一行小字（体量、轮次、反复改） */
  function renderFolderRows(rep) {
    const box = $('#dayWorkList');
    if (!box) return;
    if (rep.error) {
      box.innerHTML = '<div class="dw-empty">读不出来：' + escapeHtml(rep.error) + '</div>';
      return;
    }
    const rows = rep.projects || [];
    if (!rows.length) {
      box.innerHTML = '<div class="dw-empty">'
        + (rep.dir ? '这个文件夹' : '最近一周') + '没有任何文件改动。'
        + '（空文件夹、或者里面只有被忽略的文件也算这一种）</div>';
      return;
    }
    // 横条长度按这一组里的最大值归一。用当天数而不是窗口数：
    // 这一屏的主语是「这一天」，拿一周的体量当基准，今天的行会集体缩成一小截。
    const peak = rows.reduce((m, r) => Math.max(m, r.dayFiles || 0), 0) || 1;
    box.innerHTML = rows.map((r) => {
      const tip = [
        r.path,
        '当日 ' + (r.dayFiles || 0) + ' 个文件 / ' + fmtBytes(r.dayBytes || 0),
        '近一周 ' + (r.winFiles || 0) + ' 个文件 / ' + fmtBytes(r.winBytes || 0)
          + '，' + (r.activeDays || 0) + ' 天在动',
        r.tracked
          ? '文件级记录：' + r.tracked + ' 个文件共 ' + r.rounds + ' 轮，平均每个 ' + r.churn + ' 遍'
            + (r.churned ? '；其中 ' + r.churned + ' 个被来回改过' : '')
          : '文件级记录：还没攒下（软件开着的时候每半小时记一次）',
        r.agent ? 'agent：' + r.agent : '',
        r.model ? '模型：' + r.model : '',
      ].filter(Boolean).join('\n');
      const bits = [];
      if (r.winBytes) bits.push(fmtBytes(r.winBytes));
      if (r.activeDays) bits.push(r.activeDays + ' 天在动');
      // 「轮次」不能直接当「改了几遍」报出去：`rounds` 是**所有文件轮次之和**，
      // 19759 个文件各被写过一遍就是 19759，那不是「改了 19759 轮」。
      // 只有平均下来超过 1 才说明在同一个文件上反复捣鼓，那时才说「反复改」。
      if (r.tracked && r.churn > 1.05) {
        bits.push('<span class="hot">反复改 ' + r.churned + ' 个 · 平均 ' + r.churn + ' 遍</span>');
      } else if (r.tracked) {
        bits.push('均为单次修改');
      } else {
        bits.push('刚有动静');
      }
      const w = Math.max(2, Math.round(((r.dayFiles || 0) / peak) * 100));
      return '<div class="dwf" data-path="' + escapeHtml(r.path) + '"'
        + (r.registered ? ' data-pid="' + escapeHtml(r.projectId) + '"' : '')
        + ' title="' + escapeHtml(tip) + '">'
        + '<div class="dwf-top">'
        + '<span class="dwf-name">' + escapeHtml(r.rel || r.name) + '</span>'
        + '<span class="dwf-n">' + (r.dayFiles ? '<b>' + r.dayFiles + '</b> 个文件' : '—') + '</span>'
        + '</div>'
        + '<div class="dwf-meta">' + bits.join('<span>·</span>') + '</div>'
        + '<div class="dwf-bar"><i style="width:' + (r.dayFiles ? w : 0) + '%"></i></div>'
        + '</div>';
    }).join('')
      // 窗口内一点没动的项目只报个数：它们随时可能是「那天的正主」，
      // 但列出来会把有动静的几行挤到看不见（这一栏是要扫一眼的，不是要读完的）。
      + (rep.quiet ? '<div class="dwf-quiet">另有 ' + rep.quiet + ' 个项目在此期间无改动</div>' : '');

    box.querySelectorAll('.dwf[data-pid]').forEach((el) => {
      el.onclick = async () => {
        switchView('project');
        await selectProject(el.dataset.pid);
      };
    });
  }

  async function loadDayAct(d) {
    try {
      const r = await api('/api/activity?day=' + encodeURIComponent(d));
      // 二级也要拿回来：一级那行是**整个子树的总量**（它含子目录），
      // 以前嫌重复直接滤掉了，结果「项目改了 19000 个文件」后面跟着一个空，
      // 看不出劲往哪儿使了。现在按「一级 + ↳ 明细」渲染，明细用小字，
      // 一眼能看出它是「其中」而不是另算一份。
      return (r && r.items) || [];
    } catch (_) { return []; }
  }

  /**
   * 一行版本。两种视图（按目录 / 按文件夹）都要用它——同一行文字写两遍，
   * 迟早只改一处，然后两边显示的时间格式不一样（这个坑 build 48 已经付过一次）。
   */
  function rowOfVersion(r) {
    // 版本时间是 UTC ISO，slice(11,16) 取的是 UTC 的小时（东八区差 8 小时）。
    // fmtTime 走 Date 解析再取本地时分，和看板那边同一个口径。
    const hm = fmtTime(r.time);
    const c = r.counts || {};
    const delta = r.counts
      ? '<span class="c-add">+' + (c.added || 0) + '</span> <span class="c-mod">~' + (c.modified || 0) + '</span> <span class="c-del">-' + (c.removed || 0) + '</span>'
      : '<span class="dim">' + r.files + ' 个文件</span>';
    return '<div class="dw-item" data-pid="' + r.projectId + '" data-v="' + r.version + '">' +
      '<span class="dw-time">' + hm + '</span>' +
      '<span class="dw-name">' + escapeHtml(r.projectName) + '</span>' +
      '<span class="dw-ver">' + r.version + '</span>' +
      delta +
      (r.note ? '<span class="dw-note">' + escapeHtml(r.note) + '</span>' : '') +
      '</div>';
  }

  function bindVersionRows(box) {
    box.querySelectorAll('.dw-item[data-v]').forEach((el) => {
      el.onclick = async () => {
        switchView('project');
        await selectProject(el.dataset.pid);
        showVersion(el.dataset.v);
      };
    });
  }

  function renderDayWork(list, acts, rep) {
    // 选了文件夹：主体换成「那个文件夹里各项目干了多少」。
    // 版本行不丢——它带 +/- 明细，比只知道「改了几个文件」更准；
    // 但只留落在该文件夹里的（openDay 已经筛过），否则「选了 AI项目」
    // 下面还躺着别处的版本，一眼就看出没筛。
    if (rep) {
      renderFolderRows(rep);
      const vbox = $('#dayWorkList');
      if (list.length && vbox) {
        vbox.insertAdjacentHTML('beforeend',
          '<div class="dw-sub">当日在此范围内收的版本</div>' + list.map(rowOfVersion).join(''));
        bindVersionRows(vbox);
      }
      return;
    }
    const act = acts || [];
    // 一级是「这个项目今天动了多少」（含它下面的子目录），二级是「其中哪块占大头」。
    // 两个数只能有一个进总数——全加就是两倍。
    const tops = act.filter((x) => x.level !== 2);
    // 计数不再另挂徽标：标题上面那行（meta）已经报了「N 个项目有改动 · X 个文件 · Y GB」，
    // 同一个数写两遍反而吵。

    const box = $('#dayWorkList');
    if (!list.length && !tops.length) {
      box.innerHTML = '<div class="dw-empty">这一天没有检测到任何项目更新，也没有收版。</div>';
      return;
    }

    const verHtml = list.map(rowOfVersion).join('');

    // 文件改动那一组：和版本行分开写，免得「改动」被当成「一个版本」。
    // 不截断——这一栏现在是主体、自己会滚，截到 8 条等于把「我今天干了啥」掐掉一半。
    //
    // 顺序和层级都由服务端排好了（爹在前、儿子紧跟、depth 逐层 +1），前端照着画就行：
    // 层级不能在前端「按 parent 再猜一遍」，账本里混着没有 parent 的老记录，猜不准。
    const rowOf = (x) => {
      const depth = x.depth || (x.level === 2 ? 1 : 0);
      const when = fmtTime(x.lastAt);   // 别 slice：那是 UTC 的小时，本地会差 8 小时
      // 缩进台阶原来是 14px，depth1 和 depth2 只差 14 像素、`↳` 又长得一样，
      // 第三层的 `下载缓存` 看起来像第二层 `灰产数据研究` 的兄弟。
      // 现在 18px 一阶，最多画到第 4 层（再深的缩进也没意义了，只会把名字挤没）。
      const indent = depth ? ` style="margin-left:${16 + Math.min(depth - 1, 3) * 18}px"` : '';
      return '<div class="dw-item dw-act' + (depth ? ' dw-kid' : '') + '" data-path="' + escapeHtml(x.path) + '"'
        + (x.registered ? ` data-pid="${x.projectId}"` : '') + indent
        + ' title="' + escapeHtml(x.path) + '">'
        + '<span class="dw-time">' + when + '</span>'
        + '<span class="dw-name">' + (depth ? '↳ ' : '') + escapeHtml(x.name || '') + '</span>'
        + '<span class="dw-ver">' + (x.count || 1) + ' 次</span>'
        + '<span class="dim">' + x.files + ' 个文件 · ' + fmtBytes(x.bytes) + '</span>'
        + '</div>';
    };

    const actHtml = tops.length
      // 数字不再重复一遍：标题那行（meta）已经报了「N 个项目 · X 个文件 · Y GB」，
      // 这里只负责把「这一组是什么」说清楚——是版本之外扫到的文件改动。
      ? '<div class="dw-sub">' + (list.length ? '另外，扫到的文件改动' : '没有收版，下面是扫到的文件改动') + '</div>'
        + act.map(rowOf).join('')
      : '';
    box.innerHTML = verHtml + actHtml;

    bindVersionRows(box);
    // 改动行：导入过的项目能点进去，没导入的就只是个说明（title 里有完整路径）
    box.querySelectorAll('.dw-item.dw-act[data-pid]').forEach((el) => {
      el.onclick = async () => {
        switchView('project');
        await selectProject(el.dataset.pid);
      };
    });
  }

  async function saveDay(loud, dayOverride) {
    const day = dayOverride || NT.day;
    if (!day) return;
    const text = $('#dayText').value;
    try {
      const d = await api('/api/notes/day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ d: day, text }),
      });
      if (d.error) return toast(d.error);
      if (NT.dirtyDay === day) NT.dirtyDay = null;
      if (NT.day === day) {
        $('#dayMeta').textContent = '上次保存 ' + agoStr(d.updated);
        $('#daySaved').textContent = '已保存 ' + timeStr(d.updated);
      }
      delete NT.month[day.slice(0, 7)];   // 概览失效，下次渲染重拉
      if (loud) toast('已保存');
    } catch (e) { toast('保存失败：' + e.message); }
  }

  // ---------------------------------------------------------- 快速捕获

  function renderCapKinds() {
    const kinds = ['想法', '待办', '笔记', '问题'];
    $('#capKinds').innerHTML = kinds.map((k) =>
      '<button class="cap-kind' + (NT.capKind === k ? ' on' : '') + '" data-k="' + k + '">' + k + '</button>').join('');
    $('#capKinds').querySelectorAll('.cap-kind').forEach((b) => {
      b.onclick = () => {
        NT.capKind = b.dataset.k;
        renderCapKinds();
        // 选完类型把光标送回输入框：否则 Enter 落在按钮上，写了一半的字存不下去
        $('#capText').focus();
      };
    });
  }

  function openCapture() {
    renderCapKinds();
    $('#capText').value = '';
    $('#capModal').classList.remove('hidden');
    setTimeout(() => $('#capText').focus(), 30);
  }
  function closeCapture() { $('#capModal').classList.add('hidden'); }

  async function saveCapture() {
    const text = $('#capText').value.trim();
    if (!text) { toast('尚未输入内容'); return; }
    const d = await api('/api/notes/capture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, kind: NT.capKind }),
    });
    if (d.error) return toast(d.error);
    closeCapture();
    toast('已存进 ' + d.day + ' 的捕获');
    // 概览里的「N 条捕获」小圆点要跟着变；日历正开着的话右栏也得立刻多出这一条，
    // 不然刚存完什么反馈都没有，跟没存一样。
    delete NT.month[d.day.slice(0, 7)];
    if (view === 'calendar') {
      if (NT.day === d.day) await loadDayCaps(d.day);
      else await renderCalendar();
    }
  }

  // ---------------------------------------------------------- 模板

  async function openTplModal() {
    const d = await api('/api/notes/templates');
    NT.tpl = d.items || [];
    if (!NT.tpl.length) { toast('模板目录为空'); return; }
    NT.tplSel = NT.tplSel && NT.tpl.some((t) => t.name === NT.tplSel) ? NT.tplSel : NT.tpl[0].name;
    $('#tplList').innerHTML = NT.tpl.map((t) =>
      '<button class="tpl-item' + (NT.tplSel === t.name ? ' on' : '') + '" data-n="' + escapeHtml(t.name) + '">' +
      '<span class="tpl-name">' + escapeHtml(t.name) + '</span>' +
      '<span class="tpl-desc">' + escapeHtml(t.desc || '—') + '</span>' +
      '</button>').join('');
    $('#tplList').querySelectorAll('.tpl-item').forEach((b) => {
      b.onclick = () => {
        NT.tplSel = b.dataset.n;
        $('#tplList').querySelectorAll('.tpl-item').forEach((x) => x.classList.toggle('on', x === b));
      };
    });
    $('#tplTitle').value = '';
    $('#tplModal').classList.remove('hidden');
    setTimeout(() => $('#tplTitle').focus(), 30);
  }

  async function createFromTpl() {
    if (!NT.tplSel) return;
    const title = $('#tplTitle').value.trim();
    const d = await api('/api/notes/from-template', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: NT.tplSel, title }),
    });
    if (d.error) return toast(d.error);
    $('#tplModal').classList.add('hidden');
    switchView('notes');
    await loadNotesView();
    await nvOpen(d.path);
    toast('已按「' + NT.tplSel + '」新建');
  }

  // ---------------------------------------------------------- 数据视图

  async function loadNotesView() {
    const q = NT.nv.q;
    const qs = new URLSearchParams();
    if (q.tag) qs.set('tag', q.tag);
    if (q.status) qs.set('status', q.status);
    if (q.text) qs.set('text', q.text);
    let d;
    try { d = await api('/api/notes/query?' + qs.toString()); } catch (e) { d = null; }
    if (!d) return;
    NT.nv.items = d.items || [];
    NT.nv.facets = d.facets || { tags: [], statuses: [], types: [] };
    renderNvFilters(d.count, d.total);
    renderNvList();
  }

  function renderNvFilters(count, total) {
    const q = NT.nv.q;
    const statuses = NT.nv.facets.statuses || [];
    const parts = ['<button class="nv-chip' + (!q.status ? ' on' : '') + '" data-s="">全部</button>'];
    for (const s of statuses) {
      parts.push('<button class="nv-chip' + (q.status === s ? ' on' : '') + '" data-s="' + escapeHtml(s) + '">' + escapeHtml(s) + '</button>');
    }
    let html = '<div class="nv-chips">' + parts.join('') + '</div>';
    const tags = NT.nv.facets.tags || [];
    if (tags.length) {
      html += '<select id="nvTag" class="nv-tag"><option value="">全部标签</option>' +
        tags.map((t) => '<option value="' + escapeHtml(t) + '"' + (q.tag === t ? ' selected' : '') + '>' + escapeHtml(t) + '</option>').join('') +
        '</select>';
    }
    html += '<span class="nv-count">' + (count || 0) + ' / ' + (total || 0) + ' 篇</span>';
    $('#nvFilters').innerHTML = html;
    $('#nvFilters').querySelectorAll('.nv-chip').forEach((b) => {
      b.onclick = () => { NT.nv.q.status = b.dataset.s; loadNotesView(); };
    });
    const sel = $('#nvTag');
    if (sel) sel.onchange = () => { NT.nv.q.tag = sel.value; loadNotesView(); };
  }

  function renderNvList() {
    const box = $('#nvList');
    if (!NT.nv.items.length) {
      box.innerHTML = '<div class="nv-empty">暂无笔记。可点击右上角「从模板新建」创建一篇，或在日历中添加内容。</div>';
      return;
    }
    box.innerHTML = NT.nv.items.map((n) => {
      const tags = (n.tags || []).map((t) => '<span class="nv-tagpill">#' + escapeHtml(t) + '</span>').join(' ');
      const st = n.status ? '<span class="nv-status">' + escapeHtml(n.status) + '</span>' : '';
      const ty = n.type ? '<span class="nv-type">' + escapeHtml(n.type) + '</span>' : '';
      return '<div class="nv-item' + (NT.nv.sel === n.rel ? ' on' : '') + '" data-rel="' + escapeHtml(n.rel) + '">' +
        '<div class="nv-title">' + escapeHtml(n.title) + '</div>' +
        '<div class="nv-sub">' + ty + st + tags + '</div>' +
        '<div class="nv-time">' + escapeHtml(n.rel) + ' · ' + agoStr(n.updated) + '</div>' +
        '</div>';
    }).join('');
    box.querySelectorAll('.nv-item').forEach((el) => {
      el.onclick = () => nvOpen(el.dataset.rel);
    });
  }

  async function nvOpen(rel) {
    let d;
    try { d = await api('/api/notes/file?p=' + encodeURIComponent(rel)); } catch (e) { return toast('打不开：' + e.message); }
    if (d.error) return toast(d.error);
    NT.nv.sel = rel;
    NT.nv.text = d.text || '';
    $('#nveTitle').textContent = rel;
    const meta = [];
    if (d.meta && d.meta.status) meta.push('状态 ' + d.meta.status);
    if (d.meta && d.meta.tags) meta.push('标签 ' + (Array.isArray(d.meta.tags) ? d.meta.tags.join(' / ') : d.meta.tags));
    meta.push(d.updated ? '改于 ' + agoStr(d.updated) : '');
    $('#nveMeta').textContent = meta.filter(Boolean).join(' · ');
    $('#nveText').value = d.text || '';
    $('#nvEditor').classList.remove('hidden');
    renderNvList();
  }

  async function nvSave() {
    if (!NT.nv.sel) return;
    const d = await api('/api/notes/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ p: NT.nv.sel, text: $('#nveText').value }),
    });
    if (d.error) return toast(d.error);
    toast('已保存');
    await loadNotesView();
    nvOpen(NT.nv.sel);
  }

  async function nvDelete() {
    if (!NT.nv.sel) return;
    if (!(await askConfirm('删除「' + NT.nv.sel + '」？删除后无法恢复。', { title: '删除笔记', okLabel: '删除', danger: true }))) return;
    const d = await api('/api/notes/file?p=' + encodeURIComponent(NT.nv.sel), { method: 'DELETE' });
    if (d.error) return toast(d.error);
    toast('已删除');
    NT.nv.sel = null;
    $('#nvEditor').classList.add('hidden');
    $('#nveText').value = '';
    await loadNotesView();
  }

  // ---------------------------------------------------------- 回滚
  async function doRollback(v) {
    if (!current) return;
    const ok = await askConfirm(
      '将工作目录恢复到 ' + v + '？\n\n' +
      '· 恢复前会先把「现在」自动存一版，随时能再回来\n' +
      '· 仅覆盖并补回该版本包含的文件，不会删除目录中多出的内容',
      { title: '回滚到 ' + v, okLabel: '回滚', danger: true });
    if (!ok) return;
    const d = await api('/api/projects/' + current.id + '/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ v }),
    });
    if (d.error) return toast(d.error);
    let msg = '已恢复至 ' + v + '（写回 ' + d.written + ' 个文件）';
    if (d.safety) msg += '，回滚前那一版存为 ' + d.safety;
    else if (d.latest) msg += '，回滚前的状态本来就在 ' + d.latest;
    if (d.extra && d.extra.length) msg += '；目录里另有 ' + d.extra.length + ' 个该版没有的文件没动';
    toast(msg);
    await loadVersions();
    if (d.after) showVersion(d.after);
    await loadProjects();
    renderProps();
  }

  // ---------------------------------------------------------- 事件绑定

  function initNotesUI() {
    // 日历导航
    $('#calPrev').onclick = () => { NT.anchor = new Date(NT.anchor.getFullYear(), NT.anchor.getMonth() - 1, 1); renderCalendar(); };
    $('#calNext').onclick = () => { NT.anchor = new Date(NT.anchor.getFullYear(), NT.anchor.getMonth() + 1, 1); renderCalendar(); };
    $('#calToday').onclick = () => { NT.anchor = new Date(); NT.day = dnYmd(new Date()); renderCalendar(); };

    // 导出开发日志（这个插件开着才看得见，关掉时 body 上挂着 devlog-off）
    // 「这天」导的正是标题栏显示的那一天，「整月」导的是日历当前翻到的那一个月 ——
    // 两个都要跟**屏幕上看到的**对齐，用户不会去想「导出用的是哪个日期变量」。
    const expDay = $('#dayExpDay');
    if (expDay) expDay.onclick = () => {
      const d = NT.day || dnYmd(new Date());
      dlQuickExport(d, d, NT.scope === '__dirs__' ? '' : NT.scope, '当日');
    };
    const expMon = $('#dayExpMon');
    if (expMon) expMon.onclick = () => {
      const a = NT.anchor || new Date();
      const from = a.getFullYear() + '-' + pad2(a.getMonth() + 1) + '-01';
      const to = dnYmd(new Date(a.getFullYear(), a.getMonth() + 1, 0));
      dlQuickExport(from, to, NT.scope === '__dirs__' ? '' : NT.scope, '整月');
    };

    // 「挑个文件夹」——这一栏的第二个口径：从「今天哪些目录在动」
    // 换成「我说的这个文件夹里，几个项目各干了多少」。
    // 选项第一次点开才拉（要扫一遍 Documents 才认得出哪些是分类目录），
    // 所以先挂 mousedown 兜一次加载，选中时如果还没到就先用着空表。
    const scopeSel = $('#dwScope');
    if (scopeSel) {
      scopeSel.onmousedown = () => { loadScopeList(); };
      scopeSel.onchange = () => { setScope(scopeSel.value); };
    }

    $('#dayText').oninput = () => {
      NT.dirtyDay = NT.day;
      clearTimeout(NT.dayTimer);
      $('#daySaved').textContent = '正在输入…';
      const dh = $('#dayDiaryHint');
      if (dh) {
        const n = $('#dayText').value.replace(/\s/g, '').length;
        dh.textContent = n ? `已写 ${n} 字` : '未填写';
      }
      NT.dayTimer = setTimeout(() => saveDay(false), 900);
    };
    $('#daySave').onclick = () => saveDay(true);

    // 日记折叠条。这一栏的主语是「今天哪些项目有更新」，日记是附加功能，
    // 默认收起；点开才铺编辑框（顺手把光标放进去，省一次点击）。
    $('#dayDiaryToggle').onclick = () => {
      const body = $('#dayDiaryBody');
      const willOpen = body.classList.contains('hidden');
      body.classList.toggle('hidden', !willOpen);
      $('#dayDiary').classList.toggle('open', willOpen);
      if (willOpen) $('#dayText').focus();
    };

    // 捕获
    $('#capSave').onclick = saveCapture;
    $('#capClose').onclick = closeCapture;
    $('#capModal').onclick = (e) => { if (e.target.id === 'capModal') closeCapture(); };
    $('#capText').onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveCapture(); }
    };
    // 日历右栏那个「记一条」：直接唤起浮层，省得记快捷键
    $('#dayCapNew').onclick = () => openCapture();

    // 模板
    $('#nvNew').onclick = openTplModal;
    $('#tplCancel').onclick = () => $('#tplModal').classList.add('hidden');
    $('#tplModal').onclick = (e) => { if (e.target.id === 'tplModal') $('#tplCancel').click(); };
    $('#tplOk').onclick = createFromTpl;
    $('#tplTitle').onkeydown = (e) => { if (e.key === 'Enter') createFromTpl(); };

    // 数据视图
    $('#nvRefresh').onclick = () => loadNotesView();
    $('#nvSearch').oninput = (e) => {
      clearTimeout(NT.nv._t);
      NT.nv._t = setTimeout(() => { NT.nv.q.text = e.target.value.trim(); loadNotesView(); }, 300);
    };
    $('#nveSave').onclick = nvSave;
    $('#nveDelete').onclick = nvDelete;

    // 全局快捷键：
    //   ⌘/Ctrl+Shift+K  快速捕获（插件关掉时这个键也就不该有反应）
    //   Esc             关掉最上面那层浮层
    //
    // Esc 原来只认捕获浮层，档案/发布/模板/反馈都只能去追那个关闭按钮 ——
    // 手放在键盘上时很别扭，而且同一种操作有五种不同反应本来就是 bug。
    // 这里按「离用户最近的那层」从新到旧排一遍，只关一层就返回。
    const MODAL_CLOSE = {
      // 编辑器放最前面：它盖在预览上，是「最近的那一层」。
      // 走 closeEditor 而不是直接加 hidden —— 里面可能还有没保存的改动要问一句。
      editDrawer: () => closeEditor(),
      capModal:  () => closeCapture(),
      pubModal:  () => closePublish(),
      docsModal: () => $('#docsClose').click(),
      tplModal:  () => $('#tplCancel').click(),
      fbModal:   () => $('#fbClose').click(),
    };
    const MODAL_ORDER = ['editDrawer', 'capModal', 'pubModal', 'docsModal', 'tplModal', 'fbModal'];
    document.addEventListener('keydown', (e) => {
      const k = (e.key || '').toLowerCase();
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && k === 'k') {
        if (!plugOn('capture')) return;
        e.preventDefault();
        if ($('#capModal').classList.contains('hidden')) openCapture(); else closeCapture();
        return;
      }
      // 编辑器里 ⌘S 就是保存。不拦掉的话浏览器会弹「网页另存为」，
      // 而写代码的人按 ⌘S 的频率远高于按别的组合键。
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && k === 's'
        && !$('#editDrawer').classList.contains('hidden')) {
        e.preventDefault();
        saveEditFile();
        return;
      }
      if (k !== 'escape') return;
      for (const id of MODAL_ORDER) {
        const el = $('#' + id);
        if (!el || el.classList.contains('hidden')) continue;
        // 走各自的关闭函数（而不是直接加 hidden）：档案要清 docsProj、
        // 发布要把预览 iframe 复位到 about:blank（否则那页还在后台加载），
        // 绕过去会留下看不见的脏状态。
        MODAL_CLOSE[id]();
        return;
      }
    });
  }

  // ============================================================ 启动

  (async function init() {
    paintKeyHints();
    STATE = await api('/api/state');
    // 设置要在选项目之前读：「启动时打开」和「上次看的项目」都在里面
    await loadSettings();
    // 侧栏展开状态要在设置之后还原：先得知道用户有没有关掉「记住展开状态」
    loadTreeState();
    renderStatus();
    await loadProjects();
    // 模板卡片不等别的：它只依赖 /api/templates，早点画出来，右栏不至于空一块。
    loadTemplates();
    // 提示词要先读：右栏是「现在这个项目还有哪几条没做」，
    // 没有缓存时它会画成「还没提过」，看着像功能没生效。
    await loadPrompts();
    const tplBtn = $('#tplToggle');
    if (tplBtn) {
      tplBtn.onclick = () => {
        try { localStorage.setItem(TPL_KEY, tplCollapsed() ? '0' : '1'); } catch (_) {}
        renderTplBox();
      };
    }

    if (navTouched) {
      // 用户在启动过程中已经自己切过视图了，别抢回来
    } else if (settings.config.startView === 'board') {
      switchView('board');
    } else if (settings.config.startView === 'planner') {
      switchView('planner');
    } else if (projects.length) {
      // 上次那个项目可能已经被移除，那就退回第一个
      const last = settings.config.lastProjectId;
      selectProject(last && projects.some((p) => p.id === last) ? last : projects[0].id);
    } else {
      renderStage();
    }

    connectEvents();
    initNotesUI();

    // 兜底：SSE 理论上会自愈，但笔记本休眠、网络切换可能让它静默失效。
    // 30s 一次的廉价轮询只负责补数据，不承担实时性。
    setInterval(() => {
      if (view === 'board') { loadBoard(); return; }
      refreshVersions();
      // 项目视图也顺带刷一下提示词：agent 直接在文件里勾掉 `[x]`，
      // 这边不会收到任何事件，只能靠这个轮询把状态追回来。
      if (current) loadPrompts().then(() => renderPrompts());
    }, 30000);

    // 代码一变，页面自己刷一遍。
    // 服务重启不会让已经打开的窗口重新加载 DOM —— 外壳的 WKWebView、浏览器标签
    // 都还举着旧的那一份，于是「改了、重启了、按钮就是没有」，看着像没改。
    // 这里轮询后端给的代码指纹（/api/build），一变就重载；
    // 手上正开着弹窗、或编辑器里有没保存的内容时先按住，等闲下来再刷。
    (function watchBuild() {
      let cur = null;
      let hold = false;
      const busy = () => {
        // 只认「真的挂在屏幕上」的那层：页面上常年躺着 4 个 .modal 外壳
        // （发布 / 模板 / 档案 / 页内弹窗），带 .hidden 的不能算「有人在填东西」，
        // 否则这个判断恒为真，自动刷新等于从来没生效过。
        const m = [...document.querySelectorAll('.modal:not(.hidden)')]
          .find((el) => el.getBoundingClientRect().width > 0);
        if (m) return true;                                        // 弹窗开着
        const dr = $('#editDrawer');
        const dirty = $('#editDirty');
        return !!(dr && !dr.classList.contains('hidden')
          && dirty && !dirty.classList.contains('hidden'));          // 编辑器有未保存
      };
      const tick = async () => {
        let stamp = null;
        try {
          const r = await fetch('/api/build', { cache: 'no-store' });
          stamp = (await r.json()).stamp || null;
        } catch (_) { return; }        // 服务正在重启，下一轮再说
        if (!stamp) return;
        if (cur && stamp !== cur) {
          if (busy()) { hold = true; return; }
          location.reload();
          return;
        }
        if (!hold) cur = stamp;
      };
      tick();
      setInterval(tick, 3000);
    })();

    // 启动完成的标记：自动化和调试时靠它判断「现在可以操作了」，
    // 也顺手让样式表能给启动阶段加点淡入（见 style.css 的 [data-ready]）。
    document.body.dataset.ready = '1';
  })();
})();
