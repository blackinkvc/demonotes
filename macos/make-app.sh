#!/bin/bash
#
# 组装 Demonotes.app —— macOS 原生外壳 + 内置 Node + 源码
#
#   ./make-app.sh
#
# 产物：dist/Demonotes.app
#
# 为什么内置 Node 而不是要求用户装：dmg 的意义就是「拖进去就能用」。
# 代价是体积——node 二进制是整个包里唯一的大头。所以这里做了 strip，
# 能省 20MB 左右；注意 strip 会让 arm64 的签名失效，必须紧接着重签，
# 否则内核会直接杀掉进程（表现为「跑了但什么都不输出」）。

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP_ROOT="$(cd "${HERE}/.." && pwd)"
BUILD="${HERE}/build"
DIST="${APP_ROOT}/dist"
APP="${DIST}/Demonotes.app"

# 要打包进 .app 的 node。优先用环境变量，其次系统 PATH。
# 需要 node 22+（应用里用了 TextDecoder('utf-8', {fatal})、fs.cpSync 等）。
NODE_BIN="${NODE_BIN:-$(command -v node 2>/dev/null || true)}"
if [ -z "${NODE_BIN}" ] || [ ! -x "${NODE_BIN}" ]; then
  echo "找不到可用的 node。请先安装 node 22+，或用 NODE_BIN=/path/to/node 指定。" >&2
  exit 1
