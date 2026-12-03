// Demonotes —— macOS 原生外壳
//
// 职责只有三件事：
//   1. 把内置的 node 拉起来跑 server.js（用户机器上不需要装 node）
//   2. 用 WKWebView 开一个真正的窗口，而不是把界面丢给浏览器
//   3. 退出时收拾干净，不留孤儿进程
//
// 为什么不用 Electron：那要多塞一个 Chromium（+200MB）。这里只用系统自带的
// WKWebView，省下的全是体积。整个 app 的大头就是那个 node 二进制。

import Cocoa
import WebKit

// ---------------------------------------------------------------- 常量

let kAppPort = 7700
let kPreviewPort = 7701
let kUIURLString = "http://127.0.0.1:\(kAppPort)/"

let kAppName = "Demonotes"
/// 版本号**从 Info.plist 读**，不在源码里手抄一份。
/// 这样它只有一处真值（make-app.sh 的 VERSION），不会出现「plist 升了、代码里还是旧的」。
/// 直接跑裸二进制（不经 .app 包）时读不到，退成 "?"——它只出现在日志里，不影响任何功能。
let kAppVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "?"
let kSourceDirName = "demonotes"        // Resources 下放源码的子目录（与 make-app.sh 必须一致）
let kHomeDirName = ".demonotes"
let kLegacyHomeName = ".vibelens"

/// 迁移成功的来源目录。留给 logLine 用——迁移是「一次性、动数据、又静默」的操作，
/// 不留痕的话，用户哪天发现 ~/.vibelens 不见了来问，日志里一个字都查不到。
var gMigratedFrom: String?

/// 数据目录：改名后从 .vibelens 迁到 .demonotes。
///
/// 这段逻辑必须在这里执行、而且必须在任何一次 createDirectory 之前跑完。
/// 原因：下面 logLine 里的 createDirectory 会先把空的新目录建出来，一旦如此，
/// node 侧「新目录不存在才迁移」的判断就永远不成立——用户的版本库会一直留在
/// 旧目录里，表现就是「换了新版，项目和版本全不见了」。两边逻辑必须一致。
///
/// 迁移失败就退回旧目录继续用：宁可继续顶着旧名字，也不能因为改名丢数据。
func resolveHomeDir() -> URL {
  let fm = FileManager.default
  let home = fm.homeDirectoryForCurrentUser
  let env = ProcessInfo.processInfo.environment
  for key in ["DEMONOTES_HOME", "VIBELENS_HOME"] {
    if let v = env[key], !v.isEmpty { return URL(fileURLWithPath: v, isDirectory: true) }
  }
  let newDir = home.appendingPathComponent(kHomeDirName, isDirectory: true)
  let oldDir = home.appendingPathComponent(kLegacyHomeName, isDirectory: true)
  var isDir: ObjCBool = false
  let hasNew = fm.fileExists(atPath: newDir.path, isDirectory: &isDir)
  let hasOld = fm.fileExists(atPath: oldDir.path, isDirectory: &isDir)
  if hasNew || !hasOld { return newDir }
  do {
    try fm.moveItem(at: oldDir, to: newDir)
    gMigratedFrom = oldDir.path
    return newDir
  } catch {
    let msg = "数据目录迁移失败（\(error.localizedDescription)），继续使用 \(oldDir.path)\n"
    FileHandle.standardError.write(Data(msg.utf8))
    return oldDir
  }
}

let kHomeDir = resolveHomeDir()
let kLogFile = kHomeDir.appendingPathComponent("app.log")

// ---------------------------------------------------------------- 日志

let kTimeFmt: DateFormatter = {
  let f = DateFormatter()
  f.dateFormat = "HH:mm:ss"
  return f
}()

func logLine(_ s: String) {
  let text = "[\(kTimeFmt.string(from: Date()))] \(s)\n"
  FileHandle.standardError.write(Data(text.utf8))
  try? FileManager.default.createDirectory(at: kHomeDir, withIntermediateDirectories: true)
  if let h = try? FileHandle(forWritingTo: kLogFile) {
    h.seekToEndOfFile()
    h.write(Data(text.utf8))
    try? h.close()
  } else {
    try? text.write(to: kLogFile, atomically: true, encoding: .utf8)
  }
}

// 迁移成功要留痕（见 gMigratedFrom 的注释）。放在这里是因为这句话只有等
// logLine 和 kLogFile 都就位才写得进去，而迁移本身必须比它们更早发生。
if let src = gMigratedFrom {
  logLine("数据目录已迁移：\(src) -> \(kHomeDir.path)")
}

// ---------------------------------------------------------------- 端口探测

/// 能不能连上本地某个端口。用来判断「服务是不是已经起来了」，
/// 以及「是不是已经有一个在跑、我不用再拉一个」。
/// 从 /api/state 里抠一个字段。连不上、或者对面不是 Demonotes，返回 nil。
/// 为什么要多问这一句：外壳原本只看「7700 能不能连上」，连上就直接复用，
/// 完全不关心那服务是谁、读的是哪个数据目录。于是只要有任何别的进程坐在 7700 上
/// （最典型的是带自定义 DEMONOTES_HOME 起的调试实例），应用就会静默地把
/// **别人的数据**当自己的显示出来——用户看到的是陌生的项目和空空的版本线，
/// 只会得出「我的文件打不开了」这个结论。复用前必须核对身份。
func probeServiceField(port: Int, field: String, timeout: TimeInterval = 1.2) -> String? {
  guard let url = URL(string: "http://127.0.0.1:\(port)/api/state") else { return nil }
  var req = URLRequest(url: url)
  req.timeoutInterval = timeout
  req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData

  let sem = DispatchSemaphore(value: 0)
  var body: String?
  let task = URLSession.shared.dataTask(with: req) { data, _, _ in
    if let d = data { body = String(data: d, encoding: .utf8) }
    sem.signal()
  }
  task.resume()
  if sem.wait(timeout: .now() + timeout + 0.8) == .timedOut {
    task.cancel()
    return nil
  }
  // 只要一个字段，手抠比引 JSON 解析省事
  guard let s = body, let r = s.range(of: "\"\(field)\":\"") else { return nil }
  let rest = s[r.upperBound...]
  guard let end = rest.range(of: "\"") else { return nil }
  return String(rest[..<end.lowerBound])
}

