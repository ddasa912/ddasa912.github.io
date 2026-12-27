package io.github.ddasa912.loop;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 앱 화면을 닫아도 영상을 받도록 뒤에서 대기한다. 받는 부분(Receiver)은 여기에 있고, 화면은 떠 있는 동안만 소식을 듣는다.
 * 화면이 없을 때 온 것은 앱을 띄워 보여 주고, 띄울 권한이 없으면 짧은 글로 알린다. 화면 스레드에서만 쓴다.
 */
public final class Standby extends Service implements Receiver.Events {
    static final String PLAY = "play";   // 열자마자 재생할 영상의 번호

    /** TV를 켜거나 앱을 업데이트하면 다시 대기한다. */
    public static final class Boot extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (wanted(context)) start(context);
        }
    }

    /** 떠 있는 화면의 재생 상태. 휴대폰 리모컨에 보여 준다. */
    static final class Status {
        final boolean playing;   // 목록 화면이면 false
        final boolean paused;
        final int number;        // 몇 번째 영상인지. 1부터
        final long at, length;   // 밀리초
        private final long when = SystemClock.elapsedRealtime();

        Status(boolean playing, boolean paused, int number, long at, long length) {
            this.playing = playing;
            this.paused = paused;
            this.number = number;
            this.at = at;
            this.length = length;
        }
    }

    private static volatile Status status;   // 화면이 없으면 null
    private static Standby running;
    private static Receiver.Events screen;   // 떠 있는 앱 화면

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private Library library;
    private Receiver receiver;
    private WifiManager.MulticastLock multicast;

    // 화면이 다시 뜰 때 알려 줄 지금 상태
    private String name, address;
    private Bitmap code;
    private boolean offline, unsupported;
    private String askId = "", askText = "";
    private boolean told;           // 받기 시작했다고 알렸는지
    private Library.Item fresh;     // 화면이 없을 때 받은 첫 영상

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("settings", MODE_PRIVATE);
    }

    /** 앱을 닫아도 받을지 */
    static boolean wanted(Context context) {
        return settings(context).getBoolean("standby", true);
    }

    static void start(Context context) {
        Intent intent = new Intent(context, Standby.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (IllegalStateException e) {
            // 뒤에서 시작하는 것을 막는 기기다. 앱을 열면 시작된다
        }
    }

    static void attach(Context context, Receiver.Events events) {
        screen = events;
        if (running == null) start(context);
        else running.tell();
    }

    static void detach(Context context, Receiver.Events events) {
        if (screen != events) return;
        screen = null;
        report(null);
        if (!wanted(context)) context.stopService(new Intent(context, Standby.class));
    }

    static void answer(String id, boolean accept, boolean always) {
        if (running == null) return;
        if (id.equals(running.askId)) running.askId = "";
        if (running.receiver != null) running.receiver.answer(id, accept, always);
    }

    static void report(Status now) {
        status = now;
        if (running != null && running.receiver != null) running.receiver.changed();
    }

    /** 휴대폰에 보낼 상태. WebView의 스레드에서 부른다. */
    static String state(Context context) {
        Status now = status;
        try {
            JSONObject o = new JSONObject().put("open", now != null).put("can", now != null || canOpen(context))
                    .put("of", Library.get(context).playable().size());
            if (now != null && now.playing) {
                long at = now.at + (now.paused ? 0 : SystemClock.elapsedRealtime() - now.when);
                o.put("on", true).put("paused", now.paused).put("n", now.number)
                        .put("at", now.length > 0 ? at % now.length : at).put("len", now.length);
            }
            return o.toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    /** 다른 앱을 보는 중에도 이 앱을 띄울 수 있는지. 안드로이드 10부터 권한이 필요하다. */
    static boolean canOpen(Context context) {
        return Build.VERSION.SDK_INT < 29 || Settings.canDrawOverlays(context);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        try {
            startForeground(1, notification());
        } catch (IllegalStateException e) {   // 뒤에서 다시 살아난 경우. 앱을 열 때 다시 시작한다
            stopSelf();
            return;
        }
        // 아이폰은 자기 주소를 이름(.local)으로 알려 준다. 그 이름을 찾으려면 멀티캐스트를 받아야 한다.
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            multicast = wifi.createMulticastLock("loop");
            multicast.setReferenceCounted(false);
            multicast.acquire();
        }
        library = Library.get(this);
        receiver = new Receiver(this, library, this);
    }

    private Notification notification() {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel("standby", "영상 받기 대기", NotificationManager.IMPORTANCE_LOW);
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(channel);
            builder = new Notification.Builder(this, "standby");
        } else {
            builder = new Notification.Builder(this);
        }
        return builder.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("휴대폰에서 보내는 영상을 기다리고 있어요")
                .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE))
                .setOngoing(true).build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = null;
        handler.removeCallbacksAndMessages(null);
        if (receiver != null) receiver.close();
        if (multicast != null && multicast.isHeld()) multicast.release();
        work.shutdown();
        super.onDestroy();
    }

    /** 막 뜬 화면에 지금 상태를 알려 준다. */
    private void tell() {
        fresh = null;
        if (unsupported) screen.unsupported();
        else if (offline) screen.offline();
        else if (name != null) screen.ready(name, address, code);
        screen.ask(askId, askText);
    }

    private boolean open(Library.Item item) {
        if (!canOpen(this)) return false;
        Intent intent = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (item != null) intent.putExtra(PLAY, item.id);
        startActivity(intent);
        return true;
    }

    private void say(String text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    /* ---------- 받는 부분이 알려 오는 것 ---------- */

    @Override
    public void ready(String name, String address, Bitmap code) {
        this.name = name;
        this.address = address;
        this.code = code;
        offline = false;
        if (screen != null) screen.ready(name, address, code);
    }

    @Override
    public void offline() {
        offline = true;
        if (screen != null) screen.offline();
    }

    @Override
    public void unsupported() {
        unsupported = true;
        if (screen != null) screen.unsupported();
    }

    @Override
    public void ask(String id, String text) {
        askId = id;
        askText = text;
        if (screen != null) screen.ask(id, text);
        else if (!id.isEmpty() && !open(null)) say(text + ". ‘반복 재생’ 앱을 열어 ‘받기’를 눌러 주세요.");
    }

    @Override
    public void progress(String text, boolean going) {
        boolean first = going && !told;
        told = going;
        if (screen != null) {
            screen.progress(text, going);
            return;
        }
        if (first) say("휴대폰에서 보낸 영상을 받고 있어요.");
        if (going || text.isEmpty()) return;
        Library.Item item = fresh;
        fresh = null;
        if (item == null) say(text);
        else if (!open(item)) say("보낸 영상을 저장했어요. ‘반복 재생’ 앱을 열면 재생돼요.");
    }

    @Override
    public void saved(final Library.Item item) {
        if (screen != null) screen.saved(item);
        else if (fresh == null) fresh = item;
        work.execute(new Runnable() {
            @Override public void run() {
                library.inspect(item);
                handler.post(new Runnable() {
                    @Override public void run() { inspected(); }
                });
            }
        });
    }

    @Override
    public void inspected() {
        if (screen != null) screen.inspected();
    }

    @Override
    public void control(String act, int seconds) {
        if (screen != null) {
            screen.control(act, seconds);
            return;
        }
        List<Library.Item> items = library.playable();
        if ("play".equals(act) && !items.isEmpty()) open(items.get(0));
    }
}
