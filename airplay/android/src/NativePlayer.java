package io.github.ddasa912.screen;

import android.app.Activity;
import android.media.AudioAttributes;
import android.media.MediaDataSource;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.util.Base64;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;

/**
 * 안드로이드 기본 플레이어. WebView 안의 영상은 TV에서 화면을 절반쯤 놓쳐서, 영상만 따로 재생한다.
 * 영상은 투명하게 만든 페이지의 뒤(SurfaceView)에 나온다. 언제 재생할지는 페이지가 정한다.
 * 페이지에서는 window.NativePlayer로 부르고, 생긴 일은 screenApp.event(id, 이름, 값)으로 알린다.
 * 페이지가 부르는 함수는 다른 스레드에서 오므로 받아 적기(write) 말고는 모두 화면 스레드로 넘긴다.
 */
final class NativePlayer implements SurfaceHolder.Callback {
    private static final long SPARE_BYTES = 100L * 1024 * 1024;

    private final Activity activity;
    private final FrameLayout root;
    private final WebView web;
    private final File cache;

    private volatile String id = "";
    private volatile BlockFile file;
    private volatile String state = "{}";
    // 아래는 화면 스레드에서만 쓴다
    private String link;
    private SurfaceView surface;
    private MediaPlayer player;
    private boolean prepared;
    private int width, height;

