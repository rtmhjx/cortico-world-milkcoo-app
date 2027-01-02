// SPDX-License-Identifier: AGPL-3.0-only
package net.tina.milkcoo.publicapp;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

/** JVM integration test. Its sole trust anchor is the freshly generated test certificate. */
public final class WorldTest {
    public static void main(String[] args) throws Exception {
        KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType());
        trust.load(null);
        try (InputStream file = Files.newInputStream(Path.of(args[0]))) {
            trust.setCertificateEntry("fixture", CertificateFactory.getInstance("X.509").generateCertificate(file));
        }
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(trust);
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, factory.getTrustManagers(), null);
        HttpsURLConnection.setDefaultSSLSocketFactory(context.getSocketFactory());
        for (String invalid : new String[]{"http://world.invalid", "https://bad@world.invalid",
                "https://world.invalid?foo", "https://world.invalid#foo", "https://world.invalid/../foo",
                "https://world.invalid:70000", "https://world.invalid/%2F", "file:///tmp/dummy"}) {
            try {
                World.address(invalid);
                throw new AssertionError("invalid address accepted");
            } catch (IllegalArgumentException expected) {}
        }
        BufferedReader lines = new BufferedReader(new InputStreamReader(System.in));
        String address = lines.readLine(), code = lines.readLine();
        World client = World.pair(address + "/", code);
        client.health();
        assert client.feed(0).messages.isEmpty();
        try {
            World.pair(address, code);
            throw new AssertionError("pairing ticket reused");
        } catch (World.Failure rejected) {
            assert rejected.status == 403;
        }
        World.Message m = World.Message.compose("你好，Coo 🐾");
        client.send(m);
        client.send(m);
        World.Page page = client.feed(0);
        assert page.messages.size() == 2;
        assert page.messages.get(0).mine && m.text.equals(page.messages.get(0).text);
        assert !page.messages.get(1).mine && "已收到".equals(page.messages.get(1).text);
        assert !page.more && client.feed(page.cursor).messages.isEmpty();
        System.out.println("PASS HTTPS, single-use pairing, scoped feed, idempotence and reply");
    }
}