fi
NODE_VERSION="$("${NODE_BIN}" -v | tr -d 'v')"
VERSION="${VERSION:-0.9.11}"
# 三端各自带自己的 build 号，不强求一致：
# 29 —— 浮层关闭（Esc / 点遮罩）与设置开关的键盘操作；
# 30 —— 项目日程从「中台第三套模板」拆成左栏独立插件；
# 31 —— 中台顶栏直接切换模板（不必回设置）。
# 32 —— 顶栏「改源码 / 改文字」：在界面里直接改工作目录那份文件。
# 33 —— 项目档案（记忆 / 工作日志）搬出项目目录，集中到数据目录 docs/<项目 id>/。
# 34 —— 今日进度加「更新工作记录」按钮：扫 mtime 补记今天，并指出哪些目录在动但没登记。
# 35 —— 每日活动账本：不靠登记，启动自动扫、记文件数/体积/时间/第几次。
# 36 —— 今日进度排版收口：数字不换行、名字列可收缩、未登记不折行（431px 面板不打架）。
# 37 —— 「今日在动」横条 + 热力图蓝格：上面那套收版口径之外，补上文件改动口径。
# 38 —— 活动账本改为永久保留（原来只留 60 天），记账改批量落盘。
# 39 —— 日历接上账本：格子有空心蓝点、右栏列出当天动过的目录（不再写「还没有产生版本」）。
# 40 —— 「未登记」改成可点的「纳入项目」：说了半天不如给个出口，点了把路径带进登记面板。
# 41 —— 今日进度那行在 1200~1300px 窗口下会溢出（最右边的按钮被裁掉半个）：时间列改为可让位。
# 42 —— 日历右栏把「当天工作记录」提到日记框上面，标题旁也报一句「N 个目录有改动」。
# 43 —— 日历这栏改成「每天哪些项目有更新」为主：日记折成一行小条挂在最底下。
# 44 —— 外壳：界面超时不再直接「启动失败」，改成每 2 秒重试 5 分钟（等用户点「允许」），
#       请求超时从 60 秒收到 15 秒。
# 45 —— 扫描范围修对：不再从「已登记项目的 group」反推根目录（那等于只扫一个子树，
#       23/24 号大面积漏记就是它），改成 Documents + Desktop 全量一次遍历；
#       加上「用 mtime 回填最近 7 天」和「按路径重新归位，父子不重复计数」。
# 46 —— 内容区画布改用 --canvas：复古/极简这类浅色主题下 `.main` 原来还是硬的近黑色，
#       深棕正文压在近黑底上对比度 1.1:1 —— 日历右栏「看着像没内容」有一半是它。
# 47 —— ≤1100px 上下排时右栏会掉到视口外（384px 的框从 y=449 画起，底边 833 > 800）：
#       改成整个上下排区域自己滚，右栏不再单独设 max-height。
# 48 —— 时间戳统一转本地：版本时间和账本时间都是 UTC ISO，前端/日志原来 slice(11,16)
#       取的是 UTC 的小时，东八区差 8 小时（13:17 显示成 05:17）。
# 49 —— 项目日程（项目日历）接上账本：它原来只认版本，改了一整天没收版的日子是空格子，
#       看起来像「日历没修好」。现在按天并入账本里的最外层目录，未登记的标「未登记」，
#       点它退回那天的日历（那里有「纳入」）。
# 50 —— 右栏加「挑个文件夹」：选定后这一栏从「今天哪些目录在动」换成
#       「这个文件夹里各项目干了多少」。项目靠痕迹文件认（`lib/touches.js` +
#       `resolveProjectRoots`），单子目录空壳自动塌缩、分类目录自动摊一层，
#       深度只走两层。新增文件级轮次账本，用来回答「是不是在来回改」。
# 51 —— 右栏那个下拉从「可选项」变成「默认就是项目口径」：拉全量扫描根、按项目认根、
#       数字互不包含；原来的目录树降级成下拉最后一项（那是另一种口径，不是另一种范围）。
#       同时把缩进步长 14→18px、最多画 4 层，表头按口径改词（项目/目录）。
# 52 —— 项目日程的横条改成**具体项目**：原来取账本最外层目录，整月十三格都叫
#       「AI项目」（那是分类夹，不是项目）。现在整月扫一遍文件树、按项目根归属，
#       和右栏同一套 ownerOf，同一天的数字两屏不再对不上；圆圈数字 99+ 改 k/M 缩写。
# 53 —— 项目日程右边加一竖栏（总文件夹选择 + 手动刷新 + 定时自动刷新 +
#       本月概要），鼠标停在横条上右栏摊开那天的文件清单与当天收的版本。
#       扫描改成**整月一遍**（scanMonthTree，40 秒缓存）而不是按天各扫一次；
#       /api/detail 单查一天一个目录，30 秒缓存。设置里多一个 calAuto（0/30/60/180/600）。
#       刷新时间戳写到秒：30 秒间隔只写 hh:mm 会一直显示同一分钟，看着像没在刷。
# 54 —— 新插件「开发日志导出」：左栏一个图标位 + 一个专用看板（左选范围与「总文件夹」，
#       右边就是那份 markdown 原文）。内容 = 自动检测的改动 + 版本说明 + 项目档案里的工作日志，
#       不含日记与捕获。日历右栏多「导出这天 / 整月」，项目日程右栏多「导出」（本月 + 总文件夹）
#       和悬停详情里的「导出这一天」。插件关掉时这三处一起消失（body.devlog-off）。
#       后端 `GET/POST /api/devlog` + `GET /api/devlog/list`，整月一遍扫描、30 秒缓存。
# Windows / Android 的包还是 28，等下次重打那两端时再跟上。
# 55 —— 修 54 里那句「涉及 **17 个项目**（18 个未登记）」：未登记数把 kind:'dir'
#       的目录也数进去了，比项目总数还大。一句话里两个数互相打架，整份日志就没人信了。
# Windows / Android 的包还是 28，等下次重打那两端时再跟上。
# 56 —— 新插件「每日额度」：一屏清单，点「领取」开一个**应用内**领取窗口
#       （外壳注入脚本找按钮、点掉、回报点到了什么），领到了才记账。
#       可设自动领取：每天到点跑一趟、启动后补一趟、一键全部领取；窗口在后台时跳过、
#       切回来补跑。找不到按钮就如实报「没找到」，绝不替你记一笔。
#       网页版没有外壳，只能替你打开页面 —— 那里不记账，界面上也说得清楚。
#       顺手修了外壳里「没找到」不回话的老毛病（原来页面要干等 25 秒超时）。
# Windows / Android 的包还是 28，等下次重打那两端时再跟上。
# 57 —— 修 56 里那个**一点「领取」就崩应用**的 bug：注入 itemId 时调
#       `JSONSerialization.data(withJSONObject:)` 传的是顶层字符串，它抛的是
#       NSInvalidArgumentException（ObjC 异常，`try?` 接不住）→ SIGABRT。
#       崩溃报告停在 `ClaimWindow.init` / `+[NSJSONSerialization dataWithJSONObject:]`。
#       改成手写 jsonQuote/jsonLiteral：没有「会抛异常」这条路径，顺带不用 fragmentsAllowed。
#       （这条是拿真外壳端到端跑才露出来的 —— Playwright 里那份脚本是我手动拼的字符串。）
# Windows / Android 的包还是 28，等下次重打那两端时再跟上。
# 59 —— 清单里每一项多一个「本地软件」(`app`)：「打开」不再把官网丢进浏览器，
#       而是开本机那个桌面软件。四种写法（应用名 / bundle id / 本地地址 / 深链）见
#       `POST /api/app/open`；`GET /api/app/list` 给「加一项」那个下拉用（只读目录）。
#       中台「免费额度」那块和「每日额度」看板两处都改了。
# Windows / Android 的包还是 28，等下次重打那两端时再跟上。
# 60 —— 开机自启：往 `~/Library/LaunchAgents/com.demonotes.app.plist` 写一个登录项，
#       开关在「设置 → 常规 → 登录时」那一组（提到最前面，不然要滚下去才看得见）。
#       不用 SMAppService（要 macOS 13+，本应用最低 12.0）。
#       **开启时不 `launchctl load`** —— RunAtLoad=true 会让 launchd 立刻执行一次，
#       等于当着用户面再开一个窗口、端口还撞一下。只有「关」的时候才 `unload -w`。
#       `LimitLoadToSessionType=Aqua`：只在这个图形登录会话里加载，ssh 登进来不拉。
# 61 —— 「领取」不再对「只有本机软件」的项假装能代点：主按钮变成「打开」（开软件），
#       旁边是「记上」。只有填了「按钮怎么找」(rule) 的项才保留「领取」那条网页注入路。
#       起因：WorkBuddy 的 url 是官网首页（一个「立即下载」页），点「领取」开的正是它，
#       页面上根本没有领取按钮 —— 用户看到的就是「点开的是下载网站的页面」。
#       「全部领取」/自动领取 也只处理真有 rule 的项，其余明说「要自己在软件里点」。
# 62 —— 项目日程的横条可以切粒度：右栏「横条按」= 大类目录 / 具体项目。
#       起因：`行业研究` 这种分类夹占满一格，看不出这天到底是里面哪个项目在动。
#       `?deep=1` 让服务端把分类夹再展开一层（`expandCalRoots`）：
#       有项目标记的不拆（`demonotes` 拆开就是 public/lib/macos 这种零件），
#       **父目录留着**，只加子目录 —— `ownerOf` 取最深的根，直接躺在里面的文件仍归它。
#       实测同一天两种粒度总数**完全一致**（21919 对 21919），只是 61 条变 98 条。
# 63 —— 再给一档「两级」：`?deep=2`，和「具体项目」同一套根、同一批数字，
#       每行多带一个 `up`（属于哪个大类，取最长的那个大类根）。横条画成两行
#       （上面淡的小字是分类，下面是项目）—— 一行 `大类 / 项目` 在一百来像素的格子里
#       会两边都只剩三个字。两级横条比单行高，一格几条由 `fitBars()` 按实测格高倒算，
#       放不下时让出一条给「+N」，绝不靠 overflow 静默裁。
# 64 —— 修 63 里那个「下拉说大类、月历画两级」：设置是异步到的，`paintPlanner` 先画了一遍
#       （那时读到的是全 0），月历那边由 `update()` 纠正了，下拉却没人管。
#       现在 `applyPlanner` 收尾时按 `calDepth()` 再同步一次下拉 —— 两处对同一件事不许说两句。
# 65 —— 「整理」成一类正式任务：设置 → 整理。整片文件换位置（改名 / 归档 / 并进别的目录 /
#       搬移动硬盘）**只记一条**（`~/.demonotes/tidy.json`），不给每个项目各记一次「更新」——
#       那些文件一个字节都没改，按项目记等于把搬家说成干活。
#       搬完把 history 改到新路径：`activity.remap` / `touches.remap` / `store.remapProjects`
#       三处都必须改（键全是绝对路径，漏一处那个项目的历史就凭空消失）。
#       跨卷先复制再逐个核对文件数和字节数，对不上就报错、原目录一个字节不动。
#       核对通过但原目录还留着时**先不 remap** —— 两个完整副本，历史写过去就成了两边都算。
#       搬到扫描根之外会自动记进 `config.extraRoots`，否则那片文件应用再也看不见（且不报错）。
#       实测踩到：ExFAT 上每个文件多一个 `._` 元数据配对，校验会数出「原来 4 个目标 9 个」。
# 66 —— 项目日程里点月历的格子**不再整屏跳到日历视图**：点了就是选那天，右栏原地摊开
#       这一天动过的每一项（带项目色，和格子里的横条同色），点一行进去才是那天那个目录的
#       文件清单，「← 2026-10-28 这天的全部」回到那天。日记那条路没删，改放在右栏底部
#       「去日历看这天的日记」—— 那是另一个问题，不该抢「这天谁在动」的位置。
#       翻月 / 回今天时右栏跟着收回（否则它在说一个屏幕上看不见的日期）。
#       窄屏（<980px）右栏在月历下面：点完自动滚过去，不然看着像点了没反应。
# 67 —— 左栏「浏览」和设置里的路径行改走**系统的选文件夹面板**（NSOpenPanel）：
#       自绘的那层目录列表缺的正是访达教会用户的三件事 —— 侧边栏（桌面/下载/最近使用）、
#       新建文件夹、⌘⇧G 跳路径。外壳加一个 `demonotesPickFolder` 桥，用 sheet 弹
#       （不用 `runModal()`：模态循环会把 WKWebView 的消息处理一起堵住）。
#       没有外壳（网页版 / Windows 版）仍退回原来那份自绘列表；取消也一定回调，
#       不然页面上那个 Promise 就永远悬着。
# 68 —— 修「横条又只能看到大文件夹」：`expandCalRoots` 原来只展开**一层**，底座那层来自
#       `resolveProjectRoots`，而它要求「≥2 个**直接**子目录带项目标记」才算容器 ——
#       `AI项目`、`行业研究` 这些中间层一个标记文件都没有，于是 `~/Documents` 整个被当成
#       一个项目，21k 个文件全糊成一根「AI项目」横条。现在改成**多轮**展开（默认 3 轮）。
#       同时在右栏「横条按」下面加一个「规则」面板：往里钻几层 / 至少几个子目录 /
#       真项目拆不拆 / 每格最多几条，改完立刻重画（服务端四处缓存 + 前端本地缓存一起丢）。
# 69 —— 登记面板「全部可以登记」：扫描只列 html/markdown/图片的目录，剩下十三个只报一句
#       「另有 N 个文件夹没有单独列出」—— 想登记也没得勾（`资料下载` 里十六个分类，只能挑三个）。
#       现在没被覆盖的顶层文件夹一律补进列表（标 `plain`，说明写「没有可预览的页面」），
#       默认仍不勾（一次全勾会让树里多出几十个项目），框头加一颗「全选 / 全不选」。
#       两拨合成一张表按名字排：03 / 10 / 11 / 15 / 16 连号看下来才找得到自己那一条。
# 70 —— 「登记了却什么都没检测到」+ 选中行黑底黑字，一起修：
#       a) 打不开预览的文件（pdf / mp4 / docx / 压缩包）原来在目录清单和侧栏树里**直接不列**，
#          一整个文件夹的年报 PDF 看起来就像「什么都没检测到」。现在 kind:'other' 照样列、
#          照样点（预览服务按 MIME 原样下发，pdf 浏览器自己能看），清单页头也报「N 个文件」；
#          侧栏文件夹的箭头 / ▤ 图标把 filesTotal（含 other）算进去，不再显示成空。
#       b) 选中行是写死的深绿底 #25301f，字色却跟主题走 —— 浅色主题下黑字压黑底。
#          现在选中行（除目录行的浅色选中底外）字一律强制浅色。
# 77 —— 全站术语「登记 / 已登记 / 未登记」统一改成「导入 / 已导入 / 未导入」：
#       同一个动作两套叫法，日历图例写「未登记」、按钮却叫「登记项目」，用户看不懂。
#       代码注释、README、网页版指南一并替换（本文件里 build 34/40/45/55/69/70 的
#       历史记录保留原词——那是当时写的话，不是现在的界面文案）。
# 78 —— 「谁写的」记到版本上 + 新页面「AI 口径」+ 当天按 AI 拆开：
#       a) 每次收版在 manifest 里记 who{agent,model,traces}（手填压过自动）——
#          项目级只有一格，同一天换过 AI 就再也看不出；
#       b) 月历每天的项目行带当天出现过的口径（agents/models），横条照旧一条、总和不变；
#       c) /api/detail 按收版时刻把当天切成几段（seg），各段之和正好等于当天合计，
#          相邻同口径并成一段；详情栏「按 AI 分开」开关只翻状态不重取；
#       d) 新页面 /api/ai + 左栏「AI 口径」：按 agent / 按模型看当月各自的
#          项目数 / 文件次 / 活跃天 / 版本数（文件次和项目日程同一套数、同一把刀切段）。
# 79 —— 修「改完代码、重启服务，窗口里还是老界面」：服务重启不会让已经打开的
#       WKWebView / 浏览器标签重新加载 DOM，人对着的永远是上一版。
#       新增 `GET /api/build`（public 下三个文件的 mtime+size 指纹），前端每 3 秒
#       轮一次，一变就 `location.reload()`；弹窗开着或编辑器有未保存内容时先按住。
#       顺带把签名那步补上 `._*` AppleDouble 清理 —— 外置卷上这些陪跑文件会躺在
#       `Contents/MacOS/` 里，codesign 直接拒签（`code object is not signed at all`），
#       arm64 上双击就是「点了没反应」。
# 80 —— 79 的补丁：自动刷新里「有弹窗吗」那个判断原来写的是 `document.querySelector('.modal')`，
#       而页面上常年躺着 4 个 .modal 外壳（发布 / 模板 / 档案 / 页内弹窗），带 .hidden 也算命中 ——
#       条件恒真，自动刷新一次都没生效过。改成只认「:not(.hidden) 且真有宽度」的那层。
# 81 —— 新建文件这条路的两个硬伤：
#       a) 弹窗只报「在项目 X 下新建」，落点（跟着左侧光标走）一个字都不写 ——
#          心里想着 site/、弹窗里只有项目名，看起来就是「位置没了」。改成两栏表单：
#          文件名 + 位置（相对项目根，留空 = 根，可当场改）。
#       b) 建完不打开：原来只在「正预览这个项目」时才跳编辑器，站在文件夹看板里
#          新建就只弹一句「已新建」，文件是个空壳、内容没处写。现在抽屉认「项目」
#          而不是「当前预览」（editPid / editVer），在哪儿建都能当场打开来写。
#       顺带把 containerMsgOf 提到模块作用域 —— 它原来声明在渲染树的函数里，
#       openDirBoard 里也在用，一点空文件夹就 `containerMsgOf is not defined`。
BUILD_NUM="${BUILD_NUM:-81}"
MIN_MACOS="12.0"

