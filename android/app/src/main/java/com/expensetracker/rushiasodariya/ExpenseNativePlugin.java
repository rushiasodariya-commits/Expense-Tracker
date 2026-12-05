package com.expensetracker.rushiasodariya;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONObject;

@CapacitorPlugin(name = "ExpenseNative")
public final class ExpenseNativePlugin extends Plugin {
    private static final String AUTH_LOG_TAG = "ExpenseNativeAuth";
    private static final String AUTH_SCHEME = "com.expensetracker.rushiasodariya";
    private static final String SIGN_IN_WINDOW = "oauth_started";
    // Supabase Auth saves a verifier per PKCE flow, an index, and a legacy verifier.
    private static final Pattern AUTH_STORAGE_KEY = Pattern.compile(
        "sb-[a-z0-9]{1,40}-auth-token(?:-user|-code-verifier|-flows-code-verifier|-flow-[A-Za-z0-9_-]{8,64}-code-verifier)?"
    );
    private static volatile WeakReference<ExpenseNativePlugin> current = new WeakReference<>(null);
    private CaptureStore store;
    private ExpenseVault vault;

    @Override public void load() {
        store = new CaptureStore(getContext());
        vault = new ExpenseVault(getContext());
        current = new WeakReference<>(this);
    }

    static void captureChanged() {
        ExpenseNativePlugin plugin = current.get();
        if (plugin != null && plugin.getActivity() != null) {
            plugin.getActivity().runOnUiThread(() -> plugin.notifyListeners("captureChanged", new JSObject()));
        }
    }

    @Override protected void handleOnNewIntent(Intent data) {
        if (callback(data)) notifyListeners("authReturn", new JSObject());
    }

    @Override protected void handleOnResume() {
        notifyListeners("captureChanged", new JSObject());
    }

    @PluginMethod public void authGet(PluginCall call) {
        try {
            String value = vault.get(authKey(call));
            JSObject result = new JSObject();
            result.put("value", value == null ? JSONObject.NULL : value);
            call.resolve(result);
        } catch (Exception ignored) {
            Log.w(AUTH_LOG_TAG, "Could not read private sign-in storage");
            call.reject("Private sign-in storage is unavailable");
        }
    }

    @PluginMethod public void authSet(PluginCall call) {
        try {
            String value = call.getString("value");
            if (value != null && value.length() > 64_000) throw new IllegalArgumentException();
            vault.set(authKey(call), value);
            call.resolve();
        } catch (Exception ignored) {
            Log.w(AUTH_LOG_TAG, "Could not write private sign-in storage");
            call.reject("Private sign-in storage is unavailable");
        }
    }

    private static String authKey(PluginCall call) {
        String key = call.getString("key", "");
        if (!isAuthStorageKey(key)) throw new IllegalArgumentException();
        return key;
    }

    static boolean isAuthStorageKey(String key) {
        return AUTH_STORAGE_KEY.matcher(key).matches();
    }

