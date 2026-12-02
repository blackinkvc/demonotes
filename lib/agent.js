/**
 * 「这一版是谁写的」—— agent 与基模的自动识别。
 *
 * 需求原话：「版本属性增加一个是用哪个 agent 哪个基模写的的栏目，自动识别，
 * 识别不了可人工填写」。所以这里的定位很清楚：
 *
 *   1. **只做识别，不做判断**。识别得出来就填上并标注「自动」，
 *      识别不出来就留空、标「待确认」，由人填——绝不敢瞎猜一个型号上去。
 *   2. **识别错了不要紧**。所有结果都能在界面上手改，手改的永远压过识别出来的。
 *
 * 两件事各用各的办法：
 *
 *   agent —— 看「痕迹文件」。各家 CLI 都会在自己干活过的目录里留下招牌文件
 *            （CLAUDE.md / AGENTS.md / .cursor/ …），这是最硬的证据，误判率极低。
 *
 *   基模 —— 痕迹文件里没有「模型」这一项，只能去文本里找型号字面量。
 *            先看**配置文件**（.claude/settings.json、.aider.conf.yml 这类，
 *            里面常常明写 model），再拿一份松散的型号清单去扫最近改过的几个
 *            文本文件。这一步天生是启发式，所以结果只当「自动值」，随时可覆盖。
 */

'use strict';
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- agent 痕迹
//
// 顺序 = 优先级。同时命中多个时，取靠前的那个当「主」，其余放在 evidence 里。
// 同一个项目的痕迹文件通常只有一套，所以冲突是少数情况。
const MARKERS = [
  { id: 'Claude Code', paths: ['CLAUDE.md', 'CLAUDE.local.md', '.claude', '.claude.json'] },
  { id: 'Codex', paths: ['AGENTS.md', 'codex.md', '.codex'] },
  { id: 'WorkBuddy', paths: ['.workbuddy'] },
  { id: 'Cursor', paths: ['.cursor', '.cursorrules', '.cursorignore'] },
  { id: 'GitHub Copilot', paths: ['.github/copilot-instructions.md'] },
  { id: 'Gemini CLI', paths: ['GEMINI.md', '.gemini'] },
  { id: 'Cline', paths: ['.cline', '.clinerules'] },
  { id: 'Roo Code', paths: ['.roo', '.roorules'] },
  { id: 'Aider', paths: ['.aider.conf.yml', '.aider.chat.history.md', '.aider.model.settings.yml', '.aiderignore'] },
  { id: 'Continue', paths: ['.continue'] },
  { id: 'Windsurf', paths: ['.windsurf', '.windsurfrules'] },
  { id: 'Trae', paths: ['.trae'] },
  { id: 'Zed', paths: ['.zed'] },
  { id: 'OpenCode', paths: ['.opencode', 'opencode.json'] },
];

// ---------------------------------------------------------------- 基模字面量
//
// 「松散清单」：宁可漏、不可错。写得太严会漏掉新模型，写得太宽会把
// 「本来在讲别的事」的正文误认成型号。所以：
//   - 一律要求带连字符或数字的完整型号样子（`claude-opus-4-6`、`gpt-5`、`gemini-2.5-pro`）
//   - 单个的词（opus / sonnet）不单独当型号，除非后面紧跟版本号
// 注意 `[\w.-]` 里的那根连字符：`\w` 只含字母数字下划线，**不含** `-`，
// 写成 `[\w.]+` 会把 `claude-sonnet-4-5` 截成 `claude-sonnet-4`（踩过）。
// 凡是型号里可能带连字符的，字符类都必须写成 `[\w.-]`。
const MODEL_RE = [
  /claude-(?:opus|sonnet|haiku)-[\w.-]+/i,     // claude-opus-4-6 / claude-sonnet-4-5
  /(?:opus|sonnet|haiku)[- ]?\d[\w.-]*/i,      // opus 4.6 / sonnet-4
  /gpt-\d[\w.-]*/i,                            // gpt-5 / gpt-5.1 / gpt-4o
  /\bo\d(?:-(?:mini|pro|preview))?\b/i,        // o3 / o3-mini / o4-mini
  /gemini-[\d.][\w.-]*/i,                      // gemini-2.5-pro
  /deepseek-[\w.-]+/i,                         // deepseek-r1-0528
  /qwen-?\d[\w.-]*/i,                          // qwen3-coder
  /glm-[\d.][\w.-]*/i,
  /grok-?\d[\w.-]*/i,
  /(?:kimi|moonshot)-[\w.-]+/i,
  /doubao-[\w.-]+/i,
  /minimax-[\w.-]+/i,
  /step-\d[\w.-]*/i,
  /ernie-[\w.-]+/i,
  /llama-[\d.][\w.-]*/i,                       // llama-3.1-70b
  /mistral-[\w.-]+/i,
  /claude-[\w.-]*\d[\w.-]*/i,                  // 兜底：claude-3.5 这种没有档位名的写法
];

