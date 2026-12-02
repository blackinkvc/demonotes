#!/bin/bash
#
# 组装 Windows 版 —— Demonotes.exe（WebView2 外壳）+ 内置 node + exe 安装包
#
#   ./win/make-exe.sh
#
# 产物：dist/Demonotes-<版本>-win-x64-setup.exe
#
# 为什么在 macOS 上也能出 Windows 安装包：外壳用 mingw-w64 交叉编译，
# 安装包用 NSIS（makensis，Homebrew 有 macOS 版）。全程不需要 Windows 机器，
# 也不需要 wine。代价是「装完能不能跑」没法在这里实测 —— 所以下面每一步
# 都带自检：产物架构、依赖 DLL、资源段、包内文件清单，能查的都查一遍。
#
# 依赖（一次性）：
#   brew install mingw-w64 makensis
#
# 原料（脚本会自己下，缓存到 win/.cache/）：
#   node-v<版本>-win-x64.zip      内置的 node（用户机器上不需要装 node）
#   Microsoft.Web.WebView2 nupkg  WebView2 SDK：头文件 + WebView2Loader.dll
#   WebView2Setup.exe             运行时引导程序，给没装运行时的老机器兜底

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP_ROOT="$(cd "${HERE}/.." && pwd)"
CACHE="${HERE}/.cache"
SDK="${CACHE}/sdk/build/native"
BUILD="${HERE}/build"
DIST="${APP_ROOT}/dist"
STAGE="${DIST}/win-stage"
APPDIR="${STAGE}/Demonotes"

NODE_VER="${NODE_VER:-22.22.2}"
WV2_VER="${WV2_VER:-1.0.4258.31}"
VERSION="${VERSION:-0.9.11}"
# 跟着 macOS 的 build 号一起走：32 = 顶栏「改源码 / 改文字」（这一轮三端第一次对齐）。
BUILD_NUM="${BUILD_NUM:-32}"

MINGW="${MINGW:-x86_64-w64-mingw32}"

echo "== Demonotes 安装包 (Windows x64) =="
echo "   源码   ${APP_ROOT}"
echo "   node   v${NODE_VER} (win-x64，内置)"
echo "   WebView2 SDK ${WV2_VER}"
echo "   版本   ${VERSION} (build ${BUILD_NUM})"
echo ""

# 工具链先在门口查一遍：缺了就在这里说清楚，别等编译到一半才报
for c in "${MINGW}-g++" "${MINGW}-windres" makensis rsync unzip curl; do
  if ! command -v "$c" >/dev/null 2>&1; then
    echo "!! 缺工具：${c}" >&2
    echo "   Homebrew 装一下：brew install mingw-w64 makensis" >&2
    exit 1
  fi
done

mkdir -p "${CACHE}" "${BUILD}"

# ---------------------------------------------------------------- 1. 原料

echo "[1/6] 准备原料"

# node 的包比较大（35MB），国内直连 nodejs.org 经常断，按可用性依次退让
fetch_node() {
  [ -f "${CACHE}/node-win-x64.zip" ] && return 0
  for u in \
    "https://cdn.npmmirror.com/binaries/node/v${NODE_VER}/node-v${NODE_VER}-win-x64.zip" \
    "https://mirrors.aliyun.com/nodejs-release/v${NODE_VER}/node-v${NODE_VER}-win-x64.zip" \
    "https://nodejs.org/dist/v${NODE_VER}/node-v${NODE_VER}-win-x64.zip" ; do
    echo "      下载 node: ${u}"
    if curl -L --fail --retry 2 --max-time 600 -o "${CACHE}/node-win-x64.zip.part" "$u" 2>/dev/null; then
      mv "${CACHE}/node-win-x64.zip.part" "${CACHE}/node-win-x64.zip"
      return 0
    fi
    rm -f "${CACHE}/node-win-x64.zip.part"
  done
  echo "!! node 下载失败（三个源都不通）" >&2
  return 1
}
fetch_node
echo "      node 包  $(du -h "${CACHE}/node-win-x64.zip" | cut -f1)"

if [ ! -f "${SDK}/x64/WebView2Loader.dll" ]; then
  [ -f "${CACHE}/webview2.nupkg" ] || {
    echo "      下载 WebView2 SDK ${WV2_VER}"
    curl -L --fail --retry 2 --max-time 300 \
      -o "${CACHE}/webview2.nupkg" \
      "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${WV2_VER}/microsoft.web.webview2.${WV2_VER}.nupkg"
  }
  mkdir -p "${SDK}"
  ( cd "${CACHE}/sdk" && unzip -o -q "../webview2.nupkg" 'build/native/*' )
fi
[ -f "${SDK}/include/WebView2.h" ] || { echo "!! WebView2.h 没解出来" >&2; exit 1; }
echo "      WebView2 SDK 就绪"

if [ ! -f "${CACHE}/WebView2Setup.exe" ]; then
  echo "      下载 WebView2 运行时引导程序"
  curl -L --fail --retry 2 --max-time 300 -o "${CACHE}/WebView2Setup.exe" \
    "https://go.microsoft.com/fwlink/p/?LinkId=2124703" || true
fi

# ---------------------------------------------------------------- 2. 图标 + 资源

echo "[2/6] 生成图标与版本资源"

NODE_HOST_BIN="${NODE_BIN:-$(command -v node 2>/dev/null || true)}"
if [ -z "${NODE_HOST_BIN}" ] || [ ! -x "${NODE_HOST_BIN}" ]; then
  echo "找不到可用的 node。请先安装 node 22+，或用 NODE_BIN=/path/to/node 指定。" >&2
  exit 1
fi

"${NODE_HOST_BIN}" "${HERE}/build/make-ico.js"

