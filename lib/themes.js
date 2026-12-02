/**
 * 发布主题 —— 四套成稿风格，供 markdown 渲染与导出使用。
 *
 * 定位区别很重要：应用界面是深色的、给「干活」看的；**主题是给「读」的**，
 * 也就是导出/发布出去之后别人看到的样子。所以四套里有三套是浅底，
 * 只有赛博朋克是深底——那是它本来的样子。
 *
 * 每套的 CSS 都是自包含的一整块，导出时直接内联进 <style>，
 * 产物不依赖任何外部文件、不请求任何网络资源（离线打开也完整）。
 *
 * 结构约定（pageShell 产出），主题只需要负责给这些类上样式：
 *   .dn           最外层
 *   .dn-head      报头
 *     .dn-kicker  小字（栏目名）
 *     .dn-title   标题
 *     .dn-sub     副标题 / 摘要
 *     .dn-meta    日期等
 *   .dn-nav       多页站点的上一篇/下一篇/目录
 *   .dn-body      正文（里面是 .md 出来的标准标签）
 *   .dn-foot      页脚
 */

'use strict';

const FONT_SERIF = 'Georgia,"Times New Roman","Songti SC","STSong",SimSun,serif';
const FONT_SANS = '-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB",' +
  '"Microsoft YaHei","Segoe UI",Roboto,sans-serif';
const FONT_MONO = '"SF Mono",Menlo,Consolas,"Liberation Mono",monospace';