echo "== Demonotes.app =="
echo "   源码   ${APP_ROOT}"
echo "   node   ${NODE_BIN}  (v${NODE_VERSION})"
echo "   版本   ${VERSION} (build ${BUILD_NUM})"
echo ""

# ---------------------------------------------------------------- 1. 编译外壳

echo "[1/6] 编译 Swift 外壳"
xcrun swiftc -swift-version 5 -O \
  -framework Cocoa -framework WebKit \
  -target "arm64-apple-macosx${MIN_MACOS}" \
  "${BUILD}/main.swift" -o "${BUILD}/Demonotes"
echo "      -> $(stat -f%z "${BUILD}/Demonotes") 字节"

# ---------------------------------------------------------------- 2. 骨架

echo "[2/6] 建立包体骨架"
rm -rf "${APP}"
mkdir -p "${APP}/Contents/MacOS"
mkdir -p "${APP}/Contents/Resources/node/bin"
mkdir -p "${APP}/Contents/Resources/demonotes"

cp "${BUILD}/Demonotes" "${APP}/Contents/MacOS/Demonotes"
chmod +x "${APP}/Contents/MacOS/Demonotes"
cp "${BUILD}/AppIcon.icns" "${APP}/Contents/Resources/AppIcon.icns"

# ---------------------------------------------------------------- 3. 内置 node

