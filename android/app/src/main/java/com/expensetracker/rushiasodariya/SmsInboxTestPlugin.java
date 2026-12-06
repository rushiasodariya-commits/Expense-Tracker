package com.expensetracker.rushiasodariya;

import android.Manifest;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "SmsInboxTest", permissions = @Permission(alias = "sms", strings = Manifest.permission.READ_SMS))
public class SmsInboxTestPlugin extends Plugin {
    @PluginMethod public void status(PluginCall call) {
        call.resolve(new JSObject().put("permission", permission()));
    }

    @PluginMethod public void grant(PluginCall call) {
        String current = permission();
        if ("unavailable".equals(current) || "granted".equals(current)) {
            status(call);
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                requestPermissionForAlias("sms", call, "smsPermissionResult");
            } catch (RuntimeException ignored) {
                call.reject("Android could not open the SMS permission prompt.");
            }
        });
    }

    @PermissionCallback private void smsPermissionResult(PluginCall call) {
        status(call);
    }

    @PluginMethod public void scan(PluginCall call) {
        if (!"granted".equals(permission())) {
            call.reject("Grant SMS permission before scanning.", "SMS_PERMISSION");
            return;
        }
        try {
            var counts = SmsInboxTest.scan(getContext().getContentResolver());
            if (!"granted".equals(permission())) {
                call.reject("SMS permission was revoked.", "SMS_PERMISSION");
                return;
            }
            call.resolve(new JSObject().put("potential", counts.potential()).put("debit", counts.debit())
                .put("credit", counts.credit()).put("unrecognized", counts.unrecognized()));
        } catch (SecurityException ignored) {
            call.reject("Android blocked SMS inbox access. Check the app’s SMS permission.", "SMS_PERMISSION");
        } catch (RuntimeException ignored) {
            call.reject("Android could not read the SMS inbox on this device.", "SMS_INBOX");
        }
    }

    private String permission() {
        if (!isPermissionDeclared("sms")) return "unavailable";
        PermissionState state = getPermissionState("sms");
        return switch (state) {
            case GRANTED -> "granted";
            case PROMPT -> "required";
            case PROMPT_WITH_RATIONALE, DENIED -> "denied";
        };
    }
}