// ---------------------------------------------------------------- 复古
const RETRO = `
:root{
  --paper:#f6efdc;--paper2:#efe5cc;--ink:#33291d;--ink2:#6b5b45;--ink3:#9a8871;
  --red:#8f2d1e;--green:#3f5c3a;--rule:#d8c9a8;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--paper);color:var(--ink);
  font:17px/1.85 ${FONT_SERIF};
  /* 纸张颗粒：两层极淡的径向渐变叠出来，比贴图轻，导出的单文件也不用带资源 */
  background-image:
    radial-gradient(circle at 20% 30%,rgba(180,150,100,.06) 0 1px,transparent 1px),
    radial-gradient(circle at 70% 65%,rgba(180,150,100,.05) 0 1px,transparent 1px);
  background-size:23px 23px,31px 31px;
}
.dn{max-width:760px;margin:0 auto;padding:56px 30px 100px}
.dn-head{text-align:center;padding-bottom:26px;margin-bottom:36px;border-bottom:3px double var(--rule)}
.dn-kicker{
  font:600 11px/1 ${FONT_MONO};letter-spacing:.34em;text-transform:uppercase;
  color:var(--red);margin-bottom:16px;
}
.dn-title{margin:0;font-size:38px;line-height:1.28;font-weight:700;letter-spacing:.01em}
.dn-sub{margin-top:14px;font-size:16px;font-style:italic;color:var(--ink2);line-height:1.7}
.dn-meta{
  margin-top:16px;font:12px/1 ${FONT_MONO};letter-spacing:.1em;color:var(--ink3);
  text-transform:uppercase;
}
.dn-meta span+span::before{content:" \\00b7 ";margin:0 .5em;color:var(--rule)}

.dn-body{font-size:17px}
.dn-body h1,.dn-body h2,.dn-body h3,.dn-body h4{
  line-height:1.35;font-weight:700;letter-spacing:.01em;
}
.dn-body h1{font-size:29px;margin:2em 0 .7em}
.dn-body h2{
  font-size:23px;margin:2.2em 0 .8em;
  /* 章节号用装饰性短横线，老排版书里的味道 */
  padding-bottom:.28em;border-bottom:1px solid var(--rule);
}
.dn-body h2::before{content:"\\00a7\\00a0";color:var(--red);font-size:.78em}
.dn-body h3{font-size:19px;margin:1.8em 0 .6em;color:var(--green)}
.dn-body h4{font-size:17px;margin:1.6em 0 .5em;font-style:italic;color:var(--ink2)}
.dn-body p{margin:0 0 1.15em;text-align:justify;hyphens:auto}
/* 首段首字下沉——复古排版最认得出来的一个特征 */
.dn-body>p:first-of-type::first-letter{
  float:left;font-size:62px;line-height:.86;font-weight:700;
  padding:6px 10px 0 0;color:var(--red);
}
.dn-body ul,.dn-body ol{margin:0 0 1.15em;padding-left:1.6em}
.dn-body li{margin:.3em 0}
.dn-body li::marker{color:var(--red)}
.dn-body a{color:var(--red);text-decoration:none;border-bottom:1px dotted var(--red)}
.dn-body a:hover{border-bottom-style:solid}
.dn-body hr{border:0;height:24px;margin:2.2em 0;background:none;position:relative}
.dn-body hr::before{
  content:"\\2766\\00a0\\00a0\\2766\\00a0\\00a0\\2766";display:block;text-align:center;
  color:var(--rule);font-size:13px;letter-spacing:.2em;
}
.dn-body blockquote{
  margin:0 0 1.15em;padding:.3em 0 .3em 20px;border-left:3px solid var(--red);
  font-style:italic;color:var(--ink2);
}
.dn-body blockquote p:last-child{margin-bottom:0}
.dn-body code{
  font-family:${FONT_MONO};font-size:.85em;background:var(--paper2);
  border:1px solid var(--rule);padding:.1em .38em;border-radius:2px;
}
.dn-body pre{
  background:var(--paper2);border:1px solid var(--rule);padding:15px 17px;
  overflow:auto;margin:0 0 1.3em;border-radius:2px;
}
.dn-body pre code{background:none;border:0;padding:0;font-size:12.5px;line-height:1.7}
.dn-body img{max-width:100%;height:auto;display:block;margin:1.4em auto;
  border:1px solid var(--rule);padding:5px;background:#fff}
.dn-body table{border-collapse:collapse;width:100%;margin:0 0 1.3em;font-size:15px}
.dn-body th,.dn-body td{border-bottom:1px solid var(--rule);padding:9px 12px;text-align:left}
.dn-body th{border-bottom:2px solid var(--ink);font-weight:700;letter-spacing:.03em}
.dn-body tbody tr:nth-child(even){background:rgba(140,110,70,.05)}
.dn-body .tw{overflow-x:auto;margin:0 0 1.3em}

.dn-nav{
  margin:44px 0 0;padding-top:22px;border-top:3px double var(--rule);
  display:flex;flex-wrap:wrap;gap:10px 22px;font-size:15px;
}
.dn-nav a{color:var(--red);text-decoration:none}
.dn-nav a:hover{text-decoration:underline}
.dn-nav .k{font:11px/1 ${FONT_MONO};letter-spacing:.18em;color:var(--ink3);
  text-transform:uppercase;margin-right:8px}
.dn-foot{
  margin-top:56px;padding-top:20px;border-top:1px solid var(--rule);
  text-align:center;font:italic 13px/1.7 ${FONT_SERIF};color:var(--ink3);
}
`;

