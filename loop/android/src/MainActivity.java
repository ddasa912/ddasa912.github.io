package io.github.ddasa912.loop;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * 받아 둔 영상을 화면보호기처럼 전체 화면으로 계속 돌려 재생하는 TV 앱.
 * 저장한 영상이 있으면 열자마자 재생하고, 뒤로 버튼을 누르면 목록이 나온다.
 * 재생은 TV 리모컨과 휴대폰 페이지(control)로 조절한다.
 * 재생과 목록은 인터넷 없이 되고, 받기는 이 화면을 닫아도 뒤에서 계속된다(Standby).
 */
public class MainActivity extends Activity implements Player.Events, Receiver.Events {
    private static final int BACK = 0xff0d1815, PANEL = 0xff16241f, DEEP = 0xff1d5447;
    private static final int INK = 0xffe6f0ec, SOFT = 0xff9bb0a8, MARK = 0xffffd23f, ON_MARK = 0xff2a2100, BAD = 0xffff9280;
    private static final long NOTICE_MS = 5000, TICK_MS = 250;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable hideNotice = new Runnable() {
        @Override public void run() { notice.setVisibility(View.GONE); }
    };
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            drawBar();
            handler.postDelayed(this, TICK_MS);
        }
    };
    private final Runnable hideBar = new Runnable() {
        @Override public void run() { closeBar(); }
    };
    private SharedPreferences settings;
    private Library library;

    private FrameLayout root;
    private Player player;
    private LinearLayout panel;
    private LinearLayout list;
    private TextView notice;
    private LinearLayout bar;       // 조절할 때 잠깐 나오는 재생 위치
    private TextView barState, barTime;
    private ProgressBar barLine;
    private AlertDialog asking;

    private Library.Item current;   // 재생 중인 영상. 목록 화면이면 null
    private Library.Item only;      // 이 영상만 반복
    private String myName, address;
    private Bitmap code;
    private String trouble = "";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        useCutout();
        settings = Standby.settings(this);
        library = Library.get(this);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        player = new Player(this, this);
        player.setSound(settings.getBoolean("sound", true));
        player.setFill(settings.getBoolean("fill", false));
        player.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { showList(); }
        });
        root.addView(player, fill());
        panel = new LinearLayout(this);
        panel.setBackgroundColor(BACK);
        root.addView(panel, fill());
        notice = text("", 16, INK);
        notice.setBackground(round(0xee16241f, 10));
        notice.setPadding(dp(18), dp(10), dp(18), dp(10));
        notice.setVisibility(View.GONE);
        root.addView(notice, edge(Gravity.BOTTOM));
        bar = bar();
        FrameLayout.LayoutParams low = edge(Gravity.BOTTOM);
        low.width = FrameLayout.LayoutParams.MATCH_PARENT;
        root.addView(bar, low);
        setContentView(root);

        // 안드로이드 13부터 이 권한이 없으면 화면을 닫은 동안 받은 것을 짧은 글로도 알리지 못한다.
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 0);
        }
        showList();
        play(library.find(getIntent().getStringExtra(Standby.PLAY)));
    }

    @Override
    protected void onNewIntent(Intent intent) {   // 뒤에서 받은 영상을 틀러 왔다
        super.onNewIntent(intent);
        Library.Item item = library.find(intent.getStringExtra(Standby.PLAY));
        if (item == null) return;
        only = null;
        play(item);
    }

    /* ---------- 반복 재생 ---------- */

    /** item부터 재생한다. null이면 목록의 처음부터. 재생할 것이 없으면 목록에 그대로 있는다. */
    private void play(Library.Item item) {
        List<Library.Item> items = library.playable();
        if (item == null) {
            if (items.isEmpty()) return;
            item = items.get(0);
        }
        boolean starting = current == null;
        current = item;
        panel.setVisibility(View.GONE);
        player.setVisibility(View.VISIBLE);
        notice.setLayoutParams(edge(Gravity.TOP));   // 아래에는 재생 위치가 나온다
        setLoop();
        player.play(library.file(item));
        if (starting) showBar("재생");
        changed();
    }

    private void setLoop() {
        List<Library.Item> items = library.playable();
        player.setLoop(only != null || (items.size() == 1 && items.get(0) == current));
    }

    private void step(int step) {
        if (only != null) {
            play(only);
            return;
        }
        List<Library.Item> items = library.playable(), all = library.all();
        if (items.isEmpty()) {
            showList();
            return;
        }
        int at = all.indexOf(current);
        for (int i = 1, n = all.size(); i <= n; i++) {
            Library.Item next = all.get(((at + i * step) % n + n) % n);
            if (items.contains(next)) {
                play(next);
                return;
            }
        }
    }

    @Override
    public void ended() {
        step(1);
    }

    @Override
    public void changed() {
        boolean playing = current != null;
        Standby.report(new Standby.Status(playing, playing && player.isPaused(), playing ? library.playable().indexOf(current) + 1 : 0,
                playing ? player.position() : 0, playing ? player.length() : 0));
        if (playing && bar.getVisibility() == View.VISIBLE) drawBar();
    }

    @Override
    public void failed() {
        if (current == null) return;
        library.setBad(current, true);
        notice("이 기기에서 재생할 수 없는 영상이에요: " + current.name, false);
        only = null;
        step(1);
    }

    private void showList() {
        Library.Item last = current;
        current = null;
        only = null;
        player.stop();
        player.setVisibility(View.GONE);
        notice.setVisibility(View.GONE);
        notice.setLayoutParams(edge(Gravity.BOTTOM));
        closeBar();
        panel.setVisibility(View.VISIBLE);
        build();
        focus(last);
        changed();
    }

    /* ---------- 재생 조절 ---------- */

    /** 휴대폰 페이지가 보낸 것. TV 리모컨도 같은 함수를 쓴다. */
    @Override
    public void control(String act, int seconds) {
        if (current == null) {
            if ("play".equals(act)) play(null);
            return;
        }
        switch (act) {
            case "toggle":
                pause(!player.isPaused());
                break;
            case "seek":
                player.seekBy(seconds * 1000);
                showBar(Math.abs(seconds) + (seconds < 0 ? "초 뒤로" : "초 앞으로"));
                break;
            case "next":
            case "prev":
                step("next".equals(act) ? 1 : -1);
                showBar("next".equals(act) ? "다음 영상" : "이전 영상");
                break;
            default:
        }
    }

    private void pause(boolean pause) {
        player.setPaused(pause);
        showBar(pause ? "일시정지" : "재생");
    }

    private LinearLayout bar() {
        LinearLayout box = column();
        box.setBackground(round(0xee16241f, 12));
        box.setPadding(dp(20), dp(12), dp(20), dp(12));
        LinearLayout line = new LinearLayout(this);
        line.setGravity(Gravity.CENTER_VERTICAL);
        barState = text("", 16, INK, true);
        barState.setMinWidth(dp(96));
        line.addView(barState);
        barLine = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        barLine.setMax(1000);
        barLine.setProgressTintList(ColorStateList.valueOf(MARK));
        barLine.setProgressBackgroundTintList(ColorStateList.valueOf(SOFT));
        line.addView(barLine, new LinearLayout.LayoutParams(0, dp(14), 1));
        barTime = text("", 15, INK);
        barTime.setPadding(dp(16), 0, 0, 0);
        line.addView(barTime);
        box.addView(line);
        box.addView(space(6));
        box.addView(text("확인: 재생/일시정지   ◀ ▶: 3초 이동   ▲ ▼: 10초 앞/뒤   뒤로: 목록", 13, SOFT));
        box.setVisibility(View.GONE);
        return box;
    }

    private void showBar(String state) {
        if (current == null) return;
        barState.setText(state);
        bar.setVisibility(View.VISIBLE);
        handler.removeCallbacks(tick);
        tick.run();
        handler.removeCallbacks(hideBar);
        handler.postDelayed(hideBar, NOTICE_MS);
    }

    private void closeBar() {
        bar.setVisibility(View.GONE);
        handler.removeCallbacks(tick);
        handler.removeCallbacks(hideBar);
    }

    private void drawBar() {
        int at = player.position(), length = player.length();
        barLine.setProgress(length > 0 ? (int) (1000L * at / length) : 0);
        barTime.setText(length > 0 ? clock(at) + " / " + clock(length) : "");
    }

    /* ---------- 목록 화면 ---------- */

    private void build() {
        panel.removeAllViews();
        boolean wide = getResources().getConfiguration().orientation != Configuration.ORIENTATION_PORTRAIT;
        panel.setOrientation(wide ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        panel.setPadding(dp(40), dp(28), dp(40), dp(28));

        LinearLayout side = column();
        side.addView(text("반복 재생", 24, INK, true));
        side.addView(space(10));
        if (!trouble.isEmpty()) {
            side.addView(text(trouble, 15, BAD));
        } else if (myName == null) {
            side.addView(text("영상을 받을 준비를 하고 있어요…", 15, SOFT));
        } else {
            LinearLayout how = new LinearLayout(this);
            how.setGravity(Gravity.CENTER_VERTICAL);
            if (code != null) {
                ImageView qr = new ImageView(this);
                BitmapDrawable sharp = new BitmapDrawable(getResources(), code);
                sharp.setFilterBitmap(false);
                qr.setImageDrawable(sharp);
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(112), dp(112));
                p.setMarginEnd(dp(14));
                how.addView(qr, p);
            }
            how.addView(text("휴대폰 카메라로 찍어 연 페이지에서 ‘" + myName + "’을 누르고 영상을 고르세요.", 14, INK),
                    new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            side.addView(how);
            side.addView(space(6));
            side.addView(text(address, 12, SOFT));
            side.addView(space(6));
            side.addView(text("한 번 찍은 휴대폰에서는 와이파이가 달라도 이 TV가 목록에 나와요.", 13, SOFT));
        }
        side.addView(space(14));
        final List<Library.Item> items = library.all();
        if (!library.playable().isEmpty()) {
            side.addView(button("전체 반복 재생", true, new View.OnClickListener() {
                @Override public void onClick(View v) { play(null); }
            }));
        }
        side.addView(toggle("소리", "sound", true, "켜짐", "꺼짐"));
        side.addView(toggle("화면 맞춤", "fill", false, "꽉 채우기", "전체 보기"));
        side.addView(toggle("앱을 닫아도 받기", "standby", true, "켜짐", "꺼짐"));
        if (!Standby.canOpen(this)) {
            side.addView(button("받으면 바로 화면에 띄우기", false, new View.OnClickListener() {
                @Override public void onClick(View v) { allowOpen(); }
            }));
        }

        list = column();
        list.setPadding(dp(4), dp(4), dp(4), dp(4));
        if (items.isEmpty()) {
            TextView empty = text("아직 저장한 영상이 없어요.\n영상을 보내면 여기에 저장되고 바로 반복 재생돼요.", 16, SOFT);
            empty.setPadding(dp(12), dp(24), dp(12), dp(24));
            list.addView(empty);
        }
        for (Library.Item item : items) list.addView(row(item));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(list);
        if (wide) {
            ScrollView left = new ScrollView(this);   // 글자를 크게 쓰는 기기에서도 버튼까지 닿게 한다
            left.addView(side);
            panel.addView(left, new LinearLayout.LayoutParams(dp(330), LinearLayout.LayoutParams.MATCH_PARENT));
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1);
            p.setMarginStart(dp(28));
            panel.addView(scroll, p);
        } else {
            panel.addView(side, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1);
            p.topMargin = dp(16);
            panel.addView(scroll, p);
        }
    }

    private View row(final Library.Item item) {
        LinearLayout row = new LinearLayout(this);
        row.setTag(item);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(8), dp(8), dp(14), dp(8));
        row.setBackground(focusable(PANEL, 12));
        row.setFocusable(true);
        row.setClickable(true);
        ImageView picture = new ImageView(this);
        picture.setBackgroundColor(Color.BLACK);
        picture.setScaleType(ImageView.ScaleType.CENTER_CROP);
        picture.setImageBitmap(BitmapFactory.decodeFile(library.thumb(item).getPath()));
        row.addView(picture, new LinearLayout.LayoutParams(dp(96), dp(54)));
        LinearLayout words = column();
        TextView name = text(item.name, 16, INK, true);
        name.setMaxLines(1);
        name.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        words.addView(name);
        String about = (item.millis > 0 ? time(item.millis) + " · " : "") + size(item.size);
        if (item.bad) about = "이 기기에서 재생할 수 없음 · " + about;
        else if (!item.on) about = "반복에서 뺌 · " + about;
        words.addView(text(about, 13, item.bad ? BAD : SOFT));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        p.setMarginStart(dp(14));
        row.addView(words, p);
        if (!item.on || item.bad) {
            picture.setAlpha(.35f);
            name.setTextColor(SOFT);
        }
        row.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { menu(item); }
        });
        row.setLayoutParams(below());
        return row;
    }

    private void menu(final Library.Item item) {
        final List<Library.Item> all = library.all();
        final int at = all.indexOf(item);
        if (at < 0) return;
        final List<String> names = new ArrayList<>();
        final List<Runnable> acts = new ArrayList<>();
        names.add("이 영상부터 재생");
        acts.add(new Runnable() {
            @Override public void run() {
                library.setBad(item, false);
                library.setOn(item, true);
                play(item);
            }
        });
        names.add("이 영상만 반복");
        acts.add(new Runnable() {
            @Override public void run() {
                library.setBad(item, false);
                only = item;
                play(item);
            }
        });
        names.add(item.on ? "반복에서 빼기" : "반복에 넣기");
        acts.add(new Runnable() {
            @Override public void run() { library.setOn(item, !item.on); refresh(item); }
        });
        if (at > 0) {
            names.add("위로 옮기기");
            acts.add(new Runnable() {
                @Override public void run() { library.move(item, -1); refresh(item); }
            });
        }
        if (at < all.size() - 1) {
            names.add("아래로 옮기기");
            acts.add(new Runnable() {
                @Override public void run() { library.move(item, 1); refresh(item); }
            });
        }
        names.add("지우기");
        acts.add(new Runnable() {
            @Override public void run() { confirmDelete(item, all.size() > 1 ? all.get(at > 0 ? at - 1 : 1) : null); }
        });
        new AlertDialog.Builder(this).setTitle(item.name)
                .setItems(names.toArray(new String[0]), new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) { acts.get(which).run(); }
                }).show();
    }

    private void confirmDelete(final Library.Item item, final Library.Item neighbor) {
        new AlertDialog.Builder(this).setTitle("이 영상을 지울까요?").setMessage(item.name)
                .setNegativeButton("취소", null)
                .setPositiveButton("지우기", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        library.delete(item);
                        refresh(neighbor);
                    }
                }).show();
    }

    /** 목록이 보이는 중이면 다시 그리고 하던 자리에 초점을 둔다. */
    private void refresh(Library.Item focus) {
        if (current != null) return;
        build();
        focus(focus);
    }

    private void refresh() {
        View at = panel.findFocus();
        refresh(at != null && at.getTag() instanceof Library.Item ? (Library.Item) at.getTag() : null);
    }

    private void focus(Library.Item item) {
        View view = item == null ? null : list.findViewWithTag(item);
        if (view == null || !view.requestFocus()) panel.requestFocus();
    }

    private void allowOpen() {
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            Toast.makeText(this, "‘반복 재생’을 찾아 허용으로 바꿔 주세요.", Toast.LENGTH_LONG).show();
        } catch (ActivityNotFoundException | SecurityException e) {
            notice("이 TV에는 이 설정이 없어요. 받은 영상은 앱을 열면 재생돼요.", false);
        }
    }

    private View toggle(final String label, final String key, final boolean normal, final String on, final String off) {
        boolean now = settings.getBoolean(key, normal);
        final TextView view = button(label + ": " + (now ? on : off), false, null);
        view.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                boolean next = !settings.getBoolean(key, normal);
                settings.edit().putBoolean(key, next).apply();
                view.setText(label + ": " + (next ? on : off));
                player.setSound(settings.getBoolean("sound", true));
                player.setFill(settings.getBoolean("fill", false));
            }
        });
        return view;
    }

    /* ---------- 받기 ---------- */

    @Override
    public void ready(String name, String where, Bitmap qr) {
        myName = name;
        address = where;
        code = qr;
        trouble = "";
        refresh();
    }

    @Override
    public void offline() {
        String text = "인터넷에 연결하지 못해 영상을 받을 수 없어요. 와이파이를 확인해 주세요. 저장한 영상은 재생할 수 있어요.";
        if (text.equals(trouble)) return;
        trouble = text;
        refresh();
    }

    @Override
    public void unsupported() {
        trouble = "영상을 받으려면 Play 스토어에서 ‘Android System WebView’를 업데이트한 뒤 앱을 다시 열어 주세요.";
        refresh();
    }

    @Override
    public void ask(final String id, String text) {
        if (asking != null) asking.dismiss();
        asking = null;
        if (id.isEmpty() || isFinishing()) return;
        asking = new AlertDialog.Builder(this).setTitle(text)
                .setMessage("‘항상 받기’를 누르면 이 휴대폰에서 보내는 영상은 다음부터 묻지 않고 받아요.")
                .setPositiveButton("받기", reply(id, true, false))
                .setNeutralButton("항상 받기", reply(id, true, true))
                .setNegativeButton("거절", reply(id, false, false))
                .setOnCancelListener(new DialogInterface.OnCancelListener() {
                    @Override public void onCancel(DialogInterface d) { Standby.answer(id, false, false); }
                }).create();
        asking.setCanceledOnTouchOutside(false);
        asking.show();
        asking.getButton(DialogInterface.BUTTON_POSITIVE).requestFocus();
    }

    private DialogInterface.OnClickListener reply(final String id, final boolean accept, final boolean always) {
        return new DialogInterface.OnClickListener() {
            @Override public void onClick(DialogInterface d, int which) { Standby.answer(id, accept, always); }
        };
    }

    @Override
    public void progress(String text, boolean going) {
        if (text.isEmpty()) notice.setVisibility(View.GONE);
        else notice(text, going);
    }

    @Override
    public void saved(Library.Item item) {
        if (library.all().size() == 1) play(item);   // 첫 영상이면 바로 재생을 시작한다
        else if (current != null) setLoop();         // 한 영상만 돌고 있었다면 이제 새 영상으로 넘어가게 한다
        else refresh();
    }

    @Override
    public void inspected() {
        refresh();
    }

    private void notice(String text, boolean stay) {
        handler.removeCallbacks(hideNotice);
        if (!TextUtils.equals(text, notice.getText())) notice.setText(text);
        notice.setVisibility(View.VISIBLE);
        if (!stay) handler.postDelayed(hideNotice, NOTICE_MS);
    }

    /* ---------- 리모컨과 앱 상태 ---------- */

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (current == null) return super.dispatchKeyEvent(event);
        boolean first = event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0;
        switch (event.getKeyCode()) {
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_BUTTON_A:
            case KeyEvent.KEYCODE_SPACE:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                if (first) control("toggle", 0);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                if (first) pause(event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_PAUSE);
                return true;
            case KeyEvent.KEYCODE_MENU:
            case KeyEvent.KEYCODE_BACK:   // 뗄 때 바꿔야 같은 누름이 목록의 버튼까지 누르지 않는다
                if (event.getAction() == KeyEvent.ACTION_UP) showList();
                return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return seek(event, 3);
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return seek(event, -3);
            case KeyEvent.KEYCODE_DPAD_UP:
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
            case KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD:
                return seek(event, 10);
            case KeyEvent.KEYCODE_DPAD_DOWN:
            case KeyEvent.KEYCODE_MEDIA_REWIND:
            case KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD:
                return seek(event, -10);
            case KeyEvent.KEYCODE_MEDIA_NEXT:
            case KeyEvent.KEYCODE_CHANNEL_UP:
                if (first) control("next", 0);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
            case KeyEvent.KEYCODE_CHANNEL_DOWN:
                if (first) control("prev", 0);
                return true;
            case KeyEvent.KEYCODE_MEDIA_STOP:
                if (first) showList();
                return true;
            default:
                return super.dispatchKeyEvent(event);
        }
    }

    private boolean seek(KeyEvent event, int seconds) {   // 누르고 있으면 천천히 이어서 옮긴다
        if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() % 6 == 0) control("seek", seconds);
        return true;
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        refresh();
    }

    @Override
    protected void onStart() {
        super.onStart();
        Standby.attach(this, this);
        changed();
        refresh();   // 닫아 둔 사이에 받은 영상과 바뀐 권한을 보여 준다
    }

    @Override
    protected void onStop() {
        Standby.detach(this, this);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (asking != null) asking.dismiss();
        player.stop();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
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

    /* ---------- 화면 부품 ---------- */

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static FrameLayout.LayoutParams fill() {
        return new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
    }

    /** 화면 위나 아래 가장자리의 가운데 */
    private FrameLayout.LayoutParams edge(int side) {
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT, side | Gravity.CENTER_HORIZONTAL);
        at.setMargins(dp(32), dp(28), dp(32), dp(28));
        return at;
    }

    private LinearLayout.LayoutParams below() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.bottomMargin = dp(8);
        return p;
    }

    private LinearLayout column() {
        LinearLayout view = new LinearLayout(this);
        view.setOrientation(LinearLayout.VERTICAL);
        return view;
    }

    private View space(int height) {
        View view = new View(this);
        view.setLayoutParams(new LinearLayout.LayoutParams(1, dp(height)));
        return view;
    }

    private TextView text(String words, int size, int color) {
        return text(words, size, color, false);
    }

    private TextView text(String words, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(words);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private TextView button(String words, boolean main, View.OnClickListener act) {
        TextView view = text(words, 16, main ? ON_MARK : INK, true);
        view.setGravity(Gravity.CENTER_VERTICAL);
        view.setMinHeight(dp(46));
        view.setPadding(dp(16), dp(8), dp(16), dp(8));
        view.setBackground(focusable(main ? MARK : DEEP, 10));
        view.setFocusable(true);
        view.setOnClickListener(act);
        view.setLayoutParams(below());
        return view;
    }

    private GradientDrawable round(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    /** 리모컨의 초점이 있으면 테두리를 두른다. */
    private Drawable focusable(int color, int radius) {
        GradientDrawable on = round(color, radius);
        on.setStroke(dp(3), color == MARK ? Color.WHITE : MARK);
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, on);
        states.addState(new int[]{android.R.attr.state_pressed}, on);
        states.addState(new int[0], round(color, radius));
        return states;
    }

    private static String time(long millis) {
        return clock(Math.round(millis / 1000.0) * 1000);
    }

    private static String clock(long millis) {
        long s = millis / 1000;
        return s >= 3600 ? String.format(Locale.US, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
                : String.format(Locale.US, "%d:%02d", s / 60, s % 60);
    }

    private static String size(long bytes) {
        double mb = bytes / 1048576.0;
        return mb >= 1024 ? String.format(Locale.US, "%.1fGB", mb / 1024) : String.format(Locale.US, mb >= 10 ? "%.0fMB" : "%.1fMB", mb);
    }
}