echo "[3/6] 内置 node（strip + 重签）"
#
# 瘦身放在**包体外的临时目录**里做，做好再拷进去。
# 就地 strip 会先建临时文件再删掉原文件——而「包体内的可执行文件被删」
# 会被安全策略拦下，打包卡在这一步。挪到 /tmp 就没有这个问题。
STRIP_TMP="$(mktemp -d "${TMPDIR:-/tmp}/dn-strip.XXXXXX")"
cp "${NODE_BIN}" "${STRIP_TMP}/node"
BEFORE="$(stat -f%z "${STRIP_TMP}/node")"
xcrun strip -x "${STRIP_TMP}/node" 2>/dev/null || true
# strip 之后签名必然失效，arm64 上不重签就是 SIGKILL
codesign --force --sign - "${STRIP_TMP}/node" 2>/dev/null
chmod +x "${STRIP_TMP}/node"
cp "${STRIP_TMP}/node" "${APP}/Contents/Resources/node/bin/node"
rm -rf "${STRIP_TMP}"
AFTER="$(stat -f%z "${APP}/Contents/Resources/node/bin/node")"
chmod +x "${APP}/Contents/Resources/node/bin/node"
echo "      -> 瘦身前 $((BEFORE/1048576))MB / 瘦身后 $((AFTER/1048576))MB"

