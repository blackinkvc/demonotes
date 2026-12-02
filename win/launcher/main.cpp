// Demonotes —— Windows 外壳（WebView2）
//
// 职责和 macOS 那个 Swift 外壳完全一致，只是换了语言和浏览器内核：
//   1. 把内置的 node 拉起来跑 server.js（用户机器上不需要装 node）
//   2. 用 WebView2 开一个真正的窗口，而不是把界面丢给系统浏览器
//   3. 退出时收拾干净，不留孤儿进程
//
// 内核为什么用 WebView2：它就是 Edge 的核，Win10/11 基本都自带运行时，
// 不用像 Electron 那样再塞一个 Chromium（+200MB）。
//
// 几个 Windows 特有的坑，都不是「照抄 macOS」能过去的：
//
//   * 用户数据目录：WebView2 默认把浏览器缓存放在 exe 旁边，而 exe 装在
//     Program Files 里是只读的 —— 用默认路径会直接失败。必须显式指到
//     %LOCALAPPDATA%。这是把程序装进 Program Files 后最常见的翻车点。
//
//   * 数据目录迁移：store.js 的迁移条件是「新目录不存在、旧目录存在」。
//     而本外壳要往数据目录写 app.log，写日志前必然先建目录——一旦先把空的
//     .demonotes 建出来，那个条件就永远为假，老用户的版本库会一直留在
//     .vibelens 里，表现就是「换了新版，项目和版本全不见了」。
//     所以迁移必须在 openLog() 之前跑完（与 main.swift 同样的处理）。
//
//   * 废纸篓：Windows 只有回收站，且不能靠 rename 把目录塞进 $Recycle.Bin。
//     这部分在 server.js 里按平台分流，外壳不用管。
//
//   * 控制台黑框：node.exe 是控制台程序，CreateProcess 不显式给
//     CREATE_NO_WINDOW 就会弹一个黑窗口出来。

#define _WIN32_WINNT 0x0A00

#include <windows.h>
#include <objbase.h>
#include <shlobj.h>
#include <shellapi.h>
#include <string>
#include <vector>

#include "WebView2.h"

// ---------------------------------------------------------------- 常量

static const wchar_t* kAppName = L"Demonotes";
static const wchar_t* kAppVersion = L"0.9.6";
static const int kAppPort = 7700;
static const int kPreviewPort = 7701;

static const int kWinW = 1380;
static const int kWinH = 890;

// 菜单 / 快捷键
enum {
  IDM_RELOAD = 1001,
  IDM_BROWSER,
  IDM_DATADIR,
  IDM_LOGFILE,
  IDM_QUIT,
};

// ---------------------------------------------------------------- 全局状态

static HWND g_hwnd = nullptr;
static HACCEL g_accel = nullptr;

static ICoreWebView2Controller* g_controller = nullptr;
static ICoreWebView2* g_webview = nullptr;
static bool g_webviewReady = false;

static HANDLE g_nodeProc = nullptr;   // 我们自己拉起来的 node（不是复用的那个）
static HANDLE g_log = INVALID_HANDLE_VALUE;
static bool g_wsaReady = false;

static std::wstring g_exeDir;    // exe 所在目录
static std::wstring g_homeDir;   // 数据目录
static std::wstring g_logFile;

// 待导航目标。控制器是异步建好的，而「该显示什么」在它建好之前就已经定了
// （拉服务 / 端口被占 / 启动失败……），所以先存下来，就绪后再走。
static std::wstring g_nav;
static bool g_navIsHtml = false;

// ---------------------------------------------------------------- 小工具

static std::wstring dirOf(const std::wstring& p) {
  size_t i = p.find_last_of(L"\\/");
  return i == std::wstring::npos ? p : p.substr(0, i);
}

static std::wstring selfDir() {
  wchar_t buf[MAX_PATH * 2];
  DWORD n = GetModuleFileNameW(nullptr, buf, (DWORD)(sizeof(buf) / sizeof(wchar_t)));
  return dirOf(std::wstring(buf, n));
}

static std::wstring widen(const std::string& s) {
  if (s.empty()) return L"";
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
  std::wstring out(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], n);
  return out;
}

static std::string narrow(const std::wstring& s) {
  if (s.empty()) return "";
  int n = WideCharToMultiByte(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0, nullptr, nullptr);
  std::string out(n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], n, nullptr, nullptr);
  return out;
}

