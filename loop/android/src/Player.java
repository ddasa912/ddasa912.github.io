package io.github.ddasa912.loop;

import android.content.Context;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.widget.FrameLayout;

import java.io.File;
import java.io.IOException;

/** 영상 하나를 화면 전체에 재생한다. 다음에 무엇을 틀지는 MainActivity가 정한다. 화면 스레드에서만 쓴다. */
final class Player extends FrameLayout implements SurfaceHolder.Callback {
    private static final long CURTAIN_MS = 1500;
    private static final long SEEK_MS = 3000;   // 이동이 끝났다고 알려 주지 않는 기기도 있다
    private static final int TAIL_MS = 500;

    interface Events {
        void ended();

        void failed();

        /** 재생, 멈춤, 위치가 바뀌었다. */
        void changed();
    }

    private final Events events;
    private final SurfaceView surface;
    private final View curtain;   // 크기가 다른 영상으로 넘어갈 때 앞 영상이 늘어나 보이지 않게 가린다
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable open = new Runnable() {
        @Override public void run() { curtain.setVisibility(GONE); }
    };
    private MediaPlayer player;
    private File file;
    private boolean prepared, paused, loop, sound = true, fill, ready;
    private int width, height, resumeAt;
    private int target;          // 옮겨 가는 중인 위치
    private long seekingUntil;   // 이때까지는 target을 지금 위치로 본다

    Player(Context context, Events events) {
        super(context);
        this.events = events;
        setBackgroundColor(Color.BLACK);
        surface = new SurfaceView(context);
        surface.getHolder().addCallback(this);
        addView(surface, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER));
        curtain = new View(context);
        curtain.setBackgroundColor(Color.BLACK);
        addView(curtain, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    void play(File next) {
        release();
        file = next;
        paused = false;
        resumeAt = 0;
        if (ready) prepare();   // 아니면 surfaceCreated에서 시작한다
    }

    void stop() {
        release();
        file = null;
        width = height = 0;
        handler.removeCallbacks(open);
        curtain.setVisibility(VISIBLE);
    }

    /** 끝나면 처음부터 다시 재생한다. 한 영상만 돌릴 때 끊김 없이 이어진다. */
    void setLoop(boolean on) {
        loop = on;
        if (player != null) player.setLooping(on);
    }

    void setSound(boolean on) {
        sound = on;
        if (player != null) player.setVolume(on ? 1 : 0, on ? 1 : 0);
    }

    void setFill(boolean on) {
        fill = on;
        fit();
    }

    boolean isPaused() {
        return paused;
    }

    void setPaused(boolean on) {
        paused = on;
        if (!prepared) return;
        if (on) player.pause();
        else player.start();
        events.changed();
    }

    /** 지금 위치에서 앞이나 뒤로 옮긴다. 옮기는 중에 또 누르면 옮겨 갈 위치에서 더 간다. */
    void seekBy(int millis) {
        if (!prepared) return;
        int length = player.getDuration();
        target = Math.max(0, position() + millis);
        if (length > 0) target = Math.min(target, Math.max(0, length - TAIL_MS));
        seekingUntil = SystemClock.uptimeMillis() + SEEK_MS;
        seekTo(target);
        events.changed();
    }

    int position() {
        if (!prepared) return resumeAt;
        return SystemClock.uptimeMillis() < seekingUntil ? target : player.getCurrentPosition();
    }

    int length() {
        return prepared ? Math.max(0, player.getDuration()) : 0;
    }

    private void seekTo(int millis) {
        // 그냥 옮기면 앞쪽 키 화면으로 가서, 3초 앞으로 가려다 제자리에 머물 수 있다
        if (Build.VERSION.SDK_INT >= 26) player.seekTo(millis, MediaPlayer.SEEK_CLOSEST);
        else player.seekTo(millis);
    }

    private void prepare() {
        final MediaPlayer p = player = new MediaPlayer();
        p.setOnVideoSizeChangedListener(new MediaPlayer.OnVideoSizeChangedListener() {
            @Override public void onVideoSizeChanged(MediaPlayer mp, int w, int h) {
                if (p != player || w == 0 || h == 0 || (w == width && h == height)) return;
                curtain.setVisibility(VISIBLE);
                width = w;
                height = h;
                fit();
            }
        });
        p.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
            @Override public void onPrepared(MediaPlayer mp) {
                if (p != player) return;
                prepared = true;
                if (resumeAt > 0) seekTo(resumeAt);
                p.start();
                if (paused) p.pause();
                handler.removeCallbacks(open);
                handler.postDelayed(open, CURTAIN_MS);   // 첫 화면을 알려 주지 않는 기기도 있다
                events.changed();
            }
        });
        p.setOnSeekCompleteListener(new MediaPlayer.OnSeekCompleteListener() {
            @Override public void onSeekComplete(MediaPlayer mp) {
                if (p != player) return;
                seekingUntil = 0;
                events.changed();
            }
        });
        p.setOnInfoListener(new MediaPlayer.OnInfoListener() {
            @Override public boolean onInfo(MediaPlayer mp, int what, int extra) {
                if (p == player && what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) open.run();
                return false;
            }
        });
        p.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
            @Override public void onCompletion(MediaPlayer mp) {
                if (p == player) events.ended();
            }
        });
        p.setOnErrorListener(new MediaPlayer.OnErrorListener() {
            @Override public boolean onError(MediaPlayer mp, int what, int extra) {
                if (p == player) fail(what);
                return true;
            }
        });
        try {
            p.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build());
            p.setDataSource(file.getPath());
            p.setDisplay(surface.getHolder());
            p.setLooping(loop);
            p.setVolume(sound ? 1 : 0, sound ? 1 : 0);
            p.prepareAsync();
        } catch (IOException | RuntimeException e) {
            handler.post(new Runnable() {
                @Override public void run() { if (p == player) fail(0); }
            });
        }
    }

    private void fail(int what) {
        if (what == MediaPlayer.MEDIA_ERROR_SERVER_DIED) {   // 영상이 아니라 기기의 재생 기능이 다시 켜진 것
            release();
            handler.postDelayed(new Runnable() {
                @Override public void run() { if (file != null && player == null && ready) prepare(); }
            }, 1000);
            return;
        }
        release();
        events.failed();
    }

    private void release() {
        prepared = false;
        seekingUntil = 0;
        if (player != null) player.release();
        player = null;
    }

    private void fit() {
        if (width == 0 || height == 0 || getWidth() == 0) return;
        double x = (double) getWidth() / width, y = (double) getHeight() / height;
        double scale = fill ? Math.max(x, y) : Math.min(x, y);
        surface.setLayoutParams(new LayoutParams(
                (int) Math.round(width * scale), (int) Math.round(height * scale), Gravity.CENTER));
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        super.onSizeChanged(w, h, oldW, oldH);
        post(new Runnable() {
            @Override public void run() { fit(); }
        });
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        ready = true;
        if (file != null && player == null) prepare();
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int w, int h) {
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {   // 앱이 가려졌다. 돌아오면 보던 데서 잇는다
        ready = false;
        if (prepared) resumeAt = position();
        release();
        curtain.setVisibility(VISIBLE);
    }
}
