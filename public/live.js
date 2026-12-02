/**
 * 实时交易仪表盘（Live Trading Dashboard）—— 中台的第二套模板。
 *
 * 为什么单独一个文件：这套东西有 canvas 动画、有自己的一套刷新节奏，
 * 塞进 app.js（已经 4600+ 行）只会让「改看板」变成「改一整个文件」。
 * 它对 app.js 只有一个接口：DNLive.mount(el, opts) / DNLive.update(opts) / DNLive.destroy()。
 * 数据由它自己去拉（/api/board、/api/series、/api/state），app.js 不用管。
 *
 * 一条硬规矩：**这里没有一个假数字**。
 * 每一块都能指回真实来源，缺数据就显示 0 或「—」，绝不用随机数把画面填满。
 * 具体对应关系见每块函数头上的注释。
 */
(function () {
  'use strict';

  const RED = '#e5484d';      // 涨 —— 中国习惯红涨
  const GREEN = '#20a06a';    // 跌
  const GRID = 'rgba(255,255,255,.06)';

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const pad2 = (n) => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const fmtInt = (n) => (n == null || !isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US'));
  const fmtSigned = (n) => (n > 0 ? '+' : '') + fmtInt(n);

  let S = null;            // 实例状态：挂在 window 上没有意义，整个模块闭包里只存一份
  let raf = 0;
  let timers = [];
  let sse = null;
  let ro = null;

  // ---------------------------------------------------------------- 数据

  async function jget(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return r.json();
  }

  /**
   * 拉一次全部数据。
   *
   * 三个接口各管一块，谁也不等谁：
   *   /api/board  —— 现在的样子（项目、漏斗、待办、流水）
   *   /api/series —— 这几十天怎么走过来的（K 线、柱状、矩阵、sparkline）
   *   /api/state  —— 软件自己（版本、端口、后端），状态栏用
   * 任何一块失败都不该让整张图白掉，所以分开 catch。
   */
  async function pull() {
    if (!S) return;
    const out = { ok: 0, fail: 0 };
    const one = async (url, key, fn) => {
      try { fn(await jget(url)); out.ok++; } catch (e) { out.fail++; if (S) S['err_' + key] = e.message; }
    };
    await Promise.all([
      one('/api/board', 'board', (d) => { S.board = d; }),
      one('/api/series?days=' + S.range, 'series', (d) => { S.series = d; }),
      one('/api/state', 'state', (d) => { S.state = d; }),
      one('/api/prompts', 'prompts', (d) => { S.prompts = (d && d.items) || []; }),
    ]);
    if (!S) return;
    S.connected = out.fail === 0;
    S.pulledAt = Date.now();
    renderAll();
  }

  /** 单独测一次往返延迟：状态栏那个 ms 必须是真量出来的，不是编的 */
  async function ping() {
    if (!S) return;
    const t0 = performance.now();
    try {
      await fetch('/api/state', { cache: 'no-store' });
      if (S) S.latency = Math.round(performance.now() - t0);
    } catch (_) {
      if (S) S.latency = null;
    }
    paintTop();
  }

  // ---------------------------------------------------------------- 组装

  function build(host) {
    host.innerHTML = '';
    // 真正的外框是 .lv：host 只是「放它的位置」。
    // 早先把 dataset.fx 写在 host 上，CSS 里 .lv[data-fx] 一条都没命中，
    // 动效档位形同虚设 —— 所以这里多一层，别图省事。
    const root = el('div', 'lv');
    root.dataset.fx = S.fx;
    root.dataset.bg = S.bg ? 'on' : 'off';
    host.appendChild(root);

    const bg = el('canvas', 'lv-bg');
    root.appendChild(bg);

    // ① 顶部状态栏
    const top = el('header', 'lv-top');
    top.innerHTML =
      '<span class="lv-led"></span>' +
      '<b class="lv-bot">DEMONOTES</b>' +
      '<span class="lv-flag" data-live="1">LIVE</span>' +
      '<span class="lv-clock" data-k="clock">--:--:--</span>' +
      '<span class="lv-utc" data-k="utc">UTC --:--:--</span>' +
      '<span class="lv-scan"></span>' +
      '<div class="spacer"></div>' +
      '<span class="lv-chip" data-k="lat">— ms</span>' +
      '<span class="lv-chip" data-k="ver">v—</span>';
    root.appendChild(top);

    const body = el('div', 'lv-body');
    const left = el('div', 'lv-left');
    const side = el('aside', 'lv-side');
    body.appendChild(left);
    body.appendChild(side);
    root.appendChild(body);

    // ② 大号盈亏
    const hero = el('section', 'lv-hero');
    hero.innerHTML =
      '<div class="lv-hero-k">产物文件总数 <i>所有项目当前快照文件数之和</i></div>' +
      '<div class="lv-hero-v" data-k="pnl">0</div>' +
      '<div class="lv-hero-sub" data-k="pnlsub">—</div>';
    left.appendChild(hero);

    // ③ 主图
    const chart = el('section', 'lv-panel lv-chart');
    chart.innerHTML =
      '<div class="lv-ph"><span>版本日线</span>' +
      '<span class="lv-ph-note">每根柱线 = 一天 · 数值 = 产物文件总数</span>' +
      '<div class="spacer"></div>' +
      '<span class="lv-lg"><i style="background:#e5b567"></i>MA5</span>' +
      '<span class="lv-lg"><i style="background:#5aa9e6"></i>MA10</span></div>' +
      '<canvas class="lv-cv"></canvas><div class="lv-tip" data-k="tip"></div>';
    left.appendChild(chart);

    // ⑥ 柱状图
    const vol = el('section', 'lv-panel lv-vol');
    vol.innerHTML = '<div class="lv-ph"><span>每日收版</span>' +
      '<span class="lv-ph-note" data-k="volnote">按日累计，悬停查看明细</span></div>' +
      '<div class="lv-bars" data-k="bars"></div>';
    left.appendChild(vol);

    const bottom = el('div', 'lv-bottom');

    // ④ 球状网络
    const net = el('section', 'lv-panel lv-net');
    net.innerHTML = '<div class="lv-ph"><span>项目网络</span>' +
      '<span class="lv-ph-note">节点 = 项目，大小 = 版本数，弧线 = 近期收版流向中台</span></div>' +
      '<canvas class="lv-cv" data-k="netcv"></canvas>';
    bottom.appendChild(net);

    // ⑤ 矩阵
    const mx = el('section', 'lv-panel lv-mx');
    mx.innerHTML = '<div class="lv-ph"><span>活跃矩阵</span>' +
      '<span class="lv-ph-note">行 = 项目，列 = 日，越亮表示当日收版越多</span></div>' +
      '<div class="lv-mxwrap" data-k="matrix"></div>';
    bottom.appendChild(mx);

    left.appendChild(bottom);

    // ⑦ 右侧面板
    side.innerHTML =
      '<div class="lv-gauge" data-k="gauges"></div>' +
      '<div class="lv-stat" data-k="spark"></div>' +
      '<div class="lv-kv" data-k="kvs"></div>' +
      '<div class="lv-rank" data-k="rank"></div>';
    // 注意：**不要** root.appendChild(side)。appendChild 是「移动」不是「复制」，
    // 早先多写这一句就把侧栏从 .lv-body 里搬到了最外层，于是它掉到整块图下面去了。

    // ⑧ 底部流水
    const tape = el('footer', 'lv-tape');
    tape.innerHTML = '<span class="lv-tape-tag">流水</span>' +
      '<div class="lv-tape-win"><div class="lv-tape-track" data-k="tape"></div></div>';
    root.appendChild(tape);

    S.host = host;
    S.dom = {
      root, bg, top, hero, chart, vol, net, mx, side, tape,
      cv: chart.querySelector('.lv-cv'),
      netcv: net.querySelector('canvas'),
    };
    S.dom.k = {};
    root.querySelectorAll('[data-k]').forEach((n) => { S.dom.k[n.dataset.k] = n; });
    S.dom.k.netcv = S.dom.netcv;

    bindChartHover();
    startBg();
  }

  // ---------------------------------------------------------------- 渲染总入口

  function renderAll() {
    if (!S || !S.dom) return;
    paintTop();
    paintHero();
    paintChart();
    paintBars();
    paintMatrix();
    paintSide();
    paintTape();
    startNet();
  }

  // ① 顶部 -------------------------------------------------------------
  function paintTop() {
    if (!S || !S.dom) return;
    const k = S.dom.k;
    const live = S.connected;
    const f = S.dom.top.querySelector('[data-live]');
    if (f) {
      f.textContent = live ? 'LIVE' : 'OFFLINE';
      f.classList.toggle('off', !live);
    }
    S.dom.top.classList.toggle('off', !live);
    k.lat.textContent = S.latency == null ? '— ms' : S.latency + ' ms';
    k.lat.classList.toggle('warn', S.latency != null && S.latency > 120);
    const v = (S.state && S.state.version) || '—';
    k.ver.textContent = 'v' + v;
  }

  function tickClock() {
    if (!S || !S.dom) return;
    const now = new Date();
    const k = S.dom.k;
    if (!k.clock) return;
    k.clock.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    k.utc.textContent = `UTC ${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}:${pad2(now.getUTCSeconds())}`;
  }

  // ② 大号数字 ---------------------------------------------------------
  // 数据来源：/api/series 的 totals.files（窗口最后一天收盘时的产物文件总数）
  function paintHero() {
    if (!S || !S.dom) return;
    const k = S.dom.k;
    const t = (S.series && S.series.totals) || { files: 0, versions: 0 };
    const days = (S.series && S.series.days) || [];
    const target = t.files || 0;
    const from = S.lastNet == null ? 0 : S.lastNet;
    const elv = k.pnl;
    const dur = S.fx === 'off' ? 0 : 620;
    const t0 = performance.now();

    // 数字滚动：从上一版的值滚到新值，不是每次从 0 重来（那样每次刷新都像重新加载）
    const step = (now) => {
      if (!S) return;
      const p = dur ? clamp((now - t0) / dur, 0, 1) : 1;
      const ease = 1 - Math.pow(1 - p, 3);
      const v = Math.round(from + (target - from) * ease);
      elv.textContent = fmtInt(v);
      elv.classList.toggle('up', v >= from);
      elv.classList.toggle('down', v < from);
      if (p < 1) requestAnimationFrame(step);
    };
    if (dur) requestAnimationFrame(step); else step(performance.now());

    // 涨跌闪色：真变了才闪，没变就别闪（闪了就说明有变化，闪了却没变是骗人）
    if (S.lastNet != null && target !== S.lastNet) {
      elv.classList.remove('flash');
      void elv.offsetWidth;
      elv.classList.add('flash');
    }
    S.lastNet = target;

    // 窗口内净增 = 最后一天收盘 − 第一天开盘
    const first = days[0];
    const delta = first ? target - (first.files ? first.files.open : target) : 0;
    const wk = (S.board && S.board.stats && S.board.stats.week) || { now: 0, prev: 0 };
    const pct = wk.prev ? Math.round(((wk.now - wk.prev) / wk.prev) * 100) : null;
    k.pnlsub.innerHTML =
      `<span class="${delta >= 0 ? 'up' : 'down'}">窗口内 ${fmtSigned(delta)} 个文件</span>` +
      `<span>近 7 天收版 <b>${wk.now}</b></span>` +
      `<span>上周 <b>${wk.prev}</b></span>` +
      `<span class="${wk.now >= wk.prev ? 'up' : 'down'}">${pct == null ? '—' : (pct > 0 ? '+' : '') + pct + '%'}</span>` +
      `<span class="dim">窗口 ${S.range} 天 · 共 ${t.versions || 0} 版</span>`;
  }

  // ③ 主图（日线 + MA + 十字光标） --------------------------------------
  //
  // 「价」= **产物文件总数**（每个项目当前快照里的文件数相加）。
  // 为什么不是行数：changed.counts 存的是「这一版新增/修改/删除了几个文件」，
  // 不是行数。拿它当行数画，就是编数据。文件总数是真的会涨会跌的存量，
  // 删掉一个文件它就掉下来——所以 K 线的影线有来源。
  //   open  = 当天第一版之前的文件总数
  //   close = 当天最后一版之后的文件总数
  //   high/low = 当天每一版之后的极值（series.days[].path）
  // 没版本的那天四个价相等，画成一根横杠，那是真实的「没动」。
  function buildCandles(days) {
    return (days || []).map((d) => {
      const f = d.files || { open: 0, high: 0, low: 0, close: 0 };
      return {
        day: d.day, open: f.open, high: f.high, low: f.low, close: f.close,
        versions: d.versions, added: d.added, modified: d.modified, removed: d.removed,
      };
    });
  }

  function maOf(candles, n) {
    return candles.map((c, i) => {
      if (i < n - 1) return null;
      let s = 0;
      for (let j = i - n + 1; j <= i; j++) s += candles[j].close;
      return s / n;
    });
  }

  function fitCanvas(cv) {
    const box = cv.parentElement.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(120, Math.floor(box.width));
    const h = Math.max(80, Math.floor(box.height - cv.parentElement.querySelector('.lv-ph')?.offsetHeight || 0));
    cv.width = Math.floor(w * dpr);
    cv.height = Math.floor(h * dpr);
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function paintChart() {
    if (!S || !S.dom) return;
    const cv = S.dom.cv;
    if (!cv) return;
    const { ctx, w, h } = fitCanvas(cv);
    const days = (S.series && S.series.days) || [];
    S.candles = buildCandles(days);
    const cs = S.candles;
    if (!cs.length) { ctx.clearRect(0, 0, w, h); return; }

    const padL = 6, padR = 54, padT = 8, padB = 16;
    const volH = Math.round((h - padT - padB) * 0.18);
    const priceH = h - padT - padB - volH - 6;

    let lo = Math.min(...cs.map((c) => c.low));
    let hi = Math.max(...cs.map((c) => c.high));
    if (hi === lo) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.12;
    hi += pad;
    lo -= pad;
    // 文件数没有负数：下沿最多压到 0，再往下留白只会让人以为「有负的」。
    if (Math.min(...cs.map((c) => c.low)) >= 0) lo = Math.max(0, lo);
    const yOf = (v) => padT + priceH - ((v - lo) / (hi - lo)) * priceH;
    const slot = (w - padL - padR) / cs.length;
    const xOf = (i) => padL + slot * (i + 0.5);

    ctx.clearRect(0, 0, w, h);

    // 网格 + 右侧价格刻度
    ctx.strokeStyle = GRID;
    ctx.fillStyle = 'rgba(255,255,255,.45)';
    ctx.font = '10px ui-monospace, monospace';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) * i) / 4;
      const y = yOf(v);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText(fmtInt(v), w - padR + 6, y + 3);
    }
    // 零轴（净行数 0 是一条有意义的线）
    if (lo < 0 && hi > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,.22)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, yOf(0)); ctx.lineTo(w - padR, yOf(0)); ctx.stroke();
      ctx.setLineDash([]);
    }

    // K 线
    const bw = Math.max(1.5, slot * 0.6);
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      const up = c.close >= c.open;
      ctx.strokeStyle = up ? RED : GREEN;
      ctx.fillStyle = up ? RED : GREEN;
      const x = xOf(i);
      ctx.beginPath();
      ctx.moveTo(x, yOf(c.high));
      ctx.lineTo(x, yOf(c.low));
      ctx.stroke();
      const y1 = yOf(Math.max(c.open, c.close));
      const y2 = yOf(Math.min(c.open, c.close));
      ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
    }

    // 均线
    const drawMa = (n, color) => {
      const arr = maOf(cs, n);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] == null) continue;
        const x = xOf(i), y = yOf(arr[i]);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    drawMa(5, '#e5b567');
    drawMa(10, '#5aa9e6');
    ctx.lineWidth = 1;

    // 成交量柱（当天版本数）
    const vmax = Math.max(1, ...cs.map((c) => c.versions || 0));
    const vBase = h - padB;
    for (let i = 0; i < cs.length; i++) {
      const n = cs[i].versions || 0;
      if (!n) continue;
      const bh = (n / vmax) * volH;
      ctx.fillStyle = cs[i].close >= cs[i].open ? 'rgba(229,72,77,.55)' : 'rgba(32,160,106,.55)';
      ctx.fillRect(xOf(i) - bw / 2, vBase - bh, bw, bh);
    }
    ctx.strokeStyle = GRID;
    ctx.beginPath(); ctx.moveTo(padL, vBase); ctx.lineTo(w - padR, vBase); ctx.stroke();

    // 日期刻度：只标首、中、尾，多了会糊成一片
    ctx.fillStyle = 'rgba(255,255,255,.4)';
    const marks = [0, Math.floor(cs.length / 2), cs.length - 1];
    for (const i of marks) {
      const t = cs[i].day.slice(5);
      const tw = ctx.measureText(t).width;
      const x = clamp(xOf(i) - tw / 2, padL, w - padR - tw);
      ctx.fillText(t, x, h - 4);
    }

    S.chartGeom = { padL, padR, padT, padB, w, h, slot, lo, hi, priceH };
    // 这里**不能**回头调 drawCross：drawCross 又要 paintChart，
    // 两边互相当对方的结尾，一次 mousemove 就把调用栈打爆了（实测
    // "Maximum call stack size exceeded"）。十字线改由 paintCross 单独画。
    if (S.cross != null) paintCross(S.cross);
  }

  function paintCross(i) {
    if (!S || !S.chartGeom || !S.candles) return;
    const g = S.chartGeom;
    const cv = S.dom.cv;
    const ctx = cv.getContext('2d');
    const w = g.w, h = g.h;
    const c = S.candles[i];
    if (!c) return;
    const x = g.padL + g.slot * (i + 0.5);
    ctx.strokeStyle = 'rgba(255,255,255,.28)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(x, g.padT); ctx.lineTo(x, h - g.padB); ctx.stroke();
    ctx.setLineDash([]);
    const tip = S.dom.k.tip;
    const up = c.close >= c.open;
    tip.innerHTML =
      `<b>${esc(c.day)}</b>` +
      `<span>开 ${fmtInt(c.open)}</span><span>高 ${fmtInt(c.high)}</span>` +
      `<span>低 ${fmtInt(c.low)}</span><span class="${up ? 'up' : 'down'}">收 ${fmtInt(c.close)}</span>` +
      `<span class="dim">${c.versions || 0} 版 · 变更 +${c.added || 0} ~${c.modified || 0} -${c.removed || 0} 个文件</span>`;
    tip.classList.remove('hidden');
    const tw = tip.offsetWidth || 180;
    tip.style.left = clamp(x + 12, 4, w - tw - 4) + 'px';
    tip.style.top = '8px';
  }

  function bindChartHover() {
    const cv = S.dom.cv;
    if (!cv) return;
    cv.addEventListener('mousemove', (e) => {
      if (!S || !S.chartGeom || !S.candles || !S.candles.length) return;
      const r = cv.getBoundingClientRect();
      const x = e.clientX - r.left;
      const i = clamp(Math.floor((x - S.chartGeom.padL) / S.chartGeom.slot), 0, S.candles.length - 1);
      S.cross = i;
      paintChart();      // 底图重画（里面会自动叠上十字线）
    });
    cv.addEventListener('mouseleave', () => {
      if (!S) return;
      S.cross = null;
      const tip = S.dom.k.tip;
      if (tip) tip.classList.add('hidden');
      paintChart();
    });
  }

  // ⑥ 柱状图 -----------------------------------------------------------
  // 每天收了几版。数据 = series.days[].versions
  function paintBars() {
    if (!S || !S.dom) return;
    const box = S.dom.k.bars;
    if (!box) return;
    const days = (S.series && S.series.days) || [];
    if (!days.length) { box.innerHTML = '<div class="lv-empty">尚未读取版本线</div>'; return; }
    const max = Math.max(1, ...days.map((d) => d.versions || 0));
    box.innerHTML = days.map((d) => {
      const n = d.versions || 0;
      const hp = Math.round((n / max) * 100);
      return `<i class="lv-bar${n ? '' : ' zero'}" style="--h:${hp}%" ` +
        `title="${esc(d.day)} · ${n} 版 · +${d.added} ~${d.modified} -${d.removed}"></i>`;
    }).join('');
  }

  // ⑤ 矩阵 -------------------------------------------------------------
  // 行 = 项目，列 = 最近 N 天，格子 = 那天这个项目收了几版。
  // 颜色只表示「多/少」，不表示涨跌 —— 这里没有价格，硬套红绿就是在编。
  function paintMatrix() {
    if (!S || !S.dom) return;
    const box = S.dom.k.matrix;
    if (!box) return;
    const s = S.series;
    if (!s || !s.projects || !s.projects.length) {
      box.innerHTML = '<div class="lv-empty">尚未导入项目</div>';
      return;
    }
    const days = s.days.map((d) => d.day);
    const cols = days.slice(-Math.min(21, days.length));
    const projs = s.projects.slice().sort((a, b) => b.versionCount - a.versionCount).slice(0, 12);
    const max = Math.max(1, ...projs.map((p) => Math.max(0, ...cols.map((d) => p.perDay[d] || 0))));

    const head = cols.map((d) => `<i class="lv-mx-h">${d.slice(8)}</i>`).join('');
    const rows = projs.map((p) => {
      const cells = cols.map((d) => {
        const n = p.perDay[d] || 0;
        const a = n ? 0.18 + 0.82 * (n / max) : 0;
        return `<i class="lv-mx-c" style="${n ? `background:rgba(229,72,77,${a.toFixed(2)})` : ''}" ` +
          `title="${esc(p.name)} · ${esc(d)} · ${n} 版"></i>`;
      }).join('');
      return `<div class="lv-mx-row"><span class="lv-mx-n" title="${esc(p.name)}">${esc(p.name)}</span>` +
        `<span class="lv-mx-cells">${cells}</span></div>`;
    }).join('');

    box.innerHTML =
      `<div class="lv-mx-row lv-mx-top"><span class="lv-mx-n"></span><span class="lv-mx-cells">${head}</span></div>` +
      rows;
  }

  // ⑦ 右侧 -------------------------------------------------------------
  function gauge(pct, label, sub) {
    const p = clamp(pct == null ? 0 : pct, 0, 100);
    const r = 26, c = 2 * Math.PI * r;
    const off = c * (1 - p / 100);
    return `<div class="lv-g">
      <svg viewBox="0 0 64 64" width="64" height="64">
        <circle cx="32" cy="32" r="${r}" fill="none" stroke="rgba(255,255,255,.10)" stroke-width="6"/>
        <circle cx="32" cy="32" r="${r}" fill="none" stroke="var(--lv-up)" stroke-width="6"
          stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"
          transform="rotate(-90 32 32)"/>
      </svg>
      <b>${pct == null ? '—' : p + '%'}</b>
      <span>${esc(label)}</span>
      <i>${esc(sub || '')}</i>
    </div>`;
  }

  function paintSide() {
    if (!S || !S.dom) return;
    const k = S.dom.k;
    const b = S.board || {};
    const st = b.stats || {};
    const f = st.funnel || { registered: 0, hasVersion: 0, closed: 0, stable: 0 };
    const pct = (a, d) => (d > 0 ? Math.round((a / d) * 100) : null);

    k.gauges.innerHTML =
      gauge(pct(f.hasVersion, f.registered), '收版率', `${f.hasVersion}/${f.registered}`) +
      gauge(pct(f.closed, f.hasVersion), '闭环率', `${f.closed}/${f.hasVersion}`) +
      gauge(pct(f.stable, f.closed), '稳定率', `${f.stable}/${f.closed}`);

    // sparkline：近 N 天每天收几版。数据 = series.days[].versions
    const days = (S.series && S.series.days) || [];
    const vals = days.map((d) => d.versions || 0);
    const w = 240, h = 46;
    const max = Math.max(1, ...vals);
    const step = vals.length > 1 ? w / (vals.length - 1) : w;
    const pts = vals.map((v, i) => `${(i * step).toFixed(1)},${(h - 4 - (v / max) * (h - 10)).toFixed(1)}`).join(' ');
    const last = vals.length ? vals[vals.length - 1] : 0;
    k.spark.innerHTML =
      `<div class="lv-sp-head"><span>每日收版走势</span><b>${last}</b></div>` +
      `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="lv-spark">
         <polyline points="${pts}" fill="none" stroke="var(--lv-up)" stroke-width="1.6"/>
       </svg>`;

    const active7 = days.slice(-7).reduce((s2, d) => s2 + (d.projects || 0), 0);
    const vers7 = days.slice(-7).reduce((s2, d) => s2 + (d.versions || 0), 0);
    const rows = [
      ['项目', fmtInt(st.projects || (b.cards || []).length)],
      ['版本', fmtInt(st.versions)],
      ['近 7 天收版', fmtInt(vers7)],
      ['近 7 天活跃', fmtInt(active7) + ' 项目·日'],
      ['待办提示词', fmtInt((S.prompts || []).filter((x) => !x.done).length)],
      ['API 往返', S.latency == null ? '—' : S.latency + ' ms'],
    ];
    k.kvs.innerHTML = rows.map(([a, v]) => `<div class="lv-kv-row"><span>${esc(a)}</span><b>${esc(v)}</b></div>`).join('');

    // 项目版本数排行：把侧栏剩下的高度用掉。
    // 之前这几行下面是一大片黑，看着像没画完 —— 但空着也不能拿假数凑，
    // 所以放的是 /api/series 里每个项目真实的 versionCount。
    const rank = (S.series && S.series.projects) || [];
    if (k.rank) {
      const list = rank.slice().sort((a, b2) => (b2.versionCount || 0) - (a.versionCount || 0)).slice(0, 9);
      const top = Math.max(1, ...list.map((p) => p.versionCount || 0));
      k.rank.innerHTML = '<div class="lv-rank-h">项目版本数</div>' + (list.length
        ? list.map((p) => {
          const n = p.versionCount || 0;
          return `<div class="lv-rk" title="${esc(p.name)} · ${n} 版">` +
            `<i class="lv-rk-b" style="width:${Math.max(2, Math.round((n / top) * 100))}%"></i>` +
            `<span>${esc(p.name)}</span><b>${n}</b></div>`;
        }).join('')
        : '<div class="lv-empty">暂无项目</div>');
    }
  }

  // ⑧ 流水 -------------------------------------------------------------
  // 只放真实的收版记录（/api/board 的 activity），没有就不放，也不拿假单子凑。
  function paintTape() {
    if (!S || !S.dom) return;
    const box = S.dom.k.tape;
    if (!box) return;
    const act = (S.board && S.board.activity) || [];
    if (!act.length) { box.innerHTML = '<span class="lv-empty">暂无收版记录</span>'; return; }
    const one = act.slice(0, 24).map((a) => {
      const c = a.counts || {};
      const hm = String(a.time || '').slice(11, 16);
      return `<span class="lv-tp"><i class="lv-tp-t">${hm}</i>` +
        `<b>${esc(a.projectName)}</b>` +
        `<i class="lv-tp-v">${esc(a.version)}</i>` +
        `<i class="up">+${c.added || 0}</i><i class="mod">~${c.modified || 0}</i><i class="down">-${c.removed || 0}</i>` +
        `</span>`;
    }).join('');
    // 跑马灯要无缝，内容得铺两遍：到 -50% 时第二份正好接上
    box.innerHTML = one + one;
  }

  // ④ 球状网络 ---------------------------------------------------------
  //
  // 布局：中台在中心，项目围一圈。位置是**算**出来的（力导向跑一遍就固定），
  // 不是随手摆的：节点之间互相排斥、同时被中心拉住，所以大小和疏密跟版本数相关。
  // 数据：节点 = /api/series 的 projects，连线权重 = 每个项目的版本数。
  function layoutNet(nodes, w, h) {
    const cx = w / 2, cy = h / 2;
    const maxR = Math.min(w, h) * 0.42;
    const pos = nodes.map((n, i) => {
      const a = (i / nodes.length) * Math.PI * 2;
      return { x: cx + Math.cos(a) * maxR * 0.62, y: cy + Math.sin(a) * maxR * 0.62, vx: 0, vy: 0 };
    });
    for (let it = 0; it < 240; it++) {
      // 互斥
      for (let i = 0; i < pos.length; i++) {
        for (let j = i + 1; j < pos.length; j++) {
          const dx = pos[j].x - pos[i].x, dy = pos[j].y - pos[i].y;
          const d2 = dx * dx + dy * dy || 0.01;
          const d = Math.sqrt(d2);
          if (d > maxR) continue;
          const f = 900 / d2;
          const ux = dx / d, uy = dy / d;
          pos[i].vx -= ux * f; pos[i].vy -= uy * f;
          pos[j].vx += ux * f; pos[j].vy += uy * f;
        }
      }
      // 向心 + 半径约束
      for (let i = 0; i < pos.length; i++) {
        const p = pos[i];
        p.vx += (cx - p.x) * 0.012;
        p.vy += (cy - p.y) * 0.012;
        const dx = p.x - cx, dy = p.y - cy;
        const r = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const target = maxR * (0.55 + 0.35 * Math.min(1, nodes[i].versionCount / 20));
        const k = (r - target) * 0.02;
        p.vx -= (dx / r) * k; p.vy -= (dy / r) * k;
        p.x += clamp(p.vx, -12, 12);
        p.y += clamp(p.vy, -12, 12);
        p.vx *= 0.72; p.vy *= 0.72;
      }
    }
    return pos;
  }

  function startNet() {
    if (!S || !S.dom) return;
    const cv = S.dom.netcv;
    if (!cv) return;
    const projects = (S.series && S.series.projects) || [];
    if (!projects.length) return;
    const { ctx, w, h } = fitCanvas(cv);
    const nodes = projects.map((p) => ({
      id: p.id, name: p.name, versionCount: p.versionCount, lastTime: p.lastTime,
    }));
    S.netNodes = nodes;
    S.netPos = layoutNet(nodes, w, h);
    S.netAngle = 0;
    drawNet(ctx, w, h);
  }

  function drawNet(ctx, w, h) {
    if (!S) return;
    const nodes = S.netNodes || [];
    const pos = S.netPos || [];
    const cx = w / 2, cy = h / 2;
    const maxV = Math.max(1, ...nodes.map((n) => n.versionCount));
    const now = Date.now();

    ctx.clearRect(0, 0, w, h);

    // 自转：整体绕中心慢慢转，转的是「视角」不是数据
    const ang = S.fx === 'full' ? S.netAngle : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const rot = pos.map((p) => {
      const dx = p.x - cx, dy = p.y - cy;
      return { x: cx + dx * ca - dy * sa, y: cy + dx * sa + dy * ca };
    });

    // 连线
    for (let i = 0; i < rot.length; i++) {
      const p = rot[i];
      const wgt = nodes[i].versionCount / maxV;
      ctx.strokeStyle = `rgba(229,72,77,${0.10 + 0.35 * wgt})`;
      ctx.lineWidth = 0.6 + 1.6 * wgt;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo((cx + p.x) / 2 + (p.y - cy) * 0.18, (cy + p.y) / 2 - (p.x - cx) * 0.18, p.x, p.y);
      ctx.stroke();
    }

    // 中心
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 46);
    g.addColorStop(0, 'rgba(229,72,77,.55)');
    g.addColorStop(1, 'rgba(229,72,77,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, 46, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#e5484d';
    ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('中台', cx, cy + 22);

    // 节点
    for (let i = 0; i < rot.length; i++) {
      const p = rot[i];
      const n = nodes[i];
      const r = 4 + 9 * (n.versionCount / maxV);
      const fresh = n.lastTime && (now - new Date(n.lastTime).getTime()) < 86400000;
      // 脉冲：只有 24 小时内动过的节点才呼吸，静的那些不动 —— 动起来就代表「有新鲜事」
      if (fresh && S.fx === 'full') {
        const ph = (Math.sin(now / 420 + i) + 1) / 2;
        ctx.strokeStyle = `rgba(229,72,77,${0.45 * (1 - ph)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 3 + ph * 9, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = fresh ? '#e5484d' : 'rgba(255,255,255,.42)';
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.62)';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      // 只给「够大」的节点写名字：小节点也标会把圆心挤成一团黑字。
      if (r >= 6) {
        const nm = n.name.length > 7 ? n.name.slice(0, 7) + '…' : n.name;
        ctx.fillText(nm, p.x, p.y + r + 12);
      }
    }

    // 飞线：最近几条收版从项目飞向中心。位置按 activity 找对应节点，
    // 找不到（项目已删除）就跳过，不硬画。
    if (S.fx === 'full') {
      const act = ((S.board && S.board.activity) || []).slice(0, 6);
      const t = now / 1000;
      act.forEach((a, ai) => {
        const idx = nodes.findIndex((n) => n.id === a.projectId);
        if (idx < 0) return;
        const p = rot[idx];
        const prog = ((t * 0.55 + ai * 0.17) % 1);
        const mx = (cx + p.x) / 2 + (p.y - cy) * 0.18;
        const my = (cy + p.y) / 2 - (p.x - cx) * 0.18;
        const x = (1 - prog) * (1 - prog) * p.x + 2 * (1 - prog) * prog * mx + prog * prog * cx;
        const y = (1 - prog) * (1 - prog) * p.y + 2 * (1 - prog) * prog * my + prog * prog * cy;
        ctx.fillStyle = `rgba(255,190,120,${0.25 + 0.6 * Math.sin(prog * Math.PI)})`;
        ctx.beginPath(); ctx.arc(x, y, 2.2, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  // ---------------------------------------------------------------- 背景
  // 网格 + 粒子纯装饰，不承载任何数据。关掉不影响上面任何一块。
  function startBg() {
    if (!S || !S.dom) return;
    const cv = S.dom.bg;
    if (!cv) return;
    const ctx0 = cv.getContext('2d');
    const dots = [];
    let w = 0, h = 0;

    const size = () => {
      const box = S.dom.root.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = box.width; h = box.height;
      cv.width = Math.floor(w * dpr); cv.height = Math.floor(h * dpr);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      ctx0.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!dots.length) {
        for (let i = 0; i < 46; i++) {
          dots.push({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.4 + 0.4, s: Math.random() * 0.16 + 0.04 });
        }
      }
    };
    size();
    S.bgSize = size;

    const draw = () => {
      if (!S) return;
      ctx0.clearRect(0, 0, w, h);
      if (!S.bg) return;
      // 网格
      ctx0.strokeStyle = 'rgba(255,255,255,.035)';
      ctx0.lineWidth = 1;
      for (let x = 0; x < w; x += 32) {
        ctx0.beginPath(); ctx0.moveTo(x + 0.5, 0); ctx0.lineTo(x + 0.5, h); ctx0.stroke();
      }
      for (let y = 0; y < h; y += 32) {
        ctx0.beginPath(); ctx0.moveTo(0, y + 0.5); ctx0.lineTo(w, y + 0.5); ctx0.stroke();
      }
      if (S.fx !== 'full') return;
      for (const d of dots) {
        d.y -= d.s;
        if (d.y < -4) { d.y = h + 4; d.x = Math.random() * w; }
        ctx0.fillStyle = 'rgba(229,72,77,.30)';
        ctx0.beginPath(); ctx0.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx0.fill();
      }
    };

    // 网格是静的，只在尺寸变化时重画；粒子要跑才需要 rAF
    const loop = () => {
      draw();
      if (S && S.fx === 'full' && S.bg) raf = requestAnimationFrame(loop);
      else raf = 0;
    };
    S.bgDraw = draw;
    draw();
    if (S.fx === 'full' && S.bg) raf = requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- 生命周期

  function runNetLoop() {
    if (!S || !S.dom) return;
    const cv = S.dom.netcv;
    if (!cv) return;
    const tick = () => {
      if (!S || !S.dom) return;
      if (S.fx !== 'full') { S.netLoop = 0; return; }
      const ctxs = cv.getContext('2d');
      const w = cv.clientWidth, h = cv.clientHeight;
      if (w && h) {
        S.netAngle += 0.0016;
        drawNet(ctxs, w, h);
      }
      S.netLoop = requestAnimationFrame(tick);
    };
    if (S.netLoop) cancelAnimationFrame(S.netLoop);
    S.netLoop = S.fx === 'full' ? requestAnimationFrame(tick) : 0;
  }

  const api = {
    mount(root, opts) {
      const o = opts || {};
      if (S) api.destroy();
      S = {
        root, range: clamp(o.range || 30, 7, 120), fx: o.fx || 'full',
        bg: o.bg !== false, blocks: o.blocks || {},
        latency: null, connected: false, lastNet: null,
        netNodes: null, netPos: null, netAngle: 0, netLoop: 0, cross: null,
      };
      build(root);
      applyBlocks();
      tickClock();
      timers.push(setInterval(tickClock, 1000));
      timers.push(setInterval(ping, 5000));
      pull();
      // 首测推迟 2.5s：pull() 一口气发四个请求，这时候量 /api/state
      // 量到的是排队时间（一千多毫秒），不是真实往返。
      timers.push(setTimeout(ping, 2500));
      runNetLoop();
      // SSE：服务端一收版就推，跟着刷一次；没有就靠手动刷新
      try {
        sse = new EventSource('/api/events');
        let t = 0;
        sse.addEventListener('snapshot', () => {
          clearTimeout(t);
          t = setTimeout(() => pull(), 700);
        });
      } catch (_) { sse = null; }
      ro = new ResizeObserver(() => {
        if (!S) return;
        if (S.bgSize) S.bgSize();
        if (S.bgDraw) S.bgDraw();
        paintChart();
        startNet();
        runNetLoop();
      });
      ro.observe(root);
      return api;
    },

    update(opts) {
      const o = opts || {};
      if (!S) return api;
      const rangeChanged = o.range != null && clamp(o.range, 7, 120) !== S.range;
      const blocksChanged = o.blocks && JSON.stringify(o.blocks) !== JSON.stringify(S.blocks);
      if (o.fx) {
        S.fx = o.fx;
        S.dom.root.dataset.fx = o.fx;
        runNetLoop();
        if (o.fx === 'full') { if (S.bgDraw) S.bgDraw(); }
      }
      if (o.bg !== undefined) {
        S.bg = !!o.bg;
        S.dom.root.dataset.bg = S.bg ? 'on' : 'off';
        if (S.bgDraw) S.bgDraw();
      }
      if (blocksChanged) { S.blocks = o.blocks; applyBlocks(); }
      if (rangeChanged) { S.range = clamp(o.range, 7, 120); pull(); }
      return api;
    },

    destroy() {
      timers.forEach(clearInterval);
      timers = [];
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (S && S.netLoop) cancelAnimationFrame(S.netLoop);
      if (ro) ro.disconnect();
      ro = null;
      if (sse) { try { sse.close(); } catch (_) {} }
      sse = null;
      if (S && S.host) S.host.innerHTML = '';
      S = null;
      return api;
    },

    refresh() { return pull(); },
  };

  // 板块开关：只切 display，不销毁节点 —— 关掉的块再打开还是同一份 DOM，
  // 不会因为反复切换把 canvas 的尺寸算错。
  function applyBlocks() {
    if (!S || !S.dom) return;
    const map = {
      hero: '.lv-hero', chart: '.lv-chart', vol: '.lv-vol',
      net: '.lv-net', matrix: '.lv-mx', side: '.lv-side', tape: '.lv-tape', top: '.lv-top',
    };
    for (const [id, sel] of Object.entries(map)) {
      const n = S.dom.root.querySelector(sel);
      if (!n) continue;
      const on = S.blocks[id] !== false;
      n.classList.toggle('hidden', !on);
    }
    // 关掉两块时布局要重排，canvas 宽度会变
    requestAnimationFrame(() => {
      if (!S) return;
      paintChart();
      startNet();
      runNetLoop();
    });
  }

  window.DNLive = api;
})();
