#!/bin/bash
#
# 打包「网页版」
#
#   ./make-web-zip.sh                轻量包   dist/Demonotes-<版本>-web.zip（0.4MB，两端共用一个）
#   ./make-web-zip.sh --with-node    自带 node dist/Demonotes-<版本>-web-mac-win.zip（约 70MB）
#
# 两者的区别只有一个：机器上要不要先装 node。
#
#   轻量包      一个目录，两个启动器都在里面，各双击各的；要求 node ≥ 18。
#   自带 node   两个目录（macOS-arm64 / Windows-x64），各自带一份 node，打开即用。
#               代价是体积 —— 两个 node 一共 170MB 未压缩，比安装包还大。
#               换来的是「拷目录就走、机器上不留任何东西」。
#
# 版本号从 package.json 读，不在这里再抄一遍 —— 少一处会忘记改的地方。

set -u

cd "$(dirname "$0")" || exit 1
ROOT="$(pwd)"

# ---------------------------------------------------------------- 参数
WITH_NODE=0
for a in "$@"; do
  case "${a}" in
    --with-node) WITH_NODE=1 ;;
    -h|--help)
      sed -n '3,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "  !! 不认识的参数：${a}（只支持 --with-node）" >&2
      exit 1
      ;;
  esac
done

# ---------------------------------------------------------------- 版本号
VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' package.json | head -1)"
if [ -z "${VERSION}" ]; then
  echo "  !! 没能从 package.json 里读出 version" >&2
  exit 1
fi

if [ "${WITH_NODE}" = "1" ]; then
  TOP="Demonotes-${VERSION}-web-mac-win"
else
  TOP="Demonotes-${VERSION}-web"
fi
OUT="${ROOT}/dist/${TOP}.zip"

echo ""
if [ "${WITH_NODE}" = "1" ]; then
  echo "  打包网页版 ${VERSION} —— 自带 node（mac + Windows）"
else
  echo "  打包网页版 ${VERSION} —— 轻量（需要机器上有 node）"
fi
echo "  --------------------------------------------"

# ---------------------------------------------------------------- 前置检查
for f in server.js package.json lib public node_modules \
         "启动网页版.command" "启动网页版.bat" "安装与使用指南-网页版.txt"; do
  if [ ! -e "${f}" ]; then
    echo "  !! 缺 ${f}，不打了" >&2
    exit 1
  fi
done

PY="$(command -v python3 2>/dev/null || true)"
if [ -z "${PY}" ]; then
  echo "  !! 找不到 python3。macOS 上执行 xcode-select --install 就有。" >&2
  exit 1
fi

if [ "${WITH_NODE}" = "1" ]; then
  # macOS 侧直接取桌面版内置那份：同版本、已经 strip（107MB → 86MB）、也重签过了
  # （adhoc 签名独立有效，实测从 app 里单独拷出来能跑）。
  MAC_NODE="${ROOT}/dist/Demonotes.app/Contents/Resources/node/bin/node"
  if [ ! -x "${MAC_NODE}" ]; then
    echo "  !! 找不到 macOS 侧的 node：dist/Demonotes.app/Contents/Resources/node/bin/node" >&2
    echo "     先在 macos/ 下跑一次 ./make-app.sh 生成它，或者手动放一份 arm64 的 node 到那个路径。" >&2
    exit 1
  fi

  WIN_ZIP="${ROOT}/win/.cache/node-win-x64.zip"
  if [ ! -f "${WIN_ZIP}" ]; then
    echo "  !! 找不到 Windows 侧的 node 包：win/.cache/node-win-x64.zip" >&2
    echo "     win/make-exe.sh 跑一次就会把它下下来（国内镜像，约 34MB）。" >&2
    exit 1
  fi
fi

# ---------------------------------------------------------------- 暂存
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT INT TERM
STAGE="${WORK}/${TOP}"
mkdir -p "${STAGE}"

# 装一份「程序本体」到 $1。$2=mac|win 决定放哪个启动器。
#
# 两个平台共用同一份 server.js / lib / public / node_modules —— 它们本来就靠
# 6 处 process.platform 分支自己适配（macOS 删文件进 ~/.Trash，Windows 走回收站）。
stage_code() {
  local dest="$1" plat="$2"
  mkdir -p "${dest}"
  cp server.js package.json README.md "${dest}/"
  cp -R lib public node_modules "${dest}/"

  #   .DS_Store    macOS 的目录缩略信息
  #   ._*          AppleDouble（非 HFS 盘上拷文件时的伴生文件）
  #   *.node/*     chokidar 的可选依赖 fsevents，darwin 专用原生模块。跨平台包里带着它，
  #                Windows 上 chokidar 的 try/catch 会白吞一次加载失败。
  # 注意 BSD 的 find 用 -delete 会把删掉的文件打印出来，重定向掉。
  find "${dest}" \( -name '.DS_Store' -o -name '._*' -o -name '*.node' \) -delete >/dev/null 2>&1
  rm -rf "${dest}/node_modules/fsevents"

  if [ "${plat}" = "mac" ]; then
    cp "启动网页版.command" "${dest}/"
    chmod +x "${dest}/启动网页版.command"
  else
    cp "启动网页版.bat" "${dest}/"
  fi
}

