package io.github.ddasa912.screen;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.DownloadListener;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 영상을 트는 기기에 설치하는 앱. 사이트의 airplay 페이지를 전체 화면으로 열기만 한다.
 * 주소창과 버튼을 숨기는 일은 페이지가 User-Agent의 WifiScreenApp을 보고 한다.
 * 그래서 화면을 고칠 때는 사이트만 바꾸면 되고 앱을 다시 설치할 필요가 없다.
 */
public class MainActivity extends Activity {
    private static final String HOST = "ddasa912.github.io";
    private static final String PAGE = "https://" + HOST + "/airplay/";
    private static final int OLDEST_CHROME = 93;   // 페이지가 쓰는 Object.hasOwn이 들어온 버전
    private static final long RETRY_MS = 5000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable load = new Runnable() {
        @Override public void run() {
            failed = false;
            web.loadUrl(PAGE);
        }
    };
    private FrameLayout root;
    private WebView web;
    private NativePlayer player;
    private TextView message;
    private WifiManager.MulticastLock multicast;
    private boolean failed;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        useCutout();
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        message = new TextView(this);
        message.setTextColor(Color.WHITE);
        message.setTextSize(20);
        message.setGravity(Gravity.CENTER);
        message.setPadding(48, 48, 48, 48);
        message.setBackgroundColor(Color.BLACK);
        root.addView(message, fill());
        setContentView(root);

        // 아이폰은 자기 주소를 이름(.local)으로 알려 준다. 그 이름을 찾으려면 멀티캐스트를 받아야 한다.
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            multicast = wifi.createMulticastLock("screen");
            multicast.setReferenceCounted(false);
        }
        openPage();
    }

    private static FrameLayout.LayoutParams fill() {
        return new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
    }

    private void openPage() {
        try {
            web = new WebView(this);
        } catch (RuntimeException e) {   // 업데이트 중이거나 꺼져 있는 경우
            askForWebView();
            return;
        }
        web.setBackgroundColor(Color.TRANSPARENT);   // 뒤에 나오는 영상이 비치게 한다
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);   // 소리 있는 영상도 바로 재생
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setTextZoom(100);
        String agent = settings.getUserAgentString();
        settings.setUserAgentString(agent + " WifiScreenApp/1.2");
        web.setWebViewClient(new Client());
        web.setDownloadListener(new DownloadListener() {   // 새 버전 설치 파일은 브라우저가 받는다
            @Override public void onDownloadStart(String url, String agent, String disposition, String type, long length) {
                openOutside(Uri.parse(url));
            }
        });
        player = new NativePlayer(this, root, web);
        web.addJavascriptInterface(player, "NativePlayer");
        root.addView(web, 0, fill());
        web.requestFocus();   // TV 리모컨의 버튼을 페이지가 받는다

        Matcher version = Pattern.compile("Chrome/(\\d+)").matcher(agent);
        if (version.find() && Integer.parseInt(version.group(1)) < OLDEST_CHROME) {
            askForWebView();
            return;
        }
        show("여는 중…");
        load.run();
    }

    private void askForWebView() {
        show("이 기기의 웹 구성요소가 오래됐어요.\n화면을 눌러 'Android System WebView'를 업데이트한 뒤 앱을 다시 열어 주세요.");
        message.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                openOutside(Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview"));
            }
        });
    }

    private void show(String text) {
        message.setText(text);
        message.setVisibility(View.VISIBLE);
    }

    private void retry() {
        failed = true;
        show("인터넷에 연결하지 못했어요.\n와이파이를 확인해 주세요. 연결되면 자동으로 열려요.");
        handler.removeCallbacks(load);
        handler.postDelayed(load, RETRY_MS);
    }

    private void openOutside(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException e) {
            // 열 수 있는 앱이 없으면 그대로 둔다
        }
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {   // Android 6 이하와 예전 WebView
            return outside(Uri.parse(url));
        }

        // API 24. 23용 android.jar에 없어서 @Override를 붙이지 못한다.
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return request.isForMainFrame() && outside(request.getUrl());
        }

        private boolean outside(Uri uri) {   // 'YouTube에서 열기'는 YouTube 앱으로 보낸다
            if ("https".equals(uri.getScheme()) && HOST.equals(uri.getHost())) return false;
            openOutside(uri);
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) retry();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) retry();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!failed) message.setVisibility(View.GONE);
        }

        // API 26. 메모리가 부족해 페이지가 꺼지면 앱까지 꺼지지 않고 다시 연다.
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            player.close();
            root.removeView(view);
            view.destroy();
            openPage();
            return true;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {   // 방향과 확인 버튼은 페이지가 직접 받는다
        String media = mediaKey(event.getKeyCode());
        if (media == null || web == null) return super.dispatchKeyEvent(event);
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            web.evaluateJavascript("window.screenApp && screenApp.media && screenApp.media('" + media + "')", null);
        }
        return true;
    }

    private static String mediaKey(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: return "toggle";
            case KeyEvent.KEYCODE_MEDIA_PLAY: return "play";
            case KeyEvent.KEYCODE_MEDIA_PAUSE: return "pause";
            case KeyEvent.KEYCODE_MEDIA_STOP: return "stop";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return "ahead";
            case KeyEvent.KEYCODE_MEDIA_REWIND: return "rewind";
            default: return null;
        }
    }

    @Override
    public void onBackPressed() {   // 재생 중이면 영상만 끝내고, 기다리는 화면이면 앱을 나간다
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript("!!(window.screenApp && screenApp.back())", new android.webkit.ValueCallback<String>() {
            @Override public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) finish();
            }
        });
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (multicast != null) multicast.acquire();
        if (web != null) web.onResume();
    }

    @Override
    protected void onStop() {
        if (web != null) {
            web.evaluateJavascript("window.screenApp && screenApp.hide()", null);
            web.onPause();
        }
        if (multicast != null && multicast.isHeld()) multicast.release();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (web != null) {
            player.close();
            player.release();
            root.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) hideBars();
    }

    private void hideBars() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    private void useCutout() {   // 카메라 구멍 옆까지 쓴다 (API 28)
        if (Build.VERSION.SDK_INT < 28) return;
        try {
            WindowManager.LayoutParams p = getWindow().getAttributes();
            WindowManager.LayoutParams.class.getField("layoutInDisplayCutoutMode").setInt(p, 1);
            getWindow().setAttributes(p);
        } catch (ReflectiveOperationException e) {
            // 검은 띠가 남을 뿐이다
        }
    }
}
