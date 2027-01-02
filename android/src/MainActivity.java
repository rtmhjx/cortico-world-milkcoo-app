// SPDX-License-Identifier: AGPL-3.0-only
package net.tina.milkcoo.publicapp;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.Animatable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.function.Consumer;

public final class MainActivity extends Activity {
    private static final String SOURCE =
            "https://github.com/rtmhjx/cortico-world-milkcoo-app/tree/v6.0.0/android";
    private static final int W = -2, F = -1, INK = 0xff1b1626, SUB = 0xff57645c;
    private static final int PAPER = 0xfffffbee, GREEN = 0xff006749, WHITE = 0xffffffff;
    private Chat chat;
    private LinearLayout root;
    private TextView status, pending;
    private EditText address, code, input;
    private Button submit, forget;
    private ProgressBar thinking;
    private ListView list;
    private Bubbles bubbles;
    private int revision;
    private boolean paired;
    private ImageView pet;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        chat = (Chat) getApplication();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        root = column();
        root.setBackgroundColor(PAPER);
        root.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets p = insets.getInsets(WindowInsets.Type.systemBars() |
                        WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(p.left, p.top, p.right, p.bottom);
                return insets;
            });
        }
        setContentView(root);
    }

    @Override protected void onStart() {
        super.onStart();
        chat.observe(this::render);
    }

    @Override protected void onStop() {
        chat.observe(null);
        super.onStop();
    }

    private void render() {
        boolean connected = chat.world != null;
        if (root.getChildCount() == 0 || connected != paired) {
            root.removeAllViews();
            paired = connected;
            if (paired) conversation(); else pairing();
        }
        if (!status.getText().toString().equals(chat.status)) status.setText(chat.status);
        if (!paired) {
            address.setEnabled(!chat.busy);
            code.setEnabled(!chat.busy);
            submit.setEnabled(!chat.busy);
            return;
        }
        if (revision != chat.revision) {
            boolean atEnd = list.getLastVisiblePosition() >= bubbles.getCount() - 1;
            revision = chat.revision;
            bubbles.rows.clear();
            bubbles.rows.addAll(chat.messages.values());
            bubbles.notifyDataSetChanged();
            if (!bubbles.rows.isEmpty()) {
                World.Message last = bubbles.rows.get(bubbles.rows.size() - 1);
                if (last.mine || atEnd) list.setSelection(bubbles.rows.size() - 1);
                if (!last.mine) greet();
            }
        }
        boolean retry = chat.pending != null && !chat.busy;
        pending.setVisibility(retry ? View.VISIBLE : View.GONE);
        if (retry) pending.setText("送达未确认 · 点此放弃重试\n" + chat.pending.text);
        thinking.setVisibility(chat.waiting() ? View.VISIBLE : View.GONE);
        forget.setEnabled(!chat.busy);
        submit.setEnabled(chat.canSend());
        submit.setAlpha(submit.isEnabled() ? 1f : .5f);
        submit.setText(retry ? "重试" : "发送");
        if (!input.getText().toString().equals(chat.draft)) input.setText(chat.draft);
        input.setEnabled(!retry);
    }

    private void pairing() {
        // Release the previous transcript and compose field when forgetting a binding.
        bubbles = null;
        list = null;
        input = null;
        pending = null;
        forget = null;
        thinking = null;
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout page = column();
        page.setGravity(Gravity.CENTER);
        page.setPadding(dp(22), dp(24), dp(22), dp(20));
        int wide = Math.min(dp(440), getResources().getDisplayMetrics().widthPixels - dp(52));
        page.addView(mascot(), dp(108), dp(108));
        page.addView(text("奶coo", 34, INK, true));
        page.addView(text("用电脑上的配对码，和 Coo 打声招呼。", 15, SUB, false));
        LinearLayout card = column();
        card.setPadding(dp(19), dp(18), dp(19), dp(20));
        card.setBackground(round(WHITE, 26));
        card.addView(text("World 地址", 14, INK, true));
        address = field("https://", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI, 512);
        address.setText(chat.address);
        watch(address, s -> chat.address = s);
        address.setImeOptions(EditorInfo.IME_ACTION_NEXT | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        add(card, address, 6);
        add(card, text("一次性配对码", 14, INK, true), 17);
        code = field("8 位数字", InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD, 8);
        add(card, code, 6);
        status = text(chat.status, 14, GREEN, false);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(card, status, 10);
        submit = button("连接我的 World", true, v -> pair());
        add(card, submit, 5);
        code.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        code.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_DONE) return false;
            pair();
            return true;
        });
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(wide, W);
        size.topMargin = dp(26);
        page.addView(card, size);
        TextView privacy = text("配对后仅与指定的 World 同步文字对话。\n请先核对地址，配对码只能使用一次。", 13, SUB, false);
        privacy.setPadding(0, dp(20), 0, 0);
        privacy.setGravity(Gravity.CENTER);
        page.addView(privacy);
        page.addView(button("关于奶coo · 源码与许可", false, v -> about()));
        scroll.addView(page, F, W);
        root.addView(scroll, F, F);
    }

    private void pair() {
        if (!chat.busy) {
            chat.pair(code.getText().toString());
            if (chat.busy) code.setText("");
        }
    }

    private void conversation() {
        address = null;
        code = null;
        revision = -1;
        LinearLayout header = row();
        header.setPadding(dp(16), dp(12), dp(8), dp(12));
        header.addView(mascot(), dp(54), dp(54));
        thinking = new ProgressBar(this, null, android.R.attr.progressBarStyleSmall);
        header.addView(thinking, dp(18), dp(18));
        LinearLayout title = column();
        title.setPadding(dp(9), 0, 0, 0);
        title.addView(text("奶coo", 21, INK, true));
        status = text("", 13, SUB, false);
        title.addView(status);
        header.addView(title, new LinearLayout.LayoutParams(0, W, 1));
        forget = button("连接", false, v -> connection());
        header.addView(forget);
        root.addView(header, F, W);
        FrameLayout frame = new FrameLayout(this);
        TextView hello = text("聊点什么？\n\n写下第一句话，发给 Coo。", 17, SUB, false);
        hello.setGravity(Gravity.CENTER);
        frame.addView(hello, F, F);
        list = new ListView(this);
        list.setDivider(null);
        list.setSelector(android.R.color.transparent);
        list.setPadding(dp(18), dp(8), dp(18), dp(18));
        list.setClipToPadding(false);
        list.setEmptyView(hello);
        bubbles = new Bubbles();
        list.setAdapter(bubbles);
        frame.addView(list, F, F);
        root.addView(frame, new LinearLayout.LayoutParams(F, 0, 1));
        pending = text("", 14, INK, false);
        pending.setMaxLines(3);
        pending.setPadding(dp(16), dp(10), dp(16), dp(10));
        pending.setBackgroundColor(0xffffeb9e);
        pending.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("放弃重试？")
                .setMessage("如果 World 已收到这条消息，消息仍会出现在对话里。")
                .setNegativeButton("取消", null)
                .setPositiveButton("放弃", (d, w) -> chat.discardPending()).show());
        root.addView(pending, F, W);
        LinearLayout compose = row();
        compose.setPadding(dp(14), dp(12), dp(14), dp(14));
        compose.setBackgroundColor(WHITE);
        input = field("写给 Coo…", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE, 2000);
        input.setSingleLine(false);
        input.setMaxLines(4);
        input.setText(chat.draft);
        watch(input, s -> chat.draft = s);
        LinearLayout.LayoutParams space = new LinearLayout.LayoutParams(0, W, 1);
        space.rightMargin = dp(10);
        compose.addView(input, space);
        submit = button("发送", true, v -> chat.send());
        compose.addView(submit, W, W);
        root.addView(compose, F, W);
    }

    private final class Bubbles extends BaseAdapter {
        final ArrayList<World.Message> rows = new ArrayList<>();
        public int getCount() { return rows.size(); }
        public World.Message getItem(int i) { return rows.get(i); }
        public long getItemId(int i) { return i; }
        public View getView(int i, View reused, ViewGroup parent) {
            FrameLayout box = (FrameLayout) reused;
            if (box == null) {
                box = new FrameLayout(MainActivity.this);
                box.setPadding(0, dp(5), 0, dp(5));
                TextView label = text("", 17, INK, false);
                label.setLineSpacing(dp(3), 1);
                label.setPadding(dp(17), dp(12), dp(17), dp(12));
                box.addView(label);
            }
            World.Message m = rows.get(i);
            TextView label = (TextView) box.getChildAt(0);
            label.setMaxWidth(Math.max(dp(108), parent.getWidth() * 82 / 100));
            label.setText(m.text);
            label.setBackground(round(m.mine ? 0xffccf4dd : WHITE, 20));
            label.setLayoutParams(new FrameLayout.LayoutParams(W, W, m.mine ? Gravity.END : Gravity.START));
            return box;
        }
    }

    private void connection() {
        if (chat.world == null) return;
        new AlertDialog.Builder(this).setTitle("我的 World")
                .setMessage(chat.world.endpoint + "\n\n断开会移除本机配对。要再次连接，请生成新配对码。")
                .setNegativeButton("返回", null)
                .setNeutralButton("源码与许可", (d, w) -> about())
                .setPositiveButton("断开连接", (d, w) -> chat.forget()).show();
    }

    private void about() {
        new AlertDialog.Builder(this).setTitle("奶coo · 0.6.0-beta.31")
                .setMessage("© 2027 rtmhjx\nAGPL-3.0-only\n\n" + SOURCE)
                .setNeutralButton("许可全文", (d, w) -> license())
                .setPositiveButton("查看源码", (d, w) -> {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(SOURCE))); }
                    catch (android.content.ActivityNotFoundException ignored) {
                        Toast.makeText(this, "请用浏览器打开源码地址。", Toast.LENGTH_LONG).show();
                    }
                }).setNegativeButton("返回", null).show();
    }

    private void license() {
        try (InputStream in = getAssets().open("LICENSE.txt")) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            byte[] bytes = new byte[4096];
            for (int n; (n = in.read(bytes)) != -1;) text.write(bytes, 0, n);
            new AlertDialog.Builder(this).setTitle("GNU AGPL v3")
                    .setMessage(text.toString("UTF-8")).setPositiveButton("关闭", null).show();
        } catch (java.io.IOException ignored) {
            Toast.makeText(this, "离线许可不可用，请查看源码仓库。", Toast.LENGTH_LONG).show();
        }
    }

    private ImageView mascot() {
        pet = new ImageView(this);
        pet.setImageResource(R.drawable.greet);
        pet.setContentDescription("和小人打招呼");
        pet.setOnClickListener(v -> greet());
        pet.post(this::greet);
        return pet;
    }
    private void greet() {
        ((Animatable) pet.getDrawable()).start();
    }
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }
    private LinearLayout row() {
        LinearLayout layout = new LinearLayout(this);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }
    private GradientDrawable round(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }
    private TextView text(String label, int size, int ink, boolean strong) {
        TextView view = new TextView(this);
        view.setText(label);
        view.setTextColor(ink);
        view.setTextSize(size);
        if (strong) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }
    private Button button(String label, boolean primary, View.OnClickListener action) {
        Button button = new Button(this);
        button.setBackground(primary ? round(GREEN, 18) : null);
        button.setPadding(dp(16), dp(10), dp(16), dp(10));
        button.setMinHeight(dp(50));
        button.setTextColor(primary ? WHITE : GREEN);
        button.setTextSize(15);
        button.setText(label);
        button.setAllCaps(false);
        button.setOnClickListener(action);
        return button;
    }
    private EditText field(String hint, int type, int limit) {
        EditText input = new EditText(this);
        input.setHint(hint);
        input.setTextSize(16);
        input.setTextColor(INK);
        input.setHintTextColor(SUB);
        input.setMinHeight(dp(50));
        input.setSaveEnabled(false);
        input.setPadding(dp(14), dp(12), dp(14), dp(12));
        input.setBackground(round(0xfff2f5ef, 15));
        input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(limit)});
        input.setSingleLine();
        input.setInputType(type);
        input.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        return input;
    }
    private void watch(EditText input, Consumer<String> changed) {
        input.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void afterTextChanged(Editable s) { changed.accept(s.toString()); }
            public void onTextChanged(CharSequence s, int start, int before, int count) {}
        });
    }
    private void add(LinearLayout container, View child, int gap) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(F, W);
        p.topMargin = dp(gap);
        container.addView(child, p);
    }
}