// ---------------------------------------------------------------- 赛博朋克
const CYBER = `
:root{
  --bg:#08080f;--bg2:#0f1020;--bg3:#161832;
  --fg:#dff3ff;--fg2:#7fa8c9;--fg3:#4a6a86;
  --cyan:#00f0ff;--magenta:#ff2e97;--yellow:#ffe600;--line:#1e2a4a;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--bg);color:var(--fg);
  font:15.5px/1.85 ${FONT_MONO};
  /* 扫描线：整页铺一层极细横纹，赛博感主要来自这里 */
  background-image:repeating-linear-gradient(
    to bottom,rgba(0,240,255,.035) 0 1px,transparent 1px 3px);
}
.dn{max-width:820px;margin:0 auto;padding:48px 26px 100px}
.dn-head{
  position:relative;padding:26px 26px 24px;margin-bottom:40px;
  border:1px solid var(--line);background:linear-gradient(160deg,var(--bg2),var(--bg));
}
/* 左上/右下两个直角装饰，霓虹的「取景框」 */
.dn-head::before,.dn-head::after{
  content:"";position:absolute;width:22px;height:22px;pointer-events:none;
}
.dn-head::before{top:-1px;left:-1px;border-top:2px solid var(--cyan);border-left:2px solid var(--cyan)}
.dn-head::after{bottom:-1px;right:-1px;border-bottom:2px solid var(--magenta);border-right:2px solid var(--magenta)}
.dn-kicker{
  font:600 11px/1 ${FONT_MONO};letter-spacing:.3em;text-transform:uppercase;
  color:var(--cyan);text-shadow:0 0 12px rgba(0,240,255,.75);margin-bottom:14px;
}
.dn-title{
  margin:0;font-size:31px;line-height:1.32;font-weight:700;letter-spacing:.01em;
  color:#fff;text-shadow:0 0 14px rgba(0,240,255,.45),2px 0 0 rgba(255,46,151,.5);
}
.dn-sub{margin-top:14px;font-size:14.5px;color:var(--fg2);line-height:1.75}
.dn-meta{margin-top:18px;font-size:11.5px;letter-spacing:.14em;color:var(--fg3);text-transform:uppercase}
.dn-meta span+span::before{content:" // ";color:var(--line)}

.dn-body h1,.dn-body h2,.dn-body h3,.dn-body h4{line-height:1.35;font-weight:700}
.dn-body h1{font-size:25px;margin:2em 0 .7em;color:#fff}
.dn-body h2{
  font-size:20px;margin:2.3em 0 .85em;color:var(--cyan);
  text-shadow:0 0 10px rgba(0,240,255,.4);
}
.dn-body h2::before{content:"> ";color:var(--magenta);text-shadow:none}
.dn-body h3{font-size:17px;margin:1.9em 0 .6em;color:var(--yellow)}
.dn-body h3::before{content:"# ";color:var(--fg3)}
.dn-body h4{font-size:15.5px;margin:1.6em 0 .5em;color:var(--magenta)}
.dn-body p{margin:0 0 1.1em;color:var(--fg)}
.dn-body strong{color:var(--yellow);font-weight:700}
.dn-body em{color:var(--cyan);font-style:normal}
.dn-body ul,.dn-body ol{margin:0 0 1.1em;padding-left:1.5em}
.dn-body li{margin:.28em 0}
.dn-body li::marker{color:var(--magenta)}
.dn-body a{
  color:var(--cyan);text-decoration:none;
  border-bottom:1px solid rgba(0,240,255,.4);text-shadow:0 0 8px rgba(0,240,255,.3);
}
.dn-body a:hover{background:rgba(0,240,255,.12);border-bottom-color:var(--cyan)}
.dn-body hr{border:0;border-top:1px dashed var(--line);margin:2.3em 0}
.dn-body blockquote{
  margin:0 0 1.1em;padding:.6em 1.1em;color:var(--fg2);
  border-left:2px solid var(--magenta);background:rgba(255,46,151,.06);
}
.dn-body blockquote p:last-child{margin-bottom:0}
.dn-body code{
  font-family:${FONT_MONO};font-size:.9em;color:var(--yellow);
  background:var(--bg3);border:1px solid var(--line);padding:.1em .4em;
}
.dn-body pre{
  position:relative;background:var(--bg2);border:1px solid var(--line);
  border-left:2px solid var(--cyan);padding:15px 17px;overflow:auto;margin:0 0 1.3em;
}
.dn-body pre code{background:none;border:0;padding:0;color:var(--fg);font-size:12.5px;line-height:1.7}
.dn-body img{max-width:100%;height:auto;display:block;margin:1.4em 0;
  border:1px solid var(--line);box-shadow:0 0 22px rgba(0,240,255,.16)}
.dn-body table{border-collapse:collapse;width:100%;margin:0 0 1.3em;font-size:13.5px}
.dn-body th,.dn-body td{border:1px solid var(--line);padding:8px 11px;text-align:left}
.dn-body th{background:var(--bg3);color:var(--cyan);font-weight:700;letter-spacing:.05em}
.dn-body tbody tr:nth-child(even){background:rgba(0,240,255,.035)}
.dn-body .tw{overflow-x:auto;margin:0 0 1.3em}

.dn-nav{
  margin:46px 0 0;padding:20px 22px;border:1px solid var(--line);
  background:var(--bg2);display:flex;flex-wrap:wrap;gap:8px 24px;font-size:13.5px;
}
.dn-nav a{color:var(--cyan);text-decoration:none}
.dn-nav a:hover{text-shadow:0 0 10px rgba(0,240,255,.65)}
.dn-nav .k{font-size:10.5px;letter-spacing:.2em;color:var(--fg3);text-transform:uppercase;margin-right:6px}
.dn-foot{
  margin-top:52px;padding-top:20px;border-top:1px solid var(--line);
  font-size:11.5px;letter-spacing:.12em;color:var(--fg3);text-transform:uppercase;
}
`;

