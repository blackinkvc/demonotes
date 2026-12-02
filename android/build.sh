#!/usr/bin/env bash
# 打 Android 包（aarch64）。不依赖 Gradle：一步步调 aapt2 / javac / d8 / apksigner，
# 少了 AGP 那几百兆下载，也更容易看清每一步到底动了什么。
#
# 前置：
#   · JDK 17            export JAVA_HOME=...
#   · Android SDK       export ANDROID_HOME=...（要有 build-tools;34.0.0 和 platforms;android-34）
#   · node 运行时       ./fetch-node.sh 先跑一次（产物在 .cache/node-aarch64）
#
# 用法：
#   ./build.sh                 # 出 release（自签）
#   BUILD_NUM=22 ./build.sh
#
# 产物：dist/Demonotes-<版本>-android-arm64.apk
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
DIST="$ROOT/dist"
BUILD="$HERE/build"
NODE_CACHE="$HERE/.cache/node-aarch64"

VERSION="${VERSION:-$(python3 -c "import json,sys;print(json.load(open('$ROOT/package.json'))['version'])")}"
BUILD_NUM="${BUILD_NUM:-28}"
ASSET_VERSION="${VERSION}-${BUILD_NUM}"
PKG="cn.demonotes.app"

ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
# 本机没往 ~/Library 装 SDK，工具链落在 /tmp/dn-android（临时的，重启就没了）。
# 默认路径找不到就退到那儿，省得每次都要手动 export 两个变量。
if [ ! -d "$ANDROID_HOME/build-tools/34.0.0" ] && [ -d /tmp/dn-android/sdk/build-tools/34.0.0 ]; then
  ANDROID_HOME=/tmp/dn-android/sdk