/// Windows 的路径比较不区分大小写，而且用户目录可能带短名（RUNNER~1）。
static bool samePathI(const std::wstring& a, const std::wstring& b) {
  return _wcsicmp(a.c_str(), b.c_str()) == 0;
}

static bool exists(const std::wstring& p) {
  return GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES;
}

// ---------------------------------------------------------------- 日志

/// 写进 ~/.demonotes/app.log（和 macOS 版同一个位置、同一个格式）。
/// 子进程的输出也接在这个句柄上，所以出问题时用户翻一个文件就够。
static void logLine(const std::string& s) {
  SYSTEMTIME st;
  GetLocalTime(&st);
  char head[32];
  wsprintfA(head, "[%02d:%02d:%02d] ", st.wHour, st.wMinute, st.wSecond);
  std::string line = std::string(head) + s + "\r\n";

  OutputDebugStringW(widen(line).c_str());
  if (g_log == INVALID_HANDLE_VALUE) return;
  DWORD wrote = 0;
  SetFilePointer(g_log, 0, nullptr, FILE_END);
  WriteFile(g_log, line.data(), (DWORD)line.size(), &wrote, nullptr);
}

// ---------------------------------------------------------------- 数据目录

/// 和 store.js / main.swift 同一套规则，顺序也必须一样：
///   1. 显式指定了环境变量就完全不动它（测试与多实例都靠这个）；
///   2. 只有「新目录不存在、旧目录存在」才迁移；两者都在就视为已迁过，不碰；
///   3. 迁移失败一律退回旧目录继续用 —— 宁可继续用旧名字，也不能因为改名
///      把用户的版本库弄丢。
/// 本函数必须在任何一次建目录之前执行（见文件头的说明）。
static std::wstring resolveHome() {
  wchar_t buf[MAX_PATH * 2];
  const wchar_t* envKeys[] = { L"DEMONOTES_HOME", L"VIBELENS_HOME" };
  for (const wchar_t* k : envKeys) {
    DWORD n = GetEnvironmentVariableW(k, buf, (DWORD)(sizeof(buf) / sizeof(wchar_t)));
    if (n > 0 && n < sizeof(buf) / sizeof(wchar_t)) return std::wstring(buf, n);
  }

  wchar_t profile[MAX_PATH * 2];
  DWORD n = GetEnvironmentVariableW(L"USERPROFILE", profile, (DWORD)(sizeof(profile) / sizeof(wchar_t)));
  std::wstring home = (n > 0 && n < sizeof(profile) / sizeof(wchar_t))
    ? std::wstring(profile, n)
    : L"C:\\Users\\Default";

  std::wstring fresh = home + L"\\.demonotes";
  std::wstring legacy = home + L"\\.vibelens";

  if (exists(fresh) || !exists(legacy)) return fresh;
  if (MoveFileW(legacy.c_str(), fresh.c_str())) return fresh;
  logLine("数据目录迁移失败，继续使用 " + narrow(legacy));
  return legacy;
}

// ---------------------------------------------------------------- 端口探测

static void ensureWsa() {
  if (g_wsaReady) return;
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) == 0) g_wsaReady = true;
}

/// 能不能连上本地某个端口。用来判断「服务是不是已经起来了」，
/// 以及「是不是已经有一个在跑、我不用再拉一个」。
static bool canConnect(int port, int timeoutMs) {
  ensureWsa();
  if (!g_wsaReady) return false;

  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) return false;

  u_long nonBlocking = 1;
  ioctlsocket(s, FIONBIO, &nonBlocking);

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons((u_short)port);
  addr.sin_addr.s_addr = inet_addr("127.0.0.1");

  bool ok = false;
  if (connect(s, (sockaddr*)&addr, sizeof(addr)) == 0) {
    ok = true;
  } else if (WSAGetLastError() == WSAEWOULDBLOCK) {
    fd_set w, e;
    FD_ZERO(&w); FD_ZERO(&e);
    FD_SET(s, &w); FD_SET(s, &e);
    timeval tv{ timeoutMs / 1000, (timeoutMs % 1000) * 1000 };
    if (select(0, nullptr, &w, &e, &tv) > 0 && FD_ISSET(s, &w)) {
      int err = 0, len = sizeof(err);
      getsockopt(s, SOL_SOCKET, SO_ERROR, (char*)&err, &len);
      ok = (err == 0);
    }
  }
  closesocket(s);
  return ok;
}