// ---------------------------------------------------------------- 性冷淡
const MINIMAL = `
:root{
  --bg:#ffffff;--fg:#141414;--fg2:#6e6e6e;--fg3:#a6a6a6;--line:#e8e8e8;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--bg);color:var(--fg);
  font:16px/1.95 ${FONT_SANS};
  font-weight:400;-webkit-font-smoothing:antialiased;
}
.dn{max-width:680px;margin:0 auto;padding:104px 28px 140px}
.dn-head{padding-bottom:34px;margin-bottom:52px;border-bottom:1px solid var(--line)}
.dn-kicker{
  font:400 10.5px/1 ${FONT_SANS};letter-spacing:.26em;text-transform:uppercase;
  color:var(--fg3);margin-bottom:26px;
}
.dn-title{
  margin:0;font-size:31px;line-height:1.42;font-weight:500;letter-spacing:-.012em;
}
.dn-sub{margin-top:18px;font-size:15px;color:var(--fg2);line-height:1.85;font-weight:300}
.dn-meta{margin-top:22px;font-size:12px;color:var(--fg3);letter-spacing:.04em}
.dn-meta span+span::before{content:" — ";margin:0 .45em;color:var(--line)}

.dn-body h1,.dn-body h2,.dn-body h3,.dn-body h4{
  font-weight:500;line-height:1.5;letter-spacing:-.008em;
}
.dn-body h1{font-size:24px;margin:2.4em 0 .9em}
.dn-body h2{font-size:19.5px;margin:2.8em 0 .9em}
.dn-body h3{font-size:16.5px;margin:2.4em 0 .7em;color:#333}
.dn-body h4{font-size:15px;margin:2em 0 .6em;color:var(--fg2)}
.dn-body p{margin:0 0 1.55em;color:#2b2b2b;font-weight:300}
.dn-body ul,.dn-body ol{margin:0 0 1.55em;padding-left:1.35em}
.dn-body li{margin:.5em 0;font-weight:300}
.dn-body li::marker{color:var(--fg3)}
.dn-body a{color:var(--fg);text-decoration:none;border-bottom:1px solid var(--fg3)}
.dn-body a:hover{border-bottom-color:var(--fg)}
.dn-body strong{font-weight:600}
.dn-body hr{border:0;border-top:1px solid var(--line);margin:3.4em auto;width:100%}
.dn-body blockquote{
  margin:0 0 1.55em;padding:0 0 0 22px;border-left:1px solid var(--line);
  color:var(--fg2);font-weight:300;
}
.dn-body blockquote p:last-child{margin-bottom:0}
.dn-body code{
  font-family:${FONT_MONO};font-size:.86em;background:#f5f5f5;
  padding:.12em .4em;color:#333;
}
.dn-body pre{background:#fafafa;padding:18px 20px;overflow:auto;margin:0 0 1.7em;border-radius:0}
.dn-body pre code{background:none;padding:0;font-size:12.5px;line-height:1.8;color:#333}
.dn-body img{max-width:100%;height:auto;display:block;margin:2em 0}
.dn-body table{border-collapse:collapse;width:100%;margin:0 0 1.7em;font-size:14px;font-weight:300}
.dn-body th,.dn-body td{border-bottom:1px solid var(--line);padding:11px 14px;text-align:left}
.dn-body th{font-weight:500;color:var(--fg2);font-size:12.5px;letter-spacing:.06em;text-transform:uppercase}
.dn-body .tw{overflow-x:auto;margin:0 0 1.7em}

.dn-nav{
  margin:60px 0 0;padding-top:26px;border-top:1px solid var(--line);
  display:flex;flex-wrap:wrap;gap:12px 30px;font-size:13.5px;
}
.dn-nav a{color:var(--fg2);text-decoration:none}
.dn-nav a:hover{color:var(--fg)}
.dn-nav .k{font-size:10px;letter-spacing:.2em;color:var(--fg3);text-transform:uppercase;margin-right:8px}
.dn-foot{margin-top:80px;font-size:11.5px;color:var(--fg3);letter-spacing:.06em}
`;

