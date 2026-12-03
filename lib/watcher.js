/**
 * 目录监听 + 防抖合并
 *
 * 为什么必须防抖：agent 完成一次任务往往连续写多个文件
 * （index.html → style.css → app.js），不合并就会产生版本洪水。
 *
 * 优先使用 chokidar（跨平台、能正确处理 Windows 上的重复事件）；
 * 未安装时回退到 Node 原生 fs.watch。
 */
const fs = require('fs');
const path = require('path');

let chokidar = null;
try { chokidar = require('chokidar'); } catch (_) { chokidar = null; }

// 编辑器 / 系统临时文件，与 store.IGNORE_PATTERNS 保持一致。
// 放在这里只是省掉无意义的防抖计时器，真正的过滤在 scanFiles。
const NOISE = [/^\._/, /~$/, /^\.~lock\./, /^\$~/, /\.sw[a-p]$/i];
function isNoise(p) {
  const base = String(p).split(/[\\/]/).pop() || '';
  return NOISE.some((re) => re.test(base));
}

/**
 * 点开头的文件/目录（.pid / .env / .DS_Store / .workbuddy ...）一律不算产出物。
 * 与 store.isIgnored 的一刀切规则对齐，目的是让噪声连防抖计时器都别触发。
 *
 * 只检查 root 之下的路径段：root 自己叫什么名字不归这条规则管，
 * 否则监听一个名为 .hidden 的目录会把整个项目忽略掉。
 */
function hasDotSegment(rootPath, p) {
  const rel = path.relative(rootPath, String(p));
  if (!rel || rel === '.' || rel.startsWith('..')) return false;
  return rel.split(/[\\/]/).some((seg) => seg.startsWith('.'));
}

class WatcherManager {
  constructor({ onSnapshot, getDebounceMs, getMaxDepth }) {
    this.watchers = new Map(); // projectId -> {close}
    this.timers = new Map();   // projectId -> timeout
    this.muted = new Map();    // projectId -> 抑制自动收版到这个时间点
    this.onSnapshot = onSnapshot;
    this.getDebounceMs = getDebounceMs;
    this.getMaxDepth = getMaxDepth;
    this.backend = chokidar ? 'chokidar' : 'fs.watch';
  }

  isWatching(id) { return this.watchers.has(id); }

  /**
   * 接下来这段时间别为它自动收版。
   *
   * 为什么需要：编辑器里的「边改边自动保存」每停一下就写一次文件，
   * 而 watcher 眼里这就是「有人在产出」，防抖 3 秒后收一版 ——
   * 一顿编辑下来版本线里会多出七八个只差一个字的版本。
   * 写文件的人自己知道该什么时候收版（人点「完成」时），所以写的时候把它按住。
   */
  mute(id, ms) {
    const until = Date.now() + Math.max(0, Number(ms) || 2000);
    if (until > (this.muted.get(id) || 0)) this.muted.set(id, until);
    return until;
  }

  watch(project) {
    if (this.watchers.has(project.id)) return;
    const rootPath = project.path;
    if (!fs.existsSync(rootPath)) return;

    const trigger = () => this._schedule(project.id);

    if (chokidar) {
      // Android：共享存储（/storage/emulated/0）是 FUSE 挂载，inotify 在部分机型上
      // 收不到事件；应用切后台时 inotify 还可能被系统清掉。这类失败是**静默**的
      // ——「文件明明改了，一版都没收」，比多耗点电严重得多。所以这里直接轮询。
      const android = process.platform === 'android';
      const w = chokidar.watch(rootPath, Object.assign({
        ignoreInitial: true,
        depth: this.getMaxDepth(),
        ignored: (p) => /(^|[\\/])(node_modules|\.git|dist|build)(\1|$)/.test(p)
          || /_(demonotes|vibelens)/.test(p) || hasDotSegment(rootPath, p) || isNoise(p),
      }, android ? { usePolling: true, interval: 1500, binaryInterval: 1500 } : {}));
      w.on('add', trigger).on('change', trigger).on('unlink', trigger);
      w.on('error', () => { /* 忽略单个项目的监听错误 */ });
      this.watchers.set(project.id, { close: () => w.close() });
    } else {
      const native = this._watchNative(rootPath, trigger);
      this.watchers.set(project.id, { close: native });
    }
    console.log(`[watch] ${project.name} -> ${rootPath}  (${this.backend})`);
  }

  /** 原生回退：Linux 支持 recursive；Windows 需逐层注册 */
  _watchNative(rootPath, trigger) {
    const handles = [];
    let closed = false;
    const register = (dir, depth) => {
      if (closed || depth > this.getMaxDepth()) return;
      let h;
      try {
        h = fs.watch(dir, { recursive: true }, (_evt, filename) => {
          if (!filename) return;
          if (/_(demonotes|vibelens)/.test(filename)) return;
          // filename 是相对被监听目录的路径，resolve 成绝对路径再按 root 判断
          if (hasDotSegment(rootPath, path.resolve(rootPath, filename))) return;
          if (isNoise(filename)) return;
          if (/(^|[\\/])(node_modules|\.git|dist|build)(\1|$)/.test(filename)) return;
          trigger();
        });
      } catch (_) { return; }
      handles.push(h);
      // Windows 上 recursive 不生效时，补一层子目录注册
      if (process.platform === 'win32') {
        try {
          for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) register(path.join(dir, e.name), depth + 1);
          }
        } catch (_) { /* ignore */ }
      }
    };
    register(rootPath, 0);
    return () => { closed = true; handles.forEach((h) => { try { h.close(); } catch (_) {} }); };
  }

  unwatch(id) {
    const w = this.watchers.get(id);
    if (w) { try { w.close(); } catch (_) {} this.watchers.delete(id); }
    const t = this.timers.get(id);
    if (t) { clearTimeout(t); this.timers.delete(id); }
  }

  _schedule(id) {
    const old = this.timers.get(id);
    if (old) clearTimeout(old);
    // 抑制期内不光是「等久一点」，而是每次到点再问一遍：
    // 一直连续编辑的话 mute 会被反复往后推，这个 timer 也就一直往后顺延，
    // 直到人真的停下来才收版 —— 那正是「一次编辑会话 = 一个版本」。
    const fire = () => {
      const left = (this.muted.get(id) || 0) - Date.now();
      if (left > 0) {
        this.timers.set(id, setTimeout(fire, left + 300));
        return;
      }
      this.timers.delete(id);
      try {
        const r = this.onSnapshot(id, { source: 'auto' });
        if (r) console.log(`[snapshot] ${id} -> ${r.version} (${r.files.length} files)`);
      } catch (e) {
        console.error(`[snapshot] ${id} 失败:`, e.message);
      }
    };
    const wait = Math.max(0, (this.muted.get(id) || 0) - Date.now());
    this.timers.set(id, setTimeout(fire, Math.max(this.getDebounceMs(), wait + 300)));
  }

  closeAll() {
    for (const id of [...this.watchers.keys()]) this.unwatch(id);
  }
}

module.exports = { WatcherManager };