func probeServiceHome(port: Int, timeout: TimeInterval = 1.2) -> String? {
  probeServiceField(port: port, field: "home", timeout: timeout)
}

/// 路径比较：统一成标准化后的绝对路径，避免 `~`、结尾斜杠、软链接造成的假不等。
func samePath(_ a: String, _ b: String) -> Bool {
  let ua = URL(fileURLWithPath: (a as NSString).expandingTildeInPath).standardized.path
  let ub = URL(fileURLWithPath: (b as NSString).expandingTildeInPath).standardized.path
  return ua == ub
}

func canConnect(port: Int, timeout: TimeInterval = 0.4) -> Bool {
  let fd = socket(AF_INET, SOCK_STREAM, 0)
  if fd < 0 { return false }
  defer { close(fd) }

  var tv = timeval(tv_sec: 0, tv_usec: suseconds_t(timeout * 1_000_000))
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = in_port_t(UInt16(port).bigEndian)
  addr.sin_addr.s_addr = inet_addr("127.0.0.1")

  let r = withUnsafePointer(to: &addr) { p -> Int32 in
    p.withMemoryRebound(to: sockaddr.self, capacity: 1) { sp in
      connect(fd, sp, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  return r == 0
}

func isLocalHost(_ host: String?) -> Bool {
  guard let h = host else { return false }
  return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

// ---------------------------------------------------------------- 拖入文件
//
// 为什么非要在这一层拦：WKWebView 里的 JS 拿不到拖入项的**真实路径**（浏览器
// 安全策略，改不了），只能把文件字节读出来再 POST 给 node 写一份 —— 那就是
// 「导入 = 复制」。桌面版完全没这个必要：拖拽 pasteboard 里本来就躺着 file:// URL。
//
// 拦到之后外壳**不读盘、不搬文件**，只把路径报给页面（window.dnDropPaths），
// 由 node 决定「文件夹原地登记」还是「单文件复制」。外壳的职责边界没有变。
final class DropWebView: WKWebView {
  var onFileDrop: (([String]) -> Void)?

  override init(frame: NSRect, configuration: WKWebViewConfiguration) {
    super.init(frame: frame, configuration: configuration)
    registerForDraggedTypes([.fileURL])
  }

  required init?(coder: NSCoder) {
    super.init(coder: coder)
    registerForDraggedTypes([.fileURL])
  }

  /// 拖进来的本地文件路径。没有 file URL（页面内拖行、拖一段文字）就返回空 ——
  /// 那种必须原样交回 WKWebView，否则页面自己的拖拽会失灵。
  private func filePaths(_ sender: NSDraggingInfo) -> [String] {
    let pb = sender.draggingPasteboard
    let opts: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
    guard let urls = pb.readObjects(forClasses: [NSURL.self], options: opts) as? [URL] else { return [] }
    return urls.filter { $0.isFileURL }.map { $0.path }
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    let p = filePaths(sender)
    return p.isEmpty ? super.draggingEntered(sender) : .copy
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    let p = filePaths(sender)
    return p.isEmpty ? super.draggingUpdated(sender) : .copy
  }

  override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let p = filePaths(sender)
    return p.isEmpty ? super.prepareForDragOperation(sender) : true
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let p = filePaths(sender)
    if p.isEmpty { return super.performDragOperation(sender) }
    onFileDrop?(p)
    return true
  }
}

// ---------------------------------------------------------------- 剪贴板

/// WKWebView 里的 navigator.clipboard.writeText 有时会因为「不是真实手势」被拒，
/// 而「生成反馈文件 + 复制指令」是这个软件最核心的一步，不能赌。
/// 所以页面的 copy 走原生，由这里落到系统剪贴板。
final class ClipboardBridge: NSObject, WKScriptMessageHandler {
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == "demonotesClipboard", let s = message.body as? String else { return }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(s, forType: .string)
  }
}

let kClipboardShim = """
(function () {
  function send(t) {
    try {
      window.webkit.messageHandlers.demonotesClipboard.postMessage(String(t));
      return true;
    } catch (e) { return false; }
  }
  try {
    var c = navigator.clipboard;
    if (c && c.writeText) {
      var orig = c.writeText.bind(c);
      c.writeText = function (t) { return send(t) ? Promise.resolve() : orig(t); };
    }
  } catch (e) {}
})();
"""

// ---------------------------------------------------------------- 选文件夹
//
// 网页里的「浏览」原来是自绘的一层目录列表 —— 网页版没有别的办法，只能这样。
// 但它缺的正是访达教会用户的那几件事：左边没有「桌面 / 下载 / 最近使用」，
// 不能新建文件夹，不能 ⌘⇧G 直接跳路径。所以有外壳就走系统的 NSOpenPanel，
// 没外壳（网页版、Windows 版）才退回自绘的那份。
//
// 这个桥只回传一个路径字符串，外壳**不读盘** —— 读盘和权限仍归 node 那边。
final class FolderBridge: NSObject, WKScriptMessageHandler {
  weak var app: AppDelegate?
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard m.name == "demonotesPickFolder" else { return }
    var o: [String: Any] = [:]
    // 先认 `{`：JSONSerialization 遇到顶层是字符串会抛 ObjC 异常，
    // try? 接不住，整个进程 SIGABRT（build 56 已经这样崩过一次）。
    if let s = m.body as? String, s.hasPrefix("{"), let d = s.data(using: .utf8) {
      o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:]
    }
    app?.openFolderPanel(o)
  }
}

