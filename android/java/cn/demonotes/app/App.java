package cn.demonotes.app;

import android.app.Application;
import android.content.Context;

public class App extends Application {

    /**
     * 铺进手机的这包资源是哪一版。build.sh 会把它写成
     * 「版本号-build号」，例如 0.9.11-21。
     *
     * 为什么需要它：应用私有目录在覆盖安装时是保留下来的，
     * 如果只判「目录存在就跳过」，升级之后手机里跑的仍然是上一版的 server.js。
     */
    static final String ASSET_VERSION = "@ASSET_VERSION@";

    private static Context ctx;

    static Context get() { return ctx; }

    @Override
    public void onCreate() {
        super.onCreate();
        ctx = getApplicationContext();
    }
}