/// 一次性 HTTP GET，够用就行：我们只要 /api/state 里那个 home 字段。
static std::string httpGet(const std::string& path, int port, int timeoutMs) {
  ensureWsa();
  if (!g_wsaReady) return "";

  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) return "";

  DWORD tv = (DWORD)timeoutMs;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&tv, sizeof(tv));

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons((u_short)port);
  addr.sin_addr.s_addr = inet_addr("127.0.0.1");
  if (connect(s, (sockaddr*)&addr, sizeof(addr)) != 0) { closesocket(s); return ""; }

  std::string req = "GET " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
  send(s, req.c_str(), (int)req.size(), 0);

  std::string out;
  char buf[4096];
  for (;;) {
    int n = recv(s, buf, (int)sizeof(buf), 0);
    if (n <= 0) break;
    out.append(buf, n);
    if (out.size() > (1u << 20)) break;   // 防御：别被畸形响应拖住
  }
  closesocket(s);
  return out;
}

/// 从 JSON 里抠出 "home":"..." 的值。
/// 只做必要的反转义（\\ 与 \/）：Node 的 JSON.stringify 不转义非 ASCII，
/// 而 Windows 用户名完全可能是中文，所以拿到的是 UTF-8 原样字节。
static std::wstring probeHome(int port) {
  std::string body = httpGet("/api/state", port, 1500);
  const std::string key = "\"home\":\"";
  size_t i = body.find(key);
  if (i == std::string::npos) return L"";
  i += key.size();

  std::string val;
  for (; i < body.size(); ++i) {
    char c = body[i];
    if (c == '\\' && i + 1 < body.size()) {
      char d = body[++i];
      if (d == 'n') val += '\n';
      else if (d == 't') val += '\t';
      else if (d == 'r') val += '\r';
      else val += d;              // \\ -> \ ，\/ -> / ，\" -> "
      continue;
    }
    if (c == '"') break;
    val += c;
  }
  return widen(val);
}

// ---------------------------------------------------------------- 拉起服务

static std::wstring nodePath() { return g_exeDir + L"\\node\\node.exe"; }
static std::wstring appDir()   { return g_exeDir + L"\\app"; }
static std::wstring serverPath() { return appDir() + L"\\server.js"; }

/// 子进程输出直接接在日志句柄上，不另起管道：
/// 管道要额外一个线程去泵，而对「用户能自己翻日志」这个目的来说，
/// 共用句柄已经够了。
static void startServer() {
  std::wstring node = nodePath();
  std::wstring script = serverPath();

  if (!exists(node)) { logLine("找不到内置 node：" + narrow(node)); return; }
  if (!exists(script)) { logLine("找不到 server.js：" + narrow(script)); return; }

  // 环境变量：先设进本进程，CreateProcess 传 nullptr 让子进程继承。
  // DEMONOTES_PARENT_PID 交给 node，万一外壳被强退/崩溃，node 自己盯着它退出，
  // 不会留下占着 7700/7701 的孤儿进程。
  SetEnvironmentVariableW(L"DEMONOTES_HOME", g_homeDir.c_str());
  SetEnvironmentVariableW(L"DEMONOTES_DESKTOP", L"1");
  wchar_t pid[32];
  wsprintfW(pid, L"%lu", (unsigned long)GetCurrentProcessId());
  SetEnvironmentVariableW(L"DEMONOTES_PARENT_PID", pid);

  std::wstring cmd = L"\"" + node + L"\" \"" + script + L"\"";

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  if (g_log != INVALID_HANDLE_VALUE) {
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdOutput = g_log;
    si.hStdError = g_log;
    si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  }
  PROCESS_INFORMATION pi{};

  std::vector<wchar_t> mutableCmd(cmd.begin(), cmd.end());
  mutableCmd.push_back(L'\0');

  // CREATE_NO_WINDOW：不弹控制台黑框。node.exe 是控制台程序，
  // 少了这个标志就会跟着出现一个黑窗口。
  BOOL ok = CreateProcessW(
    nullptr, mutableCmd.data(), nullptr, nullptr,
    g_log != INVALID_HANDLE_VALUE ? TRUE : FALSE,
    CREATE_NO_WINDOW, nullptr, appDir().c_str(), &si, &pi);

  if (!ok) {
    logLine("拉起内置 node 失败，GetLastError=" + std::to_string(GetLastError()));
    return;
  }
  CloseHandle(pi.hThread);
  g_nodeProc = pi.hProcess;
  logLine("已拉起内置 node (pid " + std::to_string((unsigned long)pi.dwProcessId) + ")");
}

