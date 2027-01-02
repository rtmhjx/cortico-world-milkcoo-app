// SPDX-License-Identifier: AGPL-3.0-only
package net.tina.milkcoo.publicapp;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** Authenticated text subset of the MilkCoo World mobile protocol. */
final class World {
    private static final String PROTOCOL = "tina-mobile/1";
    private static final int RESPONSE_LIMIT = 2 * 1024 * 1024;
    final String endpoint, server, device;
    private final String bearer;

    static String address(String raw) {
        URI url = URI.create(raw.trim());
        int port = url.getPort();
        String path = url.getRawPath();
        if (!"https".equalsIgnoreCase(url.getScheme()) || url.getHost() == null ||
                url.getRawUserInfo() != null || url.getRawQuery() != null ||
                url.getRawFragment() != null || url.getRawAuthority().endsWith(":") ||
                port == 0 || port > 65535 || !path.matches("(/[A-Za-z0-9_~-]+)*/?"))
            throw new IllegalArgumentException();
        return "https://" + url.getRawAuthority() + path.replaceFirst("/$", "");
    }

    static World pair(String endpoint, String code) throws Exception {
        if (!code.matches("[0-9]{8}")) throw new IllegalArgumentException();
        String device = UUID.randomUUID().toString();
        String base = address(endpoint);
        JSONObject reply = request(base, "/v1/pair", null,
                new JSONObject().put("device_id", device).put("code", code));
        require(PROTOCOL.equals(reply.getString("protocol")));
        require(device.equals(reply.getString("device_id")));
        return new World(base, reply.getString("server_id"), device, reply.getString("token"));
    }

    World(String endpoint, String server, String device, String bearer) throws IOException {
        this.endpoint = address(endpoint);
        require(!server.isEmpty() && server.length() <= 256);
        require(UUID.fromString(device).toString().equals(device));
        require(bearer.matches("[A-Za-z0-9_-]{43}"));
        this.server = server;
        this.device = device;
        this.bearer = bearer;
    }

    JSONObject session() throws Exception {
        return new JSONObject().put("endpoint", endpoint).put("device", device)
                .put("server", server).put("token", bearer);
    }

    void health() throws Exception {
        JSONObject reply = request(endpoint, "/v1/health", bearer, null);
        require(reply.getBoolean("ok") && PROTOCOL.equals(reply.getString("protocol")));
        require(server.equals(reply.getString("server_id")));
    }

    static final class Message {
        final String id, text, created;
        final boolean mine;
        Message(String id, String text, String created, boolean mine) {
            this.id = id;
            this.text = text;
            this.created = created;
            this.mine = mine;
        }
        static Message compose(String text) {
            String body = text.trim();
            if (body.isEmpty() || body.length() > 2000) throw new IllegalArgumentException();
            return new Message(UUID.randomUUID().toString(), body, Instant.now().toString(), true);
        }
    }

    void send(Message m) throws Exception {
        require(m.mine);
        JSONObject body = new JSONObject().put("id", m.id).put("device_id", device)
                .put("text", m.text).put("created_at", m.created);
        JSONObject reply = request(endpoint, "/v1/messages", bearer, body);
        require(m.id.equals(reply.getString("id")));
        String state = reply.getString("state");
        require("accepted".equals(state) || "delivered".equals(state));
    }

    static final class Page {
        final List<Message> messages = new ArrayList<>();
        final long cursor;
        final boolean more;
        Page(long cursor, boolean more) {
            this.cursor = cursor;
            this.more = more;
        }
    }

    Page feed(long cursor) throws Exception {
        require(cursor >= 0);
        String path = "/v1/feed?device_id=" + device + "&after=" + cursor + "&limit=32";
        JSONObject feed = request(endpoint, path, bearer, null);
        require(server.equals(feed.getString("server_id")));
        JSONArray items = feed.getJSONArray("items");
        Page page = new Page(feed.getLong("next_cursor"), feed.getBoolean("has_more"));
        require(page.cursor >= cursor && items.length() <= 32 && (!page.more || items.length() > 0));
        for (int i = 0; i < items.length(); i++) {
            JSONObject row = items.getJSONObject(i);
            require(device.equals(row.getString("device_id")));
            long seq = row.getLong("seq");
            require(seq > cursor && seq <= page.cursor);
            cursor = seq;
            String kind = row.getString("kind");
            boolean mine = "user_message".equals(kind);
            if (!mine && !"assistant_message".equals(kind)) continue;
            String text = row.getString("text");
            require(text.length() <= 65536);
            page.messages.add(new Message(row.getString("id"), text, row.getString("created_at"), mine));
        }
        return page;
    }

    static final class Failure extends IOException {
        final int status;
        Failure(int status) { this.status = status; }
    }

    private static void require(boolean ok) throws IOException {
        if (!ok) throw new Failure(0);
    }

    private static JSONObject request(String endpoint, String route, String bearer, JSONObject body)
            throws Exception {
        HttpsURLConnection http = (HttpsURLConnection) new URL(endpoint + route).openConnection();
        http.setInstanceFollowRedirects(false);
        http.setUseCaches(false);
        http.setConnectTimeout(8000);
        http.setReadTimeout(12000);
        http.setRequestProperty("Accept", "application/json");
        http.setRequestProperty("User-Agent", "MilkCoo/101");
        if (bearer != null) http.setRequestProperty("Authorization", "Bearer " + bearer);
        try {
            if (body != null) {
                byte[] json = body.toString().getBytes(StandardCharsets.UTF_8);
                http.setRequestMethod("POST");
                http.setDoOutput(true);
                http.setFixedLengthStreamingMode(json.length);
                http.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                try (OutputStream out = http.getOutputStream()) { out.write(json); }
            }
            int status = http.getResponseCode();
            if (status < 200 || status >= 300) throw new Failure(status);
            try (InputStream in = http.getInputStream()) {
                ByteArrayOutputStream data = new ByteArrayOutputStream();
                byte[] bytes = new byte[8192];
                for (int size; (size = in.read(bytes)) != -1; ) {
                    require(data.size() + size <= RESPONSE_LIMIT);
                    data.write(bytes, 0, size);
                }
                return new JSONObject(data.toString("UTF-8"));
            }
        } finally {
            http.disconnect();
        }
    }
}
