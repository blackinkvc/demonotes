/**
 * 项目日历 —— 中台的第三套模板（`boardTemplate: 'cal'`）。
 *
 * 一张月历。每格是那天，格里横着排「那天动过的项目」，一行一个：
 * 左边一条项目色，中间项目名，**右端一个圆圈写着当天那个项目改了几个文件**。
 *
 * 三件事和另外两套模板保持一致：
 *   1. **没有一个假数字**。全部来自 `/api/cal?month=`，没数据的格子就空着。
 *   2. 颜色只用来区分项目，不用来表示多少 —— 深浅、大小才是量的语言。
 *      （涨跌那套红绿在这里没有意义：这里没有价格。）
 *   3. 对 app.js 只有 `DNCal.mount/update/destroy/refresh/peek/markDay/colorOf`
 *      这几个口子。
 *
 * 圆圈里的数 = 当天该项目**去重后**的文件数。同一天改同一个文件三版仍然算 1，
 * 否则「改得勤」会冒充「改得多」，横条之间就没法比。口径在 store.monthCalendar 里。
 */
(function () {
  'use strict';

  // 12 色：深色底上彼此分得开，又不至于亮到抢标题。
  // 项目用哪一色由 id 的哈希决定 —— 同一个项目每次打开都是同一个颜色，换个月也不变。
  // 15 而不是 12：一个月里十个项目很常见，12 色时后五个必然撞上前面的，
  // 而横条上「颜色 = 谁」是第二识别手段（第一是名字）。再多就只能靠名字了。
  const PALETTE = [
    '#e5484d', '#5aa9e6', '#5ee08a', '#e5b567', '#b98cf0', '#4fd0c8',
    '#f08bb4', '#f0975a', '#8fc751', '#7f8cf5', '#d9c95a', '#c98be0',
    '#83a598', '#fabd2f', '#458588',
  ];

  let S = null;          // 这个模块只活一份实例
  let sse = null;

  // 横条粒度：0 大类 / 1 具体项目 / 2 具体项目 + 挂大类名。
  // 只认这三个值：`?deep=7` 这种会让服务端回「按大类」，界面却停在别的档上。
  const clampDepth = (v) => {
    const n = Number(v);
    return n === 1 || n === 2 ? n : 0;
  };
  let sseTimer = 0;

  const pad2 = (n) => String(n).padStart(2, '0');
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  /**
   * 格子里的数字要缩写。
   *
   * 以前超过 99 就写 `99+`：10-15 是 100 个文件、10-23 是 20929 个、10-24 是 109 个，
   * 三个都显示成 `99+`，量级差两百倍的格子长得一模一样。缩写以后 `100 / 21k / 109`
   * 才看得出谁重谁轻。精确值仍在 `title` 里，没丢。
   */
  const fmtCount = (n) => {
    const v = Number(n) || 0;
    if (v < 1000) return String(v);
    if (v < 10000) return (v / 1000).toFixed(1) + 'k';
    if (v < 1e6) return Math.round(v / 1000) + 'k';
    return (v / 1e6).toFixed(1) + 'M';
  };

  function hashOf(str) {
    let h = 2166136261;                    // FNV-1a，够散且不用引依赖
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  const colorOf = (id) => PALETTE[hashOf(String(id)) % PALETTE.length];

  /**
   * 给每个项目定一个颜色。
   *
   * 为什么不能只用 `hash(id) % 12`：项目一多必然撞色（生日问题，6 个项目撞的概率
   * 已经过半），而这张图上「颜色 = 哪个项目」是唯一的识别手段，撞了就等于两个项目
   * 长得一样。所以按 id 排序逐个分配，**撞了就顺延到下一个空位** ——
   * 只要项目集合不变，每次打开、翻到哪个月都是同一套颜色。
   *
   * 项目超过 15 个就不可避免地要复用颜色，那时颜色只能算「一组」，
   * 真正的区分靠横条上的名字。
   */
  function buildColors(projs) {
    const map = {};
    const used = new Set();
    const ids = (projs || []).map((p) => String(p.id)).sort();
    for (const id of ids) {
      let i = hashOf(id) % PALETTE.length;
      let guard = 0;
      while (used.has(i) && guard++ < PALETTE.length) i = (i + 1) % PALETTE.length;
      used.add(i);
      map[id] = PALETTE[i];
    }
    return map;
  }
  const colorFor = (id) => (S && S.colors && S.colors[id]) || colorOf(id);

  /**
   * 把「这个 id 是什么颜色」给外面用（右栏摊开某一天时，每行要跟格子里的横条同色）。
   *
   * 必须走这里而不是在外面重算一遍 hash：`buildColors` 遇到撞色会顺延，
   * 外面拿 `hash % N` 算出来的是「没顺延那版」，几个项目就会显示成同一个颜色 ——
   * 而颜色在这一屏上的全部作用就是区分谁是谁。
   */
  const colorOfId = (id) => colorFor(id);

  /**
   * 参与配色的一共有谁：已导入项目 + 认出来但还没导入的项目 + 压根没认成项目的目录。
   *
   * 必须放一起算，不能各算各的：`buildColors` 的全部价值就是「撞色时顺延」。
   * 只给它项目的话，目录全靠 hash 落色，几个目录撞成同一个颜色是常事（生日问题），
   * 而这张图上「颜色 = 谁」是唯一的识别手段。
   */
  const calPaletteList = (d) => (d && d.projects ? d.projects : [])
    .concat((d && d.pending) || [])
    .concat((d && d.dirs) || []);

  /**
   * 「没认成项目的目录」统一一种灰。
   *
   * 不能给它 hash 色：那等于说「它也是个项目，只是颜色不同」。身份用色系分
   * （项目 = 项目色 / 目录 = 灰），深浅只表示量——两套尺子不能混在一根轴上。
   */
  const NEUTRAL = '#8b93a1';

  /**
   * 半透明底色。
   *
   * 为什么不在 CSS 里写 `color-mix()` / `rgba(var(--pc), .16)`：前者要 Chrome 111+，
   * 后者 CSS 变量里塞不进修色器函数。这个程序同时在 macOS 的 WKWebView、
   * Windows 的 WebView2、安卓的 System WebView 里跑，三家的内核版本差得很远，
   * 用最笨的办法（JS 算好 rgba）最稳。
   */
  const rgbaOf = (hex, a) => {
    const n = parseInt(String(hex).slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  };

  const monthTitle = (m) => {
    const [y, mo] = String(m).split('-').map(Number);
    return y + ' 年 ' + mo + ' 月';
  };

  // ---------------------------------------------------------------- 数据

  async function jget(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return r.json();
  }

  async function pull() {
    if (!S) return;
    // 每次请求带一个序号。翻月翻得快的时候，上个月的响应可能比这个月的慢回来，
    // 落地之后就会把界面改回上个月 —— 表现为「点了‹，标题是 9 月，格子却是 10 月的」。
    // 只认最后一次发出的那个请求，其它的丢掉。
    const seq = ++S.seq;
    const want = S.month;
    // 缓存键要带上范围：切了「总文件夹」之后，同一个月份的旧缓存是别处的东西，
    // 拿它先画一遍等于先把错的数据摆上去。
    const ck = (S.dir || '') + '|' + want + '|d' + S.depth;
    S.loading = true;

    // 翻回看过的月份时先用缓存把它画出来，同时照样去请求最新的一份。
    // 不算「用假数据」：缓存里的就是上一次真拿到的结果，只是旧了几秒；
    // 而月历这块的读数一次要读几百个 manifest，等它回来要一秒多，
    // 每次都空着等白屏，翻月就没法用了。
    const cached = S.cache[ck];
    if (cached) {
      S.data = cached;
      S.colors = buildColors(calPaletteList(cached));
    }
    paintTop();
    paintGrid();
    try {
      const q = '/api/cal?month=' + encodeURIComponent(want)
        + (S.dir ? '&dir=' + encodeURIComponent(S.dir) : '')
        + (S.depth ? '&deep=' + S.depth : '');
      const d = await jget(q);
      if (!S || seq !== S.seq) return;
      S.data = d;
      S.colors = buildColors(calPaletteList(d));
      S.cache[ck] = d;
      S.err = null;
      // 服务端会把非法月份夹回本月，跟着它走，别让界面和实际数据不一致
      if (d && d.month && d.month !== S.month) S.month = d.month;
    } catch (e) {
      if (!S || seq !== S.seq) return;
      // 有缓存就别把已经画出来的月份擦掉，只在标题上标一句
      if (!S.cache[want]) S.err = e.message;
    }
    S.loading = false;
    paintTop();
    paintGrid();
    // 通知外面「这一屏画完了」：右栏要据此报「上次刷新 hh:mm」，
    // 也靠它在本月概要 / 悬停详情之间决定什么时候重画。插件自己不碰右栏。
    document.dispatchEvent(new CustomEvent('dn-cal-painted', {
      detail: { month: S.month, dir: S.dir, sel: S.sel || '' },
    }));
  }

  // ---------------------------------------------------------------- 组装

  function build(host) {
    host.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'pcal';
    root.innerHTML =
      '<header class="pcal-top">' +
        '<b class="pcal-title" data-k="title">—</b>' +
        '<span class="pcal-sub" data-k="sub"></span>' +
        '<div class="spacer"></div>' +
        '<span class="pcal-hint" data-k="hint">圆圈 = 当日修改的文件数</span>' +
        '<button class="pcal-btn" data-mv="-1" title="上个月">‹</button>' +
        '<button class="pcal-btn pcal-btn-today" data-today="1">今天</button>' +
        '<button class="pcal-btn" data-mv="1" title="下个月">›</button>' +
      '</header>' +
      '<div class="pcal-wd" data-k="wd"></div>' +
      '<div class="pcal-grid" data-k="grid"></div>' +
      '<footer class="pcal-foot" data-k="foot"></footer>';
    host.appendChild(root);

    S.host = host;
    S.root = root;
    S.k = {};
    root.querySelectorAll('[data-k]').forEach((n) => { S.k[n.dataset.k] = n; });
    applyBlocks();

    // 月上/下、今天
    root.querySelectorAll('[data-mv]').forEach((b) => {
      b.onclick = () => shiftMonth(Number(b.dataset.mv));
    });
    const todayBtn = root.querySelector('[data-today]');
    if (todayBtn) todayBtn.onclick = () => {
      if (!S) return;
      S.month = monthOfToday();
      S.sel = '';
      document.dispatchEvent(new CustomEvent('dn-cal-shift'));
      pull();
    };

    // 点横条 = 去那个项目；点格子空白 = 去那天的日记。
    // 具体跳到哪儿由 app.js 决定（它才知道视图和插件开关），这里只发事件。
    S.k.grid.addEventListener('click', (e) => {
      if (!S || !S.data) return;
      const bar = e.target.closest('.pcal-b');
      // 只有「真的挂在某个项目上」的横条才跳项目。账本补进来的那些（未导入目录）
      // 没有 projectId——以前这里不看 pid 一律 return，点上去就是死的，
      // 连「去那天的日历」这条退路都被吞掉了。
      if (bar && bar.dataset.pid) {
        e.stopPropagation();
        document.dispatchEvent(new CustomEvent('dn-open-project', {
          detail: { id: bar.dataset.pid },
        }));
        return;
      }
      const cell = e.target.closest('.pcal-cell');
      if (cell && cell.dataset.day && cell.dataset.out !== '1') {
        // 选中的那天要留个记号：右栏摊开的是「这一天」，格子上得看得出来是哪一格，
        // 否则翻月/刷新之后右栏在说哪天全靠记。
        S.sel = cell.dataset.day;
        markSel();
        document.dispatchEvent(new CustomEvent('dn-open-day', {
          detail: { day: cell.dataset.day },
        }));
      }
    });

    // 悬停：把「这条横条是哪天、哪个目录、动了多少」发出去，右栏据此去查文件清单。
    // 这里只发事件，不自己画 —— 右栏是 app.js 的地盘，插件不该知道它长什么样。
    // `hoverKey` 是防重：mouseover 在横条内部的 span 上会重复触发，
    // 不挡的话同一个项目一秒能发十几次，每次都去查一遍文件。
    S.k.grid.addEventListener('mouseover', (e) => {
      if (!S) return;
      const bar = e.target.closest && e.target.closest('.pcal-b');
      if (!bar) return;
      const key = bar.dataset.day + '|' + bar.dataset.root + '|' + bar.dataset.n;
      if (S.hoverKey === key) return;
      S.hoverKey = key;
      // 横条上写的是「大类 / 项目」，右栏就也得这么写 —— 两处说同一件事用一个名字。
      const up = bar.dataset.up || '';
      document.dispatchEvent(new CustomEvent('dn-bar-hover', {
        detail: {
          day: bar.dataset.day,
          name: up ? up + ' / ' + bar.dataset.n : bar.dataset.n,
          root: bar.dataset.root || '',
          files: Number(bar.dataset.files) || 0,
          versions: Number(bar.dataset.versions) || 0,
          id: bar.dataset.pid || '',
        },
      }));
    });
    S.k.grid.addEventListener('mouseout', (e) => {
      if (!S) return;
      const bar = e.target.closest && e.target.closest('.pcal-b');
      if (!bar) return;
      // 从横条移到同一格的另一条横条不算「离开」：那样会闪一下空白
      const to = e.relatedTarget && e.relatedTarget.closest
        ? e.relatedTarget.closest('.pcal-b') : null;
      if (to) return;
      S.hoverKey = '';
      document.dispatchEvent(new CustomEvent('dn-bar-out'));
    });
  }

  const monthOfToday = () => {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  };

  /**
   * 把「哪一格是选中的」画出来。
   *
   * 只 toggle class，不重画整个网格：点在格子上时如果整块重建 DOM，
   * 鼠标下面那个元素会被换掉，`click` 之后紧跟的 `mouseover` 就落空了，
   * 表现为「点一下，右栏出来了，但横条的悬停失灵了」。
   */
  function markSel() {
    if (!S || !S.k || !S.k.grid) return;
    const sel = S.sel || '';
    S.k.grid.querySelectorAll('.pcal-cell').forEach((c) => {
      c.classList.toggle('sel', !!sel && c.dataset.day === sel);
    });
  }

  function shiftMonth(delta) {
    if (!S) return;
    const [y, m] = S.month.split('-').map(Number);
    const t = new Date(y, m - 1 + delta, 1);
    S.month = t.getFullYear() + '-' + pad2(t.getMonth() + 1);
    // 翻到别的月份，选中的那天不在这张图上：留着它，右栏会在说一个屏幕上看不见的日期。
    S.sel = '';
    document.dispatchEvent(new CustomEvent('dn-cal-shift'));
    pull();
  }

  // ---------------------------------------------------------------- 顶部

  function paintTop() {
    if (!S || !S.root) return;
    const k = S.k;
    k.title.textContent = monthTitle(S.month);

    const d = S.data;
    // 数据还没到、或者到的还是上个月的那份（正在翻月）：别把上个月的合计
    // 挂在这个月的标题下面，那是在骗人。
    const stale = !d || d.month !== S.month;
    if (S.err) {
      k.sub.textContent = '读取失败：' + S.err;
      k.sub.classList.add('bad');
    } else if (stale || S.loading) {
      k.sub.textContent = '读取中…';
      k.sub.classList.remove('bad');
    } else {
      k.sub.classList.remove('bad');
      const days = d.days || {};
      let files = 0, vs = 0, activeDays = 0;
      for (const day of Object.keys(days)) {
        let hit = false;
        for (const p of days[day]) { files += p.files; vs += p.versions; hit = true; }
        if (hit) activeDays++;
      }
      // 「合计」按天相加：同一天里两个项目各改一个文件就算两块，这里不做跨项目去重 ——
      // 去重会把「同一天好几个项目都在动」这件事抹掉，而那正是这张图想说的。
      // 项目分两档报：导入过的、认出来但没导入的。混成一个数没人看得出该管谁；
      // 认成项目根的和压根不是项目的目录也要分开（后者根本不算项目）。
      const pendN = (d.pending || []).length;
      const dirN = (d.dirs || []).length;
      k.sub.textContent = (d.projects || []).length + pendN + ' 个项目'
        + (pendN ? '（' + pendN + ' 个未导入）' : '')
        + (dirN ? ' + ' + dirN + ' 个目录' : '')
        + ' · ' + activeDays + ' 天有变更 · ' + vs + ' 版 · 合计 ' + files + ' 个文件次';
    }

    // 一周从哪天起
    const order = S.weekStart === 'sun'
      ? ['日', '一', '二', '三', '四', '五', '六']
      : ['一', '二', '三', '四', '五', '六', '日'];
    k.wd.innerHTML = order.map((w) => '<span>' + w + '</span>').join('');
  }

  // ---------------------------------------------------------------- 月历

  /**
   * 一格能放几条横条。
   *
   * 单行模式就是设置里那个数（默认 4）。「两级」模式每条两行，同样一格放不下了，
   * 就按**格子有多高**倒算。
   *
   * 高度优先量上一轮画好的格子（CSS grid 的 `1fr`，行高只跟窗口有关）；
   * 首屏还没有格子时就拿网格总高除以周数 —— 那条路在数据回来之前也算得准，
   * 否则第一版会先摆 4 条、被 overflow 悄悄裁掉半条。
   */
  function fitBars(rows) {
    const want = S.maxBars || 4;
    if (S.depth !== 2) return want;
    const grid = S.k.grid;
    if (!grid) return want;
    let h = 0;
    const cell = grid.querySelector('.pcal-cell');
    if (cell) h = cell.clientHeight;
    else if (rows > 0) h = (grid.clientHeight - 1) / rows - 1;   // 减掉网格 1px 的沟
    if (!h) return Math.min(want, 3);
    // 23 = 一条两级横条（两行小字 + 间距）；34 = 日期那行 + 格子内边距
    const fit = Math.floor((h - 34) / 23);
    return Math.max(1, Math.min(want, fit || 1));
  }

  function paintGrid() {
    if (!S || !S.root) return;
    const d = S.data;
    if (!d || d.month !== S.month) {
      // 翻月的中途：先把旧格子清掉，不然会出现「9 月的标题配 10 月的格子」
      S.k.grid.innerHTML = '<div class="pcal-empty">'
        + (S.err ? '读取失败' : '读取中…') + '</div>';
      return;
    }

    const [y, mo] = String(d.month).split('-').map(Number);
    const first = new Date(y, mo - 1, 1);
    paintCells(y, mo, first);
  }

  /**
   * 把一个月铺成 7 列的格子。
   *
   * 前后补上个月/下个月的天数，只为了让第 1 天落在正确的星期几下面。
   * 那些格子**故意不画横条**：数据只按请求的那个月取，硬画会显示成「那天没动静」，
   * 这是错的 —— 上个月到底动了没有，得翻过去才知道。所以它们只是占位，颜色也压暗。
   */
  function paintCells(y, mo, first) {
    const d = S.data;
    const daysInMonth = new Date(y, mo, 0).getDate();
    const lead = S.weekStart === 'sun'
      ? first.getDay()
      : (first.getDay() + 6) % 7;
    const cells = [];

    for (let i = lead; i > 0; i--) {
      const dt = new Date(y, mo - 1, 1 - i);
      cells.push({ out: 1, day: dayKey(dt), n: dt.getDate() });
    }
    for (let n = 1; n <= daysInMonth; n++) {
      const key = d.month + '-' + pad2(n);
      cells.push({ out: 0, day: key, n, list: (d.days && d.days[key]) || [] });
    }
    while (cells.length % 7) {
      const last = cells[cells.length - 1];
      const dt = new Date(last.day + 'T00:00:00');
      dt.setDate(dt.getDate() + 1);
      cells.push({ out: 1, day: dayKey(dt), n: dt.getDate() });
    }

    // 「两级」模式下横条是两行（大类在上、项目在下），比单行高，一格就放不下原来那么多了。
    // 所以条数按格子高度倒算（`fitBars`）—— 少放一条还有「+N」兜着，
    // 多放一条就是被 overflow 静默裁掉，那才是真的丢东西。
    const room = fitBars(Math.ceil(cells.length / 7));

    const html = cells.map((c) => {
      const isToday = c.day === d.today;
      const list = c.list || [];
      // 两级模式里「+N」自己也要占一行，所以放不下时**让出一条**给它。
      // 宁可少画一条横条，也别出现「有 6 个项目、界面上只有 3 条且不提还有 3 个」。
      const shown = S.depth !== 2 || list.length <= room
        ? list.slice(0, room)
        : list.slice(0, Math.max(1, room - 1));
      const rest = list.length - shown.length;

      // 那天一共改了多少文件（各项目相加）—— 格子右上角给个总数，
      // 扫一眼就知道哪几天最重，不用一条条看圆圈。
      const dayTotal = list.reduce((s, p) => s + p.files, 0);

      const bars = shown.map((p) => {
        // 身份看 kind：认成项目根的给项目色，没认成项目的目录统一灰。
        const isDir = p.kind === 'dir';
        const col = isDir ? NEUTRAL : colorFor(p.id);
        // 两种来源，说法必须不同：版本带 +/~/- 明细，自动检测只数得出「改了几个文件」。
        // 把检测行也写成「0 版（+0 ~0 −0）」等于凭空造了三个零。
        // 没导入的横条额外给一行路径：目录名常常不说明自己在哪
        // （`AI项目/项目` 的 bar 上只写「项目」，看着像个分类词而不是一个地方）。
        const where = p.path ? '\n' + p.path : '';
        // 「两级」模式下 `up` 是它所属的大类。名字里也带上，否则悬停看到的是
        // `某投放项目…`，而横条上写的是 `行业研究 / 某投放项目…`，两边对不上。
        const full = p.up ? p.up + ' / ' + p.name : p.name;
        const tip = p.act
          ? full + '：' + p.files + ' 个文件（自动检测，当日无收版）' + where
          : full + '：' + p.files + ' 个文件 / ' + p.versions + ' 版'
            + '（+' + p.added + ' ~' + p.modified + ' −' + p.removed + '）';
        // 有 path 的是「还没导入」：点它不能跳项目（没有那个 id），
        // 所以不挂 data-pid —— 事件会落到格子上，变成「去那天的日历」。
        const pid = (p.id && !p.path) ? ' data-pid="' + esc(p.id) + '"' : '';
        // 右栏那个「改动简介」要靠这几项去查「这天这里具体动了什么文件」。
        // 版本行没有 path，但服务端补了 root，两者取其一。
        const root = p.root || p.path || '';
        return '<div class="pcal-b' + (S.depth === 2 ? ' two' : '') + '"'
          + ' style="--pc:' + col + ';--pcbg:' + rgbaOf(col, 0.16) + '"'
          + pid + (p.act ? ' data-act="1"' : '')
          + ' data-day="' + esc(c.day) + '" data-n="' + esc(p.name) + '"'
          + (p.up ? ' data-up="' + esc(p.up) + '"' : '')
          + ' data-root="' + esc(root) + '" data-files="' + (p.files || 0) + '"'
          + ' data-versions="' + (p.versions || 0) + '"'
          + ' title="' + esc(tip) + '">'
          // 两级都看得见：大类一行小字在上、项目名在下。
          // **不做成一行 `大类 / 项目`**：一格只有一百来像素，两个名字挤一行，
          // 结果是两边都只剩「行业研… 意大利…」，谁也认不出。
          + '<div class="pcal-b-txt">'
          + (p.up ? '<i class="pcal-b-up">' + esc(p.up) + '</i>' : '')
          + '<span class="pcal-b-n">' + esc(p.name) + '</span>'
          + '</div>'
          + '<b class="pcal-b-v">' + fmtCount(p.files) + '</b>'
          + '</div>';
      }).join('');

      return '<div class="pcal-cell' + (c.out ? ' out' : '') + (isToday ? ' today' : '')
        + (S.sel === c.day ? ' sel' : '')
        + '" data-day="' + c.day + '" data-out="' + (c.out ? 1 : 0) + '">'
        + '<div class="pcal-cd"><b>' + c.n + '</b>'
        + (isToday ? '<i class="pcal-now">今</i>' : '')
        + (dayTotal ? '<span class="pcal-sum">' + fmtCount(dayTotal) + '</span>' : '')
        + '</div>'
        + '<div class="pcal-bars">' + bars
        + (rest > 0 ? '<div class="pcal-more">+' + rest + '</div>' : '')
        + '</div></div>';
    }).join('');

    S.k.grid.innerHTML = html;
    paintFoot(d);
  }

  function dayKey(dt) {
    return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
  }

  // ---------------------------------------------------------------- 图例

  function paintFoot(d) {
    const k = S.k.foot;
    if (!k) return;
    // 图例只解释「这个月真出现在格子里的东西」。
    // 以前只列 versions > 0 的项目——账本行一进来，那些横条就会变成「有颜色、没名字」。
    const used = new Set();
    const upOf = new Map();      // id → 大类名（只在「两级」模式下有）
    for (const day of Object.keys(d.days || {})) {
      for (const x of d.days[day]) {
        used.add(x.id);
        if (x.up) upOf.set(x.id, x.up);
      }
    }
    const upTag = (id) => (upOf.get(id) ? '<i class="pcal-lg-up">' + esc(upOf.get(id)) + '</i>' : '');
    const proj = (d.projects || []).filter((p) => used.has(p.id)).slice(0, 12);
    // 未导入的项目按当月工作量排序，只放前 6 个：一个月十几个项目时，
    // 逐个列一遍每个还挂个「未导入」，图例会占满两行、把项目名本身挤没。
    const pendAll = (d.pending || []).filter((p) => used.has(p.id));
    const pend = pendAll.slice(0, 6);
    const pendRest = pendAll.length - pend.length;
    // 「没认成项目的目录」合并成一条：以前每个目录各印一遍「未导入」，
    // 一个月能看到七个一模一样的小标签，把真正要读的项目名挤没了。
    const dirN = (d.dirs || []).filter((p) => used.has(p.id)).length;
    if (!proj.length && !pend.length && !dirN) {
      k.innerHTML = '<span class="pcal-dim">本月暂无版本，也未检测到文件改动。</span>';
      return;
    }
    k.innerHTML = proj.map((p) =>
      '<span class="pcal-lg"><i style="background:' + colorFor(p.id) + '"></i>'
        + upTag(p.id) + esc(p.name) + '</span>'
    ).join('') + pend.map((p) =>
      '<span class="pcal-lg"><i style="background:' + colorFor(p.id) + '"></i>'
        + (p.up ? '<i class="pcal-lg-up">' + esc(p.up) + '</i>' : '') + esc(p.name)
        + '<em class="pcal-tag">未导入</em></span>'
    ).join('') + (pendRest
      ? '<span class="pcal-dim">另有 ' + pendRest + ' 个未导入项目</span>'
      : '') + (dirN
      ? '<span class="pcal-lg"><i style="background:' + NEUTRAL + '"></i>' + dirN
        + ' 个其他目录<em class="pcal-tag">未导入</em></span>'
      : '')
      + '<span class="pcal-dim">点击横条打开项目，点击格子在右栏展开当日</span>';
  }

  // ---------------------------------------------------------------- 显示哪几块

  // 用 display 而不是加 class：.pcal-hint 在窄屏媒体查询里本来就是 display:none，
  // 加 class 会和那条规则打架（谁 !important 谁赢），内联写死反而干净。
  function applyBlocks() {
    if (!S || !S.k) return;
    const b = S.blocks || {};
    const show = (key, on) => { if (S.k[key]) S.k[key].style.display = on ? '' : 'none'; };
    show('sub', b.sub !== false);
    show('hint', b.hint !== false);
    show('foot', b.legend !== false);
  }

  // ---------------------------------------------------------------- 对外

  const api = {
    mount(root, opts) {
      const o = opts || {};
      if (S) api.destroy();
      const bk = o.blocks || {};
      S = {
        host: root,
        month: o.month || monthOfToday(),
        dir: o.dir ? String(o.dir) : '',
        // 横条的粒度：0 = 按大类目录，1 = 再往里一层（`行业研究` 底下的具体项目），
        // 2 = 和 1 同一套分组，但每根前面写上大类（两级都看得见）。
        // 这是**服务端**的口径（`?deep=`）：前端只负责原样传下去。
        depth: clampDepth(o.depth),
        maxBars: Math.min(8, Math.max(1, Number(o.maxBars) || 4)),
        weekStart: o.weekStart === 'sun' ? 'sun' : 'mon',
        blocks: { sub: bk.sub !== false, hint: bk.hint !== false, legend: bk.legend !== false },
        data: null, err: null, loading: false, seq: 0, colors: {}, cache: {}, hoverKey: '',
        // 选中的那一天（右栏正摊开的那天）。空 = 没选，右栏显示本月概要。
        sel: '',
      };
      build(root);
      paintTop();
      paintGrid();
      pull();
      // 收一版就刷一次（只刷正在看的那个月）。防抖 700ms，和仪表盘一个口径。
      try {
        sse = new EventSource('/api/events');
        sse.addEventListener('snapshot', () => {
          clearTimeout(sseTimer);
          sseTimer = setTimeout(() => { if (S) pull(); }, 700);
        });
      } catch (_) { sse = null; }
      return api;
    },

    update(opts) {
      const o = opts || {};
      if (!S) return api;
      let need = false;
      const max = Math.min(8, Math.max(1, Number(o.maxBars) || S.maxBars));
      if (max !== S.maxBars) { S.maxBars = max; need = true; }
      const ws = o.weekStart === 'sun' ? 'sun' : 'mon';
      if (ws !== S.weekStart) { S.weekStart = ws; need = true; paintTop(); }
      // 换了「总文件夹」就整份重取：范围是服务端算的，前端筛不出来。
      if (o.dir !== undefined && (o.dir ? String(o.dir) : '') !== S.dir) {
        S.dir = o.dir ? String(o.dir) : '';
        S.cache = {};
        S.data = null;
        pull();
        return api;
      }
      // 换了粒度同理：大类 / 具体项目是两套归属，缓存里的那些条不能拿来先画。
      // 1 → 2 只差标签，但仍要重取：前端拿到的 row 里有没有 `up` 是服务端决定的。
      if (o.depth !== undefined && clampDepth(o.depth) !== S.depth) {
        S.depth = clampDepth(o.depth);
        S.cache = {};
        S.data = null;
        pull();
        return api;
      }
      if (o.blocks) {
        const bk = o.blocks;
        const next = { sub: bk.sub !== false, hint: bk.hint !== false, legend: bk.legend !== false };
        const changed = ['sub', 'hint', 'legend'].some((k) => next[k] !== S.blocks[k]);
        if (changed) { S.blocks = next; applyBlocks(); }
      }
      if (o.month && o.month !== S.month) { S.month = o.month; pull(); return api; }
      if (need) paintGrid();
      return api;
    },

    destroy() {
      clearTimeout(sseTimer);
      sseTimer = 0;
      if (sse) { try { sse.close(); } catch (_) {} }
      sse = null;
      if (S && S.host) S.host.innerHTML = '';
      S = null;
      return api;
    },

    // `force` = 把缓存整份丢掉再拉。规则面板改了「什么算一个项目」之后要这么来一下：
    // 缓存键里只有 范围|月份|粒度，规则变了它看不出来，会先把旧分组画上去再换，看着像没生效。
    refresh(force) {
      if (force && S) { S.cache = {}; S.data = null; }
      return pull();
    },

    /** 右栏切回本月概要时把格子的选中态擦掉；给一个空 day 就是取消选中。 */
    markDay(day) {
      if (!S) return api;
      S.sel = day ? String(day) : '';
      markSel();
      return api;
    },

    /** 「这个 id 是什么颜色」—— 右栏摊开某一天时，每行要和格子里的横条同色。 */
    colorOf(id) { return colorOfId(id); },

    /** 给外面看一眼当前状态（右栏画「本月概要」要用）。只读，不返回内部对象。 */
    peek() {
      if (!S) return null;
      return { month: S.month, dir: S.dir, depth: S.depth, loading: S.loading, data: S.data, sel: S.sel };
    },
  };

  window.DNCal = api;
})();