fi
BUILD_TOOLS="${BUILD_TOOLS:-$ANDROID_HOME/build-tools/34.0.0}"
PLATFORM_JAR="${PLATFORM_JAR:-$ANDROID_HOME/platforms/android-34/android.jar}"
[ -n "${JAVA_HOME:-}" ] || JAVA_HOME="$(/usr/libexec/java_home -v 17 2>/dev/null || true)"
if [ -z "${JAVA_HOME:-}" ]; then
  for j in /tmp/dn-android/jdk/*/Contents/Home; do
    [ -x "$j/bin/javac" ] && { JAVA_HOME="$j"; break; }
  done
fi
# d8 / apksigner 是 build-tools 里的 shell 包装脚本，内部直接敲 `java`，不认 JAVA_HOME。
# 不把 JDK 的 bin 挂到 PATH 上，就会一路走到 [5/7] 才报「Unable to locate a Java Runtime」。
[ -n "${JAVA_HOME:-}" ] && [ -d "$JAVA_HOME/bin" ] && export PATH="$JAVA_HOME/bin:$PATH"
JAVAC="${JAVAC:-${JAVA_HOME:+$JAVA_HOME/bin/javac}}"
KEYTOOL="${KEYTOOL:-${JAVA_HOME:+$JAVA_HOME/bin/keytool}}"
JAVAC="${JAVAC:-javac}"
KEYTOOL="${KEYTOOL:-keytool}"

KS_DIR="$HERE/keystore"
KS="$KS_DIR/demonotes.keystore"
KS_PASS="demonotes"
KS_ALIAS="demonotes"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "Demonotes Android $VERSION (build $BUILD_NUM)"
echo "  SDK      $ANDROID_HOME"
echo "  JAVA     ${JAVA_HOME:-$($JAVAC -version 2>&1 | head -1)}"

[ -x "$BUILD_TOOLS/aapt2" ] || { echo "找不到 $BUILD_TOOLS/aapt2（先装 build-tools;34.0.0）"; exit 1; }
[ -f "$PLATFORM_JAR" ] || { echo "找不到 $PLATFORM_JAR（先装 platforms;android-34）"; exit 1; }
[ -d "$NODE_CACHE/lib" ] || { echo "找不到 node 运行时，先跑 ./fetch-node.sh"; exit 1; }

# ------------------------------------------------------------------ 1. 暂存
say "[1/7] 组装资源"
rm -rf "$BUILD"
mkdir -p "$BUILD/assets/app" "$BUILD/assets/libs" "$BUILD/jniLibs/arm64-v8a" \
         "$BUILD/res/mipmap-mdpi" "$BUILD/res/mipmap-hdpi" "$BUILD/res/mipmap-xhdpi" \
         "$BUILD/res/mipmap-xxhdpi" "$BUILD/res/mipmap-xxxhdpi" "$BUILD/gen" "$BUILD/classes" "$BUILD/dex"

# 服务端源码：只带运行时要的东西
cp "$ROOT/server.js" "$ROOT/package.json" "$BUILD/assets/app/"
cp -R "$ROOT/lib" "$ROOT/public" "$BUILD/assets/app/"
# node_modules 里 fsevents 是 macOS 的原生模块，Android 上加载不了也不需要；
# chokidar 会在非 darwin 上跳过它，留着只是白占体积、还会让人以为能用。
mkdir -p "$BUILD/assets/app/node_modules"
for d in "$ROOT"/node_modules/*; do
  base="$(basename "$d")"
  [ "$base" = "fsevents" ] && continue
  cp -R "$d" "$BUILD/assets/app/node_modules/$base"
done

# node 与它的库
cp "$NODE_CACHE/bin/node" "$BUILD/jniLibs/arm64-v8a/libnode_exe.so"
cp "$NODE_CACHE"/lib/*.so* "$BUILD/assets/libs/"

# 图标：一套 PNG 就够了，不折腾自适应图标（那是给商店看的）
ICON_SRC="$ROOT/macos/build/icon-1024.png"
if [ -f "$ICON_SRC" ]; then
  for pair in "mdpi 48" "hdpi 72" "xhdpi 96" "xxhdpi 144" "xxxhdpi 192"; do
    set -- $pair
    sips -z "$2" "$2" "$ICON_SRC" --out "$BUILD/res/mipmap-$1/ic_launcher.png" >/dev/null
  done
else
  echo "!! 没有 $ICON_SRC，图标会缺（先跑 macos/build/make-icon.js）"
  exit 1
fi

# 资源里要嵌一个「这包是哪一版」，覆盖安装才知道该不该重铺
mkdir -p "$BUILD/java"
cp -R "$HERE/java/." "$BUILD/java/"
python3 - "$BUILD/java/cn/demonotes/app/App.java" "$ASSET_VERSION" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1]); v = sys.argv[2]
s = p.read_text().replace('@ASSET_VERSION@', v)
p.write_text(s)
print('  资源版本 %s' % v)
PY

echo "  app  $(du -sh "$BUILD/assets/app" | cut -f1)  libs $(du -sh "$BUILD/assets/libs" | cut -f1)  node $(du -sh "$BUILD/jniLibs/arm64-v8a/libnode_exe.so" | cut -f1)"

# ------------------------------------------------------------------ 2. 资源编译
say "[2/7] aapt2 compile"
"$BUILD_TOOLS/aapt2" compile --dir "$BUILD/res" -o "$BUILD/res.zip"

say "[3/7] aapt2 link"
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD/base.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$HERE/AndroidManifest.xml" \
  -A "$BUILD/assets" \
  --java "$BUILD/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code "$BUILD_NUM" \
  --version-name "$VERSION" \
  "$BUILD/res.zip"

# ------------------------------------------------------------------ 3. 编译 Java
say "[4/7] javac"
SRCS=$(find "$BUILD/java" "$BUILD/gen" -name '*.java')
# shellcheck disable=SC2086
"$JAVAC" -source 8 -target 8 -nowarn -encoding UTF-8 \
  -classpath "$PLATFORM_JAR" -d "$BUILD/classes" $SRCS 2>&1 | grep -v '已过时\|deprecat\|bootstrap class path' || true
[ -f "$BUILD/classes/cn/demonotes/app/MainActivity.class" ] || { echo "编译失败"; exit 1; }

# ------------------------------------------------------------------ 4. dex
say "[5/7] d8"
CLS=$(find "$BUILD/classes" -name '*.class')
"$BUILD_TOOLS/d8" --lib "$PLATFORM_JAR" --min-api 24 --output "$BUILD/dex" $CLS

# ------------------------------------------------------------------ 5. 塞进 APK
say "[6/7] 打包"
cp "$BUILD/dex/classes.dex" "$BUILD/classes.dex"
( cd "$BUILD" && zip -q -X base.apk classes.dex )
( cd "$BUILD" && mkdir -p lib/arm64-v8a && cp jniLibs/arm64-v8a/libnode_exe.so lib/arm64-v8a/ && zip -q -X base.apk lib/arm64-v8a/libnode_exe.so )

# ------------------------------------------------------------------ 6. 对齐 + 签名
say "[7/7] 对齐与签名"
mkdir -p "$KS_DIR"
if [ ! -f "$KS" ]; then
  echo "  生成签名密钥（以后升级必须用同一个，否则只能先卸载）"
  "$KEYTOOL" -genkeypair -v -keystore "$KS" -alias "$KS_ALIAS" \
    -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -keyalg RSA -keysize 2048 -validity 10950 \
    -dname "CN=Demonotes, OU=Local, O=Demonotes, L=Local, C=CN" >/dev/null 2>&1
fi

mkdir -p "$DIST"
OUT="$DIST/Demonotes-${VERSION}-android-arm64.apk"
"$BUILD_TOOLS/zipalign" -f 4 "$BUILD/base.apk" "$BUILD/aligned.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KS" --ks-key-alias "$KS_ALIAS" \
  --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --min-sdk-version 24 \
  --out "$OUT" "$BUILD/aligned.apk"
"$BUILD_TOOLS/apksigner" verify --print-certs "$OUT" | head -4

echo
echo "完成：$OUT"
ls -lh "$OUT" | awk '{print "体积：" $5}'
echo
echo "装到手机（数据线连上、开了 USB 调试）："
echo "  $ANDROID_HOME/platform-tools/adb install -r \"$OUT\""