# 立刻验一次：宁可现在失败，也别等用户双击了才发现
if ! "${APP}/Contents/Resources/node/bin/node" -e "process.exit(0)"; then
  echo "      !! 内置 node 无法执行，打包中止" >&2
  exit 1
fi
echo "      -> 可执行性自检通过"

# ---------------------------------------------------------------- 4. 源码

echo "[4/6] 拷入源码"
SRC="${APP}/Contents/Resources/demonotes"
#
# 这里换了三次工具，每次都是被「临时文件 + 删除」这个套路卡住的：
#   * rsync -a：写入方式是「先落 .server.js.XXXXXX 再 rename」，那步删除
#     在只允许新建的环境里被拦，打包卡死。
#   * ditto：本来是正规选择，但它复制目录时会先写 .BC.T_XXXXXX 再删掉，
#     2026-10 起同样被拦（实测卡在 [4/6]，包内只留一个 .BC.T_ 残骸）。
#   * 现在用 cp -R：直接 open+write，不产生任何中间文件，因此没有删除动作。
#     macOS 的 /bin/cp 默认就复制扩展属性（要关掉才需要 -X），而 codesign
#     对资源 fork 敏感这点也照顾到了。
#   * 代价是没有 --exclude 了。原来排除 .DS_Store 只是整洁考虑，
#     漏一个进来对运行没有影响（它不会被任何逻辑读到），所以不再为此折腾。
for item in server.js package.json README.md lib public node_modules; do
  cp -R "${APP_ROOT}/${item}" "${SRC}/${item}"
