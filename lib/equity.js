'use strict';

/**
 * 股权投资项目 —— 一种「文件夹型」模板。
 *
 * 和其它模板（空白页、分析报告…）的区别：那些产出的是**一个页面**，
 * 这个产出的是一整套**工作目录**：原始资料放一处、整理稿放一处、表单在根上，
 * 还带一份给 AI 的指令和一个自己就能跑的抽取脚本。
 *
 * 为什么值得单开一条路：股权投资的工作流是「收一堆资料 → 按固定口径摘成表 → 出报告」，
 * 资料散在微信、邮件、U 盘里，口径散在各人的脑子里。把它固化成目录结构之后，
 * 「这份项目现在到哪一步」看一眼文件树就知道，换人接手也不用重新问一遍。
 *
 * 三条填写路径并存（用户要求「代码实现和人工实现都留着」）：
 *   1. 人工：双击 index.html，格子直接填
 *   2. 代码：node 整理脚本.js —— 从 00-资料 抽文字、回填、生成摘录
 *   3. AI：把 AI填写指令.md 连同资料丢给 AI，让它按口径填
 * 三条路改的是同一份数据（index.html 里那段 JSON 种子），不会打架。
 */

const fs = require('fs');
const path = require('path');

// ------------------------------------------------------------------ 元信息
const META = {
  id: 'equity',
  kind: 'equity',
  name: '股权投资项目',
  desc: '一个文件夹：资料 / 整理稿 / 可填信息表 / AI 指令 / 抽取脚本',
  tone: '#c8963e',
};

/** 可勾选的整理件。info 是必选（它就是表单本身）。 */
const ITEMS = [
  { id: 'info', name: '项目信息表（HTML 表单）', file: 'index.html', always: true,
    desc: '公司、产品、团队、财务、融资，格子直接填' },
  { id: 'lixiang', name: '立项要点', file: '01-整理/01-立项要点.md', def: true,
    desc: '投委会过会用的那一页：基础信息 + 亮点 + 风险' },
  { id: 'diligence', name: '尽调资料清单', file: '01-整理/02-尽调资料清单.md', def: true,
    desc: '工商、业务、技术、财务、法务五类，带勾选框' },
  { id: 'interview', name: '访谈提纲', file: '01-整理/03-访谈提纲.md', def: true,
    desc: '见创始人之前先定问题，别现场想' },
  { id: 'report', name: '投资报告提纲', file: '01-整理/04-投资报告提纲.md', def: false,
    desc: '十章结构，对齐内核会模板' },
  { id: 'industry', name: '行业分析提纲', file: '01-整理/05-行业分析提纲.md', def: false,
    desc: '规模、增速、政策、竞争格局' },
  { id: 'posteval', name: '投后评价提纲', file: '01-整理/06-投后评价提纲.md', def: false,
    desc: '投完一年后回看：兑现了多少' },
  { id: 'minutes', name: '会议纪要', file: '01-整理/07-会议纪要.md', def: false,
    desc: '交流 / 内核会通用，含待办清单' },
  { id: 'score', name: '企业情况梳理（打分表）', file: '01-整理/08-企业情况梳理打分表.md', def: false,
    desc: '满分 100，按尽调 / 行研 / 纪要逐项加分' },
  { id: 'brief', name: '项目汇报简版', file: '01-整理/09-项目汇报简版.md', def: false,
    desc: '一页纸：概况 / 方案 / 亮点风险 / 诉求' },
];

// ------------------------------------------------------------------ 字段
// 口径照《投资部项目登记表》来（模板原件里的【模板】-项目信息表2.3.docx），
// 只补了「投资方案」一组 —— 那张表是**项目**口径，我们这边还要记**这一轮怎么投**。
const GROUPS = [
  {
    id: 'base', name: '基础信息',
    fields: [
      { k: 'company', l: '公司名称', t: 'text', ph: '营业执照上的全称' },
      { k: 'founded', l: '成立时间', t: 'text', ph: '如 2021 年 3 月' },
      { k: 'capital', l: '注册资本（万元）', t: 'text', ph: '单位：万元' },
      { k: 'address', l: '注册 / 办公地址', t: 'text', ph: '省 · 市 · 区，详细到门牌' },
      { k: 'industry', l: '所属行业', t: 'text', ph: '一到两个词概括' },
      { k: 'stage', l: '阶段', t: 'select', opts: ['', '初创', '成长', '成熟', 'Pre-IPO'] },
      { k: 'contact', l: '项目联系人 / 联系方式', t: 'text', ph: '姓名 · 手机 · 邮箱' },
      { k: 'source', l: '接触时间 / 项目来源', t: 'text', ph: '年月 · 渠道' },
      { k: 'site', l: '基地 / 子公司布局', t: 'text', ph: '总部 · 分公司 / 生产基地' },
      { k: 'staff', l: '员工 / 研发人数', t: 'text', ph: '总人数，其中研发 N 人' },
      { k: 'scope', l: '经营范围', t: 'text', span: 2 },
    ],
  },
  {
    id: 'biz', name: '公司概况与业务',
    fields: [
      { k: 'intro', l: '公司简介', t: 'area', rows: 3,
        ph: '一句话说清：做什么、给谁做、凭什么' },
      { k: 'business', l: '主营业务与产品', t: 'area', rows: 3,
        ph: '产品线、应用场景、下游行业' },
      { k: 'coretech', l: '核心技术 / 壁垒', t: 'area', rows: 3,
        ph: '技术路线、绝对壁垒与相对壁垒、专利与标准' },
      { k: 'products', l: '产品矩阵', t: 'area', rows: 4, table: true,
        ph: '名称 ｜ 简介 ｜ 性能参数 ｜ 下游需求 ｜ 难点 / 解决' },
      { k: 'customers', l: '重要客户与进展', t: 'area', rows: 4,
        ph: '产品对应 · 测试 / 送样 / 定点 / 量产 / 供应比例' },
      { k: 'model', l: '业务模式', t: 'area', rows: 2,
        ph: '产品 / 服务 / 项目；设备 / 材料；直销 / 经销' },
      { k: 'ip', l: '专利与资质', t: 'area', rows: 2,
        ph: '授权发明 N 项、实用新型 N 项、专精特新等' },
    ],
  },
  {
    id: 'team', name: '团队与股权',
    fields: [
      { k: 'team', l: '管理团队', t: 'area', rows: 4, table: true,
        ph: '姓名 ｜ 任职 ｜ 简介（学历 / 经历 / 成果）' },
      { k: 'equity', l: '股权结构', t: 'area', rows: 4, table: true,
        ph: '出资者 ｜ 出资额 ｜ 股份比例 ｜ 备注' },
      { k: 'history', l: '历史沿革与融资', t: 'area', rows: 3,
        ph: '每轮：轮次、金额、投方、投后估值' },
    ],
  },
  {
    id: 'ind', name: '行业与市场',
    fields: [
      { k: 'indStatus', l: '行业现状', t: 'area', rows: 3,
        ph: '定义、对比、应用、市场空间' },
      { k: 'chain', l: '产业链', t: 'area', rows: 2, ph: '上游 / 中游 / 下游，卡在哪一环' },
      { k: 'trend', l: '发展趋势与政策', t: 'area', rows: 3,
        ph: '价格与增长、技术突破、国标 / 补贴 / 进口替代' },
      { k: 'market', l: '市场容量', t: 'area', rows: 2,
        ph: '按公司业务算准的空间，别抄研报的大数' },
      { k: 'rivals', l: '竞争对手', t: 'area', rows: 3, table: true,
        ph: '名称 ｜ 路线 ｜ 优势 ｜ 短板 ｜ 与我们比' },
    ],
  },
  {
    id: 'fin', name: '财务',
    fields: [
      { k: 'fin', l: '近三年财务（万元）', t: 'area', rows: 5, table: true,
        ph: '年份 ｜ 主营收入 ｜ 营业成本 ｜ 净利润 ｜ 总资产 ｜ 净资产' },
      { k: 'forecast', l: '盈利预测与产能', t: 'area', rows: 3,
        ph: '三年预测、产能规划、测算假设' },
    ],
  },
  {
    id: 'deal', name: '本轮投资方案',
    fields: [
      { k: 'round', l: '轮次', t: 'text', ph: 'B1 轮' },
      { k: 'amount', l: '拟投金额', t: 'text', ph: '数千万 – 1 亿元' },
      { k: 'valuation', l: '投后估值', t: 'text', ph: '单位：亿元' },
      { k: 'stake', l: '对应股比', t: 'text', ph: '8%' },
      { k: 'use', l: '资金用途', t: 'area', rows: 3,
        ph: '产能扩建 / 研发 / 市场与营运资金' },
      { k: 'structure', l: '投资方式与交易结构', t: 'area', rows: 2,
        ph: '增资 / 老股受让；分批；SPV；出资基金' },
      { k: 'terms', l: '回购 / 对赌 / 特殊条款', t: 'area', rows: 2,
        ph: '回购主体、触发条件、年化利率' },
      { k: 'exit', l: '退出方式', t: 'text', ph: 'IPO / 并购 / 回购' },
    ],
  },
  {
    id: 'judge', name: '判断与结论',
    fields: [
      { k: 'highlight', l: '项目亮点', t: 'area', rows: 3,
        ph: '技术、客户、市场地位、团队、成本' },
      { k: 'risk', l: '项目风险点', t: 'area', rows: 3,
        ph: '竞争加剧 / 下游不及预期 / 人才流失 / 原材料波动' },
      { k: 'todo', l: '待核实事项', t: 'area', rows: 3,
        ph: '还没验证的假设，写清找谁要什么材料' },
      { k: 'opinion', l: '投资建议', t: 'area', rows: 2,
        ph: '投 / 不投 / 观望，以及条件' },
    ],
  },
];