static bool waitForPort(int port, int seconds) {
  for (int i = 0; i < seconds * 4; ++i) {
    if (canConnect(port, 300)) return true;
    Sleep(250);
  }
  return false;
}

// ---------------------------------------------------------------- 内嵌页面

static std::wstring page(const std::wstring& title, const std::wstring& body, const std::wstring& foot) {
  std::wstring f = foot.empty() ? L"" : (L"<p class=\"foot\">" + foot + L"</p>");
  return L"<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
         L"<style>"
         L":root{color-scheme:light dark}"
         L"html,body{height:100%;margin:0}"
         L"body{display:flex;align-items:center;justify-content:center;"
         L"font:14px/1.7 'Microsoft YaHei UI','Segoe UI',sans-serif;color:#888}"
         L".box{text-align:center;max-width:560px;padding:0 32px}"
         L"h1{font-size:19px;font-weight:600;color:#555;margin:0 0 10px}"
         L"p{margin:0}code{font-family:Consolas,monospace;word-break:break-all}"
         L".foot{margin-top:18px;font-size:12px;color:#aaa}"
         L"@media (prefers-color-scheme:dark){h1{color:#ddd}body{color:#999}.foot{color:#777}}"
         L"</style></head><body><div class=\"box\"><h1>" + title + L"</h1><p>" + body + L"</p>" + f +
         L"</div></body></html>";
}

static std::wstring escapeHtml(const std::wstring& s) {
  std::wstring o;
  for (wchar_t c : s) {
    if (c == L'<') o += L"&lt;";
    else if (c == L'>') o += L"&gt;";
    else if (c == L'&') o += L"&amp;";
    else o += c;
  }
  return o;
}

// ---------------------------------------------------------------- 导航

static void applyNav();

static void setNavUrl(const std::wstring& url) {
  g_nav = url;
  g_navIsHtml = false;
  applyNav();
}

static void setNavHtml(const std::wstring& html) {
  g_nav = html;
  g_navIsHtml = true;
  applyNav();
}

static void applyNav() {
  if (!g_webviewReady || !g_webview || g_nav.empty()) return;
  if (g_navIsHtml) g_webview->NavigateToString(g_nav.c_str());
  else g_webview->Navigate(g_nav.c_str());
}

static std::wstring uiUrl() { return L"http://127.0.0.1:" + std::to_wstring(kAppPort) + L"/"; }

static void loadUI() {
  logLine("载入界面 " + narrow(uiUrl()));
  setNavUrl(uiUrl());
}

static void showLoading() {
  setNavHtml(page(L"正在启动 " + std::wstring(kAppName) + L"…",
                  L"第一次启动要装载版本库，稍等一下。", L""));
}

static void showFail(const std::wstring& message) {
  logLine("错误：" + narrow(message));
  setNavHtml(page(L"启动失败", escapeHtml(message), L"日志：" + escapeHtml(g_logFile)));
}

/// 端口被别的服务占着。
///
/// 这里**故意不加载界面**：用户要的是「我的项目和版本」，加载一个别人的实例
/// 只会让他面对一堆陌生数据怀疑自己文件丢了。宁可停在这一屏把话说清楚。
static void showPortTaken(const std::wstring& theirHome, int port) {
  std::wstring who = theirHome.empty()
    ? L"（它没有回应身份查询，多半不是 Demonotes，或是一个卡住的旧进程）"
    : (L"它读的是这个数据目录：<br><code>" + escapeHtml(theirHome) + L"</code>");
  std::wstring body =
    L"端口 " + std::to_wstring(port) + L" 已经被另一个服务占用，本应用没法启动自己的服务。<br><br>"
    L"本应用应当使用：<code>" + escapeHtml(g_homeDir) + L"</code><br>" + who + L"<br><br>"
    L"想继续用本应用：先退出那个占着端口的程序（如果是命令行起的调试实例，"
    L"在任务管理器里结束它，或者执行 <code>netstat -ano | findstr :" + std::to_wstring(port) +
    L"</code> 找到 PID 再结束），然后重新打开本应用。";
  setNavHtml(page(L"端口被占用", body, L"日志：" + escapeHtml(g_logFile)));
}

// ---------------------------------------------------------------- WebView2 回调

