// SPDX-License-Identifier: AGPL-3.0-only
package net.tina.milkcoo.publicapp;

import android.app.Application;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.util.LinkedHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.SSLException;

/** Main-thread state. One serialized worker, foreground-only polling, no automatic sends. */
public final class Chat extends Application {
    final LinkedHashMap<String, World.Message> messages = new LinkedHashMap<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Runnable next = this::refresh;
    private SessionStore store;
    private Runnable observer;
    private boolean polling, checked;
    private long cursor, waitUntil;
    private int generation, failures;
    int revision;
    World world;
    World.Message pending;
    String status = "正在打开…", draft = "", address = "";
    boolean busy = true, blocked;

    @Override public void onCreate() {
        super.onCreate();
        store = new SessionStore(this);
        io.execute(() -> {
            try {
                World saved = store.load();
                handler.post(() -> connected(saved));
            } catch (Exception error) {
                handler.post(() -> {
                    busy = false;
                    status = "连接已失效，请在电脑上生成新配对码。";
                    show();
                });
            }
        });
    }

    void observe(Runnable callback) {
        observer = callback;
        handler.removeCallbacks(next);
        if (callback != null) {
            show();
            refresh();
        }
    }

    boolean waiting() {
        return waitUntil > SystemClock.elapsedRealtime();
    }

    private void show() {
        if (observer != null) observer.run();
    }

    private void connected(World saved) {
        busy = false;
        world = saved;
        status = saved == null ? "" : "正在同步…";
        show();
        refresh();
    }

    void pair(String code) {
        if (busy || world != null) return;
        String base;
        try { base = World.address(address); }
        catch (Exception invalid) {
            status = "请检查 World 的 HTTPS 地址。";
            show();
            return;
        }
        if (!code.matches("[0-9]{8}")) {
            status = "请输入电脑显示的 8 位数字。";
            show();
            return;
        }
        busy = true;
        status = "正在配对…";
        show();
        io.execute(() -> {
            try {
                World bound = World.pair(base, code);
                store.save(bound);
                handler.post(() -> connected(bound));
            } catch (Exception error) {
                handler.post(() -> {
                    busy = false;
                    status = describe(error, true);
                    show();
                });
            }
        });
    }

    void forget() {
        if (busy || world == null) return;
        generation++;
        busy = true;
        polling = false;
        handler.removeCallbacks(next);
        status = "正在断开…";
        show();
        io.execute(() -> {
            try {
                store.forget();
                handler.post(() -> {
                    messages.clear();
                    pending = null;
                    revision++;
                    failures = 0;
                    cursor = waitUntil = 0;
                    checked = blocked = false;
                    address = draft = "";
                    connected(null);
                });
            } catch (Exception error) {
                handler.post(() -> {
                    busy = false;
                    blocked = true;
                    status = "清除连接失败，请重试。";
                    show();
                });
            }
        });
    }

    void refresh() {
        if (world == null || observer == null || blocked || polling || busy) return;
        handler.removeCallbacks(next);
        polling = true;
        World current = world;
        int session = generation;
        long after = cursor;
        boolean probe = !checked;
        io.execute(() -> {
            try {
                if (probe) current.health();
                World.Page page = current.feed(after);
                handler.post(() -> {
                    if (generation != session) return;
                    polling = false;
                    checked = !page.more;
                    failures = 0;
                    cursor = page.cursor;
                    for (World.Message m : page.messages) {
                        if (pending != null && pending.id.equals(m.id) && m.mine &&
                                pending.text.equals(m.text)) pending = null;
                        if (!m.mine) waitUntil = 0;
                        insert(m);
                    }
                    if (!busy) status = page.more ? "正在同步…" : "已连接";
                    schedule(page.more ? 60 : 3500);
                });
            } catch (Exception error) {
                handler.post(() -> {
                    if (generation != session) return;
                    polling = false;
                    checked = false;
                    failures = Math.min(4, failures + 1);
                    status = describe(error, false);
                    schedule(2000L << failures);
                });
            }
        });
    }

    private void schedule(long delay) {
        show();
        if (observer != null && !busy && !blocked) handler.postDelayed(next, delay);
    }

    private void insert(World.Message m) {
        if (messages.containsKey(m.id)) return;
        messages.put(m.id, m);
        if (messages.size() > 120) messages.remove(messages.keySet().iterator().next());
        revision++;
    }

    void discardPending() {
        if (!busy && pending != null) {
            pending = null;
            show();
        }
    }

    void send() {
        if (busy || blocked || world == null || !checked) return;
        if (pending == null) {
            if (draft.trim().isEmpty()) return;
            pending = World.Message.compose(draft);
            draft = "";
        }
        World current = world;
        World.Message message = pending;
        busy = true;
        status = "正在发送…";
        show();
        io.execute(() -> {
            try {
                current.health();
                current.send(message);
                handler.post(() -> {
                    busy = false;
                    insert(message);
                    pending = null;
                    waitUntil = SystemClock.elapsedRealtime() + 45000;
                    status = "已送达 World";
                    show();
                    refresh();
                });
            } catch (Exception error) {
                handler.post(() -> {
                    busy = false;
                    status = describe(error, false);
                    show();
                    refresh();
                });
            }
        });
    }

    boolean canSend() {
        return checked && !blocked && !busy;
    }

    private String describe(Exception error, boolean pairing) {
        if (error instanceof SSLException) return "安全连接失败，请检查证书和地址。";
        if (error instanceof World.Failure) {
            int code = ((World.Failure) error).status;
            if (code == 401 || code == 403) {
                if (pairing) return "配对码无效或过期，请重新生成。";
                blocked = true;
                return "授权失效，请断开后重新配对。";
            }
            if (code == 429) return "请求较频繁，请稍后再试。";
            if (code == 0 || code == 404 || (code >= 300 && code < 400)) {
                blocked = !pairing;
                return "World 身份或接口不符，请核对地址。";
            }
        }
        return pairing ? "未能配对，请检查连接并使用新配对码。" : "连接中断，稍后自动重连。";
    }
}
