'use strict';

/**
 * 新建 HTML 项目时可选的内容模板。
 *
 * 为什么模板长在服务端：新建是「一整个文件夹」的事（index.html + README.md），
 * 前端只该发「用哪个模板、叫什么名字」。模板本体放前端的话，换个入口（命令行、
 * 桌面壳、导入）就得再抄一份，改一处漏三处。
 *
 * 约定：
 *   - 每页都是**自包含**的：CSS 内联，不引外网字体/图片/脚本。断网、拷走、
 *     发给别人，长一个样。
 *   - 文字都写在标签里，不用 JS 渲染 —— 这样「所见即所得」点字就能改，
 *     不会出现「页面上看得见、源码里找不到」。
 *   - 中文优先排版：字号、行高、标点按中文阅读习惯给，不套英文那一套。
 */

const BASE = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.8 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  color:#191b21;background:#fff;-webkit-font-smoothing:antialiased}
h1,h2,h3,h4{line-height:1.32;margin:0;font-weight:650;letter-spacing:-.01em}
p{margin:0 0 1em}
a{color:#2f6fed;text-decoration:none}
a:hover{text-decoration:underline}
img{max-width:100%;height:auto;display:block}
code{font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f2f4f8;padding:1px 5px;border-radius:4px}
`;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ESC[c]);

function page(title, style, body) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${BASE}${style}
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

// ------------------------------------------------------------------ 1 空白
function tBlank(t) {
  return page(t, `.wrap{max-width:720px;margin:0 auto;padding:64px 24px}
h1{font-size:34px;margin-bottom:14px}
.lead{color:#5c6270;font-size:17px}
hr{border:0;border-top:1px solid #e8eaf0;margin:32px 0}
h2{font-size:19px;margin:28px 0 10px}
`, `<div class="wrap">
  <h1>${t}</h1>
  <p class="lead">从这里开始写。点一下这句话就能改。</p>
  <hr>
  <h2>一、</h2>
  <p>正文。</p>
  <h2>二、</h2>
  <p>正文。</p>
</div>
`);
}

// ------------------------------------------------------------------ 2 分析报告
function tReport(t) {
  return page(t, `.page{max-width:820px;margin:0 auto;padding:0 24px 72px}
.cover{padding:56px 0 28px;border-bottom:2px solid #191b21}
.kicker{font-size:12px;letter-spacing:.16em;color:#2f6fed;font-weight:600;text-transform:uppercase}
h1{font-size:38px;margin:12px 0 16px}
.meta{color:#6b7280;font-size:13px}
.abs{background:#f5f7fb;border-left:3px solid #2f6fed;padding:18px 20px;margin:32px 0;border-radius:0 8px 8px 0}
.abs h2{font-size:13px;color:#2f6fed;letter-spacing:.08em;margin-bottom:8px}
.abs p{margin:0;color:#31353f}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:28px 0}
.kpi{border:1px solid #e6e8ef;border-radius:10px;padding:16px}
.kpi b{display:block;font-size:26px;letter-spacing:-.02em}
.kpi span{color:#6b7280;font-size:12.5px}
section{margin:34px 0}
h2{font-size:21px;margin-bottom:12px}
h2 em{font-style:normal;color:#2f6fed}
.concl{border-top:1px solid #e6e8ef;padding-top:26px}
footer{margin-top:40px;color:#9aa0ac;font-size:12px}
@media(max-width:620px){.kpis{grid-template-columns:1fr}h1{font-size:29px}}`,
`
<div class="page">
  <header class="cover">
    <div class="kicker">分析报告</div>
    <h1>${t}</h1>
    <div class="meta">作者 · 2026 年 · 内部阅读</div>
  </header>

  <div class="abs">
    <h2>摘要</h2>
    <p>三句话说清结论：做了什么、发现了什么、建议怎么办。这一块写不好，正文再长也没人看。</p>
  </div>

  <div class="kpis">
    <div class="kpi"><b>+23%</b><span>核心指标同比</span></div>
    <div class="kpi"><b>1.8 万</b><span>样本量</span></div>
    <div class="kpi"><b>4 项</b><span>待验证假设</span></div>
  </div>

  <section>
    <h2><em>一</em>　背景与问题</h2>
    <p>为什么现在要谈这件事。把上下文补齐，别假设读者看过上一次的材料。</p>
    <p>要回答的问题：<strong>一句话写出核心问题。</strong></p>
  </section>

  <section>
    <h2><em>二</em>　主要发现</h2>
    <p>1. 第一个发现，配一个数字。</p>
    <p>2. 第二个发现，说清它和第一个的关系。</p>
    <p>3. 第三个发现，指出反常识的地方。</p>
  </section>

  <section>
    <h2><em>三</em>　方法说明</h2>
    <p>数据从哪来、口径是什么、哪些没算进去。这一段决定别人信不信上面的数字。</p>
  </section>

  <section class="concl">
    <h2>结论与建议</h2>
    <p>先给结论，再给动作。每条建议都要能落到「谁、什么时候、做什么」。</p>
  </section>

  <footer>本文档由 Demonotes 新建，改完保存即自动收一版。</footer>
</div>
`);
}

// ------------------------------------------------------------------ 3 作品集
function tPortfolio(t) {
  return page(t, `.wrap{max-width:1000px;margin:0 auto;padding:72px 24px 80px}
header{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px;
  padding-bottom:28px;border-bottom:1px solid #e8eaf0}
h1{font-size:42px;letter-spacing:-.03em}
.role{color:#6b7280;margin-top:6px}
.tagline{max-width:320px;color:#4b5160;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px;margin-top:36px}
.card{border:1px solid #e8eaf0;border-radius:14px;overflow:hidden;background:#fff;
  transition:transform .18s ease,box-shadow .18s ease}
.card:hover{transform:translateY(-3px);box-shadow:0 12px 28px rgba(18,22,33,.09)}
.thumb{height:150px;background:linear-gradient(135deg,#eef2ff,#dbe6ff);display:flex;align-items:center;
  justify-content:center;color:#8fa4d8;font-size:12px;letter-spacing:.18em}
.card:nth-child(2) .thumb{background:linear-gradient(135deg,#fff1e8,#ffe0cc);color:#d59a70}
.card:nth-child(3) .thumb{background:linear-gradient(135deg,#e9f8ef,#d3f0e0);color:#6fb08c}
.body{padding:16px 18px 20px}
.body h3{font-size:17px}
.body p{color:#6b7280;font-size:13.5px;margin:8px 0 0}
.body .tag{display:inline-block;margin-top:12px;font-size:11.5px;color:#2f6fed;background:#eff4ff;
  border-radius:999px;padding:2px 9px}
footer{margin-top:56px;padding-top:24px;border-top:1px solid #e8eaf0;color:#6b7280;font-size:13.5px;
  display:flex;flex-wrap:wrap;gap:18px}
`, `<div class="wrap">
  <header>
    <div>
      <h1>${t}</h1>
      <div class="role">产品设计 · 独立开发</div>
    </div>
    <p class="tagline">一句话说清你做什么、擅长什么、想接什么样的活。</p>
  </header>

  <div class="grid">
    <article class="card">
      <div class="thumb">封面 01</div>
      <div class="body">
        <h3>项目名称</h3>
        <p>做了什么、解决了什么问题、结果如何。两行以内。</p>
        <span class="tag">Web</span>
      </div>
    </article>
    <article class="card">
      <div class="thumb">封面 02</div>
      <div class="body">
        <h3>项目名称</h3>
        <p>做了什么、解决了什么问题、结果如何。两行以内。</p>
        <span class="tag">品牌</span>
      </div>
    </article>
    <article class="card">
      <div class="thumb">封面 03</div>
      <div class="body">
        <h3>项目名称</h3>
        <p>做了什么、解决了什么问题、结果如何。两行以内。</p>
        <span class="tag">工具</span>
      </div>
    </article>
  </div>

  <footer>
    <span>邮箱 hello@example.com</span>
    <span>GitHub @yourname</span>
    <span>微信 yourid</span>
  </footer>
</div>
`);
}

// ------------------------------------------------------------------ 4 公众号
function tWechat(t) {
  return page(t, `.wrap{max-width:660px;margin:0 auto;padding:44px 22px 80px}
h1{font-size:26px;line-height:1.45;margin-bottom:18px}
.byline{color:#9aa0ac;font-size:13px;margin-bottom:28px}
p{font-size:16.5px;line-height:1.95;color:#2b2f38;margin:0 0 1.25em;letter-spacing:.01em}
p strong{color:#111}
blockquote{margin:28px 0;padding:14px 18px;background:#f7f8fa;border-left:3px solid #d9dde5;
  color:#4a505c;font-size:15.5px}
blockquote p{margin:0}
h2{font-size:19px;margin:36px 0 14px;padding-left:10px;border-left:4px solid #2f6fed}
.figure{margin:28px 0}
.figure .ph{height:180px;border-radius:10px;background:linear-gradient(135deg,#eef1f6,#e2e7f0);
  display:flex;align-items:center;justify-content:center;color:#9aa4b8;font-size:12px;letter-spacing:.16em}
.figure figcaption{color:#9aa0ac;font-size:12.5px;text-align:center;margin-top:8px}
.end{text-align:center;color:#c2c7d0;letter-spacing:.5em;margin:42px 0 18px}
.sign{color:#6b7280;font-size:13.5px;text-align:center}
`, `<div class="wrap">
  <h1>${t}</h1>
  <div class="byline">作者 · 2026-01-01 · 约 6 分钟读完</div>

  <p>开头三行决定读者要不要往下翻。先给一个具体的场景，或者一个和他有关的判断，别从背景介绍写起。</p>

  <p>第二段把问题说透。公众号是窄栏阅读，一段别超过四行，长句子拆开。</p>

  <blockquote><p>「能被引用的一句话，放在这里。」</p></blockquote>

  <h2>一、发生了什么</h2>
  <p>摆事实。数字、时间、当事人，越具体越好。</p>

  <div class="figure">
    <div class="ph">配图</div>
    <figcaption>图注：说清这张图在讲什么，别只写「示意图」。</figcaption>
  </div>

  <h2>二、为什么会这样</h2>
  <p>给解释。可以引用别人的说法，但要标明是谁说的。</p>

  <h2>三、可以怎么办</h2>
  <p>给动作。读者看完能立刻做的一件事。</p>

  <div class="end">· · ·</div>
  <p class="sign">如果这篇对你有用，点个「在看」。</p>
</div>
`);
}

// ------------------------------------------------------------------ 5 小红书
function tXhs(t) {
  return page(t, `body{background:#faf7f5}
.wrap{max-width:520px;margin:0 auto;padding:24px 20px 64px}
.cover{aspect-ratio:3/4;border-radius:18px;background:linear-gradient(160deg,#ffd9d0 0%,#ffe9d6 55%,#fff3e6 100%);
  display:flex;flex-direction:column;justify-content:flex-end;padding:28px 26px;position:relative;overflow:hidden}
.cover::after{content:"";position:absolute;right:-40px;top:-40px;width:180px;height:180px;
  border-radius:50%;background:rgba(255,255,255,.45)}
.cover .badge{align-self:flex-start;background:rgba(255,255,255,.85);color:#b3552f;font-size:12px;
  padding:3px 10px;border-radius:999px;margin-bottom:auto;letter-spacing:.06em}
.cover h1{font-size:34px;line-height:1.28;color:#4a2a1c;letter-spacing:-.02em}
.cover .sub{margin-top:10px;color:#8a5c46;font-size:14px}
.pts{margin:24px 0 0;padding:0;list-style:none}
.pts li{background:#fff;border-radius:14px;padding:14px 16px;margin-bottom:10px;display:flex;gap:12px;
  font-size:15px;color:#3a3230;box-shadow:0 2px 8px rgba(120,80,60,.05)}
.pts li i{font-style:normal;color:#e2603f;font-weight:700;flex:none}
.tags{margin-top:22px;color:#8a7c76;font-size:13px;line-height:2}
.tags span{color:#3f7bd6;margin-right:10px}
.note{margin-top:26px;padding-top:18px;border-top:1px dashed #e6d8d1;color:#9c8d86;font-size:12.5px}
`, `<div class="wrap">
  <div class="cover">
    <span class="badge">经验分享</span>
    <h1>${t}</h1>
    <div class="sub">副标题：一句更具体的话</div>
  </div>

  <ul class="pts">
    <li><i>01</i><span>第一点：具体到能照做的程度，别写「多练习」。</span></li>
    <li><i>02</i><span>第二点：给一个数字或时间，可信度立刻不一样。</span></li>
    <li><i>03</i><span>第三点：说一个别人常踩的坑。</span></li>
    <li><i>04</i><span>第四点：留一句能被截图转发的话。</span></li>
  </ul>

  <div class="tags">
    <span>#标签一</span><span>#标签二</span><span>#标签三</span>
  </div>

  <div class="note">封面按 3:4 排，正文控制在 300 字以内，太长没人看完。</div>
</div>
`);
}

// ------------------------------------------------------------------ 6 落地页
function tLanding(t) {
  return page(t, `.wrap{max-width:1000px;margin:0 auto;padding:0 24px}
.hero{padding:96px 0 72px;text-align:center}
.pill{display:inline-block;font-size:12.5px;color:#2f6fed;background:#eff4ff;border-radius:999px;
  padding:5px 13px;margin-bottom:22px;letter-spacing:.04em}
h1{font-size:50px;letter-spacing:-.035em;line-height:1.14}
.hero p{margin:20px auto 30px;max-width:520px;color:#5c6270;font-size:17px}
.cta{display:inline-block;background:#191b21;color:#fff;padding:12px 26px;border-radius:999px;
  font-size:15px;font-weight:600}
.cta.ghost{background:#fff;color:#191b21;border:1px solid #d9dde6;margin-left:10px}
.feats{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;padding:20px 0 80px}
.feat{border:1px solid #e8eaf0;border-radius:14px;padding:22px 20px}
.feat .ico{width:34px;height:34px;border-radius:9px;background:#eff4ff;color:#2f6fed;
  display:flex;align-items:center;justify-content:center;font-size:15px;margin-bottom:14px}
.feat h3{font-size:16.5px;margin-bottom:8px}
.feat p{color:#6b7280;font-size:14px;margin:0}
.strip{border-top:1px solid #e8eaf0;padding:44px 0;text-align:center}
.strip h2{font-size:26px}
.strip p{color:#6b7280;margin:10px 0 22px}
@media(max-width:700px){.feats{grid-template-columns:1fr}h1{font-size:36px}.hero{padding:64px 0 48px}}`,
`
<div class="wrap">
  <section class="hero">
    <span class="pill">2026 全新版本</span>
    <h1>${t}</h1>
    <p>一句话说清它给谁用、解决什么。不要写「赋能」「一站式」这类词。</p>
    <a class="cta" href="#">开始使用</a>
    <a class="cta ghost" href="#">看文档</a>
  </section>

  <section class="feats">
    <div class="feat">
      <div class="ico">◆</div>
      <h3>快</h3>
      <p>说清快在哪：冷启动几秒、一步操作省掉几次点击。</p>
    </div>
    <div class="feat">
      <div class="ico">◇</div>
      <h3>准</h3>
      <p>说清准在哪：数据从哪来、怎么校验、错了怎么办。</p>
    </div>
    <div class="feat">
      <div class="ico">○</div>
      <h3>轻</h3>
      <p>说清轻在哪：不用注册、不装客户端、随时能带走。</p>
    </div>
  </section>

  <section class="strip">
    <h2>现在就可以试</h2>
    <p>不用信用卡，不用留邮箱。</p>
    <a class="cta" href="#">打开页面</a>
  </section>
</div>
`);
}

// ------------------------------------------------------------------ 7 简历
function tResume(t) {
  return page(t, `.page{max-width:800px;margin:0 auto;padding:64px 28px 72px}
header{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:10px;
  padding-bottom:22px;border-bottom:2px solid #191b21}
h1{font-size:32px;letter-spacing:-.02em}
.title{color:#6b7280;font-size:14px}
.contact{color:#6b7280;font-size:13px;text-align:right;line-height:1.9}
section{margin:30px 0}
h2{font-size:12px;letter-spacing:.18em;color:#2f6fed;margin-bottom:16px;text-transform:uppercase}
.item{display:grid;grid-template-columns:120px 1fr;gap:16px;padding-bottom:18px;margin-bottom:18px;
  border-bottom:1px solid #f0f2f6}
.item:last-child{border-bottom:0}
.when{color:#9aa0ac;font-size:12.5px;line-height:1.9}
.item h3{font-size:16px}
.item .org{color:#6b7280;font-size:13.5px;margin:2px 0 8px}
.item p{margin:0;font-size:14.5px;color:#31353f}
.skills{display:flex;flex-wrap:wrap;gap:8px}
.skills span{background:#f2f4f8;border-radius:6px;padding:4px 11px;font-size:13px;color:#3a4050}
@media(max-width:600px){.item{grid-template-columns:1fr}.contact{text-align:left}}`,
`
<div class="page">
  <header>
    <div>
      <h1>${t}</h1>
      <div class="title">岗位名称 · 所在城市</div>
    </div>
    <div class="contact">
      hello@example.com<br>
      138-0000-0000<br>
      github.com/yourname
    </div>
  </header>

  <section>
    <h2>经历</h2>
    <div class="item">
      <div class="when">2023 — 至今</div>
      <div>
        <h3>职位名称 · 公司</h3>
        <div class="org">部门 / 业务线</div>
        <p>用「动词 + 做了什么 + 结果数字」写。一条一件事，不超过两行。</p>
      </div>
    </div>
    <div class="item">
      <div class="when">2021 — 2023</div>
      <div>
        <h3>职位名称 · 公司</h3>
        <div class="org">部门 / 业务线</div>
        <p>挑最能证明能力的那件事，别把职责抄一遍。</p>
      </div>
    </div>
  </section>

  <section>
    <h2>项目</h2>
    <div class="item">
      <div class="when">2024</div>
      <div>
        <h3>项目名称</h3>
        <p>背景一句话、你负责什么、结果如何。有链接就放链接。</p>
      </div>
    </div>
  </section>

  <section>
    <h2>技能</h2>
    <div class="skills">
      <span>技能一</span><span>技能二</span><span>技能三</span><span>技能四</span><span>技能五</span>
    </div>
  </section>
</div>
`);
}

// ------------------------------------------------------------------ 8 说明文档
function tDoc(t) {
  return page(t, `body{background:#fbfbfd}
.layout{display:grid;grid-template-columns:212px 1fr;max-width:1080px;margin:0 auto}
nav{padding:44px 20px 60px;position:sticky;top:0;align-self:start;max-height:100vh;overflow:auto}
nav .brand{font-size:13px;font-weight:700;letter-spacing:.02em;margin-bottom:18px;color:#191b21}
nav a{display:block;color:#5c6270;font-size:13.5px;padding:5px 0}
nav a:hover{color:#2f6fed;text-decoration:none}
nav .sec{margin-top:16px;font-size:11px;letter-spacing:.14em;color:#a5abb8}
main{background:#fff;min-height:100vh;padding:56px 44px 80px;border-left:1px solid #eceef4}
h1{font-size:32px;margin-bottom:10px}
.lead{color:#6b7280;font-size:15.5px;margin-bottom:34px}
h2{font-size:20px;margin:36px 0 12px;scroll-margin-top:20px}
h3{font-size:15.5px;margin:22px 0 8px}
p{color:#31353f;font-size:15px}
pre{background:#1b1e26;color:#e6e9f0;padding:14px 16px;border-radius:10px;overflow:auto;
  font:12.5px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace}
.note{border-left:3px solid #2f6fed;background:#f5f8ff;padding:12px 16px;border-radius:0 8px 8px 0;
  font-size:14px;color:#31353f;margin:18px 0}
table{width:100%;border-collapse:collapse;font-size:14px;margin:18px 0}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid #eceef4}
th{color:#6b7280;font-weight:600;font-size:12.5px;letter-spacing:.04em}
@media(max-width:820px){.layout{grid-template-columns:1fr}nav{display:none}main{padding:36px 22px;border:0}}`,
`
<div class="layout">
  <nav>
    <div class="brand">${t}</div>
    <div class="sec">开始</div>
    <a href="#intro">简介</a>
    <a href="#install">安装</a>
    <div class="sec">使用</div>
    <a href="#usage">基本用法</a>
    <a href="#config">配置项</a>
    <div class="sec">其他</div>
    <a href="#faq">常见问题</a>
  </nav>

  <main>
    <h1 id="intro">${t}</h1>
    <p class="lead">一句话说清这份文档解决什么问题、读者是谁。</p>

    <h2>安装</h2>
    <p>给出最短的一条命令，其它安装方式放后面。</p>
    <pre>npm install &lt;package&gt;</pre>

    <h2>基本用法</h2>
    <p>先给一个能跑起来的最小例子，再解释参数。</p>
    <pre>npx &lt;cli&gt; --help</pre>
    <div class="note">容易踩的坑写在这里，用一句话提醒，别展开成长篇。</div>

    <h2>配置项</h2>
    <table>
      <thead><tr><th>字段</th><th>类型</th><th>说明</th></tr></thead>
      <tbody>
        <tr><td>name</td><td>string</td><td>名称</td></tr>
        <tr><td>dir</td><td>string</td><td>工作目录</td></tr>
        <tr><td>debug</td><td>boolean</td><td>打开调试日志</td></tr>
      </tbody>
    </table>

    <h2 id="faq">常见问题</h2>
    <h3>报错 X 怎么办</h3>
    <p>先查版本，再查路径。两句话给完。</p>
  </main>
</div>
`);
}

// ------------------------------------------------------------------ 9 时间线
function tTimeline(t) {
  return page(t, `.wrap{max-width:680px;margin:0 auto;padding:72px 24px 80px}
header{margin-bottom:44px}
h1{font-size:38px;letter-spacing:-.025em}
header p{color:#6b7280;margin:12px 0 0;font-size:15px}
ul{list-style:none;margin:0;padding:0 0 0 26px;border-left:1px solid #e3e6ee}
li{position:relative;padding:0 0 34px 0}
li::before{content:"";position:absolute;left:-32px;top:7px;width:11px;height:11px;border-radius:50%;
  background:#fff;border:2px solid #2f6fed;box-sizing:border-box}
li.done::before{background:#2f6fed}
.year{font:600 12.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#2f6fed;letter-spacing:.06em}
li h2{font-size:19px;margin:8px 0 6px}
li p{color:#5c6270;font-size:14.5px;margin:0}
.tag{display:inline-block;margin-top:10px;font-size:11.5px;color:#6b7280;background:#f2f4f8;
  border-radius:999px;padding:2px 9px}
`, `<div class="wrap">
  <header>
    <h1>${t}</h1>
    <p>按时间倒序，一条一件事。别写成流水账，每条都要有「所以呢」。</p>
  </header>

  <ul>
    <li class="done">
      <div class="year">2026 · 03</div>
      <h2>最近发生的一件事</h2>
      <p>说清发生了什么、带来了什么变化。</p>
      <span class="tag">里程碑</span>
    </li>
    <li class="done">
      <div class="year">2025 · 11</div>
      <h2>之前的节点</h2>
      <p>同一套写法：事件 + 影响。</p>
    </li>
    <li>
      <div class="year">2025 · 06</div>
      <h2>再往前</h2>
      <p>早期的节点可以写得短一点。</p>
    </li>
    <li>
      <div class="year">2024</div>
      <h2>起点</h2>
      <p>这件事是从哪开始的。</p>
    </li>
  </ul>
</div>
`);
}

// ------------------------------------------------------------------ 10 海报
function tPoster(t) {
  return page(t, `body{background:#0e1014;display:flex;justify-content:center;padding:32px 16px}
.poster{width:100%;max-width:480px;aspect-ratio:3/4;background:linear-gradient(155deg,#131722 0%,#1d2433 58%,#2a1f2a 100%);
  color:#f5f6f9;padding:40px 34px;display:flex;flex-direction:column;border-radius:6px;position:relative;overflow:hidden}
.poster::before{content:"";position:absolute;left:-60px;bottom:-60px;width:240px;height:240px;border-radius:50%;
  background:radial-gradient(circle,rgba(90,140,255,.35),transparent 68%)}
.kicker{font-size:11.5px;letter-spacing:.32em;color:#8ea8ff;margin-bottom:auto}
h1{font-size:52px;line-height:1.12;letter-spacing:-.035em;margin:0}
h1 span{color:#8ea8ff}
.sub{margin-top:18px;color:#a8b0c2;font-size:15px;line-height:1.7;max-width:300px}
.line{width:44px;height:2px;background:#5a7dff;margin:24px 0}
.foot{margin-top:auto;display:flex;justify-content:space-between;align-items:flex-end;
  font-size:12px;color:#8b93a6;letter-spacing:.06em}
@media(max-width:420px){h1{font-size:40px}.poster{padding:30px 24px}}`,
`
<div class="poster">
  <div class="kicker">分享 / 2026</div>
  <h1>${t}</h1>
  <div class="line"></div>
  <p class="sub">一句话副标题，点出最想让人记住的那件事。</p>
  <div class="foot">
    <span>你的名字</span>
    <span>03 / 12</span>
  </div>
</div>
`);
}

// ------------------------------------------------------------------

const LIST = [
  { id: 'blank', name: '空白页', desc: '一个标题一段话，从零开始写', tone: '#8b93a6', render: tBlank },
  { id: 'report', name: '分析报告', desc: '摘要、指标卡、分章节、结论建议', tone: '#2f6fed', render: tReport },
  { id: 'portfolio', name: '作品集', desc: '作品卡片网格 + 联系方式', tone: '#c98a4b', render: tPortfolio },
  { id: 'wechat', name: '公众号', desc: '窄栏长文，适合直接转发阅读', tone: '#1aad19', render: tWechat },
  { id: 'xhs', name: '小红书', desc: '3:4 封面 + 要点列表 + 标签', tone: '#e2603f', render: tXhs },
  { id: 'landing', name: '落地页', desc: '首屏主张 + 三个卖点 + 行动按钮', tone: '#191b21', render: tLanding },
  { id: 'resume', name: '简历', desc: '经历 / 项目 / 技能，一页装下', tone: '#5c6270', render: tResume },
  { id: 'doc', name: '说明文档', desc: '左侧目录 + 右侧正文，适合手册', tone: '#3f7bd6', render: tDoc },
  { id: 'timeline', name: '时间线', desc: '竖向节点，梳理过程与里程碑', tone: '#8e6fd8', render: tTimeline },
  { id: 'poster', name: '海报', desc: '3:4 大字版式，适合截图分享', tone: '#5a7dff', render: tPoster },
];

const byId = new Map(LIST.map((t) => [t.id, t]));

function list() {
  return LIST.map(({ id, name, desc, tone }) => ({ id, name, desc, tone }));
}

function get(id) {
  return byId.get(String(id || '')) || null;
}

/** 渲染成一份完整的 HTML。id 不认识时退回空白页，不报错——建文件失败比建错更难解释。 */
function render(id, title) {
  const t = get(id) || byId.get('blank');
  const safe = esc(title || '未命名');
  return t.render(safe);
}

/** 新项目里那份 README：说清这文件夹是什么、两个文件各管什么。 */
function readme(title, tplId) {
  const t = get(tplId) || byId.get('blank');
  const name = String(title || '未命名');
  return `# ${name}

这是一个独立的 HTML 页面项目，由 Demonotes 新建（模板：${t.name}）。

## 文件

- \`index.html\` —— 页面本体。改完保存，自动收一版。
- \`README.md\` —— 这份说明，可以随便改。

## 怎么改

左侧点开 \`index.html\`，顶栏切到「所见即所得」，点页面上的字直接改；要动布局就切「源码」。

## 待办

- [ ] 换掉模板里的示例文字
- [ ] 补真实内容 / 数据
- [ ] 发布或导出
`;
}

module.exports = { list, get, render, readme };
