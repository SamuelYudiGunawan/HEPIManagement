package com.hepiproperty.management;

import android.content.ComponentName;
import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;

import org.json.JSONException;
import org.json.JSONObject;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The app's line to Chrome: the session the website is opened with, and the
 * message channel to the page (Chrome 115+, see
 * developer.chrome.com/docs/android/post-message-twa).
 *
 * After every page load the app opens a channel and sends the page a hello
 * with a random code. The page puts that code in the hepi-contact://pick
 * link, so only our own page (not another website) can open the contact
 * picker. The chosen contact goes back over the same channel.
 */
final class SiteBridge {
    private static final String TAG = "HepiBridge";

    static final Uri ORIGIN = Uri.parse(BuildConfig.SITE_ORIGIN);

    // Chrome first: the website's notifications and sign-in are tested there.
    private static final List<String> CHROME = Arrays.asList(
            "com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary");

    private static final String NONCE = newNonce();

    private static CustomTabsSession session;
    private static boolean binding;
    private static final List<Runnable> waiting = new ArrayList<>();

    private SiteBridge() {}

    private static String newNonce() {
        byte[] bytes = new byte[18];
        new SecureRandom().nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    static boolean isNonce(@Nullable String value) {
        return value != null && NONCE.equals(value);
    }

    @Nullable
    static synchronized CustomTabsSession session() {
        return session;
    }

    @Nullable
    static String browserPackage(Context context) {
        String pkg = CustomTabsClient.getPackageName(context, CHROME, true);
        return pkg != null ? pkg : CustomTabsClient.getPackageName(context, null);
    }

    /**
     * Runs ready on the main thread once Chrome is connected (session() may
     * still be null if Chrome refused one). Returns false when no browser
     * that can open the app is installed.
     */
    static boolean connect(Context context, Runnable ready) {
        synchronized (SiteBridge.class) {
            if (session != null) {
                ready.run();
                return true;
            }
            waiting.add(ready);
            if (binding) return true;
        }
        String pkg = browserPackage(context);
        boolean bound = pkg != null && CustomTabsClient.bindCustomTabsService(
                context.getApplicationContext(), pkg, connection);
        synchronized (SiteBridge.class) {
            binding = bound;
            if (!bound) waiting.clear();
        }
        return bound;
    }

    private static final CustomTabsServiceConnection connection = new CustomTabsServiceConnection() {
        @Override
        public void onCustomTabsServiceConnected(@NonNull ComponentName name, @NonNull CustomTabsClient client) {
            // Chrome checks the website's assetlinks.json only after warmup.
            client.warmup(0L);
            CustomTabsSession created = client.newSession(callback);
            if (created != null) {
                created.validateRelationship(CustomTabsService.RELATION_USE_AS_ORIGIN, ORIGIN, null);
            }
            List<Runnable> run;
            synchronized (SiteBridge.class) {
                session = created;
                binding = false;
                run = new ArrayList<>(waiting);
                waiting.clear();
            }
            for (Runnable r : run) r.run();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            synchronized (SiteBridge.class) {
                session = null;
                binding = false;
            }
        }
    };

    private static final CustomTabsCallback callback = new CustomTabsCallback() {
        @Override
        public void onNavigationEvent(int navigationEvent, @Nullable Bundle extras) {
            if (navigationEvent != NAVIGATION_FINISHED) return;
            CustomTabsSession s = session();
            if (s == null) return;
            // Every page of the website is its own document, so each page
            // load gets its own channel.
            boolean requested = s.requestPostMessageChannel(ORIGIN, ORIGIN, new Bundle());
            Log.d(TAG, "message channel requested: " + requested);
        }

        @Override
        public void onMessageChannelReady(@Nullable Bundle extras) {
            JSONObject hello = new JSONObject();
            try {
                hello.put("type", "hepi-app");
                hello.put("v", 1);
                hello.put("nonce", NONCE);
            } catch (JSONException e) {
                return;
            }
            send(hello.toString());
        }

        @Override
        public void onPostMessage(@NonNull String message, @Nullable Bundle extras) {
            // The page only listens; requests come as hepi-contact:// links.
        }

        @Override
        public void onRelationshipValidationResult(int relation, @NonNull Uri requestedOrigin,
                boolean result, @Nullable Bundle extras) {
            Log.d(TAG, "assetlinks check for " + requestedOrigin + ": " + result);
        }
    };

    /** Sends one message to the open page; false when there is no channel. */
    static boolean send(String message) {
        CustomTabsSession s = session();
        if (s == null) return false;
        int result = s.postMessage(message, null);
        if (result != CustomTabsService.RESULT_SUCCESS) Log.d(TAG, "postMessage result " + result);
        return result == CustomTabsService.RESULT_SUCCESS;
    }
}
