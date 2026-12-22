package com.hepiproperty.management;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

/**
 * Opens the website full screen in Chrome (a Trusted Web Activity). The
 * website itself is unchanged: sign-in, notifications and every update work
 * as in Chrome. The app only adds the Android contact picker.
 */
public class MainActivity extends Activity {
    private static final int BLUE = 0xFF0D47A1;
    private static final String STATE_LAUNCHED = "launched";

    private boolean launched;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Recreated while the website is still open on top: nothing to do
        // until the user comes back here (see onRestart).
        if (savedInstanceState != null && savedInstanceState.getBoolean(STATE_LAUNCHED)) {
            launched = true;
            return;
        }
        final Uri url = SiteBridge.ORIGIN.buildUpon().path("/").build();
        if (!SiteBridge.connect(this, () -> launch(url))) {
            openInBrowser(url);
            finish();
        }
    }

    private void launch(Uri url) {
        if (launched || isFinishing()) return;
        launched = true;
        CustomTabsSession session = SiteBridge.session();
        if (session == null) {
            openInBrowser(url);
            finish();
            return;
        }
        CustomTabColorSchemeParams colors = new CustomTabColorSchemeParams.Builder()
                .setToolbarColor(BLUE)
                .setNavigationBarColor(BLUE)
                .build();
        new TrustedWebActivityIntentBuilder(url)
                .setDefaultColorSchemeParams(colors)
                .build(session)
                .launchTrustedWebActivity(this);
    }

    // Back pressed on the website's first page: close the app instead of
    // showing this empty screen.
    @Override
    protected void onRestart() {
        super.onRestart();
        if (launched) finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putBoolean(STATE_LAUNCHED, launched);
    }

    private void openInBrowser(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url));
        } catch (ActivityNotFoundException e) {
            // No browser at all: nothing more the app can do.
        }
    }
}
