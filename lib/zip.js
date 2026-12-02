/**
 * 最小 ZIP 写入器 —— 手写格式，不引外部依赖、不 shell out 调系统 zip。
 *
 * 为什么自己写：这个项目的约定是「零/极少依赖」，而 zip 是发布功能的唯一刚需
 * （导出整个文件夹给用户，必须是一个文件才方便拖来拖去）。Node 标准库没有 zip，
 * 但 zlib 有 deflateRawSync —— 剩下的只是拼三段结构，一共不到 150 行。
 *
 * 结构（按字节顺序）：
 *   [local header + 压缩数据] × N
 *   [central directory entry] × N
 *   [end of central directory]
 *
 * 两个容易写错、写错了系统能解开但会乱码/报错的地方：
 *   1. **中文文件名必须打 UTF-8 标志位**（general purpose flag 第 11 位 = 0x0800），
 *      否则 Finder / Windows 会按 CP437 解，中文名全是乱码。
 *   2. **偏移量**：central directory 里的 relativeOffset 指的是对应 local header
 *      在整个文件里的字节偏移。累加时少加一段，解压就会「中央目录完好但解不开」。
 */
'use strict';
const zlib = require('zlib');

// ---------------------------------------------------------------- CRC32
// 表驱动实现。zlib 只暴露 deflate，不暴露 crc32，所以自己算。
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---------------------------------------------------------------- DOS 时间
// ZIP 用的是 1980 纪元的 MS-DOS 打包时间，不是 Unix 时间戳。年份从 1980 起算。
function dosDateTime(d) {
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { date: date & 0xFFFF, time: time & 0xFFFF };
}

/** 目录条目：名字以 / 结尾、无内容、方法是 stored。有些解压器靠这个判断目录。 */
function isDirEntry(name) {
  return name.endsWith('/');
}

/**
 * @param {Array<{name:string, data?:Buffer|string, mtime?:Date}>} entries
 * @returns {Buffer} 完整的 zip
 */
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const e of entries) {
    const name = e.name.replace(/\\/g, '/');
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = isDirEntry(name) ? Buffer.alloc(0)
      : (Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data == null ? '' : e.data), 'utf8'));
    const { date, time } = dosDateTime(e.mtime instanceof Date ? e.mtime : new Date());

    // 目录不压缩（本来就没内容）。其余一律 deflate —— 文本能省一大截，
    // 已经压过的图片之类 deflate 后会略大，但差别很小，不值得为此判断内容类型。
    let method = 8;
    let body = null;
    if (isDirEntry(name) || raw.length === 0) {
      method = 0;
      body = raw;
    } else {
      const deflated = zlib.deflateRawSync(raw, { level: 6 });
      if (deflated.length < raw.length) body = deflated;
      else { method = 0; body = raw; }   // 压不动就原样存，别做负优化
    }

    const crc = crc32(raw);
    const flags = 0x0800;   // bit 11 = 文件名是 UTF-8。中文名全靠这一位。

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);   // local file header 签名
    lh.writeUInt16LE(20, 4);           // 解压所需版本 2.0
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);   // 压缩后大小
    lh.writeUInt32LE(raw.length, 22);    // 原始大小
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);             // extra field 长度
    chunks.push(lh, nameBuf, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);   // central directory 签名
    ch.writeUInt16LE(20, 4);           // 打包者版本
    ch.writeUInt16LE(20, 6);           // 解压所需版本
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);           // extra
    ch.writeUInt16LE(0, 32);           // comment
    ch.writeUInt16LE(0, 34);           // 起始磁盘号
    ch.writeUInt16LE(0, 36);           // 内部属性
    ch.writeUInt32LE(isDirEntry(name) ? 0x10 : 0, 38);  // 外部属性：目录位
    ch.writeUInt32LE(offset, 42);      // 对应 local header 的偏移
    central.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + body.length;
  }

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);   // EOCD 签名
  eocd.writeUInt16LE(0, 4);            // 本磁盘号
  eocd.writeUInt16LE(0, 6);            // 中央目录起始磁盘
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);      // 中央目录的偏移
  eocd.writeUInt16LE(0, 20);           // 注释长度

  return Buffer.concat([...chunks, cdBuf, eocd]);
}

module.exports = { makeZip, crc32 };