// ---------------------------------------------------------------- 领取窗口
//
// 「每天去几个平台点一下领取」是纯重复劳动，而且最容易忘。
//
// 为什么必须是**应用内**开一个 WKWebView，而不是丢给 Safari：
//   1. 只有自己创建的 WKWebView 才能往里注入脚本（WKUserScript 对任意站点生效，
//      不受同源限制），也才能知道「那个按钮到底点到了没有」；
//   2. 丢给系统浏览器，我们唯一能确认的事实是「打开了」——那还是得人自己点，
//      和直接点链接没区别，等于这个功能没做。
//
// 代价说清楚（也写在 README 里）：每个站点要自己配一条「按钮怎么找」的规则，
// 页面改版就可能失效；登录态在应用里单独存一份，第一次要在领取窗口里登一次。
final class ClaimBridge: NSObject, WKScriptMessageHandler {
  weak var app: AppDelegate?
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard m.name == "demonotesClaimCmd" else { return }
    guard let s = m.body as? String, let d = s.data(using: .utf8),
          let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
    app?.openClaimWindow(o)
  }
}

/// JSON 字面量，**手写，不走 JSONSerialization**。
///
/// 血：`JSONSerialization.data(withJSONObject:)` 遇到「顶层是字符串」会抛
/// `NSInvalidArgumentException` —— 那是 Objective-C 异常，不是 `NSError`，
/// `try?` 接不住，整个进程当场 abort（SIGABRT）。注入 itemId 时传的正是个字符串，
/// 于是 build 56 第一次点「领取」就把应用崩了（崩溃报告里停在 ClaimWindow.init）。
/// 这里手写，就没有「会抛异常」这条路径；顺带也不需要 `.fragmentsAllowed` 那种开关。
private func jsonQuote(_ s: String) -> String {
  var out = "\""
  for u in s.unicodeScalars {
    switch u {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    default:
      if u.value < 0x20 { out += String(format: "\\u%04x", u.value) }
      else { out.unicodeScalars.append(u) }
    }
  }
  return out + "\""
}

private func jsonLiteral(_ v: Any) -> String {
  if let s = v as? String { return jsonQuote(s) }
  // Bool 必须先认：它桥成 NSNumber，落到下面会写成 1 / 0，JS 那边 `ok === true` 就永远假
  if let b = v as? Bool { return b ? "true" : "false" }
  if let n = v as? NSNumber { return n.stringValue }
  if let d = v as? [String: Any] {
    let body = d.keys.sorted().map { jsonQuote($0) + ":" + jsonLiteral(d[$0]!) }
    return "{" + body.joined(separator: ",") + "}"
  }
  if let a = v as? [Any] { return "[" + a.map { jsonLiteral($0) }.joined(separator: ",") + "]" }
  return "null"
}