// ---------------------------------------------------------------- 多巴胺
const DOPAMINE = `
:root{
  --bg:#fffdf7;--fg:#151515;--fg2:#5c5c5c;
  --coral:#ff5a4d;--yellow:#ffd12e;--teal:#00c2a8;--purple:#8b5cf6;--pink:#ff77c8;
  --line:#eae4d6;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--bg);color:var(--fg);
  font:16.5px/1.85 ${FONT_SANS};
  background-image:
    radial-gradient(circle at 8% 4%,rgba(255,90,77,.11),transparent 34%),
    radial-gradient(circle at 94% 12%,rgba(139,92,246,.11),transparent 30%),
    radial-gradient(circle at 50% 96%,rgba(0,194,168,.09),transparent 34%);
  background-attachment:fixed;
}
.dn{max-width:780px;margin:0 auto;padding:52px 26px 104px}
.dn-head{margin-bottom:40px}
.dn-kicker{
  display:inline-block;font:800 11px/1 ${FONT_SANS};letter-spacing:.2em;
  text-transform:uppercase;color:#fff;background:var(--coral);
  padding:8px 14px;border-radius:999px;margin-bottom:22px;
  box-shadow:0 3px 0 rgba(0,0,0,.12);
}
.dn-title{
  margin:0;font-size:36px;line-height:1.26;font-weight:800;letter-spacing:-.02em;
}
/* 标题左边一根粗色条，是整套里最抢眼的记忆点 */
.dn-title::before{
  content:"";display:inline-block;width:11px;height:.82em;margin-right:14px;
  background:linear-gradient(180deg,var(--coral),var(--purple));
  border-radius:6px;transform:translateY(1px);
}
.dn-sub{
  margin-top:20px;padding:16px 20px;font-size:15.5px;line-height:1.8;
  color:#3a3a3a;background:#fff;border-radius:16px;
  border:2px solid var(--line);box-shadow:0 3px 0 var(--line);
}
.dn-sub:empty{display:none}
.dn-meta{margin-top:20px;font-size:12.5px;font-weight:600;color:var(--fg2)}
.dn-meta span{
  display:inline-block;background:var(--yellow);color:#3a2c00;
  padding:4px 11px;border-radius:999px;margin-right:8px;
}
.dn-meta span+span::before{content:""}

.dn-body h1,.dn-body h2,.dn-body h3,.dn-body h4{
  line-height:1.35;font-weight:800;letter-spacing:-.015em;
}
.dn-body h1{font-size:28px;margin:2em 0 .8em}
.dn-body h2{
  display:inline-block;font-size:22px;margin:2.2em 0 .9em;
  padding:5px 15px;border-radius:11px;background:var(--yellow);
  box-shadow:0 3px 0 rgba(0,0,0,.1);
}
.dn-body h3{font-size:18.5px;margin:1.9em 0 .6em;color:var(--purple)}
.dn-body h4{font-size:16.5px;margin:1.6em 0 .5em;color:var(--teal)}
.dn-body p{margin:0 0 1.2em}
.dn-body strong{color:#000;font-weight:800;background:linear-gradient(transparent 62%,rgba(255,209,46,.75) 62%)}
.dn-body em{color:var(--purple);font-style:normal;font-weight:700}
.dn-body ul,.dn-body ol{margin:0 0 1.2em;padding-left:1.5em}
.dn-body li{margin:.36em 0}
.dn-body li::marker{color:var(--coral);font-weight:800}
.dn-body a{color:var(--coral);text-decoration:none;font-weight:700;border-bottom:2px solid rgba(255,90,77,.35)}
.dn-body a:hover{border-bottom-color:var(--coral)}
.dn-body hr{border:0;height:4px;margin:2.6em 0;border-radius:2px;
  background:linear-gradient(90deg,var(--coral),var(--yellow),var(--teal),var(--purple))}
.dn-body blockquote{
  margin:0 0 1.2em;padding:16px 20px;background:#fff;border-radius:16px;
  border:2px solid var(--teal);box-shadow:0 3px 0 rgba(0,194,168,.22);color:#2e2e2e;
}
.dn-body blockquote p:last-child{margin-bottom:0}
.dn-body code{
  font-family:${FONT_MONO};font-size:.86em;font-weight:600;
  background:#fff;color:var(--purple);border:2px solid var(--line);
  padding:.08em .4em;border-radius:7px;
}
.dn-body pre{
  background:#1a1a1a;border-radius:16px;padding:18px 20px;overflow:auto;
  margin:0 0 1.4em;box-shadow:0 4px 0 rgba(0,0,0,.2);
}
.dn-body pre code{background:none;border:0;padding:0;color:#f5f5f5;font-size:12.5px;line-height:1.75}
.dn-body img{max-width:100%;height:auto;display:block;margin:1.5em 0;
  border-radius:18px;box-shadow:0 4px 0 var(--line)}
.dn-body table{border-collapse:separate;border-spacing:0;width:100%;margin:0 0 1.4em;
  font-size:14.5px;background:#fff;border-radius:14px;overflow:hidden;
  border:2px solid var(--line)}
.dn-body th,.dn-body td{padding:11px 14px;text-align:left;border-bottom:1px solid var(--line)}
.dn-body th{background:var(--teal);color:#fff;font-weight:800;font-size:13px;letter-spacing:.03em}
.dn-body tbody tr:last-child td{border-bottom:0}
.dn-body tbody tr:nth-child(even){background:#faf7ef}
.dn-body .tw{overflow-x:auto;margin:0 0 1.4em}

.dn-nav{
  margin:48px 0 0;display:flex;flex-wrap:wrap;gap:12px;font-size:14.5px;
}
.dn-nav a{
  display:inline-block;background:#fff;color:var(--fg);text-decoration:none;font-weight:700;
  padding:10px 17px;border-radius:999px;border:2px solid var(--line);
  box-shadow:0 3px 0 var(--line);
}
.dn-nav a:hover{border-color:var(--coral);box-shadow:0 3px 0 rgba(255,90,77,.4)}
.dn-nav .k{display:none}
.dn-foot{
  margin-top:64px;padding-top:22px;border-top:2px dashed var(--line);
  font-size:12.5px;font-weight:600;color:var(--fg2);
}
`;