    @PluginMethod public void openAuth(PluginCall call) {
        try {
            Uri uri = Uri.parse(call.getString("url", ""));
            if (!"https".equals(uri.getScheme()) || uri.getUserInfo() != null || uri.getPort() != -1 ||
                uri.getHost() == null || !uri.getHost().matches("[a-z0-9]{20}\\.supabase\\.co") ||
                !"/auth/v1/authorize".equals(uri.getPath())) throw new IllegalArgumentException();
            vault.set(SIGN_IN_WINDOW, String.valueOf(System.currentTimeMillis()));
            Intent browser = new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE);
            getActivity().startActivity(browser);
            call.resolve();
        } catch (Exception ignored) {
            Log.w(AUTH_LOG_TAG, "Could not open the sign-in browser");
            call.reject("The sign-in browser could not open");
        }
    }

    @PluginMethod public void takeAuthCode(PluginCall call) {
        // Activity intents are replaced on the main thread.
        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = getActivity().getIntent();
                JSObject result = new JSObject();
                if (callback(intent)) {
                    Uri uri = intent.getData();
                    intent.setData(null);
                    String started = vault.get(SIGN_IN_WINDOW);
                    long age = started == null ? Long.MAX_VALUE : System.currentTimeMillis() - Long.parseLong(started);
                    if (age >= 0 && age < 10 * 60 * 1000L) {
                        List<String> codes = uri.getQueryParameters("code");
                        boolean valid = uri.getFragment() == null && codes.size() == 1 && codes.get(0).matches("[A-Za-z0-9._~-]{16,512}");
                        if (valid) result.put("code", codes.get(0));
                        else result.put("failed", true);
                        vault.set(SIGN_IN_WINDOW, null);
                    }
                }
                call.resolve(result);
            } catch (Exception ignored) {
                Log.w(AUTH_LOG_TAG, "Could not process the sign-in callback");
                call.reject("The sign-in response could not be processed");
            }
        });
    }

    private static boolean callback(Intent intent) {
        Uri uri = intent == null ? null : intent.getData();
        return intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) && uri != null &&
            AUTH_SCHEME.equals(uri.getScheme()) && "auth".equals(uri.getAuthority()) &&
            "/callback".equals(uri.getPath());
    }

    @PluginMethod public void bindOwner(PluginCall call) {
        try {
            store.bind(call.getString("owner"), call.getLong("expiresAt", 0L));
            call.resolve();
        } catch (Exception ignored) {
            call.reject("The tracking workspace could not be verified");
        }
    }

    @PluginMethod public void captureState(PluginCall call) {
        try {
            call.resolve(captureStatus(call.getString("owner")));
        } catch (Exception ignored) {
            call.reject("Tracking status is unavailable");
        }
    }

    @PluginMethod public void configureCapture(PluginCall call) {
        try {
            String owner = call.getString("owner");
            store.configure(owner, call.getData());
            call.resolve(captureStatus(owner));
        } catch (Exception ignored) {
            call.reject("Tracking preferences could not be saved");
        }
    }

    @PluginMethod public void notificationSettings(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
            call.resolve();
        } catch (Exception ignored) {
            call.reject("Open Notification access from Android Settings");
        }
    }

    @PluginMethod public void notificationSelfTest(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                CaptureListenerSelfTest.run(getContext(), status -> call.resolve(new JSObject().put("status", status)));
            } catch (RuntimeException ignored) {
                call.reject("The Android notification test could not start");
            }
        });
    }

    @PluginMethod public void queuedPayments(PluginCall call) {
        try {
            call.resolve(new JSObject().put("events", store.pending(call.getString("owner"), call.getInt("offset", 0))));
        } catch (Exception ignored) {
            call.reject("The local capture queue is unavailable");
        }
    }

    @PluginMethod public void acknowledgePayments(PluginCall call) {
        try {
            store.acknowledge(call.getString("owner"), call.getArray("ids", new JSArray()));
            call.resolve();
        } catch (Exception ignored) {
            call.reject("The local capture queue could not be updated");
        }
    }

    @PluginMethod public void clearCapture(PluginCall call) {
        try {
            store.clear(call.getString("owner"));
            call.resolve();
            captureChanged();
        } catch (Exception ignored) {
            call.reject("Local tracking data could not be cleared");
        }
    }

    private JSObject captureStatus(String owner) throws Exception {
        JSONObject state = store.state(owner);
        boolean permission = PaymentNotificationListener.permitted(getContext());
        String messages = BankSmsNotice.defaultSmsPackage(getContext());
        state.put("permission", permission).put("connected", permission && PaymentNotificationListener.connected)
            .put("bankSmsApp", BankSmsNotice.isMessagesPackage(messages) ? messages : JSONObject.NULL)
            .put("defaultSmsAppDetected", messages != null);
        return JSObject.fromJSONObject(state);
    }
}
