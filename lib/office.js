'use strict';

/**
 * 从 Office 文件里抠纯文字 —— 只读，零依赖。
 *
 * 为什么自己写：docx/pptx/xlsx 本质上都是 zip 里塞 XML，Node 标准库有 zlib，
 * 缺的只是一个 zip 目录解析器。为了「读一份 PPT 的文字」去装 20MB 的 office 解析库，
 * 跟这个项目「能不装就不装」的调性不合。
 *
 * 只做一件事：**把字按阅读顺序捞出来**。不还原样式、不还原表格边框、不处理图片
 * 里的字（那得 OCR）。对「整理成一份项目信息表」这个用途来说，够用。
 *
 * 注意：这个文件会被原样嵌进用户项目里的 `整理脚本.js`（见 lib/equity.js），
 * 所以**不要在这里 require 项目内的其他模块**，只用 Node 内置的 zlib / fs。
 */

const zlib = require('zlib');

// ------------------------------------------------------------------ zip 读
// 只认两种压缩方法：0 = 原样存、8 = deflate。Office 文件只会用这两种。
const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

/**
 * @param {Buffer} buf
 * @returns {Map<string, () => Buffer>} 名字 → 惰性解压函数（大文件不读就不解）
 */
function readZip(buf) {
  // EOCD 在文件末尾，后面最多跟 65535 字节的注释，所以从尾部往前找签名。
  let eocd = -1;
  const from = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= from; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是 zip 文件（找不到目录结尾）');

  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();

  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CEN) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cmtLen = buf.readUInt16LE(p + 32);
    const locOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + cmtLen;

    if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
    out.set(name, () => {
      if (buf.readUInt32LE(locOff) !== SIG_LOC) throw new Error('zip 局部头坏了: ' + name);
      const lNameLen = buf.readUInt16LE(locOff + 26);
      const lExtra = buf.readUInt16LE(locOff + 28);
      const start = locOff + 30 + lNameLen + lExtra;
      const raw = buf.subarray(start, start + compSize);
      if (method === 0) return raw;
      if (method === 8) return zlib.inflateRawSync(raw);
      throw new Error('不支持的压缩方法 ' + method);
    });
  }
  return out;
}

// ------------------------------------------------------------------ XML
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unxml(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (m, k) => {
    if (k[0] === '#') {
      const n = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENT[k] != null ? ENT[k] : m;
  });
}

const xmlText = (s) => unxml(String(s == null ? '' : s)).replace(/\s+/g, ' ').trim();
const readXml = (zip, name) => (zip.has(name) ? zip.get(name)().toString('utf8') : '');

/**
 * 段落化：把 `<w:p>` / `<a:p>` 当一个段落，段内 `<w:t>`/`<a:t>` 直接接起来
 * （**中间不插空格** —— 中文一句话常被拆成十几个 run，插空格会变成「晶 澜 光 电」）。
 */
function paragraphs(xml) {
  const out = [];
  const re = /<(w|a):p\b[^>]*>([\s\S]*?)<\/\1:p>/g;
  let m;
  while ((m = re.exec(xml))) {
    const inner = m[2];
    let s = '';
    const tr = /<(w|a):t\b[^>]*>([\s\S]*?)<\/\1:t>/g;
    let t;
    while ((t = tr.exec(inner))) s += unxml(t[2]);
    // 换行符单独成行、制表符当空格：表格里全靠它分列
    s = s.replace(/<w:br\s*\/>/g, '\n').replace(/\u00a0/g, ' ');
    const joined = s.replace(/\s*\n\s*/g, '\n');
    if (joined.trim()) out.push(joined.trim());
  }
  return out;
}

/** docx：正文 + 页眉页脚（公司名常写在页眉里） */
function docxText(buf) {
  const zip = readZip(buf);
  const parts = [];
  const body = readXml(zip, 'word/document.xml');
  const rows = body ? paragraphs(body) : [];
  if (rows.length) parts.push(rows.join('\n'));
  for (const name of ['word/header1.xml', 'word/footer1.xml']) {
    const x = readXml(zip, name);
    if (!x) continue;
    const ps = paragraphs(x);
    if (ps.length) parts.push(ps.join('\n'));
  }
  return parts.join('\n\n');
}