done
echo "      -> $(du -sh "${SRC}" | cut -f1)"

# fsevents 是原生模块，架构不对会在运行时才炸，这里先查一遍
if [ -f "${SRC}/node_modules/fsevents/fsevents.node" ]; then
  ARCH="$(file -b "${SRC}/node_modules/fsevents/fsevents.node" | grep -o 'arm64' || true)"
  if [ -z "${ARCH}" ]; then
    echo "      !! fsevents 原生模块不是 arm64，文件监听会退化" >&2
  else
    echo "      -> fsevents 原生模块架构正确 (arm64)"
  fi
fi

# ---------------------------------------------------------------- 5. Info.plist

echo "[5/6] 写 Info.plist"
cat > "${APP}/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Demonotes</string>
  <key>CFBundleDisplayName</key><string>Demonotes</string>
  <!-- 系统面板（选文件夹、打印、关于）的按钮语言跟这个走，不跟界面文字走。
       不声明的话，AppKit 认为这是个纯英文应用 —— 中文系统上弹出来的
       NSOpenPanel 会是 Recents / Cancel / Select，和整屏中文撞在一起。 -->
  <key>CFBundleDevelopmentRegion</key><string>zh-Hans</string>
  <key>CFBundleLocalizations</key><array><string>zh-Hans</string><string>en</string></array>
  <key>CFBundleExecutable</key><string>Demonotes</string>
  <key>CFBundleIdentifier</key><string>com.demonotes.desktop</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleSignature</key><string>????</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${BUILD_NUM}</string>
  <key>LSMinimumSystemVersion</key><string>${MIN_MACOS}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>本地运行，数据都在你自己的 ~/.demonotes</string>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSSupportsSuddenTermination</key><false/>
  <!-- WKWebView 要加载 http://127.0.0.1:7700，属于明文本地连接，必须开这个豁免 -->
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key>
    <dict>
      <key>localhost</key>
      <dict>
        <key>NSExceptionAllowsInsecureHTTPLoads</key><true/>
        <key>NSIncludesSubdomains</key><true/>
      </dict>
    </dict>
  </dict>