// ---------------------------------------------------------------- 深色
// 和应用界面同一套颜色：界面选深色、导出选「与界面一致」时，导出的页面
// 就是这套样子。四套导出风格里本来没有深色，加它才能让「跟随界面」在所有
// 界面风格下都有落点（界面=深色 + 导出=与界面一致 不能无处可去）。
const DARK = `
:root{
  --bg:#141516;--fg:#e6e8ea;--fg2:#9aa0a6;--fg3:#6b7075;--line:#2e3134;
  --acc:#5ee08a;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--bg);color:var(--fg);
  font:16px/1.9 ${FONT_SANS};
  font-weight:400;-webkit-font-smoothing:antialiased;
}
.dn{max-width:680px;margin:0 auto;padding:96px 28px 140px}
.dn-head{padding-bottom:30px;margin-bottom:48px;border-bottom:1px solid var(--line)}
.dn-kicker{
  font:400 10.5px/1 ${FONT_SANS};letter-spacing:.26em;text-transform:uppercase;
  color:var(--fg3);margin-bottom:22px;
}
.dn-title{margin:0;font-size:30px;line-height:1.44;font-weight:600;letter-spacing:-.012em}
.dn-sub{margin-top:16px;font-size:15px;color:var(--fg2);line-height:1.8;font-weight:300}
.dn-meta{margin-top:20px;font-size:12px;color:var(--fg3);letter-spacing:.04em}
.dn-meta span+span::before{content:" — ";margin:0 .45em;color:var(--line)}

.dn-body h1,.dn-body h2,.dn-body h3,.dn-body h4{font-weight:600;line-height:1.5}
.dn-body h1{font-size:23px;margin:2.4em 0 .9em}
.dn-body h2{font-size:19px;margin:2.8em 0 .9em}
.dn-body h3{font-size:16px;margin:2.4em 0 .7em;color:#cfd3d6}
.dn-body h4{font-size:14.5px;margin:2em 0 .6em;color:var(--fg2)}
.dn-body p{margin:0 0 1.5em;color:#cfd3d6;font-weight:300}
.dn-body ul,.dn-body ol{margin:0 0 1.5em;padding-left:1.35em}
.dn-body li{margin:.5em 0;font-weight:300}
.dn-body li::marker{color:var(--fg3)}
.dn-body a{color:var(--acc);text-decoration:none;border-bottom:1px solid rgba(94,224,138,.4)}
.dn-body a:hover{border-bottom-color:var(--acc)}
.dn-body strong{font-weight:600;color:#fff}
.dn-body hr{border:0;border-top:1px solid var(--line);margin:3.2em auto;width:100%}
.dn-body blockquote{
  margin:0 0 1.5em;padding:0 0 0 20px;border-left:2px solid var(--acc);
  color:var(--fg2);font-weight:300;
}
.dn-body blockquote p:last-child{margin-bottom:0}
.dn-body code{
  font-family:${FONT_MONO};font-size:.86em;background:#222426;
  padding:.12em .4em;color:#e6e8ea;border-radius:4px;
}
.dn-body pre{background:#1b1d1f;padding:18px 20px;overflow:auto;margin:0 0 1.7em;border-radius:8px;border:1px solid var(--line)}
.dn-body pre code{background:none;padding:0;font-size:12.5px;line-height:1.8;color:#cfd3d6}
.dn-body img{max-width:100%;height:auto;display:block;margin:2em 0}
.dn-body table{border-collapse:collapse;width:100%;margin:0 0 1.7em;font-size:14px;font-weight:300}
.dn-body th,.dn-body td{border-bottom:1px solid var(--line);padding:11px 14px;text-align:left}
.dn-body th{font-weight:500;color:var(--fg2);font-size:12.5px;letter-spacing:.06em;text-transform:uppercase}
.dn-body .tw{overflow-x:auto;margin:0 0 1.7em}

.dn-nav{
  margin:56px 0 0;padding-top:24px;border-top:1px solid var(--line);
  display:flex;flex-wrap:wrap;gap:12px 30px;font-size:13.5px;
}
.dn-nav a{color:var(--fg2);text-decoration:none}
.dn-nav a:hover{color:var(--acc)}
.dn-nav .k{font-size:10px;letter-spacing:.2em;color:var(--fg3);text-transform:uppercase;margin-right:8px}
.dn-foot{margin-top:76px;font-size:11.5px;color:var(--fg3);letter-spacing:.06em}
`;

