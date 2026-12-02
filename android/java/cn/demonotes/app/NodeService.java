package cn.demonotes.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;

/**
 * 前台服务：拿着 node 进程，别让系统在切后台时把它顺手杀掉。
 *
 * 为什么非得是前台服务：Android 对后台进程的回收很积极，普通 Service 在息屏后
 * 几分钟就可能被干掉，表现是「切回来页面还在，但收版不动了」。挂一个常驻通知，
 * 系统就把它当「用户知道它在跑」，一般不会杀。
 */
public class NodeService extends Service {

    static final int APP_PORT = 7700;
    static final int PREVIEW_PORT = 7701;
    private static final String CHANNEL = "demonotes";
    private static final int NOTIFY_ID = 1;

    private static Process proc;
    private static boolean outputPumping;
    private Thread pump;

    static synchronized boolean isRunning() {
        if (proc == null) return false;
        try {
            // Java 8 没有 isAlive 之前的、跨版本可用的探活；exitValue 抛异常就代表还在跑
            proc.exitValue();
            return false;
        } catch (IllegalThreadStateException e) {
            return true;
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        startForegroundCompat();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundCompat();
        ensureStarted();
        // 被系统杀掉之后要能自己回来（否则用户得手动重开应用）
        return START_STICKY;
    }

    /** 起 node；已经在跑就什么都不做。 */
    static synchronized void ensureStarted() {
        if (isRunning()) return;
        Context c = App.get();
        if (c == null) return;
        try {
            Boot.ensurePayload(c, App.ASSET_VERSION);
            proc = Boot.start(c);
            startPump(c, proc);
        } catch (Exception e) {
            Log.e(Boot.TAG, "node 起不来", e);
            writeLog(c, "!! node 起不来：" + e.getMessage());
        }
    }

    /** 把 node 的 stdout/stderr 收进 node.log，出问题时这是唯一的现场。 */
    private static void startPump(final Context c, final Process p) {
        if (outputPumping) return;
        outputPumping = true;
        Thread t = new Thread(() -> {
            try (BufferedReader r = new BufferedReader(
                    new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) {
                    Log.i(Boot.TAG, line);
                    writeLog(c, line);
                }
            } catch (Exception ignored) {
                // 进程退出时流会断，这很正常
            } finally {
                outputPumping = false;
            }
        }, "node-output");
        t.setDaemon(true);
        t.start();
    }

    static synchronized void restart() {
        stopNode();
        ensureStarted();
    }

    static synchronized void stopNode() {
        if (proc != null) {
            try { proc.destroy(); } catch (Exception ignored) {}
            proc = null;
        }
    }

    static void writeLog(Context c, String line) {
        try (Writer w = new OutputStreamWriter(
                new FileOutputStream(new File(c.getFilesDir(), "node.log"), true),
                StandardCharsets.UTF_8)) {
            w.write(line);
            w.write('\n');
        } catch (Exception ignored) {
            // 日志写不进去不该影响主流程
        }
    }

    @Override
    public void onDestroy() {
        stopNode();
        super.onDestroy();
    }

    /** 常驻通知：点它回到界面。 */
    private void startForegroundCompat() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL, "版本线服务", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = Build.VERSION.SDK_INT >= 23
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, flags);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        b.setContentTitle("Demonotes 正在运行")
                .setContentText("版本线服务在后台盯着你的项目")
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setOngoing(true)
                .setContentIntent(pi);
        startForeground(NOTIFY_ID, b.build());
    }
}