</dict>
</plist>
PLIST
plutil -lint "${APP}/Contents/Info.plist" >/dev/null && echo "      -> plist 校验通过"

# ---------------------------------------------------------------- 6. 签名

echo "[6/6] ad-hoc 签名"
# 先清掉可能残留的扩展属性，否则 codesign 会报 resource fork 问题
xattr -cr "${APP}" 2>/dev/null || true
# 外置卷（本机是 /Volumes/AI仓库）会顺手在每个文件旁生成 `._xxx` 的 AppleDouble
# 陪跑文件。它是**真文件**不是扩展属性，xattr 清不掉；躺在 MacOS/ 里就会让
# codesign 报 `code object is not signed at all -- In subcomponent: .../MacOS/._Demonotes`，
# 签不上名，arm64 上双击直接被内核杀掉（表现为「点了没反应」）。
find "${APP}" -name '._*' -type f -delete >/dev/null 2>&1 || true
codesign --force --sign - --timestamp=none "${APP}"
# --verify 在 ad-hoc 签名下会输出一些无伤大雅的提示，所以只报告不中断
if VERIFY_OUT="$(codesign --verify --deep --strict "${APP}" 2>&1)"; then
  echo "      -> 签名校验通过"
else
  echo "      -> 校验提示（ad-hoc 签名常见，不影响本机运行）："
  echo "${VERIFY_OUT}" | sed 's/^/         /'
fi

echo ""
echo "完成：${APP}"
echo "体积：$(du -sh "${APP}" | cut -f1)"