// 需要的几个 IID 照抄成常量。
//
// 为什么不用 __uuidof(ICoreWebView2Xxx)：那套是 MSVC 的玩法 —— 编译器认得
// MIDL_INTERFACE("guid") 并把 __uuidof 解析成常量。mingw 不认，链接期会报
// “undefined reference to __mingw_uuidof<...>”。所以这里直接把 GUID 写死。
// 值取自 SDK 的 WebView2.h（1.0.4258.31）；将来换 SDK 时如果这几个接口的
// IID 变了，这里要跟着核对。
static const GUID kIID_EnvHandler =
  { 0x4e8a3389, 0xc9d8, 0x4bd2, { 0xb6, 0xb5, 0x12, 0x4f, 0xee, 0x6c, 0xc1, 0x4d } };
static const GUID kIID_ControllerHandler =
  { 0x6c4819f3, 0xc9b7, 0x4260, { 0x81, 0x27, 0xc9, 0xf5, 0xbd, 0xe7, 0xf6, 0x8c } };
static const GUID kIID_NewWindowHandler =
  { 0xd4c185fe, 0xc81c, 0x4989, { 0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51 } };
static const GUID kIID_Controller2 =
  { 0xc979903e, 0xd4ca, 0x4228, { 0x92, 0xeb, 0x47, 0xee, 0x3f, 0xa9, 0x6e, 0xab } };

// 每个 COM 回调都得自己写一遍 IUnknown 三件套。mingw 下没有 WRL 可用
// （那是 MSVC 的），所以用宏摊平，别把同样的样板抄五遍。
#define IMPL_UNKNOWN(CLS, IID_CONST)                                               \
  LONG m_ref = 1;                                                                  \
  STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {                   \
    if (!ppv) return E_POINTER;                                                     \
    *ppv = nullptr;                                                                 \
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_CONST)) {             \
      *ppv = static_cast<CLS*>(this);                                               \
      AddRef();                                                                     \
      return S_OK;                                                                  \
    }                                                                               \
    return E_NOINTERFACE;                                                           \
  }                                                                                 \
  STDMETHODIMP_(ULONG) AddRef() override { return (ULONG)InterlockedIncrement(&m_ref); } \
  STDMETHODIMP_(ULONG) Release() override {                                         \
    ULONG n = (ULONG)InterlockedDecrement(&m_ref);                                  \
    if (n == 0) delete this;                                                        \
    return n;                                                                       \
  }

/// 环境建好 -> 建控制器
class EnvHandler : public ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler {
 public:
  virtual ~EnvHandler() {}
  IMPL_UNKNOWN(ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, kIID_EnvHandler)

  HRESULT Invoke(HRESULT result, ICoreWebView2Environment* env);
};

/// 控制器建好 -> 拿 CoreWebView2、调尺寸、挂外链处理、导航
class ControllerHandler : public ICoreWebView2CreateCoreWebView2ControllerCompletedHandler {
 public:
  virtual ~ControllerHandler() {}
  IMPL_UNKNOWN(ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, kIID_ControllerHandler)

  HRESULT Invoke(HRESULT result, ICoreWebView2Controller* controller);
};

/// 这个地址是不是本机服务（主界面 7700 / 预览 7701）。
///
/// 只用来回答一个问题：页面里弹出的「新窗口」该不该交给系统浏览器。
/// 前缀判断就够了 —— 万一判漏了，最坏结果是不弹浏览器（预览里点站内链接
/// 本来就会由注入脚本就地翻页），不会跑到外面去。
static bool isLocalUri(const std::wstring& u) {
  static const wchar_t* kPrefix[] = {
    L"http://127.0.0.1:", L"http://localhost:", L"http://[::1]:",
  };
  for (const wchar_t* p : kPrefix) {
    const size_t n = wcslen(p);
    if (u.size() >= n && _wcsnicmp(u.c_str(), p, n) == 0) return true;
  }
  return false;
}

/// 页面里 window.open / target=_blank 一律丢给系统浏览器。
/// 不接管的话，WebView2 会默认开一个新窗口，把 app 的主窗口语义搞乱。
///
/// 例外：**指向本机服务的不丢**。丢出去的表现就是「预览里点个站内链接，
/// 结果从浏览器里开了一个 127.0.0.1:7701 的页面」——那不是用户要的。
class NewWindowHandler : public ICoreWebView2NewWindowRequestedEventHandler {
 public:
  virtual ~NewWindowHandler() {}
  IMPL_UNKNOWN(ICoreWebView2NewWindowRequestedEventHandler, kIID_NewWindowHandler)

