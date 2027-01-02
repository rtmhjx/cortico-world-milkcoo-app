// SPDX-License-Identifier: AGPL-3.0-only
package net.tina.milkcoo.publicapp;

import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import android.widget.EditText;
import android.widget.ListView;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import android.os.Looper;
import java.util.UUID;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk={31,35},application=Chat.class, qualifiers="w360dp-h740dp")
public class ActivityTest {
    static View find(View v, String text) {
        if (v instanceof TextView) {
            TextView t = (TextView)v;
            if (text.contentEquals(t.getText()) || text.equals(t.getHint())) return t;
        }
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup)v;
            for (int i = 0; i < g.getChildCount(); ++i) {
                View target = find(g.getChildAt(i), text);
                if (target != null) return target;
            }
        }
        return null;
    }

    @Test public void opensPairingAndRejectsBadCode() throws Exception {
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity screen = controller.get();
            View decor = screen.getWindow().getDecorView();
            Chat state = (Chat)screen.getApplication();
            for (int i = 0; i < 150 && state.busy; i++) {
                Thread.sleep(10);
                Shadows.shadowOf(Looper.getMainLooper()).idle();
            }
            assertFalse(state.busy);
            View pair = find(decor, "连接我的 World");
            assertNotNull(pair);
            pair.performClick();
            assertNotNull(find(decor, "请检查 World 的 HTTPS 地址。"));
            ((EditText)find(decor, "https://")).setText("https://world.invalid");
            pair.performClick();
            assertNotNull(find(decor, "请输入电脑显示的 8 位数字。"));
            assertNull(state.world);
            controller.pause().stop();
            state.world = new World(state.address, UUID.randomUUID().toString(),
                    UUID.randomUUID().toString(), "x".repeat(43));
            state.blocked = true;
            state.draft = "hello";
            controller.restart().resume();
            assertNotNull(find(decor, "发送"));
            assertNotNull(find(decor, "hello"));
            assertNotNull(find(decor, "连接"));
            assertFalse(find(decor, "发送").isEnabled());
        }
    }
}