/** pptx：一页一段，页与页之间插分隔线，方便人眼对回原稿 */
function pptxText(buf) {
  const zip = readZip(buf);
  const names = [];
  for (const k of zip.keys()) {
    const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(k);
    if (m) names.push({ n: Number(m[1]), k });
  }
  names.sort((a, b) => a.n - b.n);
  const out = [];
  for (const s of names) {
    const ps = paragraphs(readXml(zip, s.k));
    if (!ps.length) continue;
    out.push(`— 第 ${s.n} 页 —\n${ps.join('\n')}`);
  }
  return out.join('\n\n');
}

/** xlsx：共享字符串池 + 每张表的单元格，按行拼成 a | b | c */
function xlsxText(buf) {
  const zip = readZip(buf);
  const pool = [];
  const ss = readXml(zip, 'xl/sharedStrings.xml');
  if (ss) {
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(ss))) {
      const t = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let s = '';
      let x;
      while ((x = t.exec(m[1]))) s += unxml(x[1]);
      pool.push(s.trim());
    }
  }
  const out = [];
  for (const k of [...zip.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()) {
    const xml = readXml(zip, k);
    const re = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let m;
    const lines = [];
    while ((m = re.exec(xml))) {
      const cells = [];
      const cr = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let c;
      while ((c = cr.exec(m[1]))) {
        const attrs = c[1] || '';
        const kind = (/\bt="([^"]+)"/.exec(attrs) || [])[1];
        const v = (/<v>([\s\S]*?)<\/v>/.exec(c[2]) || [])[1];
        const inline = (/<t\b[^>]*>([\s\S]*?)<\/t>/.exec(c[2]) || [])[1];
        let val = '';
        if (kind === 's' && v != null) val = pool[Number(v)] || '';
        else if (kind === 'inlineStr' && inline != null) val = unxml(inline);
        else if (v != null) val = unxml(v);
        cells.push(val.trim());
      }
      if (cells.some((x) => x)) lines.push(cells.join(' | '));
    }
    if (lines.length) out.push(lines.join('\n'));
  }
  return out.join('\n\n');
}

/** 纯文本类（md / txt / csv）直接读；别的返回 null 让调用方决定怎么办 */
function plainText(buf) {
  const t = buf.toString('utf8');
  // 二进制文件用 utf8 解出来会有一堆 \u0000；这种就别当文本处理
  let zeros = 0;
  for (let i = 0; i < Math.min(t.length, 4096); i++) if (t.charCodeAt(i) === 0) zeros++;
  return zeros > 4 ? null : t;
}

const KIND = {
  '.docx': 'docx', '.docm': 'docx',
  '.pptx': 'pptx', '.pptm': 'pptx',
  '.xlsx': 'xlsx', '.xlsm': 'xlsx',
};

/**
 * 抽一个文件的文字。认不出来就返回 {text:'', why:'…'}，不抛异常 ——
 * 批量整理时一个坏文件不该让整批停下。
 */
function extractText(buf, filename) {
  const ext = String(filename).toLowerCase().match(/\.[a-z0-9]+$/);
  const e = ext ? ext[0] : '';
  try {
    if (KIND[e] === 'docx') return { text: docxText(buf), kind: 'docx' };
    if (KIND[e] === 'pptx') return { text: pptxText(buf), kind: 'pptx' };
    if (KIND[e] === 'xlsx') return { text: xlsxText(buf), kind: 'xlsx' };
    if (['.md', '.txt', '.csv', '.json', '.html', '.htm'].includes(e)) {
      const t = plainText(buf);
      return t == null ? { text: '', kind: 'bin', why: '看着是二进制，跳过' } : { text: t, kind: 'txt' };
    }
    if (e === '.pdf') return { text: '', kind: 'pdf', why: 'PDF 要另存为 docx，或直接复制文字' };
    if (e === '.doc') return { text: '', kind: 'doc', why: '老 .doc 打不开，用 Word 另存为 .docx' };
    return { text: '', kind: 'other', why: '这种格式读不了' };
  } catch (err) {
    return { text: '', kind: 'err', why: err.message };
  }
}

module.exports = { readZip, extractText, docxText, pptxText, xlsxText };