# 指南：UTF-8 **带 BOM** + CRLF（Windows 记事本读中文才不乱）。
# 源码在仓库里是 LF 无 BOM，这样 git diff 才不吵，打包时才转换。
# $2=mac|win　$3=1 表示自带 node（要在标题后插一段前言）
write_guide() {
  local dest="$1" plat="$2" bundled="$3"
  {
    printf '\357\273\277'
    if [ "${bundled}" = "1" ]; then
      # 分平台目录里，副标题不该还写「macOS / Windows 通用」
      head -1 "安装与使用指南-网页版.txt" | sed 's/$/\r/'
      if [ "${plat}" = "mac" ]; then
        printf '%s\r\n' "macOS（Apple Silicon / arm64）· 自带 node，不用安装"
      else
        printf '%s\r\n' "Windows x64 · 自带 node，不用安装"
      fi
      sed -n '3p' "安装与使用指南-网页版.txt" | sed 's/$/\r/'
    else
      head -3 "安装与使用指南-网页版.txt" | sed 's/$/\r/'
    fi
    if [ "${bundled}" = "1" ]; then
      printf '\r\n'
      if [ "${plat}" = "mac" ]; then
        printf '%s\r\n' "★ 这个目录已经自带 node（v22.22.2 · Apple Silicon / arm64），机器上不用装任何东西。"
        printf '%s\r\n' "  → 下面「二、你需要准备什么」整段可以跳过。"
        printf '\r\n'
        printf '%s\r\n' "  第一次打开如果 macOS 说「无法验证开发者」：在这个文件旁边的"
        printf '%s\r\n' "  「启动网页版.command」上右键 → 打开 → 再点「打开」。"
        printf '%s\r\n' "  （没有商业代码签名证书就一定会这样，不是病毒提示。）"
        printf '\r\n'
        printf '%s\r\n' "  这个 node 是 arm64 的，Intel Mac 用不了。Intel 机器请装 node 之后"
        printf '%s\r\n' "  用轻量包 Demonotes-${VERSION}-web.zip。"
      else
        printf '%s\r\n' "★ 这个目录已经自带 node（v22.22.2 · x64），机器上不用装任何东西。"
        printf '%s\r\n' "  → 下面「二、你需要准备什么」整段可以跳过。"
        printf '\r\n'
        printf '%s\r\n' "  如果第一次运行时弹出「Windows 已保护你的电脑」，点「更多信息」→"
        printf '%s\r\n' "  「仍要运行」。没有买代码签名证书的 exe 都会先被拦一次。"
        printf '\r\n'
        printf '%s\r\n' "  这个 node 是 x64 的，32 位 Windows 和 Windows on ARM 用不了。"
      fi
      printf '\r\n'
    fi
    tail -n +4 "安装与使用指南-网页版.txt" | sed 's/$/\r/'
  } > "${dest}"
}

