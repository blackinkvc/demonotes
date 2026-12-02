package cn.demonotes.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 唯一的界面：一个 WebView 指向本机 127.0.0.1:7700。
 *
 * 这里刻意没有做原生的 UI —— 界面本来就是网页，Android 上换个浏览器内核而已。
 * 和维护 macOS / Windows 外壳时用的是同一套源码，才不会出现「三个端三个样子」。
 */
public class MainActivity extends Activity {

    private static final String HOME_URL = "http://127.0.0.1:" + NodeService.APP_PORT + "/";

    private WebView web;
    private TextView status;
    private Button retry;
    private LinearLayout splash;
    private volatile boolean cancelled;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildUi();

        // Android 13 起通知也要单独申请。不给的话服务照跑，但那条常驻通知是隐形的，
        // 用户会以为「没有在跑」。顺手要一下，拒绝了也不影响功能。
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
                }
            } catch (Exception ignored) { }
        }

        // 先铺资源、起服务，再轮询端口。顺序不能反：node 起来之前那个端口是不通的。
        startNodeService();
        waitForServer();
    }

    // ---------------------------------------------------------------- 界面

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#111214"));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        // 页面上大量用 vh/vw 做满屏布局，缩放会让它变形
        s.setUseWideViewPort(false);
        s.setLoadWithOverviewMode(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setBackgroundColor(Color.parseColor("#111214"));
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 启动态：一块黑底 + 一行字 + 一个重试按钮。node 起得来就会很快被 WebView 盖住。
        splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(Gravity.CENTER);
        splash.setBackgroundColor(Color.parseColor("#111214"));
        splash.setPadding(dp(28), dp(28), dp(28), dp(28));

        status = new TextView(this);
        status.setTextColor(Color.parseColor("#d7d9dd"));
        status.setTextSize(14);
        status.setGravity(Gravity.CENTER);
        status.setText("正在启动版本线服务…");
        splash.addView(status);

        retry = new Button(this);
        retry.setText("重试");
        retry.setVisibility(View.GONE);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(16);
        splash.addView(retry, lp);
        retry.setOnClickListener(v -> {
            status.setText("正在重启版本线服务…");
            retry.setVisibility(View.GONE);
            NodeService.restart();
            waitForServer();
        });

        root.addView(splash, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 那个「⋯」：手机上没有菜单键，权限、重启、看日志总得有个入口。
        //
        // 位置是「贴进底栏右端」，试过两种都不行：
        //   · 右上角 —— 正好是网页自己的齿轮（设置），盖上就点不动，等于把设置页藏了；
        //   · 右下角悬浮 —— 压住页面自己的按钮（日历页的「记一条」就在那儿）。
        // 底栏是 chrome，整条上没有任何可点的东西，占它右端谁都不打扰。
        // 网页那边靠 UA 里的 Android 给底栏留出 50dp（见 style.css 的 .is-android）。
        TextView more = new TextView(this);
        more.setText("⋯");
        more.setTextSize(15);
        more.setTextColor(Color.parseColor("#8b9099"));
        more.setGravity(Gravity.CENTER);
        more.setOnClickListener(v -> showMenu());
        FrameLayout.LayoutParams mp = new FrameLayout.LayoutParams(dp(46), dp(30));
        mp.gravity = Gravity.BOTTOM | Gravity.END;
        root.addView(more, mp);

        setContentView(root);
    }

    private int dp(int v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
    }

    // ---------------------------------------------------------------- 启动与探活

    private void startNodeService() {
        Intent i = new Intent(this, NodeService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
        else startService(i);
    }

    /**
     * 轮询端口直到通。
     *
     * 为什么不 sleep 固定时间再来：手机性能差别很大，100MB 的 node 从冷启动到
     * 监听 7700 可能是 1 秒也可能是 8 秒。轮询既快又不误判。
     */
    private void waitForServer() {
        cancelled = true;           // 让上一轮循环退出
        final long deadline = System.currentTimeMillis() + 90_000;
        Thread t = new Thread(() -> {
            cancelled = false;
            boolean ok = false;
            while (!cancelled && System.currentTimeMillis() < deadline) {
                if (probe()) { ok = true; break; }
                if (!NodeService.isRunning() && System.currentTimeMillis() < deadline - 85_000) {
                    // 进程刚起来时 isRunning 可能还没赋值，别急着判死
                }
                try { Thread.sleep(300); } catch (InterruptedException e) { return; }
            }
            final boolean ready = ok;
            runOnUiThread(() -> {
                if (ready) {
                    splash.setVisibility(View.GONE);
                    web.loadUrl(HOME_URL);
                } else {
                    status.setText("服务没起来。\n\n" + logTail(12)
                            + "\n\n（点「重试」再试一次；如果反复失败，把上面这段日志发出来）");
                    retry.setVisibility(View.VISIBLE);
                }
            });
        }, "wait-server");
        t.setDaemon(true);
        t.start();
    }

    private boolean probe() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(HOME_URL + "api/state").openConnection();
            c.setConnectTimeout(400);
            c.setReadTimeout(900);
            c.setRequestMethod("GET");
            int code = c.getResponseCode();
            return code == 200;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private String logTail(int lines) {
        File f = new File(getFilesDir(), "node.log");
        if (!f.exists()) return "（还没有日志）";
        String[] ring = new String[lines];
        int n = 0;
        try (BufferedReader r = new BufferedReader(
                new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                ring[n % lines] = line;
                n++;
            }
        } catch (Exception e) {
            return "（日志读不出来：" + e.getMessage() + "）";
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < lines; i++) {
            String v = ring[(n + i) % lines];
            if (v != null) sb.append(v).append('\n');
        }
        return sb.length() == 0 ? "（日志是空的）" : sb.toString().trim();
    }

    // ---------------------------------------------------------------- 菜单

    private void showMenu() {
        String[] items = new String[]{
                "允许访问手机里的文件",
                "重启版本线服务",
                "查看运行日志",
                "关于",
        };
        new AlertDialog.Builder(this)
                .setTitle("Demonotes")
                .setItems(items, (d, which) -> {
                    if (which == 0) askAllFiles();
                    else if (which == 1) { NodeService.restart(); waitForServer(); }
                    else if (which == 2) showLog();
                    else about();
                })
                .show();
    }

    /**
     * Android 11 起，「访问共享存储里的任意目录」只有一个开关：所有文件访问权限。
     * 这是侧载应用的正常做法（应用商店要求走 SAF，但那是给上架用的）。
     * 不给也能用 —— 只是只能盯应用自己的目录。
     */
    private void askAllFiles() {
        if (Build.VERSION.SDK_INT < 30) {
            Toast.makeText(this, "这个安卓版本不需要单独授权", Toast.LENGTH_SHORT).show();
            return;
        }
        if (Environment.isExternalStorageManager()) {
            Toast.makeText(this, "已经允许了", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
            i.setData(Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            } catch (Exception e2) {
                Toast.makeText(this, "这台手机的设置里找不到这个开关", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void showLog() {
        TextView tv = new TextView(this);
        tv.setTextSize(11);
        tv.setTextIsSelectable(true);
        tv.setPadding(dp(12), dp(12), dp(12), dp(12));
        tv.setText(logTail(200));
        ScrollView sv = new ScrollView(this);
        sv.addView(tv);
        new AlertDialog.Builder(this)
                .setTitle("运行日志")
                .setView(sv)
                .setPositiveButton("好", null)
                .show();
    }

    private void about() {
        String tip = "Demonotes " + App.ASSET_VERSION + "\n\n"
                + "版本线数据在应用私有目录里（卸载会一起删掉）。\n"
                + "想盯手机上别的文件夹，先在菜单里允许「访问手机里的文件」，"
                + "再把那个目录加进工作区。\n\n"
                + "node 运行时：" + Boot.nodeExe(this).getAbsolutePath();
        new AlertDialog.Builder(this)
                .setTitle("关于")
                .setMessage(tip)
                .setPositiveButton("好", null)
                .show();
    }

    // ---------------------------------------------------------------- 生命周期

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        // 退到后台，服务继续跑（收版是靠它盯着的），不是真退出
        moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        cancelled = true;
        if (web != null) {
            web.setWebChromeClient(null);
            web.loadUrl("about:blank");
        }
        super.onDestroy();
    }
}
