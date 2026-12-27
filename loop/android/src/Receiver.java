package io.github.ddasa912.loop;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 영상을 받는 부분. 사이트의 wifi-share 페이지를 보이지 않게 열어 두면 아이폰의 기기 목록에 이 TV가 나온다.
 * 페이지는 window.LoopApp이 있으면 받은 조각을 파일로 저장하지 않고 이 클래스에 넘긴다.
 * WebView를 화면에 한 번도 붙이지 않아야 한다. 크로미엄은 붙인 적 없는 WebView를 보이는 것으로 보고 페이지를 멈추지 않지만
 * (browser_view_renderer.cc의 IsClientVisible), 붙였다가 앱 화면이 사라지면 멈춰 받지 못한다.
 */
final class Receiver {
    private static final String HOST = "ddasa912.github.io";
    private static final String PAGE = "https://" + HOST + "/wifi-share/";
    private static final int OLDEST_CHROME = 93;   // 페이지가 쓰는 Object.hasOwn이 들어온 버전
    private static final long RETRY_MS = 5000;
    private static final long REFRESH_MS = 6 * 60 * 60 * 1000;   // 켜 둔 채로도 새 버전 페이지를 쓴다

    /** 모두 화면 스레드에서 부른다. */
    interface Events {
        void ready(String name, String address, Bitmap code);

        void offline();

        void unsupported();

        /** id가 비어 있으면 물어보던 것을 닫는다. */
        void ask(String id, String text);

        void progress(String text, boolean going);

        void saved(Library.Item item);

        /** 저장한 영상의 길이와 그림이 준비됐다. */
        void inspected();

        /** 휴대폰 리모컨. act는 toggle, seek(seconds만큼), next, prev, play(목록에서 재생 시작). */
        void control(String act, int seconds);
    }

    private final Context context;
    private final Library library;
    private final Events events;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable load = new Runnable() {
        @Override public void run() {
            handler.removeCallbacks(this);
            handler.postDelayed(this, busy.isEmpty() ? REFRESH_MS : RETRY_MS);
            if (busy.isEmpty()) web.loadUrl(PAGE);
        }
    };
    private WebView web;
    private String busy = "";   // 받는 중인 전송. 화면 스레드에서만 쓴다

    Receiver(Context context, Library library, Events events) {
        this.context = context;
        this.library = library;
        this.events = events;
        open();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void open() {
        try {
            web = new WebView(context);
        } catch (RuntimeException e) {   // 업데이트 중이거나 꺼져 있는 경우
            web = null;
            events.unsupported();
            return;
        }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        String agent = settings.getUserAgentString();
        Matcher version = Pattern.compile("Chrome/(\\d+)").matcher(agent == null ? "" : agent);
        if (version.find() && Integer.parseInt(version.group(1)) < OLDEST_CHROME) {
            web.destroy();
            web = null;
            events.unsupported();
            return;
        }
        settings.setUserAgentString(agent + " WifiLoopApp/1.2");
        web.setWebViewClient(new Client());
        web.addJavascriptInterface(new Bridge(), "LoopApp");
        load.run();
    }

    void answer(String id, boolean accept, boolean always) {
        if (web == null) return;
        web.evaluateJavascript("loopApp.answer(" + JSONObject.quote(id) + "," + accept + "," + always + ")", null);
    }

    /** 재생 상태가 바뀌었다고 알린다. 페이지는 Bridge.state()로 읽어 휴대폰에 보낸다. */
    void changed() {
        if (web != null) web.evaluateJavascript("window.loopApp && loopApp.changed && loopApp.changed()", null);
    }

    void close() {
        handler.removeCallbacksAndMessages(null);
        if (web == null) return;
        web.destroy();
        web = null;
    }

    private void retry() {
        events.offline();
        handler.removeCallbacks(load);
        handler.postDelayed(load, RETRY_MS);
    }

    /** 페이지가 부르는 함수. 다른 스레드에서 오므로 파일 쓰기 말고는 화면 스레드로 넘긴다. */
    private final class Bridge {
        @JavascriptInterface
        public void ready(final String name, final String address, int size, String dots) {
            final Bitmap code = draw(size, dots);
            handler.post(new Runnable() {
                @Override public void run() { events.ready(name, address, code); }
            });
        }

        @JavascriptInterface
        public boolean room(double bytes) {
            return library.room(bytes);
        }

        @JavascriptInterface
        public void ask(final String id, final String text) {
            handler.post(new Runnable() {
                @Override public void run() { events.ask(id, text); }
            });
        }

        @JavascriptInterface
        public boolean write(String job, String base64) {
            try {
                return library.write(job, Base64.decode(base64, Base64.DEFAULT));
            } catch (IllegalArgumentException e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean save(String job, String name) {
            final Library.Item item = library.save(job, name);
            if (item == null) return false;
            handler.post(new Runnable() {
                @Override public void run() { events.saved(item); }
            });
            return true;
        }

        @JavascriptInterface
        public String state() {
            return Standby.state(context);
        }

        @JavascriptInterface
        public void control(final String act, final int seconds) {
            handler.post(new Runnable() {
                @Override public void run() { events.control(act, seconds); }
            });
        }

        @JavascriptInterface
        public void drop(String job) {
            library.drop(job);
        }

        @JavascriptInterface
        public void progress(final String job, final String text, final String status) {
            handler.post(new Runnable() {
                @Override public void run() {
                    boolean going = "active".equals(status);
                    if (going) busy = job;
                    else if (busy.equals(job)) busy = "";
                    events.progress(text, going);
                }
            });
        }
    }

    private static Bitmap draw(int size, String dots) {   // QR 코드. 둘레에 흰 여백 두 칸을 둔다
        if (size < 1 || size > 200 || dots.length() != size * size) return null;
        int full = size + 4;
        int[] pixels = new int[full * full];
        java.util.Arrays.fill(pixels, Color.WHITE);
        for (int i = 0; i < dots.length(); i++) {
            if (dots.charAt(i) == '1') pixels[(i / size + 2) * full + i % size + 2] = Color.BLACK;
        }
        return Bitmap.createBitmap(pixels, full, full, Bitmap.Config.ARGB_8888);
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            Uri uri = Uri.parse(url);
            return !"https".equals(uri.getScheme()) || !HOST.equals(uri.getHost());   // 다른 사이트는 열지 않는다
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) retry();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) retry();
        }

        // API 26부터 불린다. 메모리가 부족해 페이지가 꺼지면 앱까지 꺼지지 않고 다시 연다.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            library.drop(busy);
            busy = "";
            events.ask("", "");
            events.progress("", false);
            handler.removeCallbacks(load);
            view.destroy();
            open();
            return true;
        }
    }
}