const THEMES = [
  {
    id: 'dark', name: '深色', blurb: '应用同款深色 · 低对比 · 护眼',
    swatch: ['#141516', '#5ee08a', '#6aa8ff'], css: DARK,
    app: {
      bg: '#141516', bg2: '#1b1d1f', bg3: '#222426', bg4: '#282b2e',
      line: '#2e3134', fg: '#e6e8ea', fg2: '#9aa0a6', fg3: '#6b7075',
      acc: '#5ee08a', railbg: '#101112', onacc: '#0f1a12',
      // 内容区比 body 再深一档，面板才像「浮在桌面上」。浅色主题没这一档，
      // 直接取 bg（见 applyUiTheme），不然深棕字落在近黑底上等于看不见。
      canvas: '#0e0f10',
    },
  },
  {
    id: 'retro', name: '复古', blurb: '米黄纸张 · 衬线 · 首字下沉',
    swatch: ['#f6efdc', '#8f2d1e', '#3f5c3a'], css: RETRO,
    app: {
      bg: '#f6efdc', bg2: '#efe6d0', bg3: '#e8dcc4', bg4: '#e0d3b8',
      line: '#d9ccae', fg: '#2b2415', fg2: '#5c5340', fg3: '#8a7f66',
      acc: '#8f2d1e', railbg: '#eadfc4', onacc: '#ffffff',
    },
  },
  {
    id: 'cyber', name: '赛博朋克', blurb: '暗底霓虹 · 等宽 · 扫描线',
    swatch: ['#08080f', '#00f0ff', '#ff2e97'], css: CYBER,
    app: {
      bg: '#08080f', bg2: '#0d0d18', bg3: '#14142a', bg4: '#1b1b33',
      line: '#26264a', fg: '#e6f7ff', fg2: '#7fb6c9', fg3: '#4d7a8c',
      acc: '#00f0ff', railbg: '#05050a', onacc: '#04222a',
    },
  },
  {
    id: 'minimal', name: '性冷淡', blurb: '纯白 · 细线 · 大留白',
    swatch: ['#ffffff', '#141414', '#a6a6a6'], css: MINIMAL,
    app: {
      bg: '#ffffff', bg2: '#fafafa', bg3: '#f2f2f2', bg4: '#ebebeb',
      line: '#e8e8e8', fg: '#141414', fg2: '#6e6e6e', fg3: '#a6a6a6',
      acc: '#141414', railbg: '#f2f2f2', onacc: '#ffffff',
    },
  },
  {
    id: 'dopamine', name: '多巴胺', blurb: '高饱和 · 圆角 · 色块标题',
    swatch: ['#ff5a4d', '#00c2a8', '#ffd12e'], css: DOPAMINE,
    app: {
      bg: '#fffdf7', bg2: '#fff8ec', bg3: '#fff2dd', bg4: '#ffeccf',
      line: '#eae4d6', fg: '#151515', fg2: '#5c5c5c', fg3: '#8a8578',
      acc: '#ff5a4d', railbg: '#fff6e6', onacc: '#ffffff',
    },
  },
];