if [ "${WITH_NODE}" = "1" ]; then
  # ---------------------------------------------------------- 双平台布局
  MAC_DIR="${STAGE}/macOS-arm64"
  WIN_DIR="${STAGE}/Windows-x64"

  stage_code "${MAC_DIR}" mac
  stage_code "${WIN_DIR}" win

  # macOS 的 node
  mkdir -p "${MAC_DIR}/runtime/node/bin"
  cp "${MAC_NODE}" "${MAC_DIR}/runtime/node/bin/node"
  chmod +x "${MAC_DIR}/runtime/node/bin/node"
  # 从 app 里拷出来的一般没有隔离属性（本机构建），但别赌
  xattr -c "${MAC_DIR}/runtime/node/bin/node" 2>/dev/null

  # Windows 的 node：从缓存的官方包里抠 node.exe（-j 扁平化，不要那堆 npm）
  mkdir -p "${WIN_DIR}/runtime/node"
  unzip -o -q -j "${WIN_ZIP}" 'node-v*-win-x64/node.exe' -d "${WIN_DIR}/runtime/node" || {
    echo "  !! 从 ${WIN_ZIP} 里取 node.exe 失败" >&2
    exit 1
  }

  # Node 是 MIT 许可，分发二进制要带 LICENSE。两个平台用同一份（同版本 v22.22.2）。
  mkdir -p "${WORK}/lic"
  unzip -o -q -j "${WIN_ZIP}" 'node-v*/LICENSE' -d "${WORK}/lic" || {
    echo "  !! 取 node 的 LICENSE 失败" >&2
    exit 1
  }
  cp "${WORK}/lic/LICENSE" "${MAC_DIR}/runtime/node/LICENSE"
  cp "${WORK}/lic/LICENSE" "${WIN_DIR}/runtime/node/LICENSE"

  write_guide "${MAC_DIR}/安装与使用指南-网页版.txt" mac 1
  write_guide "${WIN_DIR}/安装与使用指南-网页版.txt" win 1

  # 顶层「先看这里」：两个目录里各有一份完整程序，不说清楚会不知道点哪个
  {
    printf '\357\273\277'
    printf 'DEMONOTES %s —— 网页版（自带 node，macOS + Windows）\r\n' "${VERSION}"
    printf '==========================================================\r\n'
    printf '\r\n'
    printf '这个压缩包里有三个东西：一份顶层说明（就是本文件）和两个独立的目录。\r\n'
    printf '\r\n'
    printf '  macOS-arm64/      Apple Silicon 的 Mac（M1 / M2 / M3 / M4）\r\n'
    printf '  Windows-x64/      64 位 Windows 10 / 11\r\n'
    printf '\r\n'
    printf '打开对应目录，双击里面的启动文件：\r\n'
    printf '\r\n'
    printf '  macOS    → 启动网页版.command\r\n'
    printf '  Windows  → 启动网页版.bat\r\n'
    printf '\r\n'
    printf '两个目录都自带 node，机器上不需要装任何东西；也互不依赖，\r\n'
    printf '可以只把其中一个目录拷给别人。\r\n'
    printf '\r\n'
    printf '用法、换端口、出问题怎么办：看各自目录里的\r\n'
    printf '「安装与使用指南-网页版.txt」。\r\n'
    printf '\r\n'
    printf '不是这两类机器怎么办\r\n'
    printf '%s\r\n' '----------------------------------------------------------'
    printf '  · Intel Mac                    → 用轻量包 Demonotes-%s-web.zip，自己装 node\r\n' "${VERSION}"
    printf '  · 32 位 Windows / Windows ARM  → 同上\r\n'
    printf '\r\n'
    printf '  轻量包很小（0.4MB），但要求机器上有 Node.js 18+。\r\n'
    printf '  https://nodejs.org 下 LTS 版，装完再双击启动文件即可。\r\n'
    printf '\r\n'
    printf '你的数据在哪\r\n'
    printf '%s\r\n' '----------------------------------------------------------'
    printf '  不在这个文件夹里。删掉整个文件夹也不影响：\r\n'
    printf '\r\n'
    printf '  macOS      ~/.demonotes\r\n'
    printf '  Windows    %%USERPROFILE%%\\.demonotes\r\n'
    printf '\r\n'
    printf '  备份就是拷走它，换机器拷回来就全在。\r\n'
  } > "${STAGE}/先看这里.txt"

else
  # ---------------------------------------------------------- 单目录布局
  stage_code "${STAGE}" mac
  cp "启动网页版.bat" "${STAGE}/"
  write_guide "${STAGE}/安装与使用指南-网页版.txt" mac 0
fi

# ---------------------------------------------------------------- 归档
#
# **不用命令行 zip，也不用 ditto。** 实测（2026-10-21）：macOS 自带的 zip 写中文
# 文件名时 flag_bits 是 0x0，没设 UTF-8 位（bit 11）；ditto -c -k 同样不设。
# 结果解压出来是 `…/�??��?��?页�??.command`。而包里好几个中文名。
# python3 的 zipfile 可以逐条显式设 0x800 + 权限位，Windows 资源管理器、
# 归档实用工具、7-Zip 都能正常显示。
mkdir -p dist
rm -f "${OUT}"

"${PY}" - "${STAGE}" "${TOP}" "${OUT}" "${WITH_NODE}" <<'PYEOF'
import hashlib
import pathlib
import shutil
import sys
import zipfile

stage, top, out, with_node = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == '1'
base = pathlib.Path(stage)
outp = pathlib.Path(out)

files = [p for p in sorted(base.rglob('*')) if p.is_file()]

# 自带 node 的包几乎全是两个 node 二进制，压缩级别降到 6：
# 体积差 2% 以内，耗时少一半以上。轻量包全是文本，用 9。
level = 6 if with_node else 9


def is_exec(rel):
    """解压后要保留执行位的两个：mac 启动器、mac 的 node。

    注意轻量包里 rel 就是「启动网页版.command」，没有目录前缀，
    所以不能只判 endswith('/启动网页版.command')。
    """
    tail = rel.rsplit('/', 1)[-1]
    return tail == '启动网页版.command' or rel.endswith('runtime/node/bin/node')


BUF = 1024 * 1024