  HRESULT Invoke(ICoreWebView2* sender, ICoreWebView2NewWindowRequestedEventArgs* args) {
    (void)sender;
    LPWSTR uri = nullptr;
    if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
      // 本机地址不交给系统浏览器：预览里的站内链接由注入脚本就地翻页，
      // 能走到这里说明是别的原因弹的新窗口，开了也没意义。
      if (!isLocalUri(uri)) ShellExecuteW(nullptr, L"open", uri, nullptr, nullptr, SW_SHOWNORMAL);
      CoTaskMemFree(uri);
    }
    args->put_Handled(TRUE);
    return S_OK;
  }
};

HRESULT EnvHandler::Invoke(HRESULT result, ICoreWebView2Environment* env) {
  if (FAILED(result) || !env) {
    // 最常见的失败原因就是机器上没有 WebView2 运行时。
    // 直接把话说明白，并给一条能自己动手的路，比抛个 HRESULT 强。
    LPWSTR ver = nullptr;
    bool runtimeMissing = FAILED(GetAvailableCoreWebView2BrowserVersionString(nullptr, &ver));
    if (ver) CoTaskMemFree(ver);

    wchar_t hr[32];
    wsprintfW(hr, L"0x%08lX", (unsigned long)result);
    logLine(std::string("创建 WebView2 环境失败 hr=") + narrow(hr));

    if (runtimeMissing) {
      int r = MessageBoxW(nullptr,
        L"这台机器上没有 WebView2 运行时，界面没法显示。\n\n"
        L"它是 Edge 的内核，Win11 和大多数 Win10 都自带。\n"
        L"现在去下载安装一个吗？（约 2MB，装完重开本程序）",
        kAppName, MB_ICONWARNING | MB_OKCANCEL);
      if (r == IDOK) {
        ShellExecuteW(nullptr, L"open",
          L"https://go.microsoft.com/fwlink/p/?LinkId=2124703", nullptr, nullptr, SW_SHOWNORMAL);
      }
    } else {
      showFail(L"创建 WebView2 环境失败（" + std::wstring(hr) + L"）");
    }
    return S_OK;
  }

  env->CreateCoreWebView2Controller(g_hwnd, new ControllerHandler());
  return S_OK;
}

HRESULT ControllerHandler::Invoke(HRESULT result, ICoreWebView2Controller* controller) {
  if (FAILED(result) || !controller) {
    wchar_t hr[32];
    wsprintfW(hr, L"0x%08lX", (unsigned long)result);
    logLine(std::string("创建 WebView2 控制器失败 hr=") + narrow(hr));
    showFail(L"创建 WebView2 控制器失败（" + std::wstring(hr) + L"）");
    return S_OK;
  }

  g_controller = controller;
  g_controller->AddRef();

  RECT rc;
  GetClientRect(g_hwnd, &rc);
  g_controller->put_Bounds(rc);
  g_controller->put_IsVisible(TRUE);

  if (FAILED(g_controller->get_CoreWebView2(&g_webview)) || !g_webview) {
    logLine("拿不到 CoreWebView2 接口");
    showFail(L"拿不到 WebView2 接口");
    return S_OK;
  }

  // 右键「检查」可用，排查界面问题时不必再开别的浏览器
  ICoreWebView2Settings* settings = nullptr;
  if (SUCCEEDED(g_webview->get_Settings(&settings)) && settings) {
    settings->put_AreDefaultContextMenusEnabled(TRUE);
    settings->put_IsStatusBarEnabled(FALSE);
    settings->Release();
  }

  // 默认底色是白的，而界面是深色主题 —— 不设的话每次启动都闪一下白屏
  ICoreWebView2Controller2* c2 = nullptr;
  if (SUCCEEDED(g_controller->QueryInterface(kIID_Controller2, (void**)&c2)) && c2) {
    COREWEBVIEW2_COLOR bg{ 255, 24, 24, 27 };   // A, R, G, B
    c2->put_DefaultBackgroundColor(bg);
    c2->Release();
  }

  EventRegistrationToken tok{};
  g_webview->add_NewWindowRequested(new NewWindowHandler(), &tok);

  g_webviewReady = true;
  applyNav();
  return S_OK;
}

// ---------------------------------------------------------------- 窗口

static void resizeWebView() {
  if (!g_controller) return;
  RECT rc;
  GetClientRect(g_hwnd, &rc);
  g_controller->put_Bounds(rc);
}

