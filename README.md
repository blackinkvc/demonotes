# Demonotes

**AI 产出物的版本主线。**

让 agent 每写一次文件就自动存一版，你和 AI 始终停在「同一版」上对话。
本地运行，数据不出机器，浏览器打开就能用。

> **[在线试用 →](https://demonotes-demo.app.workbuddy.host/)**　
> 不用装任何东西，直接点版本线、切版本、开并排对比。演示数据是假的，交互是真的。

> **[GitHub →](https://github.com/blackinkvc/demonotes)**　

![主界面](docs/shot-main.png)

---

## 它解决什么

你用 AI 写页面、写文档、写脚本，真实的循环是这样的：

```
说需求 → agent 往目录里写文件 → 你打开看 → 不对，再说一遍 → agent 覆盖写出新版 → 再看
```

卡住的从来不是「生成」，是这四件事：

| 问题 | 具体表现 |
|---|---|
| **版本散了** | agent 直接覆盖，旧版没了；手动另存就变成 `xxx(1).html`、`xxx-final.html` |
| **改了啥看不见** | agent 说「改好了」，你不知道它动了哪一行，只能整页重扫 |
| **回 AI 要重铺上下文** | 得把整份源码粘回去，还要口头描述「就是中间那个卡片」 |
| **手机端断链** | 桌面聊出来的东西，到手机上只能传文件 |

Demonotes 的做法：**盯住 agent 的工作目录，自动收版；要看就翻版本线；要改就写批注，让 agent 自己来读。**

---

## 能做什么

### 版本线：每一次写出都留底

指定一个目录，它递归监听。agent 一次任务常常连写多个文件（`index.html` → `style.css` → `app.js`），
所以按「静默 3 秒无新变化」合并成一版，而不是攒出上百个碎片。

每一版带时间、来源（自动 / 手动 / 回滚）、以及**相对上一版改了什么**：

```
v4  新增「案例」入口        +1 −0
v3  首屏留白加大，圆角调柔   ~1 −0
v2  标题改口语化，补一张卡   +2 −1
v1  首版：首屏 + 三张卖点卡   首个版本
```

### 并排对比：视觉优先，diff 其次

![并排对比](docs/shot-compare.png)

任意两版左右并排，各自独立渲染。要看具体哪个文件哪一行变了，点「查看 diff」走行级对比。

### 批注 → 交接单：不用搬运一行代码

对着某一版写批注（「头图太大」「三张卡片间距太挤」），点「生成反馈」：

- 写出 `<项目目录>/_demonotes_feedback.md`：版本号、批注列表、元素定位、给 agent 的行为约束
- 同时把一句话放进剪贴板：`读 _demonotes_feedback.md，按里面的批注修改当前页面。只改提到的部分，其余保持原样。`

切回 agent 粘贴即可。它自己读文件、自己读源码 —— **省 token，也不怕上下文截断**。

### 本地目录：把某一版变成真的文件夹

每一版在库里都是一份真档案。要拿某一版去别处用 —— 在 Finder 里翻、
用别的编辑器改、或者整份丢给另一个 AI 当输入 —— 点右栏版本线的「⇩ 本地」：

它沿继承链把那一版的每个文件都解析出来，在 `~/.demonotes/projects/<id>/worktrees/vN/`
生成一份**真目录**，并直接在 Finder 打开。

- **一定是真复制，不是硬链接**：改检出目录里的文件，不会把历史版本一起改掉。
- **缺文件会说出来**：这一版没存内容的（二进制、超大）会明确告诉你「N 个没写出」，不假装完整。
- **不落在项目旁边**：放在数据目录里，否则监听器会把它当成「项目新增了几千个文件」，一晚上收出几十个垃圾版本。

### 其他

- **新建文件**：侧栏顶部直接建 HTML / Markdown / SQLite（SQLite 是可直接用的空库），落在你当前选中的那个文件夹里；想再往下开一层，把路径写进文件名即可（`lib/app.html`）
- **股权投资项目**：右栏「新建页面」第一张卡片。一次建出整套工作目录 —— `00-资料` 放原件、`01-整理` 放立项/尽调/访谈/报告提纲、根上是可填的项目信息表 HTML，外加 `AI填写指令.md`（给 AI 的口径）、`整理脚本.js`（抽 docx/pptx/xlsx 文字并回填）、`人工整理.md`。三条填写路径写的是同一份数据
- **收件箱**：把 html / markdown / 整个文件夹拖进窗口，复制一份进来，自动收首版
- **发布**：markdown 目录一键渲染成站点（四套内置模板，CSS 全内联，离线可看），导出文件夹或打包 ZIP
- **中台看板**：跨项目总览 —— 版本数、工作热力、推进漏斗、最近动态
- **项目日程**：一张月历，一天一格，格内横条是当天有改动的项目，圆圈是改动文件数
- **项目档案**：给下一个 agent 留 `memory.md` + `daily.md`，读得到、不用猜
- **提示词**：把「这一轮要做什么」写成待办落在项目里，agent 读完自己勾
- **手机访问**：同一 WiFi 打开 `http://<电脑内网IP>:7700`，只读 + 批注

---

## 快速开始

需要 **Node 22+**。

```bash
git clone <this-repo> demonotes
cd demonotes
node server.js
```

打开 http://localhost:7700，点「+ 导入项目文件夹」，选你的 agent 工作目录。

依赖是可选的：装了 `chokidar` 监听更稳，不装会回退到 `fs.watch`。

```bash
npm install    # 可选
```

想双击就能用（不碰命令行）：`./启动网页版.command`（macOS）/ `启动网页版.bat`（Windows）。
也有 macOS `.app`、Windows 安装包、Android APK 的打包脚本，见下方「打包」。

### 不想装 node：下载现成安装包

| 平台 | 安装包 |
|---|---|
| Windows 10 1809+ / 11，x64 | [Demonotes-0.9.11-win-x64-setup.exe](https://github.com/blackinkvc/demonotes/releases/latest) |

Windows 包是「WebView2 外壳 + 内置 node」，用户机器上不用装 node，双击安装即用；
系统缺 WebView2 运行时时安装包会自动引导补装（Win10/11 一般自带）。
数据目录 `%USERPROFILE%\.demonotes`，卸载走「设置 → 应用」。

---

## 怎么工作的

### 两个端口是故意的

| 端口 | 用途 |
|---|---|
| `7700` | 主界面 + API |
| `7701` | 预览服务（快照渲染 + 注入定位脚本） |

**必须不同源。** iframe 要同时给 `allow-scripts` 和 `allow-same-origin`，页面里的 `localStorage`、
相对路径 `fetch` 才能正常工作；而这两个权限同时给的前提是 iframe 与父页面不同源。
同端口 = 沙箱直接失效。

### 数据都在 `~/.demonotes/`

```
~/.demonotes/
  projects.json           项目登记表
  projects/<id>/
    versions/v1/          每一版
      manifest.json       全量文件清单（路径 + 大小 + 校验值）
      index.json          版本索引（每版一行摘要，见下）
      files/              这一版的文件真副本（没改动的与上一版共用 inode）
    worktrees/v3/         「⇩ 本地」检出出来的真实目录（可删，随时重建）
    index.json
  docs/<id>/             项目档案：memory.md / daily.md
  activity.json          每日活动账本
  hashcache.json         文件哈希缓存
```

**每一版都是真档案**：收版把这一版的每个文件都写成真文件，放在
`projects/<id>/versions/vN/files/`，相对路径和你的工作目录一致 —— 用 Finder 打开
任意一版，看到的就是那一版完整的项目，原目录删了也能回滚。

不重复占盘靠硬链接：没改动的文件直接链到上一版同一份 inode，收几十版也只多占真正
改动过的那几个文件。单版另有复制预算（默认 2GB），超出的文件只记清单，并在版本属性
里如实标出「N 个没写出」。

### 索引：为什么大项目也不卡

一个 2 万文件的项目，如果每版都把「全量文件清单」读进内存做列表，光一个 `/api/projects`
就要吐 4MB JSON、跑 250ms。所以这里借用 git 的思路 —— **大对象留在盘上，内存只放指针**：

| 文件 | 内容 | 谁读 |
|---|---|---|
| `manifest.json` | 这一版**全部**文件（2 万文件 ≈ 4MB） | 只有对比 / diff / 回滚才读 |
| `index.json` | 每版一行：版本号、时间、文件数、改动计数、**改动文件列表** | 所有列表接口 |

改动列表本来就很短（一次只改几个文件），所以索引是 KB 级，可以放心常驻。
一致性靠「版本数 + 末版号 + 目录 mtime」交叉校验，对不上就重建一次。

实测（18 个项目 / 43 版 / 其中一个大项目 19775 个文件）：

| 接口 | 优化前 | 优化后 |
|---|---|---|
| `/api/projects` | 259ms / 4.1MB | 2ms / 23KB |
| `/api/cal` | 902ms | 3ms |
| `/api/board` | 204ms | 6ms |

收版时的文件指纹也有缓存：`(大小, mtime, ctime)` 三者都没变就复用上次的 sha256，
2 万文件的项目从「每版把整盘读一遍」降到只 stat。

---

## 打包

各端各自带构建号，**不强求三端一致**（谁重打谁跳号）：

```bash
./macos/make-app.sh      # → dist/Demonotes.app（需 macOS）
./macos/make-dmg.sh      # → dist/*.dmg
./win/make-exe.sh        # → dist/*-win-x64-setup.exe（需 mingw-w64 + makensis）
./android/build.sh       # → dist/*.apk（需 Android SDK，见 android/fetch-node.sh）
./make-web-zip.sh        # → 网页版 zip（可 --with-node 附带 node 运行时）
```

打包脚本需要 `NODE_BIN` 指向要打进包里的 node，默认取 `PATH` 里的 `node`。

---

## 隐私

- **没有账号、没有云、没有遥测。** 所有数据在 `~/.demonotes/` 和你自己的工作目录里。
- 预览服务只监听本机；手机访问走局域网，不经过任何服务器。
- 「完整度分析」的本地 / 线上 API 是你自己填的地址和 Key，Key 只存本机配置。
- 唯一对外发起请求的场景，是你主动点击「每日额度」里的领取入口。

---

## 目录结构

```
server.js          HTTP 服务 + 全部 API（单文件）
lib/               19 个模块：store（版本线）/ journal / activity / publish / render / themes / migrate …
public/            前端：index.html + app.js（SPA）+ calendar.js + live.js + style.css
macos/ win/ android/   三端外壳
docs/              截图
```

---

## License

MIT