with zipfile.ZipFile(outp, 'w', zipfile.ZIP_DEFLATED, compresslevel=level) as zf:
    for p in files:
        rel = p.relative_to(base).as_posix()
        info = zipfile.ZipInfo(top + '/' + rel, date_time=(2026, 10, 21, 14, 30, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        # 要带 S_IFREG（0o100000），否则有些工具会认为这不是普通文件
        info.external_attr = (0o100755 if is_exec(rel) else 0o100644) << 16
        info.external_attr |= 0x800        # 文件名是 UTF-8
        info.create_system = 3             # unix，Finder 才还原权限
        # 流式写入：node 有 87MB，别整个读进内存
        with zf.open(info, 'w') as dst, p.open('rb') as src:
            shutil.copyfileobj(src, dst, BUF)

# ------------------------------------------------------------------ 自检
problems = []
with zipfile.ZipFile(outp) as zf:
    entries = zf.infolist()
    names = [e.filename for e in entries]

    if len(entries) < (180 if with_node else 80):
        problems.append('文件数只有 %d，像是漏拷了' % len(entries))

    if with_node:
        # 双平台布局：程序本体在各自平台目录里，所以按目录逐个查
        required = ['先看这里.txt']
        for plat in ('macOS-arm64', 'Windows-x64'):
            required += [plat + '/server.js', plat + '/lib/', plat + '/public/',
                         plat + '/node_modules/chokidar/',
                         plat + '/安装与使用指南-网页版.txt']
        required += ['macOS-arm64/启动网页版.command',
                     'macOS-arm64/runtime/node/bin/node',
                     'macOS-arm64/runtime/node/LICENSE',
                     'Windows-x64/启动网页版.bat',
                     'Windows-x64/runtime/node/node.exe',
                     'Windows-x64/runtime/node/LICENSE']
    else:
        required = ['server.js', 'lib/', 'public/', 'node_modules/chokidar/',
                    '安装与使用指南-网页版.txt',
                    '启动网页版.command', '启动网页版.bat']

    for need in required:
        prefixed = top + '/' + need
        hit = [n for n in names if n == prefixed or n.startswith(prefixed)]
        if not hit:
            problems.append('缺 ' + need)

    if any('.DS_Store' in n or '/._' in n for n in names):
        problems.append('混进了 .DS_Store / AppleDouble')

    # 只认模块目录。chokidar 自己有个 lib/fsevents-handler.js，那是正常源码。
    if any('/node_modules/fsevents/' in n for n in names):
        problems.append('还带着 fsevents（darwin 原生模块，跨平台会报错）')

    for e in entries:
        if any(b > 0x7f for b in e.filename.encode('utf-8')) and not (e.flag_bits & 0x800):
            problems.append('中文名没设 UTF-8 标志位：' + e.filename)
            break

    for e in entries:
        if e.filename.endswith('启动网页版.command') or e.filename.endswith('runtime/node/bin/node'):
            if ((e.external_attr >> 16) & 0o777) != 0o755:
                problems.append('丢了执行位：' + e.filename.rsplit('/', 1)[-1])

    for e in entries:
        if e.filename.endswith('安装与使用指南-网页版.txt'):
            if zf.read(e)[:3] != b'\xef\xbb\xbf':
                problems.append('指南缺 BOM，Windows 记事本会乱码：' + e.filename)
                break

    # 两个 node 的二进制特征。大小不对比"内容不对"更常见（截断的下载）
    if with_node:
        for e in entries:
            if e.filename.endswith('runtime/node/node.exe'):
                if zf.read(e)[:2] != b'MZ':
                    problems.append('Windows 侧 node.exe 不是 PE 文件')
                if e.file_size < 50 * 1024 * 1024:
                    problems.append('Windows 侧 node.exe 只有 %.1fMB，像是截断的'
                                    % (e.file_size / 1024 / 1024))
            if e.filename.endswith('runtime/node/bin/node'):
                # Mach-O 64 位小端：cf fa ed fe
                if zf.read(e)[:4] not in (b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe'):
                    problems.append('macOS 侧 node 不是 Mach-O 可执行文件')

if problems:
    print('')
    for p in problems:
        print('  !! ' + p, file=sys.stderr)
    print('\n  自检没过，包留在 %s 供排查。' % out, file=sys.stderr)
    sys.exit(1)

size = outp.stat().st_size
print('  文件数    %d' % len(files))
print('  解压后    %.0f MB' % (sum(p.stat().st_size for p in files) / 1024 / 1024))
print('  打完后    %.1f MB%s' % (size / 1024 / 1024,
                              '（两个 node 占九成以上）' if with_node else ''))
print('  产物      dist/%s' % outp.name)
print('')
print('  sha256    %s' % hashlib.sha256(outp.read_bytes()).hexdigest())
PYEOF

if [ $? -ne 0 ]; then
  exit 1
fi

echo ""
echo "  别忘了同步 dist/SHA256.txt。"
echo ""
