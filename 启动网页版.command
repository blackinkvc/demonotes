#!/bin/bash
#
# Demonotes 网页版 —— 双击这个文件就能用
#
# 它做的事只有三件：找一个 node、把 server.js 跑起来、打开浏览器。
# 没有内置浏览器外壳（那是 .app 的事），所以：
#   * 不用装任何东西（机器上有 node 就行，或者把 node 放进 runtime/node/）；
#   * 界面就是普通网页，刷新、缩放、开发者工具全都正常；
#   * 关掉这个终端窗口（或按 Control-C）服务就停，不会留后台进程。
#
# 想换端口 / 数据目录：改下面的默认值，或者用环境变量
#   DEMONOTES_APP_PORT / DEMONOTES_PREVIEW_PORT / DEMONOTES_HOME
#
# 注意：这个文件必须保持「可执行」（chmod +x）。从压缩包解出来有时会丢，
# 双击报「权限不足」时在终端跑一句：chmod +x "启动网页版.command"

cd "$(dirname "$0")" || exit 1

APP_PORT="${DEMONOTES_APP_PORT:-7700}"
PREVIEW_PORT="${DEMONOTES_PREVIEW_PORT:-7701}"
URL="http://localhost:${APP_PORT}"

# ---------------------------------------------------------------- 0. 自带 node 的隔离属性
#
# 包里带 runtime/node/bin/node 的时候（自带 node 的绿色包），从浏览器、微信、邮件
# 下载来的 zip 解压后，每个文件都带 com.apple.quarantine。这个属性的后果很凶：
#
#     $ ./runtime/node/bin/node -v
#     Killed            ← 退出码 137，没有弹窗、没有解释
#
# Gatekeeper 直接 SIGKILL，用户只会看到「服务没起来」，然后完全不知道下一步。
# 实测：同一个二进制，xattr -d com.apple.quarantine 之后立刻 v22.22.2 正常。
#
# 所以这里主动清掉自己 runtime 目录里的隔离属性。只动我们分发的运行时，
# 不碰系统别的地方，失败也不管（没有这个目录、或者本来就没属性，都正常）。
[ -d runtime ] && xattr -dr com.apple.quarantine runtime 2>/dev/null


say() { printf '  %s\n' "$1"; }

echo ""
echo "  Demonotes 网页版"
echo "  ────────────────────────────────────────────"
echo ""

# ---------------------------------------------------------------- 1. 找 node
#
# 顺序有讲究：先找项目里自带的（这样一个文件夹拷给别人就能跑，不用他装 node），
# 再找常见安装位置，最后才问 PATH。
# 双击启动时 GUI 不加载 .zshrc，nvm / volta 装的 node 通常不在 PATH 里，
# 所以要单独扫一遍它们的老窝 —— 否则「终端里明明能用，双击就说找不到 node」。
#
# **光「文件存在且可执行」不够，必须真跑一下再算数。**
# 这不是洁癖：Homebrew 升级 icu4c 之后，/opt/homebrew/bin/node 会变成一个
# 一跑就报 "Library not loaded: libicui18n.73.dylib" 的壳子 —— 文件在、能执行、
# 就是起不来。只判断 -x 的话，启动器会兴高采烈地选它，然后「服务没起来」。
NODE_BROKEN=""

try_node() {
  local c="$1"
  [ -x "${c}" ] || return 1
  if "${c}" -e 'process.exit(0)' >/dev/null 2>&1; then
    printf '%s\n' "${c}"
    return 0
  fi
  NODE_BROKEN="${NODE_BROKEN}    ${c}"$'\n'
  return 1
}

NODE_BIN=""

# ---------------------------------------------------------------- 1a. 自带的 node 优先
#
# 自带 node 的包里，runtime/node/bin/node 是这个包存在的全部理由。但它的**首次执行**
# 有个坑，实测（2026-10-21，从浏览器下载 → 解压 → 我们去隔离之后）：
#
#     第一次  ./runtime/node/bin/node -e 'process.exit(0)'   → 等了 45 秒，被 SIGKILL（137）
#     第二次  同一个命令                                       → 0.7 秒，正常
#
# 也就是说系统对「刚解开隔离的大二进制」做了一次性校验，这一枪是空的，结论缓存下来
# 之后才放行。如果沿用「试一次、失败就换下一个候选」的老逻辑，就会**静默跳到系统 node**：
# 机器上恰好装着 node 时看起来一切正常，而恰恰是没装 node 的机器（这个包的目标用户）
# 会直接报「没找到 node」。所以这里单独、耐心地试它，失败就重试。
BUNDLED="./runtime/node/bin/node"
if [ -x "${BUNDLED}" ]; then
  say "检查自带的 node（第一次运行系统要验证它，可能要等几十秒）…"
  for _ in 1 2 3; do
    if "${BUNDLED}" -e 'process.exit(0)' >/dev/null 2>&1; then
      NODE_BIN="${BUNDLED}"
      break
    fi
    sleep 1
  done
  if [ -z "${NODE_BIN}" ]; then
    say "自带的 node 没跑起来，改用系统里的。"
  fi
fi

