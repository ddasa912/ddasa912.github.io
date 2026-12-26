package io.github.ddasa912.loop;

import android.content.Context;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.util.AtomicFile;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 저장해 둔 영상들. 앱 전용 저장 공간에 두므로 권한이 필요 없고 앱을 지우면 함께 지워진다. */
final class Library {
    private static final long SPARE_BYTES = 200L * 1024 * 1024;
    private static final int THUMB_WIDTH = 320;

    static final class Item {
        final String id, name;
        final long size;
        long millis;
        boolean on = true;     // 반복 재생에 넣을지
        boolean bad;           // 이 기기가 재생하지 못한 영상

        Item(String id, String name, long size) {
            this.id = id;
            this.name = name;
            this.size = size;
        }
    }

    private static final class Incoming {
        final File path;
        final FileOutputStream out;

        Incoming(File path) throws IOException {
            this.path = path;
            out = new FileOutputStream(path);
        }
    }

    private final File folder;
    private final AtomicFile index;
    private final List<Item> items = new ArrayList<>();
    private final Map<String, Incoming> incoming = new HashMap<>();   // 전송 번호별로 받는 중인 파일
    private int next = 1;

    private static Library shared;

    /** 화면과 대기 서비스가 하나를 함께 쓴다. */
    static synchronized Library get(Context context) {
        if (shared == null) shared = new Library(context.getApplicationContext());
        return shared;
    }

    private Library(Context context) {
        folder = new File(context.getFilesDir(), "videos");
        folder.mkdirs();
        index = new AtomicFile(new File(context.getFilesDir(), "list.json"));
        read();
        Set<String> known = new HashSet<>();
        for (Item item : items) {
            known.add(file(item).getName());
            known.add(thumb(item).getName());
        }
        File[] files = folder.listFiles();
        if (files != null) for (File f : files) if (!known.contains(f.getName())) f.delete();   // 받다가 끊긴 조각
    }

    private void read() {
        try {
            JSONObject all = new JSONObject(new String(index.readFully(), "UTF-8"));
            next = all.getInt("next");
            JSONArray list = all.getJSONArray("items");
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.getJSONObject(i);
                Item item = new Item(o.getString("id"), o.getString("name"), o.getLong("size"));
                item.millis = o.optLong("millis");
                item.on = o.optBoolean("on", true);
                item.bad = o.optBoolean("bad");
                if (file(item).isFile()) items.add(item);
            }
        } catch (IOException | JSONException e) {
            // 처음 열었다
        }
    }

    private void store() throws IOException {
        JSONArray list = new JSONArray();
        try {
            for (Item item : items) {
                list.put(new JSONObject().put("id", item.id).put("name", item.name).put("size", item.size)
                        .put("millis", item.millis).put("on", item.on).put("bad", item.bad));
            }
            FileOutputStream out = index.startWrite();
            try {
                out.write(new JSONObject().put("next", next).put("items", list).toString().getBytes("UTF-8"));
                index.finishWrite(out);
            } catch (IOException e) {
                index.failWrite(out);
                throw e;
            }
        } catch (JSONException e) {
            throw new IOException(e);
        }
    }

    private void storeQuietly() {
        try {
            store();
        } catch (IOException e) {
            // 다음에 바뀔 때 다시 쓴다
        }
    }

    File file(Item item) {
        return new File(folder, item.id + ".video");
    }

    File thumb(Item item) {
        return new File(folder, item.id + ".jpg");
    }

    /* ---------- 받기 (WebView의 스레드에서 부른다) ---------- */

    boolean room(double bytes) {
        return folder.getUsableSpace() > bytes + SPARE_BYTES;
    }

    synchronized boolean write(String job, byte[] data) {
        try {
            open(job).out.write(data);
            return true;
        } catch (IOException e) {
            drop(job);
            return false;
        }
    }

    /** 다 받은 파일을 목록 끝에 넣는다. 실패하면 null. */
    synchronized Item save(String job, String name) {
        Incoming in = incoming.remove(job);
        if (in == null) return null;
        Item item = new Item(String.valueOf(next), name, in.path.length());
        try {
            in.out.close();
            if (!in.path.renameTo(file(item))) throw new IOException("rename");
            next++;
            items.add(item);
            store();
            return item;
        } catch (IOException e) {
            items.remove(item);
            in.path.delete();
            file(item).delete();
            return null;
        }
    }

    synchronized void drop(String job) {
        Incoming in = incoming.remove(job);
        if (in == null) return;
        try {
            in.out.close();
        } catch (IOException e) {
            // 지울 파일이다
        }
        in.path.delete();
    }

    private Incoming open(String job) throws IOException {
        Incoming in = incoming.get(job);
        if (in == null) incoming.put(job, in = new Incoming(File.createTempFile("part", null, folder)));
        return in;
    }

    /** 길이와 미리보기 그림을 만든다. 오래 걸리므로 화면 스레드에서 부르지 않는다. */
    void inspect(Item item) {
        MediaMetadataRetriever video = new MediaMetadataRetriever();
        try {
            video.setDataSource(file(item).getPath());
            String millis = video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            Bitmap frame = video.getFrameAtTime();
            if (frame != null) {
                int height = Math.max(1, Math.round((float) THUMB_WIDTH * frame.getHeight() / frame.getWidth()));
                FileOutputStream out = new FileOutputStream(thumb(item));
                try {
                    Bitmap.createScaledBitmap(frame, THUMB_WIDTH, height, true).compress(Bitmap.CompressFormat.JPEG, 80, out);
                } finally {
                    out.close();
                }
            }
            synchronized (this) {
                if (millis != null) item.millis = Long.parseLong(millis);
                if (items.contains(item)) storeQuietly();
                else thumb(item).delete();   // 그사이에 지웠다
            }
        } catch (IOException | RuntimeException e) {
            // 그림 없이 이름만 보여준다
        } finally {
            try {
                video.release();
            } catch (Exception e) {   // API 29부터 IOException을 던진다
                // 무시한다
            }
        }
    }

    /* ---------- 목록 ---------- */

    synchronized List<Item> all() {
        return new ArrayList<>(items);
    }

    /** 번호로 찾는다. 없으면 null. */
    synchronized Item find(String id) {
        for (Item item : items) if (item.id.equals(id)) return item;
        return null;
    }

    /** 반복 재생할 영상들 */
    synchronized List<Item> playable() {
        List<Item> list = new ArrayList<>();
        for (Item item : items) if (item.on && !item.bad) list.add(item);
        return list;
    }

    synchronized void setOn(Item item, boolean on) {
        item.on = on;
        storeQuietly();
    }

    synchronized void setBad(Item item, boolean bad) {
        if (item.bad == bad) return;
        item.bad = bad;
        storeQuietly();
    }

    synchronized void move(Item item, int step) {
        int from = items.indexOf(item), to = from + step;
        if (from < 0 || to < 0 || to >= items.size()) return;
        items.remove(from);
        items.add(to, item);
        storeQuietly();
    }

    synchronized void delete(Item item) {
        if (!items.remove(item)) return;
        storeQuietly();
        file(item).delete();
        thumb(item).delete();
    }
}
