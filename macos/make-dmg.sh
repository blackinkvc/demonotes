#!/bin/bash
#
# 把 dist/Demonotes.app 打成可以直接拖拽安装的 dmg
#
#   ./make-dmg.sh
#
# 产物：dist/Demonotes-<version>-arm64.dmg
#
# 卷里只有两样东西：Demonotes.app 和指向 /Applications 的软链接。
# 用户打开 dmg、把 app 拖过去就装好了——这是 macOS 用户最熟悉的动作，
# 不需要任何安装器界面。

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP_ROOT="$(cd "${HERE}/.." && pwd)"
DIST="${APP_ROOT}/dist"
APP="${DIST}/Demonotes.app"
VERSION="${VERSION:-0.9.11}"

STAGE="${DIST}/dmg-stage"
VOLNAME="Demonotes"
DMG="${DIST}/Demonotes-${VERSION}-arm64.dmg"
RW="${DIST}/.demonotes-rw.dmg"

if [ ! -d "${APP}" ]; then
  echo "找不到 ${APP}，先跑 ./make-app.sh" >&2
  exit 1
fi

# 挂载点一律用这个取。hdiutil attach 的输出是「设备 分区表卷 挂载点」的表格，
# 用 awk 按列切会在中文卷名/多列的情况下错位（我踩过，结果是挂载点取空、
# 卷越挂越多变成 Demonotes 1、Demonotes 2）。直接抓 /Volumes/ 开头的尾巴最稳。
mount_point_of() {
  hdiutil attach "$1" -nobrowse ${2:-} 2>/dev/null | grep -oE '/Volumes/.*$' | tail -1
}

# 起手先清残留：上一次失败留下的卷会让这次挂成 "Demonotes 1"
for v in /Volumes/"${VOLNAME}"*; do
  [ -d "${v}" ] && hdiutil detach "${v}" -force -quiet 2>/dev/null || true
done

echo "== dmg =="
echo "   源包   ${APP}"
echo "   输出   ${DMG}"
echo ""

# ---------------------------------------------------------------- 1. 暂存

echo "[1/3] 准备暂存目录"
rm -rf "${STAGE}" "${RW}"
mkdir -p "${STAGE}"
ditto "${APP}" "${STAGE}/Demonotes.app"
ln -s /Applications "${STAGE}/Applications"

HAS_VOLICON=0
if command -v SetFile >/dev/null 2>&1; then
  cp "${HERE}/build/AppIcon.icns" "${STAGE}/.VolumeIcon.icns"
  HAS_VOLICON=1
fi

# ---------------------------------------------------------------- 2. 制作

echo "[2/3] 生成镜像"

# 卷图标必须写在可写卷上、打上自定义图标位，压缩镜像改不了，
# 所以得走一趟「可写镜像 → 设图标 → 转压缩」。
# 这纯粹是好看的装饰，任何一步不顺就退回直接压缩，不让它挡住交付。
build_with_volicon() {
  hdiutil create -volname "${VOLNAME}" -srcfolder "${STAGE}" -ov -format UDRW -quiet "${RW}" || return 1
  local MP
  MP="$(mount_point_of "${RW}" -readwrite)"
  [ -n "${MP}" ] || return 1
  SetFile -a C "${MP}" 2>/dev/null || true
  sync
  hdiutil detach "${MP}" -quiet 2>/dev/null || hdiutil detach "${MP}" -force -quiet 2>/dev/null || true
  [ -d "${MP}" ] && return 1   # 还挂着就别继续，否则 convert 会读不到
  hdiutil convert "${RW}" -format UDZO -o "${DMG}" -quiet || return 1
  [ -f "${DMG}" ] || return 1
  return 0
}

if [ "${HAS_VOLICON}" = "1" ] && build_with_volicon; then
  echo "      -> 含卷图标"
else
  echo "      -> 卷图标这趟没走通，退回直接压缩（不影响功能）"
  rm -f "${DMG}"
  for v in /Volumes/"${VOLNAME}"*; do
    [ -d "${v}" ] && hdiutil detach "${v}" -force -quiet 2>/dev/null || true
  done
  hdiutil create -volname "${VOLNAME}" -srcfolder "${STAGE}" -ov -format UDZO -quiet "${DMG}"
fi
rm -f "${RW}"

[ -f "${DMG}" ] || { echo "      !! 镜像没有生成" >&2; exit 1; }

# ---------------------------------------------------------------- 3. 自检

echo "[3/3] 挂载自检"
MP="$(mount_point_of "${DMG}" -readonly)"
[ -n "${MP}" ] || { echo "      !! 挂不上" >&2; exit 1; }
echo "      挂载点 ${MP}"
ls -1 "${MP}" | sed 's/^/        /'

DETACHED=0
detach_now() {
  [ "${DETACHED}" = "1" ] && return 0
  DETACHED=1
  hdiutil detach "${MP}" -quiet 2>/dev/null || hdiutil detach "${MP}" -force -quiet 2>/dev/null || true
}

test -d "${MP}/Demonotes.app" || { echo "      !! 镜像里没有 app" >&2; detach_now; exit 1; }
test -x "${MP}/Demonotes.app/Contents/MacOS/Demonotes" || { echo "      !! 启动器不可执行" >&2; detach_now; exit 1; }

# 从只读镜像里直接跑一次内置 node，确认压缩/挂载没破坏可执行位
if "${MP}/Demonotes.app/Contents/Resources/node/bin/node" -e "process.exit(0)"; then
  echo "      -> 镜像内 node 可执行"
else
  echo "      !! 镜像内 node 无法执行" >&2
  detach_now
  exit 1
fi

detach_now
echo ""
echo "完成：${DMG}"
echo "大小：$(du -h "${DMG}" | cut -f1)  （app 实体 $(du -sh "${APP}" | cut -f1)）"
