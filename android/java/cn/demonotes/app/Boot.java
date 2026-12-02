package cn.demonotes.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * 把 APK 里的东西铺到手机上，并把 node 拉起来。
 *
 * 为什么不是「照抄 macOS / Windows 那两个外壳」：
 *
 *   · 那两个外壳启动的是一个**系统里的** node（macOS 打进去、Windows 打进去的都是
 *     能直接 exec 的二进制）。Android 从 10 开始禁止 exec 应用可写目录里的文件，
 *     唯一能执行的位置是安装时由系统解压出来的 nativeLibraryDir。
 *     所以 node 二进制必须以 lib*.so 的名字放进 jniLibs —— 名字不对就根本不会被解压，
 *     名字对了才有可执行权限。这是这个包里最反直觉的一处。
 *
 *   · node 依赖的 .so 不能一起塞进 jniLibs：它们叫 libz.so.1 / libicuuc.so.78 这种名字，
 *     而系统只解压 lib*.so，`.so.1` 结尾的会被丢掉。所以那批库放在 assets 里，
 *     首次启动时自己解到 filesDir/lib，再用 LD_LIBRARY_PATH 指过去。
 *     动态链接器只要求「目录里有这个 soname 的文件」，不要求它必须在 nativeLibraryDir。
 *
 *   · 应用私有目录每次覆盖安装都还在，但**版本号变了要重铺一遍**：源码和库都可能更新。
 *     用 .assets-<tag>.ver 记一下铺过哪一版，对不上就重铺。
 */
final class Boot {

    static final String TAG = "Demonotes";

    private Boot() {}

    static File appDir(Context c) { return new File(c.getFilesDir(), "app"); }
    static File libDir(Context c) { return new File(c.getFilesDir(), "lib"); }
    static File homeDir(Context c) { return c.getFilesDir(); }
    static File dataDir(Context c) { return new File(c.getFilesDir(), "data"); }
    static File logFile(Context c) { return new File(c.getFilesDir(), "node.log"); }

    /** node 可执行文件：安装时被系统解压到 nativeLibraryDir，只有那里能 exec。 */
    static File nodeExe(Context c) {
        return new File(c.getApplicationInfo().nativeLibraryDir, "libnode_exe.so");
    }

    /**
     * 把 assets/app 和 assets/libs 铺到私有目录。
     * versionTag 变了就整个重铺（旧目录先清空，避免删掉的文件还留在手机上）。
     */
    static synchronized void ensurePayload(Context c, String versionTag) {
        File marker = new File(c.getFilesDir(), ".assets-" + versionTag + ".ver");
        if (marker.exists()) return;
        try {
            copyAssetTree(c, "app", appDir(c));
            copyAssetTree(c, "libs", libDir(c));
            // 目录里要有 TMPDIR，node 的 os.tmpdir() 会用它
            File tmp = new File(c.getFilesDir(), "tmp");
            if (!tmp.exists()) tmp.mkdirs();
            marker.createNewFile();
        } catch (IOException e) {
            Log.e(TAG, "铺设资源失败", e);
        }
    }

    private static void copyAssetTree(Context c, String assetPath, File destRoot) throws IOException {
        AssetManager am = c.getAssets();
        // 版本变了先把旧的清掉：只删我们自己的两个目录，别的地方一概不碰
        deleteTree(destRoot);
        destRoot.mkdirs();
        List<String> stack = new ArrayList<>();
        stack.add(assetPath);
        while (!stack.isEmpty()) {
            String dir = stack.remove(stack.size() - 1);
            String[] children = am.list(dir);
            if (children == null || children.length == 0) {
                // 空目录也算「文件」，但 assets 里没有空目录，忽略
                continue;
            }
            for (String name : children) {
                String child = dir + "/" + name;
                String[] sub = am.list(child);
                if (sub != null && sub.length > 0) {
                    stack.add(child);
                } else {
                    String rel = child.substring(assetPath.length() + 1);
                    File out = new File(destRoot, rel);
                    File parent = out.getParentFile();
                    if (parent != null) parent.mkdirs();
                    try (InputStream in = am.open(child); OutputStream os = new FileOutputStream(out)) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                    }
                }
            }
        }
    }

    /** 只删普通文件和目录，不跟软链（手机上没有软链，但保持这条纪律）。 */
    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    /**
     * 起 node。返回的 Process 由 NodeService 持有，退出时销毁。
     *
     * 环境变量是这个包能不能跑起来的关键：
     *   HOME   —— node 的 os.homedir() 读它；不设会回落到 getpwuid，Android 上会拿到 "/"，
     *             于是收件箱变成 /Demonotes，写不进去。
     *   TMPDIR —— 默认 /tmp 在 Android 上不存在且不可写。
     *   LD_LIBRARY_PATH —— 上面那批 .so 的位置。
     *   DEMONOTES_HOME —— 版本库放哪。放在私有目录里，卸载才会跟着走。
     */
    static Process start(Context c) throws IOException {
        File app = appDir(c);
        File node = nodeExe(c);
        if (!node.exists()) throw new IOException("找不到 node 可执行文件：" + node);
        if (!new File(app, "server.js").exists()) throw new IOException("找不到 server.js：" + app);

        ProcessBuilder pb = new ProcessBuilder(node.getAbsolutePath(), "server.js");
        pb.directory(app);
        pb.redirectErrorStream(true);

        java.util.Map<String, String> env = pb.environment();
        env.put("HOME", homeRoot(c));
        env.put("TMPDIR", new File(c.getFilesDir(), "tmp").getAbsolutePath());
        env.put("DEMONOTES_HOME", dataDir(c).getAbsolutePath());
        env.put("DEMONOTES_APP_PORT", String.valueOf(NodeService.APP_PORT));
        env.put("DEMONOTES_PREVIEW_PORT", String.valueOf(NodeService.PREVIEW_PORT));
        env.put("LD_LIBRARY_PATH", libDir(c).getAbsolutePath()
                + ":" + c.getApplicationInfo().nativeLibraryDir);
        env.put("NODE_ICU_DATA", libDir(c).getAbsolutePath());
        // node 会去读 $HOME/.npmrc 之类，不需要；设成空避免额外 IO
        env.put("NODE_ENV", "production");

        Log.i(TAG, "启动 node: " + node + " (cwd=" + app + ", HOME=" + env.get("HOME") + ")");
        return pb.start();
    }

    /**
     * HOME 指哪儿 —— 这一个决定同时管三件事：收件箱放哪、左栏默认展开哪个目录、导出默认去哪。
     *
     * 有「所有文件访问」权限时指到用户的「文档」目录：这样收件箱是 /sdcard/Documents/Demonotes，
     * 在手机的文件管理器里看得见、别的应用也塞得进去 —— 这才符合「收件箱」的语义。
     *
     * 没权限就退回应用私有目录：功能照样能用（可以建在私有目录里的项目），
     * 总比一启动就到处报「无法写入」强。
     *
     * 注意版本库（DEMONOTES_HOME）**永远**在私有目录，不往用户的存储里撒文件。
     */
    static String homeRoot(Context c) {
        File priv = homeDir(c);
        try {
            if (android.os.Build.VERSION.SDK_INT >= 30
                    && android.os.Environment.isExternalStorageManager()) {
                File docs = android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOCUMENTS);
                if (docs != null && docs.isDirectory() && docs.canWrite()) return docs.getAbsolutePath();
            }
        } catch (Exception ignored) {
            // 权限状态读不出来就按没有处理
        }
        return priv.getAbsolutePath();
    }
}