/// 注入到领取页里的那段脚本。
///
/// 只做一件事：**反复找那个按钮，找到就点**。找不到就如实报「没找到」，
/// 绝不装作点过 —— 界面上的「已领」是要拿来算今天够不够用的，不能是猜的。
private let kClaimDetector = #"""
(function () {
  var ID = __ID__;
  var RULE = __RULE__;
  var DONE = false;

  function send(o) {
    try { window.webkit.messageHandlers.demonotesClaim.postMessage(JSON.stringify(o)); }
    catch (e) {}
  }
  function vis(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  }
  function txt(el) {
    return ((el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' '
      + (el.getAttribute('title') || '') + ' ' + (el.value || '')).replace(/\s+/g, ' ');
  }
  function clickable(el) {
    if (!el || !vis(el)) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    var s = getComputedStyle(el);
    return s.pointerEvents !== 'none';
  }

  // 1) 自己配的选择器，按顺序试（最准，页面一改就得跟着改）
  var SELS = String(RULE.sel || '').split(',').map(function (s) { return s.trim(); })
    .filter(Boolean);

  // 2) 没配或没找到，就按字样找。默认这几个是「领取/签到」在各家页面上的常见写法。
  var WORDS = String(RULE.text || '').split(',').map(function (s) { return s.trim(); })
    .filter(Boolean);
  if (!WORDS.length) WORDS = ['领取', '立即领取', '签到', '打卡', '领取额度', 'Claim', 'Check in', 'Check-in', 'Collect'];

  function bySelector() {
    for (var i = 0; i < SELS.length; i++) {
      var list;
      try { list = document.querySelectorAll(SELS[i]); } catch (e) { continue; }
      for (var j = 0; j < list.length; j++) if (clickable(list[j])) return list[j];
    }
    return null;
  }
  function byWord() {
    // 只在「像按钮」的元素里找，别把正文里出现「领取」两个字的段落点了
    var pool = document.querySelectorAll(
      'button, a, [role="button"], input[type="button"], input[type="submit"], [class*="btn"], [class*="button"]');
    for (var i = 0; i < pool.length; i++) {
      var el = pool[i];
      if (!clickable(el)) continue;
      var t = txt(el);
      if (t.length > 60) continue;
      for (var k = 0; k < WORDS.length; k++) {
        if (t.indexOf(WORDS[k]) >= 0) return el;
      }
    }
    return null;
  }

  function tick(n) {
    if (DONE) return;
    var el = bySelector() || byWord();
    if (el) {
      DONE = true;
      var label = txt(el).slice(0, 40);
      try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
      try { el.click(); } catch (e) {
        // click() 被拦（有些框架只认真实手势），退一步发一对鼠标事件
        try {
          var r = el.getBoundingClientRect();
          var opt = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
          el.dispatchEvent(new MouseEvent('mousedown', opt));
          el.dispatchEvent(new MouseEvent('mouseup', opt));
          el.dispatchEvent(new MouseEvent('click', opt));
        } catch (e2) {}
      }
      // 报告「点到了什么」，界面上要显示出来，人才知道它点的是不是那个按钮
      setTimeout(function () { send({ id: ID, ok: true, label: label }); }, 120);
      return;
    }
    // 单页应用常常两三秒才把按钮渲染出来；10 秒还找不到就是真没有
    if (n >= 40) {
      DONE = true;
      send({ id: ID, ok: false, reason: '10 秒内没在页面上找到领取按钮' });
      return;
    }
    setTimeout(function () { tick(n + 1); }, 250);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { tick(0); });
  } else {
    tick(0);
  }
  // 有些站是「先登录再出现领取」，跳转之后脚本会重新注入，这里不用额外处理
})();
"""#

final class ClaimWindow: NSObject, WKNavigationDelegate, NSWindowDelegate {
  private let win: NSWindow
  private let web: WKWebView
  private let bridge = ClaimMsgBridge()
  /// 让外面（AppDelegate）能问「这一项到底点到了没有」—— 窗口被关掉时要如实回报，
  /// 否则页面那边一直等，用户看到的是「点了没反应」，25 秒后才超时。
  let itemId: String
  private let autoClose: Bool
  private weak var host: AppDelegate?
  private(set) var settled = false
  private var reported = false

  init(url: URL, itemId: String, rule: [String: Any], autoClose: Bool, host: AppDelegate) {
    self.itemId = itemId
    self.autoClose = autoClose
    self.host = host
    let rect = NSRect(x: 0, y: 0, width: 960, height: 740)
    win = NSWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false
    )
    win.title = "领取 · " + (url.host ?? "")
    win.isReleasedWhenClosed = false
    win.center()

    let cfg = WKWebViewConfiguration()
    // 用默认（持久）数据仓库：登一次，后面每次领取都还是登录态。
    // 这也是「登录态单独维护」那句话的实处 —— 它和 Safari 不共享。
    cfg.websiteDataStore = .default()
    let src = kClaimDetector
      .replacingOccurrences(of: "__ID__", with: jsonLiteral(itemId))
      .replacingOccurrences(of: "__RULE__", with: jsonLiteral(rule))
    // 必须 documentEnd：documentStart 时按钮还没进 DOM
    cfg.userContentController.addUserScript(
      WKUserScript(source: src, injectionTime: .atDocumentEnd, forMainFrameOnly: true))

    web = WKWebView(frame: rect, configuration: cfg)
    super.init()
    web.autoresizingMask = [.width, .height]
    web.navigationDelegate = self
    bridge.owner = self
    cfg.userContentController.add(bridge, name: "demonotesClaim")
    win.contentView = web
    win.delegate = self
    web.load(URLRequest(url: url))
  }

  func show() {
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  func close() {
    web.configuration.userContentController.removeScriptMessageHandler(forName: "demonotesClaim")
    win.close()
  }

  func windowWillClose(_ notification: Notification) {
    web.configuration.userContentController.removeScriptMessageHandler(forName: "demonotesClaim")
    host?.claimWindowClosed(self)
  }

  /// 脚本报回来的结果。没认出来就当成「没点到」，界面会照实说，不会替用户记一笔。
  func handleResult(_ body: Any) {
    guard let s = body as? String, let d = s.data(using: .utf8),
          let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
    let ok = (o["ok"] as? Bool) ?? false
    guard ok else {
      // 没找到按钮：**照实告诉页面**（它会显示「没点上：10 秒内没找到领取按钮」），
      // 但窗口留着不动 —— 十有八九是还没登录，人登完自己点一下就行。
      // 只说一次：脚本本身只在放弃那一刻发一条。
      if !reported {
        reported = true
        host?.notifyClaimResult([
          "id": itemId, "ok": false,
          "reason": (o["reason"] as? String) ?? "没在页面上找到领取按钮",
        ])
      }
      return
    }
    guard !settled else { return }          // 脚本可能多报几次，只认第一条
    settled = true
    var payload: [String: Any] = ["id": itemId, "ok": true]
    if let label = o["label"] as? String { payload["label"] = label }
    host?.notifyClaimResult(payload)
    if autoClose {
      // 留 1.2 秒让人看见「确实点了一下」，然后自己关掉
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.close() }
    }
  }

  // 领取页里点外链（比如「登录」跳第三方）留在窗口里，别把人踢到 Safari
  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(.allow)
  }
}

final class ClaimMsgBridge: NSObject, WKScriptMessageHandler {
  weak var owner: ClaimWindow?
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard m.name == "demonotesClaim" else { return }
    owner?.handleResult(m.body)
  }
}

/**
 * 主题桥：页面换肤时把顶栏底色（--bg2）报上来，标题栏跟着同色。
 *
 * 为什么不能在原生侧自己定颜色：界面有五套主题（深色 / 复古 / 极简…），
 * 标题栏在系统手里，不认识页面里的 CSS 变量 —— 只能由页面告诉它。
 * 标题栏本身设成透明（titlebarAppearsTransparent），露出的是窗口背景色，
 * 所以「同色」= 收到颜色后写 window.backgroundColor。
 */
final class ThemeBridge: NSObject, WKScriptMessageHandler {
  weak var app: AppDelegate?
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard m.name == "demonotesTheme", let app = app, let s = m.body as? String else { return }
    var hex = s.trimmingCharacters(in: .whitespacesAndNewlines)
    if hex.hasPrefix("#") { hex.removeFirst() }
    // 只收 #rrggbb：页面给别的形状（rgba()、带 alpha）一律不认，宁可不改也别写坏
    guard hex.count == 6, let v = UInt64(hex, radix: 16) else { return }
    let r = CGFloat((v >> 16) & 0xff) / 255.0
    let g = CGFloat((v >> 8) & 0xff) / 255.0
    let b = CGFloat(v & 0xff) / 255.0
    DispatchQueue.main.async {
      app.window.backgroundColor = NSColor(srgbRed: r, green: g, blue: b, alpha: 1)
    }
  }
}

// ---------------------------------------------------------------- 外壳

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {

  var window: NSWindow!
  var webView: WKWebView!
  var server: Process?
  var ownsServer = false
  var didLoadUI = false
  var signalSources: [DispatchSourceSignal] = []
  /// 领取窗口同时只留一个：连点五下「领取」不该开出五个窗口叠在屏幕上
  var claimWindow: ClaimWindow?
  /// 界面请求超时后还能再试几次（每次间隔 2 秒）。
  /// 见 didFailProvisionalNavigation 里那段注释：这里等的是「用户还没点允许」。
  var uiRetriesLeft = 150

  // -------------------------------------------------- 生命周期

  func applicationDidFinishLaunching(_ notification: Notification) {
    installSignalHandlers()
    buildMenu()
    buildWindow()

    if canConnect(port: kAppPort) {
      // 命令行已经起了一个（比如 `npm start`）：同一个数据目录才复用，别再拉一个抢端口。
      // 数据目录不一样就说明 7700 上坐的是**别人**（调试实例、别的版本……），
      // 这时复用等于把别人的库当成用户的显示，必须挡下来并把话说清楚。
      let theirHome = probeServiceHome(port: kAppPort)
      if let h = theirHome, samePath(h, kHomeDir.path) {
        // 版本也记一笔：复用旧进程时，界面上跑的是旧代码，光看日志里一句
        // 「复用现有服务」根本看不出这一点，排查「改了怎么没生效」会绕很久。
        let v = probeServiceField(port: kAppPort, field: "version") ?? "问不出来"
        if v == kAppVersion {
          logLine("7700 已在监听，复用现有服务（数据目录 \(h)，版本 \(v)）")
        } else {
          logLine("7700 已在监听，复用现有服务（数据目录 \(h)，**版本 \(v) ≠ 本程序 \(kAppVersion)**"
            + " —— 界面上跑的是旧代码，先退出旧实例再打开本程序才能生效")
        }
        loadUI()
      } else {
        logLine("7700 被别的服务占用（它自报的数据目录：\(theirHome ?? "问不出来")），"
          + "本应用应当使用 \(kHomeDir.path) —— 不复用")
        showPortTaken(theirHome: theirHome)
      }
    } else if canConnect(port: kPreviewPort) {
      // 7701 单独被占：预览服务与主服务同一个进程，主服务没起却有人占着预览端口，
      // 说明那是别的进程。让它先失败在这里，比等 node 报一句「地址已被占用」清楚得多。
      let theirHome = probeServiceHome(port: kPreviewPort)
      logLine("7701 被别的服务占用（它自报的数据目录：\(theirHome ?? "问不出来")）")
      showPortTaken(theirHome: theirHome, port: kPreviewPort)
    } else {
      startServer()
    }
  }

  /// `kill` / 注销 / 系统关机走的是信号，不会自动触发 applicationWillTerminate。
  /// 这里把它们转成正常的退出流程，好让子进程被收拾掉。
  /// （真正的兜底是 node 侧的父进程看门狗——那个连 SIGKILL 崩溃都盖得住。）
  func installSignalHandlers() {
    for sig in [SIGTERM, SIGINT, SIGHUP] {
      signal(sig, SIG_IGN) // 先忽略默认行为，改由 DispatchSource 接管
      let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      src.setEventHandler {
        logLine("收到信号 \(sig)，正常退出")
        NSApp.terminate(nil)
      }
      src.resume()
      signalSources.append(src)
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  func applicationWillTerminate(_ notification: Notification) {
    guard ownsServer, let p = server, p.isRunning else { return }
    logLine("退出：结束内置 node (pid \(p.processIdentifier))")
    p.terminate()
    // 给它 2 秒优雅退出，不行就强杀，避免留下占着 7700 的孤儿进程
    let deadline = Date().addingTimeInterval(2)
    while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
    if p.isRunning { kill(p.processIdentifier, SIGKILL) }
  }

  // -------------------------------------------------- 窗口

  func buildWindow() {
    let rect = NSRect(x: 0, y: 0, width: 1380, height: 890)
    window = NSWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    window.title = kAppName
    window.minSize = NSSize(width: 980, height: 640)
    window.center()
    window.setFrameAutosaveName("DemonotesMainWindow") // 记住上次的窗口大小与位置

    // 标题栏跟界面同色：标题栏透明化，露出窗口背景色。
    // 兜底先给深色主题的顶栏色（页面加载后 applyUiTheme 会经 demonotesTheme 报真实颜色，
    // 复古等浅色主题随即覆盖）；不设的话浅色界面下标题栏是系统默认白，非常扎眼。
    window.titlebarAppearsTransparent = true
    window.backgroundColor = NSColor(srgbRed: 0x1b/255.0, green: 0x1d/255.0, blue: 0x1f/255.0, alpha: 1)

    let cfg = WKWebViewConfiguration()
    // 右键「检查元素」可用，排查界面问题时不必再开 Safari
    cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
    cfg.userContentController.addUserScript(
      WKUserScript(source: kClipboardShim, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    )
    cfg.userContentController.add(ClipboardBridge(), name: "demonotesClipboard")
    // 页面要求「开一个领取窗口」的入口（见 openClaimWindow）
    let cb = ClaimBridge()
    cb.app = self
    cfg.userContentController.add(cb, name: "demonotesClaimCmd")
    // 页面要求「用系统面板选文件夹」（见 openFolderPanel）
    let fb = FolderBridge()
    fb.app = self
    cfg.userContentController.add(fb, name: "demonotesPickFolder")
    // 页面换肤时把顶栏色报上来，标题栏跟着同色（见 ThemeBridge 注释）
    let tb = ThemeBridge()
    tb.app = self
    cfg.userContentController.add(tb, name: "demonotesTheme")

    webView = DropWebView(frame: rect, configuration: cfg)
    // 拖进来的文件夹/文件：把真实路径报给页面，页面走「原地登记」的导入。
    // 报完就撒手——收不收、收成什么样，全在 node 和设置里说了算。
    (webView as? DropWebView)?.onFileDrop = { [weak self] paths in
      guard let self = self, let wv = self.webView, !paths.isEmpty else { return }
      let js = "window.dnDropPaths && window.dnDropPaths(" + jsonLiteral(paths) + ")"
      wv.evaluateJavaScript(js, completionHandler: nil)
    }
    webView.autoresizingMask = [.width, .height]
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false

    window.contentView = webView
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  // -------------------------------------------------- 领取窗口
  //
  // 页面只发一个 `{url, id, rule, autoClose}`，怎么点由这里决定（见 ClaimWindow）。
  // 只接受 http/https：别的 scheme（file:、javascript:）一律拒掉 ——
  // 这个入口是页面能直接指挥外壳的地方，不能什么 URL 都往里灌。

  func openClaimWindow(_ o: [String: Any]) {
    guard let us = o["url"] as? String, let url = URL(string: us),
          let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return }
    let rule = (o["rule"] as? [String: Any]) ?? [:]
    let autoClose = (o["autoClose"] as? Bool) ?? true
    claimWindow?.close()
    claimWindow = ClaimWindow(
      url: url,
      itemId: (o["id"] as? String) ?? "",
      rule: rule,
      autoClose: autoClose,
      host: self
    )
    claimWindow?.show()
  }

  func claimWindowClosed(_ w: ClaimWindow) {
    if claimWindow === w { claimWindow = nil }
    // 窗口关掉了而这一项还没着落（人自己关的 / 换下一项时被顶掉的）→ 报一声。
    // 不报的话页面那边要干等到超时，用户看到的是「点了没反应」。
    if !w.settled {
      notifyClaimResult(["id": w.itemId, "ok": false, "reason": "领取窗口关掉了"])
    }
  }

  /// 把「点到了」送回页面。页面那边自己决定记不记账 —— 外壳不碰数据。
  func notifyClaimResult(_ payload: [String: Any]) {
    webView?.evaluateJavaScript(
      "window.dnClaimResult && window.dnClaimResult(\(jsonLiteral(payload)))",
      completionHandler: nil
    )
  }

  // -------------------------------------------------- 选文件夹（系统面板）

  /// 页面说「让我选个目录」，这里弹系统的 NSOpenPanel。
  ///
  /// 挂成 sheet 而不是 `runModal()`：模态循环会把 WKWebView 的消息处理一起堵住，
  /// 面板还开着的时候页面就完全僵了（自动刷新、日志输出全停）。sheet 不占事件循环。
  /// 取消也一定回调 —— 页面那边是 Promise，不回就是「点了没反应」。
  func openFolderPanel(_ o: [String: Any]) {
    let seq = (o["seq"] as? NSNumber)?.intValue ?? 0
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = true
    panel.resolvesAliases = true
    panel.prompt = "选择"
    panel.message = (o["title"] as? String) ?? "选择文件夹"
    if let p = o["path"] as? String, !p.isEmpty,
       FileManager.default.fileExists(atPath: p) {
      panel.directoryURL = URL(fileURLWithPath: p)
    }

    let done: (NSApplication.ModalResponse) -> Void = { [weak self] resp in
      let path = resp == .OK ? panel.url?.path : nil
      // 手写 JSON 字面量，理由同上：不走 JSONSerialization 就没有会抛异常的路径
      let arg = path.map { jsonLiteral($0) } ?? "null"
      self?.webView?.evaluateJavaScript(
        "window.dnPickedFolder && window.dnPickedFolder(\(seq), \(arg))",
        completionHandler: nil
      )
    }

    if let w = window, w.isVisible {
      panel.beginSheetModal(for: w, completionHandler: done)
    } else {
      panel.begin(completionHandler: done)
    }
  }

  // -------------------------------------------------- 拉起服务

  func startServer() {
    guard let res = Bundle.main.resourceURL else { fail("找不到 Resources 目录"); return }
    let nodeBin = res.appendingPathComponent("node/bin/node")
    let script = res.appendingPathComponent("\(kSourceDirName)/server.js")

    guard FileManager.default.isExecutableFile(atPath: nodeBin.path) else {
      fail("内置 node 不存在或不可执行：\(nodeBin.path)"); return
    }
    guard FileManager.default.fileExists(atPath: script.path) else {
      fail("找不到 server.js：\(script.path)"); return
    }

    let p = Process()
    p.executableURL = nodeBin
    p.arguments = [script.path]
    p.currentDirectoryURL = script.deletingLastPathComponent()

    var env = ProcessInfo.processInfo.environment
    env["PATH"] = res.appendingPathComponent("node/bin").path + ":" + (env["PATH"] ?? "/usr/bin:/bin")
    // 数据目录由外壳解析（它可能刚把 .vibelens 迁成 .demonotes），显式交给 node，
    // 保证两边认的是同一个目录；不交给它，node 会自己再算一次。
    env["DEMONOTES_HOME"] = kHomeDir.path
    // 让界面知道自己在 app 里跑，前端可以据此隐藏「手机访问」之类只对命令行有意义的提示
    env["DEMONOTES_DESKTOP"] = "1"
    // 把外壳的 pid 交给 node：万一外壳被强退/崩溃，node 自己盯着它退出，
    // 不会留下占着 7700/7701 的孤儿进程
    env["DEMONOTES_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
    p.environment = env

    // 子进程输出同时进 ~/.demonotes/app.log，出问题时用户能自己翻
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = pipe
    pipe.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      guard !d.isEmpty, let s = String(data: d, encoding: .utf8) else { return }
      // 按行加前缀。直接给整块加前缀的话，第二行起就没有标记了——
      // 而 node 的输出常常一块里含多行，读起来会分不清哪句是谁说的。
      for line in s.split(separator: "\n", omittingEmptySubsequences: true) {
        logLine("node | " + line)
      }
    }

    p.terminationHandler = { [weak self] proc in
      logLine("node 已退出，status = \(proc.terminationStatus)")
      DispatchQueue.main.async {
        guard let self = self, self.ownsServer, !self.didLoadUI else { return }
        self.fail("服务启动失败（node 退出码 \(proc.terminationStatus)）")
      }
    }

    do {
      try p.run()
    } catch {
      fail("无法启动内置 node：\(error.localizedDescription)")
      return
    }

    server = p
    ownsServer = true
    logLine("已拉起内置 node: \(nodeBin.path) (pid \(p.processIdentifier))")

    showLoading()
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self = self else { return }
      let ok = self.waitForPort(upTo: 25)
      DispatchQueue.main.async {
        if ok { self.loadUI() } else { self.fail("服务 25 秒内没有就绪") }
      }
    }
  }

  func waitForPort(upTo seconds: Double) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
      if canConnect(port: kAppPort) { return true }
      Thread.sleep(forTimeInterval: 0.25)
    }
    return false
  }

  // -------------------------------------------------- 页面

  func loadUI() {
    didLoadUI = true
    guard let url = URL(string: kUIURLString) else { return }
    logLine("载入界面 \(kUIURLString)")
    // 显式给 15 秒：默认 60 秒太长——服务被授权框卡住时，用户点了「允许」还得再等
    // 完这一轮才算数。15 秒够冷启动（界面只是个 HTML + 两个静态文件），也够快发现被卡。
    webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
  }

  func showLoading() {
    webView.loadHTMLString(page("正在启动 \(kAppName)…", "第一次启动要装载版本库，稍等一下。", nil), baseURL: nil)
  }

  func fail(_ message: String) {
    logLine("错误：\(message)")
    webView.loadHTMLString(
      page("启动失败", message, "日志：\(kLogFile.path)"),
      baseURL: nil
    )
  }

  /// 等系统授权时的占位页。
  ///
  /// 措辞很关键：**不能说「失败」**。用户看到失败页会去退出重开，而重开又要重新授权，
  /// 越弄越乱。这里要把「去点允许」和「点完会自己继续」两件事说清楚。
  ///
  /// 也别写死「最多等 5 分钟」：每轮要等满一次加载超时（15 秒）才重试，
  /// 150 次是 40 分钟往上。写个具体数字，到点了没恢复，用户会觉得「又坏了」。
  func showWaitingForPermission() {
    let body = """
      服务已经起来了，但界面还拿不到数据——大概率是屏幕上那个
      「"\(kAppName).app" 想访问"文稿"文件夹」的提示还没点。<br><br>
      点<b>「允许」</b>就行，点完这个窗口会自己继续，<b>不用退出重开</b>。<br><br>
      没看到提示的话也先等一下：这里每 15 秒重试一次，会一直等下去。
      """
    webView.loadHTMLString(
      page("正在等一个系统授权", body, "日志：\(kLogFile.path)"),
      baseURL: nil
    )
  }

  /// 端口被别的服务占着。
  ///
  /// 这里**故意不加载界面**：用户要的是「我的项目和版本」，加载一个别人的实例
  /// 只会让他面对一堆陌生数据怀疑自己文件丢了。宁可停在这一屏把话说清楚。
  func showPortTaken(theirHome: String?, port: Int = kAppPort) {
    didLoadUI = true
    let who = theirHome.map { "它读的是这个数据目录：<br><code>\($0)</code>" }
      ?? "（它没有回应身份查询，多半不是 Demonotes，或是一个卡住的旧进程）"
    let body = """
      端口 \(port) 已经被另一个服务占用，本应用没法启动自己的服务。<br><br>
      本应用应当使用：<code>\(kHomeDir.path)</code><br>
      \(who)<br><br>
      想继续用本应用：先退出那个占着端口的程序（如果是命令行起的调试实例，在终端里执行
      <code>lsof -tiTCP:\(port) | xargs kill</code>），然后重新打开本应用。
      """
    webView.loadHTMLString(
      page("端口被占用", body, "日志：\(kLogFile.path)"),
      baseURL: nil
    )
  }

  func page(_ title: String, _ body: String, _ foot: String?) -> String {
    let f = foot.map {
      "<p class=\"foot\">\($0.replacingOccurrences(of: "<", with: "&lt;"))</p>"
    } ?? ""
    return """
    <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <style>
      :root { color-scheme: light dark; }
      html,body { height:100%; margin:0; }
      body {
        display:flex; align-items:center; justify-content:center;
        font:14px/1.7 -apple-system, "PingFang SC", sans-serif;
        color:#888; background:transparent;
      }
      .box { text-align:center; max-width:520px; padding:0 32px; }
      h1 { font-size:19px; font-weight:600; color:#555; margin:0 0 10px; }
      p { margin:0; }
      .foot { margin-top:18px; font-size:12px; word-break:break-all; color:#aaa; }
      @media (prefers-color-scheme: dark) {
        h1 { color:#ddd; } body { color:#999; } .foot { color:#777; }
      }
    </style></head><body>
      <div class="box"><h1>\(title)</h1><p>\(body)</p>\(f)</div>
    </body></html>
    """
  }

  // -------------------------------------------------- 导航拦截

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
    let scheme = url.scheme ?? ""

    // 本地页面（主界面 + 预览 iframe）放行
    if isLocalHost(url.host) { decisionHandler(.allow); return }
    if scheme == "about" || scheme == "data" || scheme == "blob" { decisionHandler(.allow); return }

    // 其余的（页面里的外链）交给系统浏览器，别把 app 界面导航走
    NSWorkspace.shared.open(url)
    decisionHandler(.cancel)
  }

  /// target="_blank" / window.open 一律丢给系统浏览器。
  /// 不在这里接管，是为了保证 app 的主窗口永远不会被导航离开 Demonotes 自己。
  ///
  /// 例外：**指向本机服务的不丢**。丢出去的表现就是「预览里点个站内链接，
  /// 结果从 Safari 里开了一个 127.0.0.1:7701 的页面」。预览 iframe 里的站内
  /// 链接由 lib/inject.js 就地翻页，能走到这里说明是别的原因弹的窗，
  /// 开了也没有意义，直接吞掉。
  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url, !isLocalHost(url.host) {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  // -------------------------------------------------- 原生弹窗

  // WKWebView **默认不实现** alert / confirm / prompt：不实现回调时，
  // alert 什么也不弹、confirm 恒返回 false、prompt 恒返回 null，而且不报任何错。
  // 界面里原来有一句 `if (!confirm(…)) return`，表现就是「删除按钮点下去毫无反应」。
  // 前端已改成页内自绘弹窗（不依赖这一段），但把回调补齐：
  // 页面里任何残留的 alert/confirm/prompt 都能正常工作，不至于再变成静默失败。

  /// 统一的 NSAlert 构造；返回 true 表示点了默认按钮。
  @discardableResult
  private func presentAlert(
    _ message: String,
    style: NSAlert.Style,
    okTitle: String,
    cancelTitle: String?,
    withField field: NSTextField? = nil
  ) -> Bool {
    let a = NSAlert()
    a.alertStyle = style
    a.messageText = kAppName
    a.informativeText = message
    a.addButton(withTitle: okTitle)
    if let c = cancelTitle { a.addButton(withTitle: c) }
    if let f = field {
      f.frame = NSRect(x: 0, y: 0, width: 280, height: 22)
      a.accessoryView = f
      a.window.initialFirstResponder = f
    }
    return a.runModal() == .alertFirstButtonReturn
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping () -> Void
  ) {
    logLine("JS alert: \(message)")
    presentAlert(message, style: .informational, okTitle: "好", cancelTitle: nil)
    completionHandler()
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (Bool) -> Void
  ) {
    logLine("JS confirm: \(message)")
    let ok = presentAlert(message, style: .warning, okTitle: "确定", cancelTitle: "取消")
    completionHandler(ok)
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (String?) -> Void
  ) {
    logLine("JS prompt: \(prompt)")
    let f = NSTextField(string: defaultText ?? "")
    let ok = presentAlert(prompt, style: .informational, okTitle: "确定", cancelTitle: "取消", withField: f)
    completionHandler(ok ? f.stringValue : nil)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    let code = (error as NSError).code
    guard !didLoadUI || code != NSURLErrorCancelled else { return }

    // 端口在听、请求却超时，最常见的不是代码坏了，而是 **macOS 的文件访问授权还没点**：
    // node 第一次碰 ~/Documents 时会同步阻塞，整条 HTTP 请求挂在那儿，60 秒后浏览器放弃。
    // 以前这里直接写「启动失败」，用户随后点了「允许」也救不回来——窗口停在失败页，
    // 只能退出重开，而重开又换 cdhash、又弹一次框，循环。
    // 所以超时/连不上都当成「还在等授权」：每 15 秒重试一次，一直重试下去，
    // 页面上明说「去点允许，这里会自己继续」。
    let transient = code == NSURLErrorTimedOut || code == NSURLErrorCannotConnectToHost
    if transient && uiRetriesLeft > 0 {
      uiRetriesLeft -= 1
      logLine("界面没响应（\(error.localizedDescription)），\(uiRetriesLeft) 次重试机会")
      showWaitingForPermission()
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
        guard let self = self, let url = URL(string: kUIURLString) else { return }
        // 重试也别用默认的 60 秒：授权框没点时每次都挂满 60 秒，
        // 用户点完「允许」之后还要再干等一分钟才看见界面，会以为没救。
        self.webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
      }
      return
    }
    fail(error.localizedDescription)
  }

  /// 页面加载完只说明 HTML 到手了，不代表前端跑起来了。
  /// 这里往里探 DOM 并写进日志——出问题时能一眼看出是
  /// 「加载失败」「前端报错」还是「后端接口没通」，不必让用户去开开发者工具。
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    let url = webView.url?.absoluteString ?? ""
    // 只探真正的界面。加载中/启动失败那两个占位页也会触发 didFinish，
    // 探它们只会往日志里灌噪声，而且探出来的空树看着像故障。
    guard url.hasPrefix("http://127.0.0.1:\(kAppPort)") else { return }
    logLine("界面载入完成 \(url)")
    uiRetriesLeft = 150        // 这一轮成功了，重试额度恢复（下次再卡住还能重新等一轮）
    probeUI(webView, attempt: 1)
  }

  /// 前端 init() 是异步的（拉 state → 拉 projects → 选中项目 → 渲染树），
  /// didFinish 那一刻树多半还是空的。所以探针要重试，否则会把「还没渲染完」
  /// 误判成「界面坏了」。
  func probeUI(_ webView: WKWebView, attempt: Int) {
    let probe = """
    (function () {
      try {
        var el = document.querySelector('#sbCur');
        return JSON.stringify({
          tree: document.querySelectorAll('#tree .tree-node').length,
          status: el ? el.textContent : '',
          title: document.title
        });
      } catch (e) { return 'PROBE_ERR ' + e.message; }
    })()
    """
    webView.evaluateJavaScript(probe) { result, error in
      if let e = error {
        logLine("前端自检失败: \(e.localizedDescription)")
        return
      }
      guard let s = result as? String else { return }

      var tree = -1
      if let d = s.data(using: .utf8),
         let obj = try? JSONSerialization.jsonObject(with: d),
         let dict = obj as? [String: Any],
         let t = dict["tree"] as? Int {
        tree = t
      }
      logLine("前端自检(第\(attempt)次): \(s)")

      // 树还是空的就再等一秒看一次，最多 6 次
      if tree == 0 && attempt < 6 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
          self.probeUI(webView, attempt: attempt + 1)
        }
      }
    }
  }

  // -------------------------------------------------- 菜单

  @objc func reloadUI() { webView.reload() }
  @objc func openInBrowser() {
    if let u = URL(string: kUIURLString) { NSWorkspace.shared.open(u) }
  }
  @objc func openDataDir() { NSWorkspace.shared.open(kHomeDir) }
  @objc func openLogFile() { NSWorkspace.shared.open(kLogFile) }

  func buildMenu() {
    let main = NSMenu()

    let appItem = NSMenuItem()
    main.addItem(appItem)
    let appMenu = NSMenu()
    appItem.submenu = appMenu
    appMenu.addItem(withTitle: "关于 \(kAppName)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "重新载入界面", action: #selector(reloadUI), keyEquivalent: "r")
    appMenu.addItem(withTitle: "在浏览器中打开", action: #selector(openInBrowser), keyEquivalent: "b")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "打开数据目录", action: #selector(openDataDir), keyEquivalent: "")
    appMenu.addItem(withTitle: "查看运行日志", action: #selector(openLogFile), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "隐藏 \(kAppName)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(withTitle: "退出 \(kAppName)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

    // 编辑菜单必须有，否则窗口里的输入框无法用 ⌘C/⌘V
    let editItem = NSMenuItem()
    main.addItem(editItem)
    let editMenu = NSMenu(title: "编辑")
    editItem.submenu = editMenu
    editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
    editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
    editMenu.addItem(.separator())
    editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

    // 窗口菜单（最小化等）
    let winItem = NSMenuItem()
    main.addItem(winItem)
    let winMenu = NSMenu(title: "窗口")
    winItem.submenu = winMenu
    winMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    winMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")

    NSApplication.shared.mainMenu = main
  }
}

// ---------------------------------------------------------------- 入口

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
