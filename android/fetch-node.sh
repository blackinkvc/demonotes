#!/usr/bin/env bash
# 取一份能在 Android 上跑的 node 运行时。
#
# 为什么从 Termux 源取：Node 官方不发 Android 构建。Termux 的 node 是拿 NDK
# 对着 bionic 编的，PT_INTERP 指 /system/bin/linker64，和普通安卓应用用的是
# 同一个链接器 —— 这正是我们能把它塞进 APK 的前提。
#
# 产出（默认在 android/.cache/node-aarch64/）：
#   bin/node            可执行文件（49 MB 左右）
#   lib/*.so            它需要的库（含 ICU 数据，一共约 47 MB）
#
# 用法：
#   ./fetch-node.sh              # 用默认版本和镜像
#   NODE_DEB=26.4.0-1 MIRROR=https://... ./fetch-node.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CACHE="$HERE/.cache/node-aarch64"
WORK="$HERE/.cache/.fetch"
NODE_DEB="${NODE_DEB:-26.4.0-1}"
MIRROR="${MIRROR:-https://mirrors.ustc.edu.cn/termux/apt/termux-main}"
PY="${PY:-python3}"

# 依赖闭包里要用到的包。Node 的 DT_NEEDED 指到哪几个 soname，这里就要有哪几个文件。
PKGS=(
  "n/nodejs/nodejs_${NODE_DEB}_aarch64.deb"
  "libc/libc++/libc++_30_aarch64.deb"
  "o/openssl/openssl_1%3A3.6.5_aarch64.deb"
  "z/zlib/zlib_1.3.2_aarch64.deb"
  "libi/libicu/libicu_78.3_aarch64.deb"
  "c/c-ares/c-ares_1.34.8_aarch64.deb"
  "libs/libsqlite/libsqlite_3.54.1_aarch64.deb"
  "libf/libffi/libffi_3.8.0_aarch64.deb"
)

echo "镜像: $MIRROR"
echo "node:  $NODE_DEB"
mkdir -p "$WORK"

for p in "${PKGS[@]}"; do
  out="$WORK/$(basename "$p" | sed 's/%3A/:/')"
  if [ -f "$out" ]; then echo "  已有 $(basename "$out")"; continue; fi
  printf '  下载 %-46s' "$(basename "$out")"
  curl -fsSL -m 600 --retry 3 -o "$out" "$MIRROR/pool/main/$p"
  printf '%s\n' "$(wc -c < "$out") 字节"
done

echo "解包…"
"$PY" - "$WORK" "$CACHE" <<'PYEOF'
import pathlib, lzma, gzip, tarfile, io, shutil, os, sys, struct

work, cache = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
PREFIX = 'data/data/com.termux/files/usr/'

def ar_members(data):
    assert data[:8] == b'!<arch>\n', '不是 ar 归档'
    i, res = 8, []
    while i + 60 <= len(data):
        hdr = data[i:i+60]
        size = int(hdr[48:58].decode().strip())
        res.append((hdr[0:16].decode().strip().rstrip('/'), data[i+60:i+60+size]))
        i += 60 + size + (size & 1)
    return dict(res)

files, links = {}, {}
for d in sorted(work.glob('*.deb')):
    ms = ar_members(d.read_bytes())
    key = 'data.tar.xz' if 'data.tar.xz' in ms else 'data.tar.gz'
    blob = lzma.decompress(ms[key]) if key.endswith('xz') else gzip.decompress(ms[key])
    with tarfile.open(fileobj=io.BytesIO(blob)) as tf:
        for m in tf:
            name = os.path.normpath(m.name).lstrip('./')
            if not name.startswith(PREFIX):
                continue
            rel = name[len(PREFIX):]
            if m.isfile():
                files[rel] = tf.extractfile(m).read()
            elif m.issym():
                links[rel] = os.path.normpath(os.path.join(os.path.dirname(rel), m.linkname))

def resolve(rel, depth=0):
    if rel in files: return rel
    if rel in links and depth < 8: return resolve(links[rel], depth + 1)
    return None

def needed(p):
    d = p.read_bytes()
    if d[:4] != b'\x7fELF': return []
    phoff = struct.unpack_from('<Q', d, 32)[0]
    phes = struct.unpack_from('<H', d, 54)[0]
    phnum = struct.unpack_from('<H', d, 56)[0]
    shoff = struct.unpack_from('<Q', d, 40)[0]
    shes = struct.unpack_from('<H', d, 58)[0]
    shnum = struct.unpack_from('<H', d, 60)[0]
    shstr = struct.unpack_from('<H', d, 62)[0]
    dyn = None
    for i in range(phnum):
        off = phoff + i * phes
        if struct.unpack_from('<I', d, off)[0] == 2:
            dyn = (struct.unpack_from('<Q', d, off + 8)[0], struct.unpack_from('<Q', d, off + 32)[0])
    shdrs = []
    for i in range(shnum):
        off = shoff + i * shes
        nm = struct.unpack_from('<I', d, off)[0]
        shdrs.append((nm, struct.unpack_from('<Q', d, off + 24)[0], struct.unpack_from('<Q', d, off + 32)[0]))
    names = d[shdrs[shstr][1]:shdrs[shstr][1] + shdrs[shstr][2]]
    def sn(o):
        e = names.find(b'\x00', o); return names[o:e].decode()
    dynstr = next((s[1] for s in shdrs if sn(s[0]) == '.dynstr'), None)
    out = []
    if dyn and dynstr:
        off, sz = dyn
        for i in range(sz // 16):
            tag, val = struct.unpack_from('<qQ', d, off + i * 16)
            if tag == 0: break
            if tag == 1:
                e = d.find(b'\x00', dynstr + val)
                out.append(d[dynstr + val:e].decode())
    return out

# 先把整棵树摊到临时位置（软链实体化），再算闭包
tmp = cache.parent / '.stage'
if tmp.exists(): shutil.rmtree(tmp)
(tmp / 'lib').mkdir(parents=True)
(tmp / 'bin').mkdir(parents=True)
for rel, data in files.items():
    if rel.startswith('bin/node') or rel.startswith('lib/'):
        dest = tmp / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        if data[:4] == b'\x7fELF': dest.chmod(0o755)
for rel, _t in links.items():
    if not (rel.startswith('lib/') or rel.startswith('bin/')):
        continue
    src = resolve(rel)
    if not src: continue
    dest = tmp / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(files[src])

SYSTEM = {'libc.so', 'libm.so', 'libdl.so', 'liblog.so', 'libandroid.so'}
seen, queue, keep = set(), [tmp / 'bin/node'], []
while queue:
    path = queue.pop(0)
    name = path.name
    if name in seen: continue
    seen.add(name)
    keep.append(name)
    for n in needed(path):
        if n in seen or n in SYSTEM: continue
        cand = tmp / 'lib' / n
        if cand.exists(): queue.append(cand)
        else: print('!! 缺库', n, '(被', name, '需要)')

if cache.exists(): shutil.rmtree(cache)
(cache / 'bin').mkdir(parents=True)
(cache / 'lib').mkdir(parents=True)
shutil.copy2(tmp / 'bin/node', cache / 'bin/node')
for name in keep:
    src = tmp / 'lib' / name
    if src.exists(): shutil.copy2(src, cache / 'lib' / name)
shutil.rmtree(tmp)
total = sum(p.stat().st_size for p in cache.rglob('*') if p.is_file())
print('闭包 %d 个文件，%.1f MB' % (len(keep), total / 1e6))
print('  ' + '\n  '.join(sorted(keep)))
PYEOF

echo "完成：$CACHE"