const ALL_FIELDS = GROUPS.flatMap((g) => g.fields.map((f) => ({ ...f, group: g.name })));

// ------------------------------------------------------------------ 工具
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ESC[c]);

/** 塞进 <script type="application/json"> 里：`<` 转义掉，免得提前闭合标签。 */
function jsonInScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** 股权的小标志：一个饼图，切出来的一块填实。
 *  小到 14px 也还是「一个圆里有一块」，不会被看成字母 Q 或者一颗圆点。 */
function logo(px) {
  const s = px || 20;
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true">`
    + '<circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.7"/>'
    + '<path d="M12 12V4a8 8 0 0 1 8 8Z" fill="currentColor"/>'
    + '</svg>';
}

// ------------------------------------------------------------------ 表单页
const FORM_CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#eef0f4;color:#191b21;
  font:15px/1.72 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased}
.page{max-width:1020px;margin:0 auto;background:#fff;min-height:100vh;
  box-shadow:0 1px 3px rgba(16,24,40,.08);padding:0 0 80px}

/* 顶部：项目名 + 完成度。滚下去时贴住上沿，填到哪儿心里有数 */
.top{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #e6e8ef;
  padding:18px 40px 12px}
.kicker{display:flex;align-items:center;gap:7px;font-size:11.5px;letter-spacing:.14em;
  color:#a8792a;font-weight:600}
.kicker svg{color:#c8963e}
h1{font-size:26px;line-height:1.3;margin:8px 0 6px;letter-spacing:-.01em;font-weight:650}
.meta{color:#79808f;font-size:12.5px;display:flex;flex-wrap:wrap;gap:14px}
.meter{margin-top:12px;display:flex;align-items:center;gap:10px}
.bar{flex:1;height:5px;border-radius:99px;background:#eceef4;overflow:hidden}
.bar i{display:block;height:100%;width:0;border-radius:99px;background:#c8963e;transition:width .25s ease}
.pct{font-size:12px;color:#8b8f9c;font-variant-numeric:tabular-nums;flex:none}

/* 分组：左边一条细线当书签，比大色块安静 */
section{padding:26px 40px 6px}
section>h2{font-size:13px;letter-spacing:.06em;color:#8b8f9c;font-weight:650;margin:0 0 14px;
  display:flex;align-items:center;gap:9px}
section>h2::after{content:"";flex:1;height:1px;background:#eceef4}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px 18px}
.f{display:flex;flex-direction:column;gap:5px;min-width:0}
.f.wide{grid-column:span 2}
.f>span{font-size:12px;color:#6b7280;font-weight:500}
.f input,.f select,.f textarea{
  width:100%;font:inherit;font-size:13.5px;color:#191b21;background:#fafbfd;
  border:1px solid #e2e5ee;border-radius:7px;padding:8px 10px;outline:none;
  transition:border-color .15s,background .15s,box-shadow .15s}
.f textarea{resize:vertical;line-height:1.65;min-height:64px}
.f input:focus,.f select:focus,.f textarea:focus{
  border-color:#c8963e;background:#fff;box-shadow:0 0 0 3px rgba(200,150,62,.13)}
.f input::placeholder,.f textarea::placeholder{color:#b6bbc7}
/* 表格类字段用等宽，列才对得齐 */
.f[data-table] textarea{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.f.filled>span{color:#191b21}

.foot{padding:30px 40px 0;display:flex;flex-wrap:wrap;gap:10px;align-items:center;
  border-top:1px solid #eceef4;margin:26px 40px 0;padding-left:0;padding-right:0}
.foot button{font:inherit;font-size:12.5px;padding:7px 14px;border-radius:7px;cursor:pointer;
  border:1px solid #dfe3ec;background:#fff;color:#3c414d}
.foot button:hover{border-color:#c8963e;color:#a8792a}
.foot button.pri{background:#c8963e;border-color:#c8963e;color:#fff}
.foot button.pri:hover{background:#b8872f;color:#fff}
.foot .tip{font-size:12px;color:#9aa0ac;margin-left:auto}
.note{margin:18px 40px 0;padding:12px 14px;border-radius:8px;background:#fbf7ee;
  border:1px solid #f0e4cd;color:#7a5c22;font-size:12.5px;line-height:1.7}
.note b{color:#5f4715}

@media (max-width:720px){
  .top,section{padding-left:20px;padding-right:20px}
  .grid{grid-template-columns:1fr}
  .f.wide{grid-column:span 1}
  .foot{margin-left:20px;margin-right:20px}
  .note{margin-left:20px;margin-right:20px}
}
@media print{
  body{background:#fff}
  .page{box-shadow:none;max-width:none}
  .top{position:static}
  .foot{display:none}
  section{break-inside:avoid}
}
`;

function fieldHtml(f) {
  const wide = f.span === 2 || f.t === 'area';
  const cls = 'f' + (wide ? ' wide' : '') + (f.t === 'select' ? '' : '');
  const attrs = `data-k="${esc(f.k)}"`;
  let ctl;
  if (f.t === 'area') {
    ctl = `<textarea ${attrs} rows="${f.rows || 3}" placeholder="${esc(f.ph || '')}" spellcheck="false"></textarea>`;
  } else if (f.t === 'select') {
    ctl = `<select ${attrs}>` + f.opts.map((o) => `<option value="${esc(o)}">${esc(o || '未定')}</option>`).join('') + '</select>';
  } else {
    ctl = `<input type="text" ${attrs} placeholder="${esc(f.ph || '')}" spellcheck="false">`;
  }
  return `<label class="${cls}"${f.table ? ' data-table' : ''}><span>${esc(f.l)}</span>${ctl}</label>`;
}

const FORM_JS = `
(function () {
  var seedEl = document.getElementById('eqSeed');
  var SEED = {};
  try { SEED = JSON.parse(seedEl.textContent || '{}') || {}; } catch (e) { SEED = {}; }
  var KEY = 'dn.eq.' + (SEED.key || 'x');
  var data = SEED.fields || {};

  // 本地草稿优先：网页里改了没导出，刷新不该丢
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (saved && typeof saved === 'object') for (var k in saved) if (saved[k]) data[k] = saved[k];
  } catch (e) {}

  var inputs = [].slice.call(document.querySelectorAll('[data-k]'));
  var total = inputs.length, timer = 0;

  inputs.forEach(function (el) {
    var k = el.dataset.k;
    if (data[k] != null && data[k] !== '') el.value = data[k];
    var box = el.closest('.f');
    var sync = function () {
      data[k] = el.value;
      if (box) box.classList.toggle('filled', !!el.value.trim());
      if (el.tagName === 'TEXTAREA') autoGrow(el);
    };
    sync();
    el.addEventListener('input', function () {
      sync();
      meter();
      clearTimeout(timer);
      timer = setTimeout(persist, 350);
    });
    el.addEventListener('change', function () { sync(); meter(); persist(); });
  });

  function autoGrow(el) {
    if (el.scrollHeight <= el.clientHeight) return;
    el.style.height = 'auto';
    el.style.height = Math.max(el.scrollHeight + 2, 64) + 'px';
  }

  function filled() {
    return inputs.filter(function (el) { return String(el.value || '').trim(); }).length;
  }

  function meter() {
    var n = filled();
    var pct = total ? Math.round(n / total * 100) : 0;
    var bar = document.getElementById('eqBar');
    var out = document.getElementById('eqPct');
    if (bar) bar.style.width = pct + '%';
    if (out) out.textContent = n + ' / ' + total + ' 项 · ' + pct + '%';
  }

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {}
    postSave();
  }

  /* 写回文件：预览是另一个源（7701 vs 7700），页面自己发不了 API 请求，
     所以用 postMessage 交给父窗口代存。
     为什么不靠「导出 JSON」那个按钮：桌面外壳里的 WKWebView 没有接下载，
     点了什么都不会发生 —— 那种「按了没反应」比没有按钮更糟。 */
  var saveTimer = 0;
  function postSave() {
    if (window.parent === window) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        window.parent.postMessage({ dn: 'eq-save', name: SEED.name, fields: snapshot() }, '*');
      } catch (e) {}
    }, 800);
  }

  function snapshot() {
    var o = {};
    inputs.forEach(function (el) {
      var v = String(el.value || '').trim();
      if (v) o[el.dataset.k] = v;
    });
    return o;
  }

  function download(name, text, type) {
    var blob = new Blob([text], { type: type || 'application/json;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }

  function baseName() {
    var c = document.querySelector('[data-k="company"]');
    var n = c && c.value.trim() ? c.value.trim() : (SEED.name || '项目');
    return n.replace(/[\\\\/:*?"<>|]/g, '_').slice(0, 40);
  }

  // Markdown 版：贴进报告、发给同事、喂给 AI 都是这一份
  function toMarkdown() {
    var out = ['# ' + (baseName()) + ' · 项目信息表', ''];
    [].forEach.call(document.querySelectorAll('section[data-g]'), function (sec) {
      var rows = [];
      [].forEach.call(sec.querySelectorAll('[data-k]'), function (el) {
        var v = String(el.value || '').trim();
        if (!v) return;
        var label = el.parentNode.querySelector('span').textContent;
        rows.push('- **' + label + '**：' + v.replace(/\\n/g, '\\n  '));
      });
      if (!rows.length) return;
      out.push('## ' + sec.dataset.g, '');
      out = out.concat(rows, ['']);
    });
    return out.join('\\n');
  }

  var exp = document.getElementById('eqExport');
  if (exp) exp.onclick = function () {
    persist();
    download(baseName() + '-项目信息.json',
      JSON.stringify({ name: SEED.name, at: new Date().toISOString(), fields: snapshot() }, null, 2));
  };
  var md = document.getElementById('eqMd');
  if (md) md.onclick = function () { download(baseName() + '-项目信息.md', toMarkdown(), 'text/markdown;charset=utf-8'); };
  var cp = document.getElementById('eqCopy');
  if (cp) cp.onclick = function () {
    var t = toMarkdown();
    var done = function () { cp.textContent = '已复制'; setTimeout(function () { cp.textContent = '复制为 Markdown'; }, 1400); };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, done);
    else {
      var ta = document.createElement('textarea');
      ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      ta.remove(); done();
    }
  };
  var rs = document.getElementById('eqReset');
  if (rs) rs.onclick = function () {
    if (!confirm('清空只清掉这份本地草稿，文件里的内容不动。继续？')) return;
    try { localStorage.removeItem(KEY); } catch (e) {}
    inputs.forEach(function (el) {
      var k = el.dataset.k;
      el.value = (SEED.fields && SEED.fields[k]) || '';
      var box = el.closest('.f');
      if (box) box.classList.toggle('filled', !!String(el.value).trim());
    });
    data = {}; meter();
  };

  meter();

  // 抽取记录：由种子带过来，页面刷新后仍然看得到「哪些是机器填的」
  var noteEl = document.getElementById('eqNote');
  if (noteEl && SEED.extract && SEED.extract.files) {
    noteEl.classList.remove('hidden');
    noteEl.innerHTML = '<b>已从 00-资料 抽取过</b>　' + (SEED.extract.at || '') + '　·　'
      + SEED.extract.files + ' 个文件、' + Math.round((SEED.extract.chars || 0) / 1000) + ' 千字。'
      + '摘录在 <b>01-整理/_原文摘录.md</b>。'
      + '抽出来的数字要回原件核对 —— 机器只负责先填进去。';
  }
})();
`;

/**
 * 生成 index.html。
 * @param {string} name 项目名
 * @param {object} opt { fields, extract }
 */
function renderForm(name, opt) {
  const o = opt || {};
  const fields = o.fields || {};
  const seed = { name, key: String(name), fields, extract: o.extract || null };
  const body = GROUPS.map((g) => `
  <section data-g="${esc(g.name)}">
    <h2>${esc(g.name)}</h2>
    <div class="grid">${g.fields.map(fieldHtml).join('')}</div>
  </section>`).join('');

  const ex = o.extract;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)} · 项目信息表</title>
<style>${FORM_CSS}</style>
</head>
<body>
<div class="page">
  <div class="top">
    <div class="kicker">${logo(13)}<span>股权投资项目 · 项目信息表</span></div>
    <h1>${esc(name)}</h1>
    <div class="meta">
      <span>边填边自动存进 index.html</span>
      <span>资料放在 00-资料</span>
      <span>AI 指令见 AI填写指令.md</span>
    </div>
    <div class="meter">
      <div class="bar"><i id="eqBar"></i></div>
      <span class="pct" id="eqPct">0 / ${ALL_FIELDS.length} 项</span>
    </div>
  </div>
${body}
  <div class="note hidden" id="eqNote"></div>
  <div class="foot">
    <button class="pri" id="eqExport">导出 JSON</button>
    <button id="eqMd">下载 Markdown</button>
    <button id="eqCopy">复制为 Markdown</button>
    <button id="eqReset">清空本地草稿</button>
    <span class="tip">在软件里打开时，改动会自动写回文件；单独用浏览器打开时靠这份导出</span>
  </div>
</div>
<script id="eqSeed" type="application/json">${jsonInScript(seed)}</script>
<script>${FORM_JS}</script>
</body>
</html>
`;
}

/** 把抽取结果并进已有的 index.html（保留人工已经改过的格子）。 */
function mergeSeed(html, fields, extract) {
  const m = /<script id="eqSeed" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  let seed;
  try { seed = JSON.parse(m[1]); } catch (_) { return null; }
  seed.fields = seed.fields || {};
  // 只填空格子：机器不该覆盖人已经确认过的内容
  for (const [k, v] of Object.entries(fields || {})) {
    if (v == null || v === '') continue;
    if (!seed.fields[k] || !String(seed.fields[k]).trim()) seed.fields[k] = v;
  }
  if (extract) seed.extract = extract;
  return html.replace(m[0], `<script id="eqSeed" type="application/json">${jsonInScript(seed)}</script>`);
}

/**
 * 用表单里当前的值**覆盖**种子。
 *
 * 跟 mergeSeed 的区别在谁说了算：抽取是机器猜的，只能填空格子；
 * 这里是人刚在格子里敲的字，它就是唯一事实，空掉的格子也要跟着空掉
 * （人删掉一段，文件里却还留着，下次打开又冒出来，那种感觉最像 bug）。
 */
function writeSeed(html, fields) {
  const m = /<script id="eqSeed" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  let seed;
  try { seed = JSON.parse(m[1]); } catch (_) { return null; }
  const next = {};
  for (const [k, v] of Object.entries(fields || {})) {
    const s = v == null ? '' : String(v).trim();
    if (s) next[k] = s;
  }
  seed.fields = next;
  return html.replace(m[0], `<script id="eqSeed" type="application/json">${jsonInScript(seed)}</script>`);
}

// ------------------------------------------------------------------ 各整理稿
const HEAD = (name, src) => `# ${name}

> ${src}
> 资料在 \`../00-资料/\`，口径与字段说明见 \`../AI填写指令.md\`。
> 没查到的写「待核实」，不要猜；数字后面带上出处（第几页 / 哪份文件）。

`;

function mdLixiang(name) {
  return HEAD(`${name} · 立项要点`, '按《立项表》口径摘，一页纸给投委会看。') + `## 一、基础信息

| 项 | 内容 |
| --- | --- |
| 公司名称 | 待核实 |
| 成立时间 | 待核实 |
| 注册资本 | 待核实 |
| 注册 / 办公地址 | 待核实 |
| 所属行业 | 待核实 |
| 项目联系人 | 待核实 |
| 项目来源 | 待核实 |

## 二、主营业务与盈利模式

- **主要产品**：
- **产品销售占比**：
- **核心技术**：
- **产业链位置**：
- **盈利模式**：

## 三、行业概况

- **行业现状**：
- **发展趋势**：
- **市场容量**：
- **主要玩家**：

## 四、成长空间

- 新客户拓展：
- 老客户份额提升：
- 新业务 / 新品类：

## 五、管理团队

| 姓名 | 任职 | 简介 |
| --- | --- | --- |
|  |  |  |

## 六、股权结构

| 出资者 | 出资额 | 比例 | 备注 |
| --- | --- | --- | --- |
|  |  |  |  |

## 七、财务状况（万元）

| 年份 | 主营收入 | 营业成本 | 净利润 | 总资产 | 净资产 |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

## 八、盈利预测

## 九、项目亮点

1.
2.

## 十、项目风险点

1.
2.
`;
}

function mdDiligence(name) {
  return HEAD(`${name} · 尽调资料清单`, '按《尽调资料清单》口径，收到一份勾一份。') + `## 一、工商与股权

- [ ] 营业执照、公司章程（含历次修正案）
- [ ] 历次股权变更工商档案
- [ ] 股东名册与实缴凭证
- [ ] 对外投资、分支机构清单

## 二、业务与客户

- [ ] 近三年审计报告 / 财务报表
- [ ] 前五大客户合同与销售明细
- [ ] 订单台账（在手订单、框架协议）
- [ ] 主要供应商与采购价格

## 三、技术与知识产权

- [ ] 专利清单（授权 / 在审）与证书
- [ ] 核心技术人员简历与竞业协议
- [ ] 技术来源说明（自研 / 受让 / 合作）
- [ ] 资质与体系认证（专精特新、IATF 16949 等）

## 四、财务与税务

- [ ] 银行流水（近 12 个月）
- [ ] 应收账款账龄与坏账政策
- [ ] 存货盘点与跌价准备
- [ ] 纳税申报表、税收优惠文件

## 五、法务与合规

- [ ] 重大诉讼、仲裁、行政处罚
- [ ] 环保、安全、能耗合规文件
- [ ] 土地 / 房产 / 租赁合同
- [ ] 社保公积金缴纳情况

## 六、本轮交易

- [ ] 投资协议、增资协议、股东协议
- [ ] 回购 / 对赌条款草案
- [ ] 募投项目可行性说明

## 缺口记录

| 缺什么 | 找谁要 | 约定时间 | 状态 |
| --- | --- | --- | --- |
|  |  |  |  |
`;
}

function mdInterview(name) {
  return HEAD(`${name} · 访谈提纲`, '按《访谈模板》扩写；每题后面括号里是「想验证什么」。') + `## 一、公司发展历史

1. 公司哪一年成立，最初做什么？中间几次转向是因为什么？（判断战略定力与试错成本）
2. 现在各个基地 / 子公司分别承担什么，为什么这样布？（产能与客户的就近配套）

## 二、业务模式与服务流程

3. 从接单到交付，中间有哪几道关键工序？哪些自己做、哪些外协？（看壁垒到底在不在自己手里）
4. 客户是买产品还是买方案？账期多久？（现金流质量）

## 三、新业务拓展

5. 除现有主业，第二曲线准备先打哪个场景？为什么是它？（验证第二曲线不是 PPT）

## 四、技术壁垒

6. 竞品用同样路线追，需要多久、要跨过哪些门槛？（绝对壁垒 vs 相对壁垒）
7. 专利里哪几件是真的能挡人的？（别只看数量）

## 五、客户关系

8. 前五大客户分别占比多少、明年在手订单多少？（集中度风险）
9. 客户有没有二供？切换成本是什么？（粘性从哪来）

## 六、融资与资本规划

10. 本轮估值、额度、用途分别怎么定？（定价逻辑）
11. 过去几轮谁投的、什么价格？上市计划和板块？（历史价格与退出路径）
12. 回购条款：主体是谁、触发条件、年化利率？（下行保护）

## 现场要顺手拿的材料

- 最新一版 BP、近三年审计报告、在手订单台账
`;
}

function mdReport(name) {
  return HEAD(`${name} · 投资报告提纲`, '对齐内核会《投资报告》十章结构，写完直接排版。') + `## 1. 项目概述

- 1.1 公司概况
- 1.2 行业概况
- 1.3 财务状况
- 1.4 投资价值
- 1.5 投资风险
- 1.6 投资方案
- 1.7 投资收益预测

## 2. 公司基本情况

- 2.1 公司概况
- 2.2 历史沿革
- 2.3 组织架构
- 2.4 股权结构
- 2.5 管理团队
- 2.6 员工情况

## 3. 业务与技术

- 3.1 主营业务介绍
- 3.2 公司经营模式
- 3.3 技术与资质

## 4. 行业与市场竞争

- 4.1 行业概况
- 4.2 行业现状及发展趋势
- 4.3 行业政策
- 4.4 市场规模
- 4.5 竞争分析

## 5. 财务分析

- 5.1 基本财务指标及分析

## 6. 盈利预测

## 7. 投资价值分析

## 8. 投资风险分析

## 9. 投资方案

## 10. 投资收益预测
`;
}

function mdIndustry(name) {
  return HEAD(`${name} · 行业分析提纲`, '行业先讲清楚「钱从哪来、谁在挣、我们排第几」。') + `## 一、行业定义与边界

- 这个行业到底卖什么？上下游怎么分？
- 我们所在的细分是哪一段，规模多大？

## 二、市场规模与增速

| 口径 | 2024 | 2025E | 2028E | CAGR | 来源 |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

## 三、驱动因素

- 政策 / 标准（强制性国标、补贴、准入）
- 技术（成本拐点、性能突破）
- 需求（下游出货量、单车价值量）

## 四、竞争格局

| 玩家 | 路线 | 份额 | 优势 | 短板 |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

## 五、产业链与议价能力

- 上游：原料、设备，谁卡脖子
- 下游：客户集中度、认证周期

## 六、结论

- 这个行业值不值得投？我们的标的在什么位置？
`;
}

function mdPosteval(name) {
  return HEAD(`${name} · 投后评价提纲`, '投完一年回看：当初写的，兑现了多少。') + `## 一、投资背景回顾

- 投资时间、金额、估值、股比
- 当初的核心投资逻辑（三条以内）

## 二、经营情况

| 指标 | 投前预测 | 实际 | 差异 | 原因 |
| --- | --- | --- | --- | --- |
| 营业收入 |  |  |  |  |
| 净利润 |  |  |  |  |
| 产能 |  |  |  |  |

## 三、投资价值实现

- 估值变化与可比交易
- 分红 / 退出进展

## 四、问题与风险

## 五、建议

- 加注 / 持有 / 退出，以及触发条件
`;
}

function mdMinutes(name) {
  return HEAD(`${name} · 会议纪要`, '交流、内核会、投决会通用。') + `- **时间**：
- **地点 / 形式**：
- **参会人**：
- **记录人**：

## 一、议题

1.

## 二、要点

-

## 三、结论

-

## 四、待办

| 事项 | 负责人 | 时间 |
| --- | --- | --- |
|  |  |  |
`;
}

function mdScore(name) {
  return HEAD(`${name} · 企业情况梳理打分表`, '按《企业情况梳理（模板）.xlsx》的六块打分，满分 100。') + `## 打分口径

| 板块 | 分值 | 打分要点 | 得分 |
| --- | --- | --- | --- |
| 公司概况 | 15 | 阶段（初创/成长/成熟）、国产替代 / 原始创新、是否链主 |  |
| 行业概况 | 15 | 定义、对比、应用、市场空间、产业链位置 |  |
| 成长空间 | 15 | 新客户、老客户份额、新出口、新业务 |  |
| 管理团队 | 15 | 研究者 / 教授 / 大厂高管 / 投资人，是否互补 |  |
| 股权结构 | 10 | 实控人比例是否稳定、有无代持 |  |
| 财务状况 | 15 | 近三年营收与利润、毛利率、现金流 |  |
| 加分项 | 15 | 尽调完成 +5、行研完成 +5、会议纪要 +5 |  |
| **合计** | **100** |  |  |

## 结论

- 总分：
- 与同批项目比：
- 建议：推进 / 观察 / 放弃

## 一句话理由

`;
}

function mdBrief(name) {
  return HEAD(`${name} · 项目汇报简版`, '集团预沟通用的那一页，讲清「投什么、为什么、要什么」。') + `## 项目概况

- 公司：
- 主营：
- 阶段 / 轮次：
- 拟投金额 / 估值：

## 投资方案

- 交易结构：
- 资金用途：
- 关键条款：

## 亮点（三条以内）

1.
2.

## 风险（三条以内）

1.
2.

## 需要集团支持什么

- 政策对接：
- 产能落地：
- 客户导入：

## 下一步与时间表

| 事项 | 时间 | 负责人 |
| --- | --- | --- |
|  |  |  |
`;
}

const RENDER_ITEM = {
  lixiang: mdLixiang,  diligence: mdDiligence,
  interview: mdInterview,
  report: mdReport,
  industry: mdIndustry,
  posteval: mdPosteval,
  minutes: mdMinutes,
  score: mdScore,
  brief: mdBrief,
};

// ------------------------------------------------------------------ AI 指令
function renderAI(name, items) {
  const picked = items.filter((i) => i !== 'info').map((id) => ITEMS.find((x) => x.id === id)).filter(Boolean);
  const files = picked.length
    ? picked.map((i) => `- \`${i.file}\` —— ${i.name}`).join('\n')
    : '- （这次没勾整理稿，只填 `index.html` 里的项目信息表）';

  return `# ${name} · 给 AI 的填写指令

> 用法：把**这份文件** + \`00-资料/\` 里的原件一起交给 AI（在 moshan / 任意支持长文的模型里都行），
> 让它读完后按下面的口径填。填完它应该输出一份 JSON，或者直接改 \`index.html\` 里的种子。
> 这份指令是给机器看的，所以写得比较硬；人看的话跳到最后「人工怎么做」。

## 一、你的任务

你是一名股权投资助理。请阅读 \`00-资料/\` 下的全部材料，按下面的**口径**把项目信息整理出来。

输出两种形式之一（看对方怎么接）：

1. **JSON**：字段名严格用下面表格里的英文 key，只输出 JSON，不要解释。
2. **直接改文件**：把 JSON 写进 \`index.html\` 里这一段（其余内容一个字都不要动）：
   \`\`\`html
   <script id="eqSeed" type="application/json">{"name":"…","fields":{ … }}</script>
   \`\`\`

同时按需要补写这些整理稿（骨架已经在文件里，你只填空）：
${files}

## 二、字段口径

| key | 含义 | 从哪找 | 写法 |
| --- | --- | --- | --- |
| company | 公司名称 | 封面 / 营业执照 | 工商全称，不加简称 |
| founded | 成立时间 | 营业执照 / 公司简介 | \`2021 年 3 月\` |
| capital | 注册资本 | 营业执照 | 万元，纯数字带千分位 |
| address | 注册 / 办公地址 | 营业执照 | 省市 + 详细地址 |
| industry | 所属行业 | 公司简介 | 一到两个词概括，如「光伏 / 储能」 |
| stage | 阶段 | 融资历史推断 | 初创 / 成长 / 成熟 / Pre-IPO |
| contact | 项目联系人 | 登记表 | 姓名 · 手机 · 邮箱 |
| source | 接触时间 / 来源 | 登记表 | \`2026-03 · 产业方推荐\` |
| site | 基地 / 子公司 | 公司简介 | 城市用 \`·\` 隔开 |
| staff | 员工 / 研发人数 | 公司简介 | \`200 人，研发 60 人\` |
| scope | 经营范围 | 营业执照 | 原文照抄，长可截断 |
| intro | 公司简介 | 公司概况页 | 三到五句，说清做什么、给谁做、凭什么 |
| business | 主营业务与产品 | 产品页 | 产品线 + 应用场景 + 下游行业 |
| coretech | 核心技术 | 技术页 | 技术路线 + 壁垒（绝对/相对）+ 专利与标准 |
| products | 产品矩阵 | 产品页 | 每行：\`名称 ｜ 简介 ｜ 性能参数 ｜ 下游需求\` |
| customers | 重要客户与进展 | 客户页 | 写清测试 / 送样 / 定点 / 量产 / 采购比例 |
| model | 业务模式 | 商业模式页 | 产品/服务/项目、直销/经销 |
| ip | 专利与资质 | 资质页 | \`发明 12 / 实用新型 8 / 软著 3\` 这种格式 |
| team | 管理团队 | 团队页 | 每行：\`姓名 ｜ 任职 ｜ 简介\` |
| equity | 股权结构 | 股权页 | 每行：\`出资者 ｜ 出资额 ｜ 比例\` |
| history | 历史沿革与融资 | 融资页 | 每轮：轮次、金额、投方、投后估值 |
| indStatus | 行业现状 | 行业页 | 定义、对比、应用、空间 |
| chain | 产业链 | 行业页 | 上游 / 中游 / 下游，卡在哪一环 |
| trend | 趋势与政策 | 政策页 | 标准、补贴、进口替代，带上时间点 |
| market | 市场容量 | 行业页 | 按公司业务算的空间，注明测算口径 |
| rivals | 竞争对手 | 竞争页 | 每行：\`名称 ｜ 路线 ｜ 优势 ｜ 短板\` |
| fin | 近三年财务 | 财务页 / 审计报告 | 每行：\`年份 ｜ 营收 ｜ 成本 ｜ 净利 ｜ 总资产 ｜ 净资产\`（万元） |
| forecast | 盈利预测与产能 | 预测页 | 三年预测 + 产能规划 + 假设 |
| round | 轮次 | 融资方案页 | \`B1 轮\` |
| amount | 拟投金额 | 融资方案页 | \`数千万 – 1 亿元\` |
| valuation | 投后估值 | 融资方案页 | \`8 亿元\` |
| stake | 对应股比 | 算出来 | 拟投 / 投后估值 |
| use | 资金用途 | 募投页 | 按占比从高到低列 |
| structure | 交易结构 | 融资方案页 | 增资 / 老股 / 分批 / SPV |
| terms | 回购与对赌 | 条款页 | 主体、触发条件、利率 |
| exit | 退出方式 | 融资方案页 | IPO / 并购 / 回购 |
| highlight | 项目亮点 | 全篇提炼 | 三到五条，每条一句话带数字 |
| risk | 项目风险点 | 全篇提炼 | 三到五条，按可能性排序 |
| todo | 待核实事项 | 你的疑问 | 写清「找谁要什么」 |
| opinion | 投资建议 | 你判断 | 投 / 不投 / 观望 + 条件 |

## 三、纪律（重要）

1. **不许编**。材料里没有的，写 \`待核实\`，不要用行业常识补。
2. **数字带出处**。写 \`12 亿元（P3）\`，页码指原 PPT / 报告第几页。
3. **单位统一**。金额一律万元，比例一律百分数，日期一律 \`YYYY 年 M 月\`。
4. **区分口径**。公司自述 vs 第三方数据要分开写，别混成一句。
5. **不删原文**。整理稿里已经有别人写的内容，只在空位补，不要整段重写。

## 四、人工怎么做（不开终端的路）

1. 双击项目里的 \`index.html\`，格子直接填，右上角有完成度。
2. 填完点「导出 JSON」，把文件放到项目根目录。
3. 打开 \`01-整理/\` 里的 md，照着 \`00-资料\` 一份份抄，抄完在文末勾掉。

## 五、代码怎么做

\`\`\`bash
node 整理脚本.js            # 只抽文字，生成 01-整理/_原文摘录.md
node 整理脚本.js --apply    # 抽文字 + 把 项目信息.json 并回 index.html
\`\`\`

脚本只做「搬运」，不猜内容 —— 字段的填法还是靠上面的口径。
`;
}

// ------------------------------------------------------------------ 整理脚本
/** 把 lib/office.js 的源码嵌进去：抽取逻辑只有一份，不复制粘贴。 */
function officeSource() {
  let s = fs.readFileSync(path.join(__dirname, 'office.js'), 'utf8');
  s = s.replace(/^'use strict';\s*/, '');
  s = s.replace(/module\.exports = \{[\s\S]*?\};\s*$/, '');
  return s.trim();
}

function renderScript(name) {
  return `#!/usr/bin/env node
'use strict';

/**
 * ${name} · 资料整理脚本（代码实现）
 *
 * 干什么：把 00-资料 里的 docx / pptx / xlsx / md 全抽成纯文字，
 *        汇总到 01-整理/_原文摘录.md，方便人或 AI 一次读完，不用一个个开文件。
 *        --apply 再加一步：把根目录的「*-项目信息.json」并回 index.html 的表单。
 *
 * 用法：
 *   node 整理脚本.js              # 只抽文字
 *   node 整理脚本.js --apply      # 抽文字 + 回填表单
 *   node 整理脚本.js --json       # 生成空的 项目信息.json 骨架
 *
 * 不需要 npm install，只用 Node 自带的 zlib / fs。
 * 这份脚本由 Demonotes 生成，抽取逻辑和软件里「从资料回填」是同一份。
 */

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const SRC = path.join(ROOT, '00-资料');
const OUT = path.join(ROOT, '01-整理');
const DUMP = path.join(OUT, '_原文摘录.md');

// ---------------------------------------------------------------- 抽取器
${officeSource().split('\n').map((l) => (l ? '  ' + l : l)).join('\n').replace(/^\s+\/\*\*/, '/*')}

// ---------------------------------------------------------------- 主流程
function walk(dir, acc) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return acc; }
  for (const d of list) {
    if (d.name.startsWith('.') || d.name.startsWith('~$')) continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

function runExtract() {
  if (!fs.existsSync(SRC)) {
    console.log('没有 00-资料 文件夹 —— 先把材料拖进去再跑。');
    return null;
  }
  const files = walk(SRC, []);
  const rows = [];
  const skipped = [];
  let chars = 0;

  for (const f of files) {
    const rel = path.relative(ROOT, f);
    let buf;
    try { buf = fs.readFileSync(f); } catch (e) { skipped.push([rel, e.message]); continue; }
    const r = extractText(buf, f);
    if (!r.text) { skipped.push([rel, r.why || '没有文字']); continue; }
    chars += r.text.length;
    rows.push({ rel, kind: r.kind, text: r.text });
  }

  fs.mkdirSync(OUT, { recursive: true });
  const head = [
    '# _原文摘录',
    '',
    '> 由 整理脚本.js 生成，**不要手改**（下次跑会覆盖）。',
    '> 生成时间：' + new Date().toLocaleString('zh-CN'),
    '> 来源：00-资料 共 ' + files.length + ' 个文件，抽出 ' + rows.length + ' 份文字，约 '
      + Math.round(chars / 1000) + ' 千字。',
    '',
  ];
  if (skipped.length) {
    head.push('## 没抽出来的', '');
    for (const [f, why] of skipped) head.push('- \\\`' + f + '\\\` —— ' + why);
    head.push('');
  }
  for (const r of rows) {
    head.push('---', '', '## ' + r.rel + '　（' + r.kind + '）', '', r.text.trim(), '');
  }
  fs.writeFileSync(DUMP, head.join('\\n'), 'utf8');
  console.log('抽出 ' + rows.length + '/' + files.length + ' 个文件，约 ' + Math.round(chars / 1000) + ' 千字');
  console.log('→ ' + path.relative(ROOT, DUMP));
  if (skipped.length) console.log('跳过 ' + skipped.length + ' 个（见摘录里的「没抽出来的」）');
  return { files: rows.length, chars, at: new Date().toISOString() };
}

/** 把根目录里最新的 项目信息.json 并回 index.html 的种子（只填空格子）。 */
function runApply(stat) {
  const html = path.join(ROOT, 'index.html');
  if (!fs.existsSync(html)) return console.log('没有 index.html，跳过回填');
  const cands = fs.readdirSync(ROOT).filter((f) => /项目信息\\.json$/.test(f) && !f.startsWith('.'));
  if (!cands.length) return console.log('根目录没有「*-项目信息.json」，跳过回填（可在页面里点「导出 JSON」）');

  cands.sort((a, b) => fs.statSync(path.join(ROOT, b)).mtimeMs - fs.statSync(path.join(ROOT, a)).mtimeMs);
  const file = path.join(ROOT, cands[0]);
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return console.log('JSON 读不了：' + e.message); }
  const fields = (data && data.fields) || data || {};

  let src = fs.readFileSync(html, 'utf8');
  const m = /<script id="eqSeed" type="application\\/json">([\\s\\S]*?)<\\/script>/.exec(src);
  if (!m) return console.log('index.html 里找不到 eqSeed，可能不是股权项目的表单');
  let seed;
  try { seed = JSON.parse(m[1]); } catch (e) { return console.log('种子 JSON 坏了：' + e.message); }
  seed.fields = seed.fields || {};

  let n = 0;
  for (const k of Object.keys(fields)) {
    const v = fields[k];
    if (v == null || v === '') continue;
    if (!seed.fields[k] || !String(seed.fields[k]).trim()) { seed.fields[k] = v; n++; }
  }
  if (stat) seed.extract = { at: new Date().toISOString(), files: stat.files, chars: stat.chars };
  const json = JSON.stringify(seed).replace(/</g, '\\\\u003c');
  src = src.replace(m[0], '<script id="eqSeed" type="application/json">' + json + '<\\/script>');
  fs.writeFileSync(html, src, 'utf8');
  console.log('从 ' + cands[0] + ' 并入 ' + n + ' 个字段（空着的才填，已有的不动）');
}

function runJson() {
  const out = path.join(ROOT, '项目信息.json');
  if (fs.existsSync(out)) return console.log('已经有 项目信息.json 了，不覆盖');
  fs.writeFileSync(out, JSON.stringify({ name: '${name}', fields: {} }, null, 2), 'utf8');
  console.log('→ 项目信息.json（填好后跑 node 整理脚本.js --apply）');
}

const argv = process.argv.slice(2);
if (argv.includes('--json')) runJson();
else {
  const stat = runExtract();
  if (argv.includes('--apply')) runApply(stat);
}
`;
}

// ------------------------------------------------------------------ 人工说明
function renderManual(name) {
  return `# ${name} · 人工整理怎么做

> 不想开终端、不想配 AI 的话，就按这一页走。三条路子填的是同一份数据，随时可以切换。

## 一、先把资料收齐

1. 打开项目文件夹里的 \`00-资料\`。
2. 把 BP、审计报告、订单台账、访谈记录…**原样拖进去**，不用改名、不用分类。
   子文件夹随意建，脚本会递归读。
3. 顺手在 \`01-整理/02-尽调资料清单.md\` 里勾掉已经收到的 —— 一眼看出还差什么。

## 二、填信息表（20 分钟能填个大概）

1. 双击 \`index.html\`，用浏览器打开。
2. 从「基础信息」开始往下填。**不确定的格子就空着**，别硬编 —— 空着的地方一眼能看见。
3. 右上角有完成度进度条，填到 60% 就可以拿去讨论了，剩下的靠访谈补。
4. **在软件里打开时，改完就自动写进 index.html**（停手几秒，版本线自动收一版）。
   单独用浏览器打开的话，点「导出 JSON」存一份放到项目根目录，脚本能并回去。

## 三、写整理稿

1. 打开 \`01-整理/\` 里的 md 文件，左边开资料、右边写字。
2. 常用顺序：**立项要点 → 访谈提纲 → 尽调清单 → 投资报告**。
   访谈提纲要在见创始人**之前**写完，不然现场就是闲聊。
3. 数字后面都带一句出处（第几页、哪份文件），半年后回看才知道当时凭什么。

## 四、几个约定

| 约定 | 为什么 |
| --- | --- |
| 金额统一万元 | 混着亿和万，横向对比时会算错一个数量级 |
| 「待核实」不要写成「无」 | 前者是没查到，后者是查过没有，含义完全不同 |
| 公司自述和第三方数据分开写 | 尽调时要一条条验，混在一起就分不清哪条要验 |
| 每个判断后面跟证据 | 投委会第一个问的就是「你凭什么这么说」 |

## 五、想用 AI 的时候

把 \`AI填写指令.md\` 和 \`00-资料\` 一起交给 AI。它按口径填完会吐一份 JSON，
你把它放到项目根目录，然后：

\`\`\`bash
node 整理脚本.js --apply
\`\`\`

已有的格子不会被覆盖 —— 机器只补空的。
`;
}

// ------------------------------------------------------------------ README
function renderReadme(name, items) {
  const picked = items.filter((i) => i !== 'info').map((id) => ITEMS.find((x) => x.id === id)).filter(Boolean);
  const tree = [
    '├── index.html          项目信息表（双击就能填）',
    '├── 00-资料/            原始材料，拖进来就行',
    picked.length ? '├── 01-整理/            按模板生成的整理稿' : null,
    '├── AI填写指令.md       把这份和资料一起交给 AI',
    '├── 整理脚本.js         抽文字、回填（node 跑，零依赖）',
    '├── 人工整理.md         不开终端怎么走',
    '└── README.md           本文件',
  ].filter(Boolean).join('\n');

  return `# ${name}

股权投资项目。一个文件夹装完：原始资料、整理稿、可填表单、给 AI 的指令、抽取脚本。

\`\`\`
${tree}
\`\`\`

## 三条路，随便挑

| 路子 | 怎么做 | 适合 |
| --- | --- | --- |
| 人工 | 双击 \`index.html\` 直接填 | 手头资料不多，就想快速过一遍 |
| 代码 | \`node 整理脚本.js --apply\` | 资料几十份，先把文字全抽出来再读 |
| AI | 把 \`AI填写指令.md\` + \`00-资料\` 交给 AI | 想让它先出一版草稿 |

三条路写的是同一份东西（\`index.html\` 里那段 JSON 种子），不会互相打架：
脚本只填空格子，AI 也只填空格子，人改过的不会被覆盖。

## 一次完整的走法

1. 资料拖进 \`00-资料\`
2. \`node 整理脚本.js\` 抽文字 → 生成 \`01-整理/_原文摘录.md\`
3. 读摘录，填 \`index.html\`（或让 AI 填）
4. 按 \`01-整理/\` 里的骨架写立项要点、访谈提纲
5. 写完了在 Demonotes 里收一版，谁改了什么一目了然

## 字段口径

见 \`AI填写指令.md\` 第二节的表 —— 人看那节也一样，每个格子该填什么、从哪找、什么格式，都写清楚了。
`;
}

// ------------------------------------------------------------------ 抽取摘录
/**
 * 把抽出来的文字汇成一份 md。格式跟 `整理脚本.js` 生成的完全一致 ——
 * 两边都跑过的话，后者会覆盖前者，不会出现两份口径不同的摘录。
 */
function renderDump({ rows, skipped, total, at }) {
  const chars = rows.reduce((n, r) => n + r.text.length, 0);
  const out = [
    '# _原文摘录',
    '',
    '> 由 Demonotes 生成，**不要手改**（下次抽取会覆盖）。',
    '> 生成时间：' + (at || new Date().toLocaleString('zh-CN')),
    '> 来源：00-资料 共 ' + total + ' 个文件，抽出 ' + rows.length + ' 份文字，约 '
      + Math.round(chars / 1000) + ' 千字。',
    '',
  ];
  if (skipped && skipped.length) {
    out.push('## 没抽出来的', '');
    for (const [f, why] of skipped) out.push('- `' + f + '` —— ' + why);
    out.push('');
  }
  for (const r of rows) out.push('---', '', '## ' + r.rel + '　（' + r.kind + '）', '', r.text.trim(), '');
  return { md: out.join('\n'), chars };
}

/**
 * 从纯文字里**猜**几个字段。
 *
 * 定位很明确：让人少打几个字，不是替人下结论。所以只认格式最死的那几项
 * （公司全称、成立时间、注册资本、轮次、估值、人数…），而且只填空格子。
 * 猜错的成本要低 —— 每条都能一眼看出对不对，改掉就是。
 */
function guessFields(text) {
  const t = text || '';
  const one = (re, i) => {
    const m = re.exec(t);
    if (!m) return '';
    return (m[i == null ? 1 : i] || '').replace(/\s+/g, ' ').trim();
  };
  const f = {};

  // 公司全称：优先带「股份有限公司 / 有限公司」，取出现次数最多的那个
  const names = t.match(/[\u4e00-\u9fa5A-Za-z（）()·]{2,24}?(?:股份有限公司|有限责任公司|有限公司|集团)/g) || [];
  if (names.length) {
    const cnt = new Map();
    for (const n of names) cnt.set(n, (cnt.get(n) || 0) + 1);
    f.company = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }

  const founded = /成立于?\s*(\d{4})\s*年\s*(\d{1,2})?\s*月?/.exec(t);
  if (founded) f.founded = `${founded[1]} 年${founded[2] ? ' ' + founded[2] + ' 月' : ''}`;

  const cap = /注册资本[^\d\n]{0,8}([\d,.]+\s*万元|[\d,.]+\s*亿元)/.exec(t);
  if (cap) f.capital = cap[1].replace(/\s+/g, ' ');

  const staff = /(\d{2,5}\+?\s*名?员工)|员工\s*(\d{2,5})\s*[人名]/.exec(t);
  if (staff) f.staff = (staff[1] || ('员工 ' + staff[2] + ' 人')).replace(/\s+/g, ' ');

  const rd = /研发(?:团队|人员)\s*(\d{1,4})\s*[人名]/.exec(t);
  if (rd && f.staff) f.staff = f.staff.replace(/\s*$/, '') + `，研发 ${rd[1]} 人`;

  // 轮次：一份 BP 里会把 A1/A2/B1 全列一遍，取**最新**的那一轮（字母、数字都往后排）
  const rounds = t.match(/[A-D]\d?\+?\s*轮|\bPre-?IPO\b|天使轮/gi) || [];
  if (rounds.length) {
    const rank = (s) => {
      if (/Pre-?IPO/i.test(s)) return [9, 0];
      if (/天使/.test(s)) return [0, 0];
      const m = /([A-D])\s*(\d?)/i.exec(s);
      return m ? [m[1].toUpperCase().charCodeAt(0) - 64, Number(m[2] || 0)] : [0, 0];
    };
    rounds.sort((a, b) => {
      const x = rank(a), y = rank(b);
      return y[0] - x[0] || y[1] - x[1];
    });
    f.round = rounds[0].replace(/\s+/g, '');
  }

  const val = /投后估值[^\d\n]{0,8}([\d,.]+\s*亿元)/.exec(t);
  if (val) f.valuation = val[1].replace(/\s+/g, '');

  const amt = /(数千万[^\n。，,]{0,12}亿元?|数亿元|[一二三四五六七八九十两]亿元)/.exec(t);
  if (amt) f.amount = amt[1];

  const ip = /(\d+)\s*项\s*发明专利/.exec(t);
  const ipu = /(\d+)\s*项\s*实用新型/.exec(t);
  if (ip) f.ip = `发明专利 ${ip[1]} 项` + (ipu ? ` / 实用新型 ${ipu[1]} 项` : '');

  // 一句话简介：找含「聚焦 / 致力于 / 是一家 / 主营」的那句，限长
  const intro = /[^。\n]{0,10}(?:聚焦|致力于|专注于|是一家)[^。\n]{10,180}。/.exec(t);
  if (intro) f.intro = intro[0].trim();

  // 基地/子公司：一串「城市 + 城市」
  const site = /([\u4e00-\u9fa5]{2,4}(?:\s*[·、]\s*[\u4e00-\u9fa5]{2,4}){2,5})/.exec(t);
  if (site && /(?:北京|上海|广州|深圳|杭州|南京|苏州|成都|武汉|西安|合肥|宁波|常州|南通|青岛|济南|厦门|福州|长沙|郑州|天津|重庆|东莞|佛山|珠海|中山|嘉兴|绍兴|台州|温州|泉州|南昌|贵阳|昆明|南宁|海口|大连|沈阳|长春|哈尔滨|石家庄|太原|兰州|烟台|香港)/.test(site[1])) {
    f.site = site[1].replace(/\s*[·、]\s*/g, ' · ');
  }

  // 行业：从几个高频词里挑一个
  const IND = ['新材料', '半导体', '新能源', '储能', '生物医药', '高端装备', '工业软件', '人工智能', '光伏', '电池'];
  const hit = IND.filter((x) => t.includes(x)).slice(0, 2);
  if (hit.length) f.industry = hit.join(' / ');

  return f;
}

// ------------------------------------------------------------------ 对外

/**
 * 生成整个项目的文件清单。
 * @param {string} name
 * @param {string[]} items 勾选的 id
 * @returns {Array<{rel:string, content:string}>}
 */
function plan(name, items) {
  const picked = (items && items.length ? items : ITEMS.filter((i) => i.def || i.always).map((i) => i.id))
    .filter((id) => ITEMS.some((x) => x.id === id));
  if (!picked.includes('info')) picked.unshift('info');

  const out = [];
  out.push({ rel: 'index.html', content: renderForm(name, {}) });
  out.push({ rel: '00-资料/把资料放这里.md', content: `# 把资料放这里\n\nBP、审计报告、订单台账、访谈记录，原样拖进来即可。\n子文件夹随便建，脚本会递归读。\n\n> 支持直接抽文字：docx / pptx / xlsx / md / txt / csv\n> PDF 和 .doc 要另存为 docx（或直接复制文字到 md）。\n` });
  for (const id of picked) {
    const it = ITEMS.find((x) => x.id === id);
    if (!it || id === 'info') continue;
    const fn = RENDER_ITEM[id];
    if (fn) out.push({ rel: it.file, content: fn(name) });
  }
  out.push({ rel: '01-整理/_填完这份就算初稿.md', content: HEAD(`${name} · 整理进度`, '勾掉一项算一项，别让「差不多了」变成没底。') + `## 进度

- [ ] 资料收齐（对照 02-尽调资料清单）
- [ ] 信息表填到 60% 以上
- [ ] 立项要点写完
- [ ] 访谈提纲写完（见创始人之前）
- [ ] 投资报告提纲填充
- [ ] 待核实事项清零

## 备注

` });
  out.push({ rel: 'AI填写指令.md', content: renderAI(name, picked) });
  out.push({ rel: '整理脚本.js', content: renderScript(name) });
  out.push({ rel: '人工整理.md', content: renderManual(name) });
  out.push({ rel: 'README.md', content: renderReadme(name, picked) });
  return out;
}

module.exports = {
  META, ITEMS, GROUPS, ALL_FIELDS,
  renderForm, mergeSeed, writeSeed, logo, plan, jsonInScript,
  renderDump, guessFields,
  listMeta: () => ({ ...META }),
};