    NativePlayer(Activity activity, FrameLayout root, WebView web) {
        this.activity = activity;
        this.root = root;
        this.web = web;
        cache = new File(activity.getCacheDir(), "playing");
        cache.delete();
        root.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            @Override public void onLayoutChange(View v, int l, int t, int r, int b, int ol, int ot, int or, int ob) {
                if (r - l != or - ol || b - t != ob - ot) v.post(new Runnable() {
                    @Override public void run() { fit(); }
                });
            }
        });
    }

    /* ---------- 페이지가 부르는 함수 ---------- */

    /** 파일을 받을 준비. 저장할 자리가 없으면 false이고 페이지가 직접 재생한다. */
    @JavascriptInterface
    public synchronized boolean open(final String newId, double size) {
        close();
        if (!(size > 0) || cache.getParentFile().getUsableSpace() < size + SPARE_BYTES) return false;
        try {
            file = new BlockFile(cache, (long) size, new BlockFile.Wanted() {
                @Override public void block(int index) { tell(newId, "need", index); }
            });
        } catch (IOException e) {
            return false;
        }
        id = newId;
        return true;
    }

    @JavascriptInterface
    public void write(String forId, int index, String base64) {
        BlockFile f = file;
        if (f == null || !forId.equals(id)) return;
        try {
            f.write(index, Base64.decode(base64, Base64.DEFAULT));
        } catch (IOException | IllegalArgumentException e) {
            tell(forId, "error", 0);
        }
    }

    /** 받는 중인 파일(url이 빈 문자열) 또는 주소의 영상을 준비한다. */
    @JavascriptInterface
    public synchronized void start(final String forId, final String url) {
        if (!url.isEmpty()) {
            if (!url.startsWith("https://")) return;
            close();
            id = forId;
        }
        onScreen(forId, new Runnable() {
            @Override public void run() {
                link = url.isEmpty() ? null : url;
                surface = new SurfaceView(activity);
                surface.getHolder().addCallback(NativePlayer.this);
                root.addView(surface, 0, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));
            }
        });
    }

    @JavascriptInterface
    public void play() {
        onScreen(id, new Runnable() {
            @Override public void run() { if (prepared) player.start(); refresh(); }
        });
    }

    @JavascriptInterface
    public void pause() {
        onScreen(id, new Runnable() {
            @Override public void run() { if (prepared && player.isPlaying()) player.pause(); refresh(); }
        });
    }

    @JavascriptInterface
    public void seek(final double seconds) {
        onScreen(id, new Runnable() {
            @Override public void run() {
                if (prepared) player.seekTo((int) Math.max(0, Math.min(seconds * 1000, player.getDuration())));
            }
        });
    }

    @JavascriptInterface
    public void volume(final double percent) {
        onScreen(id, new Runnable() {
            @Override public void run() {
                float v = (float) Math.max(0, Math.min(1, percent / 100));
                if (player != null) player.setVolume(v, v);
            }
        });
    }

    /** 마지막으로 본 상태. 부를 때마다 다음 상태를 미리 읽어 둔다. */
    @JavascriptInterface
    public String state() {
        onScreen(id, new Runnable() {
            @Override public void run() { refresh(); }
        });
        return state;
    }

    @JavascriptInterface
    public synchronized void close() {
        id = "";
        state = "{}";
        final BlockFile f = file;
        file = null;
        if (f != null) f.close();   // 기다리던 읽기를 먼저 풀어야 플레이어가 멈춘다
        activity.runOnUiThread(new Runnable() {
            @Override public void run() { if (id.isEmpty() || surface != null) release(); }
        });
    }

    /* ---------- 화면 스레드 ---------- */

    private void onScreen(final String forId, final Runnable work) {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (forId.isEmpty() || !forId.equals(id)) return;
                try {
                    work.run();
                } catch (IllegalStateException e) {
                    tell(forId, "error", 0);
                }
            }
        });
    }

    private void tell(final String forId, final String what, final int value) {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (!forId.equals(id)) return;
                web.evaluateJavascript("window.screenApp && screenApp.event && screenApp.event("
                        + JSONObject.quote(forId) + ",'" + what + "'," + value + ")", null);
            }
        });
    }

    void release() {
        prepared = false;
        width = height = 0;
        if (player != null) player.release();
        player = null;
        if (surface != null) root.removeView(surface);
        surface = null;
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        if (surface == null || holder != surface.getHolder()) return;
        if (player != null) {   // 앱이 가려졌다가 돌아왔다
            player.setDisplay(holder);
            return;
        }
        final String now = id;
        player = new MediaPlayer();
        try {
            player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build());
            listen(now);
            if (link != null) {
                player.setDataSource(activity, Uri.parse(link));
            } else {
                BlockFile f = file;
                if (f == null) return;
                player.setDataSource(new Source(f));
            }
            player.setDisplay(holder);
            player.prepareAsync();
        } catch (IOException | RuntimeException e) {
            tell(now, "error", 0);
        }
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int w, int h) {
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        if (player != null && surface != null && holder == surface.getHolder()) player.setDisplay(null);
    }

    private void listen(final String now) {
        player.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
            @Override public void onPrepared(MediaPlayer p) {
                if (p != player) return;
                prepared = true;
                refresh();
                tell(now, "ready", 0);
            }
        });
        player.setOnVideoSizeChangedListener(new MediaPlayer.OnVideoSizeChangedListener() {
            @Override public void onVideoSizeChanged(MediaPlayer p, int w, int h) {
                if (p != player) return;
                width = w;
                height = h;
                fit();
            }
        });
        player.setOnInfoListener(new MediaPlayer.OnInfoListener() {
            @Override public boolean onInfo(MediaPlayer p, int what, int extra) {
                if (p == player && what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) tell(now, "shown", 0);
                return false;
            }
        });
        player.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
            @Override public void onCompletion(MediaPlayer p) {
                if (p == player) tell(now, "ended", 0);
            }
        });
        player.setOnErrorListener(new MediaPlayer.OnErrorListener() {
            @Override public boolean onError(MediaPlayer p, int what, int extra) {
                if (p == player) {
                    prepared = false;
                    tell(now, "error", what);
                }
                return true;
            }
        });
    }

    private void fit() {   // 비율을 지키며 화면에 꽉 채운다
        if (surface == null || width == 0 || height == 0 || root.getWidth() == 0) return;
        double scale = Math.min((double) root.getWidth() / width, (double) root.getHeight() / height);
        surface.setLayoutParams(new FrameLayout.LayoutParams(
                (int) Math.round(width * scale), (int) Math.round(height * scale), Gravity.CENTER));
    }

    private void refresh() {
        if (!prepared) return;
        try {
            JSONObject o = new JSONObject();
            o.put("at", player.getCurrentPosition() / 1000.0);
            o.put("len", Math.max(0, player.getDuration()) / 1000.0);
            o.put("w", width);
            o.put("h", height);
            if (Build.VERSION.SDK_INT >= 26) {
                try {   // API 26의 getMetrics. 놓친 화면 수를 알려 준다
                    PersistableBundle m = (PersistableBundle) MediaPlayer.class.getMethod("getMetrics").invoke(player);
                    if (m != null) {
                        o.put("frames", m.getLong("android.media.mediaplayer.frames", 0));
                        o.put("dropped", m.getLong("android.media.mediaplayer.dropped", 0));
                    }
                } catch (ReflectiveOperationException e) {
                    // 진단 숫자만 빠진다
                }
            }
            state = o.toString();
        } catch (JSONException e) {
            // 숫자만 넣으므로 생기지 않는다
        }
    }

    private static final class Source extends MediaDataSource {
        private final BlockFile file;

        Source(BlockFile file) {
            this.file = file;
        }

        @Override
        public int readAt(long position, byte[] buffer, int offset, int size) throws IOException {
            return file.read(position, buffer, offset, size);
        }

        @Override
        public long getSize() {
            return file.size;
        }

        @Override
        public void close() {
            // 파일은 NativePlayer.close()가 닫는다
        }
    }
}
