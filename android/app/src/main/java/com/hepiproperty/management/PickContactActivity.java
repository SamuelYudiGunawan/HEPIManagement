package com.hepiproperty.management;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.ContactsContract.CommonDataKinds.Phone;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * "Ambil dari kontak" inside the app. The website opens
 * hepi-contact://pick?n=<code>&id=<request>; this shows Android's own
 * contact picker (the Contacts app's list, fine with thousands of
 * contacts), reads the name and number of the one chosen entry, and sends
 * them back to the page. No contacts permission is needed: Android lets the
 * app read only the entry the user picked.
 */
public class PickContactActivity extends Activity {
    private static final int PICK = 1;
    private static final String STATE_ID = "id";

    private String requestId = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            // Recreated while the picker was open: its answer still comes.
            requestId = savedInstanceState.getString(STATE_ID, "");
            return;
        }
        Uri data = getIntent().getData();
        requestId = cleanId(data == null ? null : data.getQueryParameter("id"));
        // Only our own page knows the code; any other link is ignored.
        if (data == null || requestId.isEmpty() || !SiteBridge.isNonce(data.getQueryParameter("n"))) {
            finish();
            return;
        }
        Intent pick = new Intent(Intent.ACTION_PICK).setType(Phone.CONTENT_TYPE);
        try {
            startActivityForResult(pick, PICK);
            SiteBridge.send(message("contactOpened").toString());
        } catch (ActivityNotFoundException e) {
            SiteBridge.send(message("contactError").toString());
            finish();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (requestCode != PICK) return;
        JSONObject reply = message("contactCancel");
        Uri entry = result == null ? null : result.getData();
        if (resultCode == RESULT_OK && entry != null) {
            String[] columns = { Phone.DISPLAY_NAME, Phone.NUMBER };
            try (Cursor c = getContentResolver().query(entry, columns, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    reply = message("contact");
                    reply.put("name", text(c.getString(0)));
                    reply.put("phone", text(c.getString(1)));
                } else {
                    reply = message("contactError");
                }
            } catch (RuntimeException | JSONException e) {
                reply = message("contactError");
            }
        }
        SiteBridge.send(reply.toString());
        finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString(STATE_ID, requestId);
    }

    private JSONObject message(String type) {
        JSONObject json = new JSONObject();
        try {
            json.put("type", type);
            json.put("id", requestId);
        } catch (JSONException e) {
            // Not reachable with plain strings.
        }
        return json;
    }

    private static String text(String value) {
        return value == null ? "" : value;
    }

    private static String cleanId(String value) {
        return value != null && value.matches("[A-Za-z0-9_-]{1,40}") ? value : "";
    }
}