# 系统里的候选，只在没有自带 node 时才扫。
# 顺序按「越靠前越优先」；最后那条是借桌面版内置的 node —— 有点野，
# 但对「机器上 node 坏了 / 压根没装，却已经装了 Demonotes.app」的人，这是零成本能跑起来的路。
if [ -z "${NODE_BIN}" ]; then
  CANDIDATES=""
  add_cand() { [ -n "$1" ] && [ -e "$1" ] && CANDIDATES="${CANDIDATES}$1"$'\n'; }

  add_cand "./node/bin/node"
  add_cand "/opt/homebrew/bin/node"
  for c in /opt/homebrew/Cellar/node/*/bin/node /opt/homebrew/Cellar/node@*/*/bin/node \
           /usr/local/bin/node "${HOME}/.volta/bin/node"; do
    add_cand "${c}"
  done
  for c in $(ls -1d "${HOME}"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -r); do
    add_cand "${c}"
  done
  add_cand "$(command -v node 2>/dev/null || true)"
  add_cand "/Applications/Demonotes.app/Contents/Resources/node/bin/node"

  while IFS= read -r c; do
    [ -n "${c}" ] || continue
    NODE_BIN="$(try_node "${c}")" && break
    NODE_BIN=""
  done <<NODE_LIST
${CANDIDATES}
NODE_LIST
fi

if [ -z "${NODE_BIN}" ]; then
  if [ -n "${NODE_BROKEN}" ]; then
    say "!! 找到了 node，但它跑不起来："
    echo ""
    printf '%s' "${NODE_BROKEN}"
    echo ""
    say "   最常见的原因：Homebrew 升级了 icu4c，旧 node 找不到自己依赖的库。"
    say "   修：brew reinstall node      或者用下面的办法 2 绕开它。"
  else
    say "!! 没找到 node，起不来。"
  fi
  echo ""
  say "   这个网页版是靠 node 跑的（它要读你磁盘上的文件、监听改动）。"
  say "   三种办法，挑一个："
  echo ""
  say "   1) 装 node（最省事）：https://nodejs.org  选 LTS，装完再双击这个文件"
  say "   2) 已经有能用的 node：在终端里手动起一次"
  say "      /path/to/node server.js"
  say "   3) 完全不想装：把 node 的可执行文件放到"
  say "      $(pwd)/runtime/node/bin/node"
  say "      这个文件夹里，以后双击就走它，跟系统装没装无关"
  echo ""
  read -r -p "  按回车关闭这个窗口…" _
  exit 1
fi

NODE_VER="$("${NODE_BIN}" -v 2>/dev/null)"
say "node    ${NODE_BIN}  (${NODE_VER})"

# 版本太低的东西跑不了这份代码（用了较新的语法），不如当场说清楚。
NODE_MAJOR="$(printf '%s' "${NODE_VER}" | sed 's/^v//' | cut -d. -f1)"
case "${NODE_MAJOR}" in
  ''|*[!0-9]*) : ;;
  *)
    if [ "${NODE_MAJOR}" -lt 18 ]; then
      echo ""
      say "!! node ${NODE_VER} 太旧了，至少需要 v18。"
      say "   去 https://nodejs.org 装个 LTS，或者把新的放进 runtime/node/bin/node"
      echo ""
      read -r -p "  按回车关闭这个窗口…" _
      exit 1
    fi
    ;;
esac

# ---------------------------------------------------------------- 2. 依赖
# 缺 chokidar 不会崩（server.js 会退回 fs.watch，只是深目录性能差一点），
# 所以这里只提醒、不拦着 —— 能跑起来比完美更重要。
if [ ! -d node_modules ]; then
  echo ""
  say "注意：没有 node_modules，监听会退回系统自带的 fs.watch。"
  say "      想要更稳的监听，在这个目录跑一次：npm install"
fi

# ---------------------------------------------------------------- 3. 已经在跑？
#
# 光看端口通不通不够：7700 上可能是别的程序。
# 所以问 /api/config，它回的是 Demonotes 自己的形状（home + backend）才算。
already_running() {
  local body
  body="$(curl -s --max-time 2 "${URL}/api/config" 2>/dev/null)" || return 1
  case "${body}" in
    *'"home"'*'"backend"'*) return 0 ;;
  esac
  return 1
}

# 用 Chrome / Edge 的「应用模式」打开：没有地址栏和标签页，看着就是个软件。
# 没装这几个浏览器就退回系统默认浏览器，功能一样，只是有地址栏。
open_ui() {
  local app
  for app in "Google Chrome" "Microsoft Edge" "Brave Browser" "Arc"; do
    if [ -d "/Applications/${app}.app" ]; then
      if open -na "${app}" --args --app="${URL}" 2>/dev/null; then return 0; fi
    fi
  done
  if open "${URL}" 2>/dev/null; then return 0; fi
  say "浏览器没打开，自己访问一下：${URL}"
}

if already_running; then
  say "已经在跑了，直接开界面。"
  say "（不用开第二个 —— 两个实例会抢同一条版本线。）"
  echo ""
  open_ui
  exit 0
fi

# ---------------------------------------------------------------- 4. 起服务
echo ""
say "启动中… 这个窗口要留着，关了（或 Control-C）服务就停。"
echo ""

"${NODE_BIN}" server.js &
NODE_PID=$!

# Ctrl-C 会发给整个进程组，node 那边已经处理了 SIGINT；
# 这里再兜一下，免得留下孤儿进程占着端口。
cleanup() { kill "${NODE_PID}" 2>/dev/null; }
trap cleanup INT TERM EXIT

# 等服务真的能应答再开浏览器：提前开就是一片「无法访问此网站」
for _ in $(seq 1 60); do
  if already_running; then break; fi
  if ! kill -0 "${NODE_PID}" 2>/dev/null; then
    echo ""
    say "服务没起来（上面的报错就是原因）。"
    read -r -p "  按回车关闭这个窗口…" _
    exit 1
  fi
  sleep 0.25
done

open_ui
echo ""
say "界面已打开。数据目录：${DEMONOTES_HOME:-$HOME/.demonotes}"

wait "${NODE_PID}"
echo ""
say "已停止。"
