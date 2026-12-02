/**
 * 完整度分析 —— 「简单计算」之外的两条 AI 路（本地 API / 线上 API）。
 *
 * 「简单计算」不经过这里：文件清单本来就在前端手里（版本的 v.files），
 * 纯本地加减乘除没必要绕一圈服务端。这里只管把清单送去 AI。
 *
 * 设计原则是轻：
 *   · 清单只发「相对路径 + 字节数」，不读文件内容，最多 300 行，超了截断说明；
 *   · 本地 / 线上都走 OpenAI 兼容的 /chat/completions —— Ollama、LM Studio、
 *     MLX 服务和各家线上 API 全都认这一个形状，不用每家写一遍；
 *   · 回包只要求一小段 JSON，解析不出来就把整段文字当摘要带回去，不让用户白等。
 */

const MANIFEST_CAP = 300;

/**
 * 把一版快照压成给 AI 看的清单。v 来自 store.getVersion()：
 * v.files 是 [{relPath, size, hash, oversize}]，这里只取前两个。
 */
function buildManifest(v, project) {
  const files = (v && v.files) || [];
  const lines = files.slice(0, MANIFEST_CAP)
    .map((f) => `${f.relPath} (${f.size}B${f.oversize ? ',超大未入库' : ''})`);
  if (files.length > MANIFEST_CAP) {
    lines.push(`…（其余 ${files.length - MANIFEST_CAP} 个文件省略）`);
  }
  return [
    `项目：${(project && project.name) || ''}`,
    `工作目录：${(project && project.path) || ''}`,
    `版本：${(v && v.version) || ''}，`
      + (v && v.entry ? `入口文件：${v.entry}` : '没有固化入口文件'),
    `文件总数：${files.length}`,
    '文件清单（相对路径 + 大小）：',
    ...lines,
  ].join('\n');
}

/** 把接口地址补成完整的 /chat/completions：容忍只填根、填到 /v1、填全路径三种写法 */
function chatUrl(base) {
  let u = String(base || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  if (/\/chat\/completions$/.test(u)) return u;
  if (/\/v\d+$/.test(u)) return u + '/chat/completions';
  return u + '/v1/chat/completions';
}

/** 从回复里抠 JSON：容忍 ```json 围栏、前后废话。抠不出来返回 null。 */
function extractJson(text) {
  const s = String(text || '');
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
}

/**
 * 调一次 AI。
 * cfg.analyze 形如 { localUrl, localModel, onlineUrl, onlineKey, onlineModel }
 * mode 只会是 'local' | 'online'（'simple' 根本不会走到这）。
 * 返回 { score, summary, issues, model }；失败 throw Error（消息给界面直接显示）。
 */
async function analyzeWithAI(cfg, mode, v, project) {
  const isLocal = mode !== 'online';
  const base = isLocal ? cfg.localUrl : cfg.onlineUrl;
  const model = (isLocal ? cfg.localModel : cfg.onlineModel) || '';
  const key = isLocal ? '' : cfg.onlineKey || '';
  const url = chatUrl(base);
  if (!url) throw new Error(isLocal ? '本地 API 地址没填（设置 → 完整度分析）' : '线上 API 地址没填');
  if (!model) throw new Error(isLocal ? '本地模型名没填（例如 qwen3:8b）' : '线上模型名没填');
  if (!isLocal && !key) throw new Error('线上 API Key 没填');

  const sys = [
    '你是项目文件完整度分析器。用户给你一个版本快照的文件清单（相对路径+大小），',
    '你评估这一版作为「项目产出物 / 资料包」的完整程度：入口文件、说明文档、目录结构、',
    '缺失的关键文件、可疑的占位或空壳迹象。不要臆造清单里不存在的文件。',
    '只输出一个 JSON 对象，不要任何其它文字，形状如下：',
    '{"score":0到100的整数,"summary":"一句话结论（30字内）",',
    ' "issues":[{"level":"bad|warn|info","title":"问题（15字内）","detail":"具体说明（50字内）"}]}',
    'level 含义：bad=明显缺陷（缺入口/空壳），warn=建议补齐（缺说明/结构混乱），info=可忽略的观察。',
    'issues 最多 6 条，没有问题就给空数组。',
  ].join('');

  const manifest = buildManifest(v, project);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), isLocal ? 120000 : 60000);
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: Object.assign({ 'Content-Type': 'application/json' },
        key ? { Authorization: 'Bearer ' + key } : {}),
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: manifest },
        ],
        temperature: 0.2,
        stream: false,
      }),
    });
  } catch (e) {
    throw new Error(e.name === 'AbortError'
      ? (isLocal ? '本地模型响应超时（120 秒）' : '线上 API 响应超时（60 秒）')
      : '连不上接口：' + e.message);
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) {
    let detail = '';
    try { detail = (await r.text()).slice(0, 200); } catch (_) {}
    throw new Error(`接口返回 ${r.status}${detail ? '：' + detail : ''}`);
  }
  let data;
  try { data = await r.json(); } catch (_) { throw new Error('回包不是 JSON'); }
  const text = (data.choices && data.choices[0] && data.choices[0].message
    && data.choices[0].message.content) || '';
  if (!text) throw new Error('回包里没有内容');
  const j = extractJson(text);
  if (!j) {
    // 模型没守规矩也给个结果：原文当摘要，分数不计
    return { score: null, summary: text.trim().slice(0, 200), issues: [], model, raw: true };
  }
  const issues = Array.isArray(j.issues) ? j.issues.slice(0, 8).map((x) => ({
    level: ['bad', 'warn', 'info'].includes(x.level) ? x.level : 'info',
    title: String(x.title || '').slice(0, 40),
    detail: String(x.detail || '').slice(0, 160),
  })) : [];
  let score = Number(j.score);
  if (!Number.isFinite(score)) score = null;
  else score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    summary: String(j.summary || '').slice(0, 200),
    issues,
    model,
  };
}

module.exports = { analyzeWithAI, buildManifest, chatUrl };
