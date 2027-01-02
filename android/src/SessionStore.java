// SPDX-License-Identifier: AGPL-3.0-only
package net.tina.milkcoo.publicapp;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Store only the binding. No pairing codes, drafts or transcript in persistent storage. */
final class SessionStore {
    private static final String ALIAS = "milkcoo-public-v1";
    private static final String PROVIDER = "AndroidKeyStore";
    private final SharedPreferences prefs;

    SessionStore(Context app) {
        prefs = app.getSharedPreferences("world", Context.MODE_PRIVATE);
    }

    private static KeyStore keys() throws Exception {
        KeyStore store = KeyStore.getInstance(PROVIDER);
        store.load(null);
        return store;
    }

    World load() throws Exception {
        String encoded = prefs.getString("data", null);
        if (encoded == null) return null;
        byte[] iv = Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, keys().getKey(ALIAS, null), new GCMParameterSpec(128, iv));
        byte[] clear = cipher.doFinal(Base64.decode(encoded, Base64.NO_WRAP));
        JSONObject binding = new JSONObject(new String(clear, StandardCharsets.UTF_8));
        return new World(binding.getString("endpoint"), binding.getString("server"),
                binding.getString("device"), binding.getString("token"));
    }

    void save(World world) throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        SecretKey key = generator.generateKey();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] data = cipher.doFinal(world.session().toString().getBytes(StandardCharsets.UTF_8));
        if (!prefs.edit().putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .putString("data", Base64.encodeToString(data, Base64.NO_WRAP)).commit()) {
            throw new IOException();
        }
    }

    void forget() throws Exception {
        if (!prefs.edit().clear().commit()) throw new IOException();
        keys().deleteEntry(ALIAS);
    }
}
