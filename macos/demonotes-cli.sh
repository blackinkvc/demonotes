#!/bin/sh
# demonotes —— 命令行启动 Demonotes
#
#   demonotes                 把已安装的 app 打开（已经开着就唤到前台）
#   demonotes <文件夹> [...]   打开它，并把这些文件夹「原地接入」成项目
#                             （只登记路径，不复制文件）
#   demonotes --help
#
# 为什么不是 `open -a Demonotes <path>`：外壳没有实现 NSApplication 的
# openFiles，系统把文件丢过去它不会处理。所以路径这一步改成走本地接口 ——
# 反正节点服务一定在 127.0.0.1 上，命令也只是替用户敲一遍。

set -u

APP="${DEMONOTES_APP:-/Applications/Demonotes.app}"
PORT="${DEMONOTES_APP_PORT:-7700}"
BASE="http://127.0.0.1:${PORT}"

case "${1:-}" in
  -h|--help|help)
    cat <<'TXT'
用法：
  demonotes                 启动（已经开着就唤到前台）
  demonotes <文件夹> [...]   启动后把这些文件夹原地接入成项目（不复制）
  demonotes --help

环境变量：DEMONOTES_APP（默认 /Applications/Demonotes.app）
          DEMONOTES_APP_PORT（默认 7700）
TXT
    exit 0
    ;;
esac

if [ ! -d "${APP}" ]; then
  echo "找不到 ${APP}" >&2
  echo "先装一次：把 dist/Demonotes.app 拷进 /Applications，或者用 dmg 拖过去。" >&2
  exit 1
fi

# 已经在跑就只是唤到前台，别再起一个（两个实例会抢 7700）
if ! pgrep -f "${APP}/Contents/MacOS/Demonotes" >/dev/null 2>&1; then
  open -a "${APP}" || exit 1
fi

# 等接口起来：冷启动要拉起内置 node，1-3 秒是常态
i=0
while [ "${i}" -lt 60 ]; do
  if curl -s -m 1 -o /dev/null "${BASE}/api/state"; then break; fi
  i=$((i + 1))
  sleep 0.5
done

if ! curl -s -m 1 -o /dev/null "${BASE}/api/state"; then
  echo "app 起来了但接口没响应（${BASE}）。" >&2
  echo "多半是卡在系统授权上——看屏幕上有没有「想访问文稿文件夹」，点允许。" >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  echo "Demonotes 已打开 → ${BASE}"
  exit 0
fi

# 有参数：逐个校验存在性，再一次性交给 /api/import/paths
payload=""
for p in "$@"; do
  if [ ! -e "${p}" ]; then
    echo "跳过（不存在）：${p}" >&2
    continue
  fi
  abs="$(cd "$(dirname "${p}")" 2>/dev/null && pwd)/$(basename "${p}")"
  [ -e "${abs}" ] || abs="${p}"
  # 路径里的 " 和 \ 要转义，否则 JSON 就废了
  esc="$(printf '%s' "${abs}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
  if [ -z "${payload}" ]; then payload="\"${esc}\""; else payload="${payload},\"${esc}\""; fi
done

if [ -z "${payload}" ]; then
  echo "没有可接入的路径" >&2
  exit 1
fi

curl -s -m 60 -X POST "${BASE}/api/import/paths" \
  -H 'Content-Type: application/json' \
  -d "{\"paths\":[${payload}]}" \
  | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for it in d.get("imported", []):
    print("已接入（原地）：%s  ->  %s" % (it["project"]["name"], it["project"]["path"]))
for it in d.get("copied", []):
    print("已复制导入：%s  ->  %s" % (it["project"]["name"], it["project"]["path"]))
for it in d.get("failed", []):
    print("失败：%s（%s）" % (it.get("path"), it.get("error")), file=sys.stderr)
'