// 明确写了模型的配置文件（相对项目根）。读不到就跳过，不报错。
const MODEL_FILES = [
  '.claude/settings.json', '.claude/settings.local.json', '.claude.json',
  '.codex/config.toml', '.codex/config.json',
  '.workbuddy/settings.json', '.workbuddy/config.json',
  '.aider.conf.yml', '.aider.model.settings.yml',
  '.continue/config.json', '.continue/config.yaml',
  'opencode.json', '.opencode/config.json',
  '.cursor/settings.json',
];

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.json', '.yml', '.yaml', '.toml', '.html', '.htm', '.js', '.ts']);
const MAX_SCAN_BYTES = 512 * 1024;   // 单个文件最多读这么多（正文里提一句型号就够，不用整篇读完）
const MAX_SCAN_FILES = 12;           // 最多翻几个文件
const MAX_SCAN_DEPTH = 3;

function exists(p) {
  try { fs.accessSync(p); return true; } catch (_) { return false; }
}

/** 找一个目录里的 agent 痕迹。返回 { agent, hits:[{agent,path}] } */
function detectAgent(dirAbs) {
  const hits = [];
  if (!dirAbs || !exists(dirAbs)) return { agent: '', hits };
  for (const m of MARKERS) {
    for (const rel of m.paths) {
      if (exists(path.join(dirAbs, rel))) hits.push({ agent: m.id, path: rel });
    }
  }
  return { agent: hits.length ? hits[0].agent : '', hits };
}

/** 在一段文字里找型号 */
function findModel(text) {
  if (!text) return '';
  for (const re of MODEL_RE) {
    const m = text.match(re);
    if (m) return m[0].trim();
  }
  return '';
}

/**
 * 从配置文件和最近改过的文本文件里找型号。
 * 先配置（可信），再正文（启发式）。返回 { model, from }
 */
function detectModel(dirAbs) {
  if (!dirAbs || !exists(dirAbs)) return { model: '', from: '' };

  for (const rel of MODEL_FILES) {
    const p = path.join(dirAbs, rel);
    if (!exists(p)) continue;
    let t = '';
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > MAX_SCAN_BYTES) continue;
      t = fs.readFileSync(p, 'utf8');
    } catch (_) { continue; }
    const m = findModel(t);
    if (m) return { model: m, from: rel };
  }

  // 再扫最近改过的几个文本文件。按 mtime 从新到旧，翻了 MAX_SCAN_FILES 个就收手——
  // 「谁写的」这件事只有最新那几次产出才说明问题，老文件里的型号多半是旧账。
  const cands = [];
  const walk = (dir, depth) => {
    if (depth > MAX_SCAN_DEPTH) return;
    let es;
    try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of es) {
      if (e.name.startsWith('.')) continue;      // 点开头的多半是配置/缓存，上面已经看过了
      if (e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (!e.isFile()) continue;
      if (!TEXT_EXT.has(path.extname(e.name).toLowerCase())) continue;
      try {
        const st = fs.statSync(p);
        if (st.size > MAX_SCAN_BYTES) continue;
        cands.push({ p, mtime: st.mtimeMs });
      } catch (_) {}
    }
  };
  walk(dirAbs, 0);
  cands.sort((a, b) => b.mtime - a.mtime);
  for (const c of cands.slice(0, MAX_SCAN_FILES)) {
    let t = '';
    try { t = fs.readFileSync(c.p, 'utf8'); } catch (_) { continue; }
    const m = findModel(t);
    if (m) return { model: m, from: path.relative(dirAbs, c.p).split(path.sep).join('/') };
  }
  return { model: '', from: '' };
}

/** 一把梭：agent + 基模 + 证据 */
function detect(dirAbs) {
  const a = detectAgent(dirAbs);
  const m = detectModel(dirAbs);
  return {
    agent: a.agent,
    model: m.model,
    evidence: {
      agent: a.hits.map((h) => h.path),
      modelFrom: m.from,
    },
  };
}

module.exports = { detect, detectAgent, detectModel, MARKERS, MODEL_RE };