static void openInBrowser() {
  ShellExecuteW(nullptr, L"open", uiUrl().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

static void openDataDir() {
  ShellExecuteW(nullptr, L"open", g_homeDir.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

static void openLogFile() {
  if (g_logFile.empty()) return;
  ShellExecuteW(nullptr, L"open", g_logFile.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

static void buildMenu() {
  HMENU bar = CreateMenu();

  HMENU file = CreatePopupMenu();
  AppendMenuW(file, MF_STRING, IDM_RELOAD,  L"重新载入界面\tCtrl+R");
  AppendMenuW(file, MF_STRING, IDM_BROWSER, L"在浏览器中打开\tCtrl+B");
  AppendMenuW(file, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(file, MF_STRING, IDM_DATADIR, L"打开数据目录");
  AppendMenuW(file, MF_STRING, IDM_LOGFILE, L"查看运行日志");
  AppendMenuW(file, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(file, MF_STRING, IDM_QUIT,    L"退出\tCtrl+Q");
  AppendMenuW(bar, MF_POPUP, (UINT_PTR)file, L"文件");

  SetMenu(g_hwnd, bar);

  ACCEL acc[3];
  acc[0] = { FVIRTKEY | FCONTROL, 'R', IDM_RELOAD };
  acc[1] = { FVIRTKEY | FCONTROL, 'B', IDM_BROWSER };
  acc[2] = { FVIRTKEY | FCONTROL, 'Q', IDM_QUIT };
  g_accel = CreateAcceleratorTableW(acc, 3);
}

static LRESULT CALLBACK wndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_SIZE:
      resizeWebView();
      return 0;

    case WM_GETMINMAXINFO: {
      auto* mmi = (MINMAXINFO*)lp;
      mmi->ptMinTrackSize.x = 980;
      mmi->ptMinTrackSize.y = 640;
      return 0;
    }

    case WM_COMMAND:
      switch (LOWORD(wp)) {
        case IDM_RELOAD:
          if (g_webview) g_webview->Reload();
          return 0;
        case IDM_BROWSER: openInBrowser(); return 0;
        case IDM_DATADIR: openDataDir(); return 0;
        case IDM_LOGFILE: openLogFile(); return 0;
        case IDM_QUIT:    DestroyWindow(hwnd); return 0;
      }
      return 0;

    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;

    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

static bool createWindow() {
  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.style = CS_HREDRAW | CS_VREDRAW;
  wc.lpfnWndProc = wndProc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
  wc.hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH);
  wc.lpszClassName = L"DemonotesWindow";
  wc.hIcon = LoadIconW(wc.hInstance, L"APPICON");
  wc.hIconSm = wc.hIcon;
  if (!RegisterClassExW(&wc)) return false;

  int sw = GetSystemMetrics(SM_CXSCREEN);
  int sh = GetSystemMetrics(SM_CYSCREEN);
  int w = kWinW < sw ? kWinW : sw - 80;
  int h = kWinH < sh ? kWinH : sh - 80;

  g_hwnd = CreateWindowExW(
    0, wc.lpszClassName, kAppName,
    WS_OVERLAPPEDWINDOW,
    (sw - w) / 2, (sh - h) / 2, w, h,
    nullptr, nullptr, wc.hInstance, nullptr);
  return g_hwnd != nullptr;
}

// ---------------------------------------------------------------- 收尾

static void stopServerIfOwned() {
  if (!g_nodeProc) return;
  logLine("退出：结束内置 node");
  // 先礼后兵：给 2 秒自己退，不行再强杀，避免留下占着 7700 的孤儿进程。
  // （真正的兜底是 node 侧的父进程看门狗，那个连强杀都盖得住。）
  if (WaitForSingleObject(g_nodeProc, 2000) == WAIT_TIMEOUT) {
    TerminateProcess(g_nodeProc, 0);
    WaitForSingleObject(g_nodeProc, 2000);
  }
  CloseHandle(g_nodeProc);
  g_nodeProc = nullptr;
}

static void cleanup() {
  if (g_controller) { g_controller->Close(); g_controller->Release(); g_controller = nullptr; }
  if (g_webview) { g_webview->Release(); g_webview = nullptr; }
  stopServerIfOwned();
  if (g_accel) DestroyAcceleratorTable(g_accel);
  if (g_log != INVALID_HANDLE_VALUE) CloseHandle(g_log);
  if (g_wsaReady) WSACleanup();
  CoUninitialize();
}

// ---------------------------------------------------------------- 入口

int WINAPI wWinMain(HINSTANCE, HINSTANCE, LPWSTR, int) {
  // WebView2 是 COM 组件，主线程必须先初始化成 STA
  HRESULT hrInit = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  g_exeDir = selfDir();
  g_homeDir = resolveHome();          // 必须在建任何目录之前（含日志目录）
  g_logFile = g_homeDir + L"\\app.log";

  // 数据目录可能还没建。日志是「出问题时的唯一线索」，所以先确保它写得进去。
  if (!exists(g_homeDir)) CreateDirectoryW(g_homeDir.c_str(), nullptr);
  g_log = CreateFileW(g_logFile.c_str(), FILE_APPEND_DATA,
                      FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                      OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (g_log == INVALID_HANDLE_VALUE) {
    logLine("打不开日志文件：" + narrow(g_logFile));
  }
  logLine("=== Demonotes " + std::string(narrow(kAppVersion)) + " 启动，数据目录 " + narrow(g_homeDir));

  if (!createWindow()) {
    MessageBoxW(nullptr, L"创建窗口失败，程序无法启动。", kAppName, MB_ICONERROR);
    cleanup();
    return 1;
  }

  buildMenu();

  // 先把「正在启动」这屏挂上，等控制器建好就会显示出来
  showLoading();

  // 用户数据目录必须**显式**指定：WebView2 的默认位置在 exe 旁边，而 exe 装在
  // Program Files 里是只读的，用默认值会直接失败。这是装进 Program Files 后
  // 最常见的翻车点（开发时在用户目录下跑，永远碰不到）。
  std::wstring udf;
  {
    wchar_t local[MAX_PATH * 2];
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", local, (DWORD)(sizeof(local) / sizeof(wchar_t)));
    if (n > 0 && n < sizeof(local) / sizeof(wchar_t)) {
      std::wstring base(local, n);
      CreateDirectoryW((base + L"\\Demonotes").c_str(), nullptr);
      udf = base + L"\\Demonotes\\WebView2";
    } else {
      udf = g_homeDir + L"\\WebView2";   // 拿不到 LOCALAPPDATA 就退回数据目录
    }
  }

  // 环境 + 控制器都是异步的：这里只是把链路发起来，结果显示时机由回调决定。
  HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
    nullptr, udf.c_str(), nullptr, new EnvHandler());
  if (FAILED(hr)) {
    // 同步就失败（多半是运行时不在），同样交给回调那条错误路径去说人话
    wchar_t hrbuf[32];
    wsprintfW(hrbuf, L"0x%08lX", (unsigned long)hr);
    logLine(std::string("CreateCoreWebView2EnvironmentWithOptions 直接失败 hr=") + narrow(hrbuf));
    showFail(L"创建 WebView2 环境失败（" + std::wstring(hrbuf) + L"）");
  }

  // 端口判定：有别人的服务就复用（同一个数据目录才行），否则自己拉一个
  if (canConnect(kAppPort, 400)) {
    std::wstring theirHome = probeHome(kAppPort);
    if (!theirHome.empty() && samePathI(theirHome, g_homeDir)) {
      logLine("7700 已在监听，复用现有服务（数据目录 " + narrow(theirHome) + "）");
      loadUI();
    } else {
      logLine("7700 被别的服务占用（它自报的数据目录：" +
              (theirHome.empty() ? std::string("问不出来") : narrow(theirHome)) + "），不复用");
      showPortTaken(theirHome, kAppPort);
    }
  } else if (canConnect(kPreviewPort, 400)) {
    // 7701 单独被占：预览服务与主服务同一个进程，主服务没起却有人占着预览端口，
    // 说明那是别的进程。让它先失败在这里，比等 node 报「地址已被占用」清楚得多。
    std::wstring theirHome = probeHome(kPreviewPort);
    logLine("7701 被别的服务占用");
    showPortTaken(theirHome, kPreviewPort);
  } else {
    startServer();
    if (!g_nodeProc) {
      showFail(L"内置的服务没起来（node 没能启动）。日志：" + g_logFile);
    } else if (waitForPort(kAppPort, 25)) {
      loadUI();
    } else {
      showFail(L"服务 25 秒内没有就绪。日志：" + g_logFile);
    }
  }

  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0)) {
    if (g_accel && TranslateAcceleratorW(g_hwnd, g_accel, &msg)) continue;
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  cleanup();
  if (FAILED(hrInit)) { /* COM 本来就没起来，cleanup 里的 CoUninitialize 是空操作 */ }
  return 0;
}