const DEFAULT_THEME = 'minimal';
const byId = new Map(THEMES.map((t) => [t.id, t]));

function getTheme(id) {
  return byId.get(id) || byId.get(DEFAULT_THEME);
}

/** 给前端挑模板用的元信息（不带 CSS，省流量） */
const themeList = () => THEMES.map(({ id, name, blurb, swatch, app }) => ({ id, name, blurb, swatch, app }));

/** 界面换肤用的配色：给某个主题（或默认深色）的 app 调色板 */
const appVars = (id) => (getTheme(id).app || {});

// ---------------------------------------------------------------- 页面外壳

const esc = (s) => String(s == null ? '' : s)
  .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * 拼一页完整的、自包含的 HTML。
 *
 * 注入脚本这件事要分两种场合：
 *   - 在应用里预览 → 要带上 inject，才能「点选元素写批注」
 *   - 导出给别人 → **绝不能带**，那是我们自己的调试工具，不该出现在别人的页面上
 * 所以由调用方通过 inject 显式决定，默认不带。
 */
function pageShell({ theme, title, kicker, subtitle, meta, body, nav, foot, inject, lang, extraCss }) {
  const t = getTheme(theme);
  const head = [];
  if (kicker) head.push(`<div class="dn-kicker">${esc(kicker)}</div>`);
  head.push(`<h1 class="dn-title">${esc(title)}</h1>`);
  if (subtitle) head.push(`<div class="dn-sub">${esc(subtitle)}</div>`);
  if (meta && meta.length) {
    head.push(`<div class="dn-meta">${meta.map((m) => `<span>${esc(m)}</span>`).join('')}</div>`);
  }

  return '<!doctype html><html lang="' + (lang || 'zh-CN') + '">'
    + '<head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + (subtitle ? `<meta name="description" content="${esc(subtitle)}">` : '')
    + `<title>${esc(title)}</title>`
    + `<style>${t.css}${extraCss || ''}</style>`
    + '</head><body>'
    + '<div class="dn">'
    + `<header class="dn-head">${head.join('')}</header>`
    + `<article class="dn-body md">${body}</article>`
    + (nav || '')
    + (foot ? `<footer class="dn-foot">${foot}</footer>` : '')
    + '</div>'
    + (inject || '')
    + '</body></html>';
}

module.exports = {
  THEMES, DEFAULT_THEME, getTheme, themeList, appVars, pageShell, esc,
};
