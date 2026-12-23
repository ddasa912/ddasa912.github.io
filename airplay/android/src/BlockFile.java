package io.github.ddasa912.screen;

import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.BitSet;

/** 아직 다 받지 못한 영상 파일. 없는 부분을 읽으면 달라고 하고 올 때까지 기다린다. */
final class BlockFile implements Closeable {
    static final int BLOCK = 1024 * 1024;   // airplay/index.html의 BLOCK과 같아야 한다
    private static final long ASK_AGAIN_MS = 3000;

    interface Wanted {
        void block(int index);
    }

    final long size;
    private final File path;
    private final RandomAccessFile file;
    private final BitSet have = new BitSet();
    private final Wanted wanted;
    private boolean closed;

    BlockFile(File path, long size, Wanted wanted) throws IOException {
        this.path = path;
        this.size = size;
        this.wanted = wanted;
        file = new RandomAccessFile(path, "rw");
        file.setLength(0);
    }

    synchronized void write(int index, byte[] data) throws IOException {
        long at = (long) index * BLOCK;
        if (closed || index < 0 || at >= size || data.length != Math.min(BLOCK, size - at)) return;
        file.seek(at);
        file.write(data);
        have.set(index);
        notifyAll();
    }

    /** 읽은 바이트 수. 끝이거나 닫혔으면 -1. */
    synchronized int read(long at, byte[] buffer, int offset, int length) throws IOException {
        if (at < 0 || at >= size) return -1;
        if (length == 0) return 0;
        int index = (int) (at / BLOCK);
        while (!closed && !have.get(index)) {
            wanted.block(index);
            try {
                wait(ASK_AGAIN_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return -1;
            }
        }
        if (closed) return -1;
        long end = Math.min((long) have.nextClearBit(index) * BLOCK, size);   // 이어서 받아 둔 데까지
        file.seek(at);
        return file.read(buffer, offset, (int) Math.min(length, end - at));
    }

    @Override
    public synchronized void close() {
        if (closed) return;
        closed = true;
        notifyAll();
        try {
            file.close();
        } catch (IOException e) {
            // 지울 파일이다
        }
        path.delete();
    }
}