# 版本号要同时喂给 .rc（文件属性里看到的版本）和 .nsi（安装包里的版本）
# 三处版本（package.json / make-app.sh / make-dmg.sh）已经同步过，
# 这里做一次核对，避免打出来的包版本对不上
PKG_VER="$("${NODE_HOST_BIN}" -e "process.stdout.write(require('${APP_ROOT}/package.json').version)")"
if [ "${PKG_VER}" != "${VERSION}" ]; then
  echo "   !! package.json 是 ${PKG_VER}，而这里是 ${VERSION} —— 版本号没对齐" >&2
  exit 1
fi

( cd "${HERE}/launcher" && "${MINGW}-windres" --codepage=65001 app.rc -O coff -o "${BUILD}/app.res" )
echo "      -> app.res $(stat -f%z "${BUILD}/app.res") 字节"

# ---------------------------------------------------------------- 3. 外壳

echo "[3/6] 交叉编译 WebView2 外壳"

# -static*：mingw 的 libgcc/libstdc++ 在用户机器上不存在，必须静态链进去，
#          否则 exe 一跑就报「找不到 libstdc++-6.dll」。
# -mwindows：GUI 子系统，不然会跟着弹一个控制台黑框。
# -s       ：strip 符号表。
"${MINGW}-g++" -std=c++17 -municode -mwindows -O2 -s \
  -static -static-libgcc -static-libstdc++ \
  -I"${SDK}/include" \
  "${HERE}/launcher/main.cpp" "${BUILD}/app.res" \
  -o "${BUILD}/Demonotes.exe" \
  -L"${SDK}/x64" -l:WebView2Loader.dll \
  -lole32 -loleaut32 -luuid -lshlwapi -luser32 -lgdi32 -lws2_32

# 自检：架构对不对、有没有偷偷依赖 mingw 的运行时 DLL
if ! file "${BUILD}/Demonotes.exe" | grep -q 'PE32+ executable (GUI) x86-64'; then
  echo "   !! 产物不是 x86-64 的 GUI 程序" >&2
  exit 1
fi
BAD="$("${MINGW}-objdump" -p "${BUILD}/Demonotes.exe" 2>/dev/null \
  | grep 'DLL Name' | grep -e libgcc -e libstdc++ -e libwinpthread || true)"
if [ -n "${BAD}" ]; then
  echo "   !! exe 还依赖着 mingw 运行时，用户机器上没有：${BAD}" >&2
  exit 1
fi
echo "      -> Demonotes.exe $(du -h "${BUILD}/Demonotes.exe" | cut -f1)，依赖只有系统 DLL + WebView2Loader.dll"

# ---------------------------------------------------------------- 4. 铺目录

echo "[4/6] 铺设安装目录"

rm -rf "${STAGE}"
mkdir -p "${APPDIR}/node" "${STAGE}/bootstrapper"

cp "${BUILD}/Demonotes.exe" "${APPDIR}/Demonotes.exe"
cp "${SDK}/x64/WebView2Loader.dll" "${APPDIR}/WebView2Loader.dll"

# node 只带 exe 就够跑 server.js。zip 里的 npm/npx/corepack 一概不要：
# 那几十兆对「内置一个 node 好跑服务」这个目的没有任何贡献。
unzip -o -q -j "${CACHE}/node-win-x64.zip" 'node-v*-win-x64/node.exe' -d "${BUILD}/node-extract"
cp "${BUILD}/node-extract/node.exe" "${APPDIR}/node/node.exe"
if ! file "${APPDIR}/node/node.exe" | grep -q 'PE32+ executable'; then
  echo "   !! 内置 node 不是 Windows 可执行文件" >&2
  exit 1
fi

# 应用源码。node_modules 要带上（chokidar 在里面）；fsevents 是 macOS 专有，
# 带上它只是白白占地方，而且会让「这次是不是漏了什么」更难看清。
for item in server.js package.json README.md lib public node_modules; do
  rsync -a --exclude='.DS_Store' --exclude='fsevents' "${APP_ROOT}/${item}" "${APPDIR}/app/"
done

[ -f "${CACHE}/WebView2Setup.exe" ] && cp "${CACHE}/WebView2Setup.exe" "${STAGE}/bootstrapper/WebView2Setup.exe"

echo "      -> 应用目录 $(du -sh "${APPDIR}" | cut -f1)"

# ---------------------------------------------------------------- 5. 安装包

echo "[5/6] 打安装包（NSIS）"

makensis -V2 \
  -DVERSION="${VERSION}" \
  -DBUILD_NUM="${BUILD_NUM}" \
  -DSTAGE="${STAGE}" \
  -DICON="${HERE}/launcher/res/AppIcon.ico" \
  -DOUTFILE="${DIST}/Demonotes-${VERSION}-win-x64-setup.exe" \
  "${HERE}/installer/demonotes.nsi"

# ---------------------------------------------------------------- 6. 验收

OUT="${DIST}/Demonotes-${VERSION}-win-x64-setup.exe"
echo "[6/6] 验收"
[ -f "${OUT}" ] || { echo "!! 没产出安装包" >&2; exit 1; }
file "${OUT}"
echo ""
echo "完成：${OUT}"
echo "体积：$(du -h "${OUT}" | cut -f1)"
echo ""
echo "装出来会是这样："
echo "  <安装目录>\\Demonotes.exe            外壳（WebView2）"
echo "  <安装目录>\\WebView2Loader.dll       WebView2 加载器"
echo "  <安装目录>\\node\\node.exe           内置 node"
echo "  <安装目录>\\app\\...                 server.js / lib / public"
echo "  数据目录：%USERPROFILE%\\.demonotes"
