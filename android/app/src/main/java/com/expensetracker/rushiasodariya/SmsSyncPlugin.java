package com.expensetracker.rushiasodariya;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "SmsSync", permissions = @Permission(alias = "sms", strings = Manifest.permission.READ_SMS))
public final class SmsSyncPlugin extends Plugin {
    private SmsSynchronizer engine() throws Exception { return SmsSynchronizer.get(getContext()); }

    @Override protected void handleOnResume() {
        try { engine().foreground(); }
        catch (Exception ignored) { /* The status screen reports private storage errors. */ }
    }

    @PluginMethod public void status(PluginCall call) {
        try { call.resolve(JSObject.fromJSONObject(engine().status(call.getString("owner")))); }
        catch (Exception ignored) { call.reject("SMS synchronization status is unavailable."); }
    }

    @PluginMethod public void grant(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try { requestPermissionForAlias("sms", call, "permissionResult"); }
            catch (RuntimeException ignored) { call.reject("Android could not open the SMS permission prompt."); }
        });
    }

    @PermissionCallback private void permissionResult(PluginCall call) { status(call); }

    @PluginMethod public void settings(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", getContext().getPackageName(), null)));
            call.resolve();
        } catch (RuntimeException ignored) {
            call.reject("Android app settings could not open.");
        }
    }

    @PluginMethod public void configure(PluginCall call) {
        try {
            engine().configure(call.getString("owner"), Boolean.TRUE.equals(call.getBoolean("enabled")));
            status(call);
        } catch (SecurityException ignored) {
            call.reject("Grant SMS permission before enabling synchronization.");
        } catch (Exception ignored) {
            call.reject("SMS synchronization settings could not be saved.");
        }
    }

    @PluginMethod public void sync(PluginCall call) {
        try { engine().manual(call.getString("owner"), true, () -> status(call)); }
        catch (SecurityException ignored) { call.reject("Grant SMS permission before synchronizing."); }
        catch (Exception ignored) { call.reject("SMS synchronization could not start."); }
    }

    @PluginMethod public void preview(PluginCall call) {
        try {
            var page = engine().preview(call.getString("owner"), call.getLong("start", 0L), call.getLong("end", 0L),
                call.getLong("checkpoint", 0L));
            var rows = new JSArray();
            for (var event : page.events()) rows.put(event);
            call.resolve(new JSObject().put("rows", rows).put("checkpoint", page.checkpoint()).put("more", page.more()));
        } catch (SecurityException ignored) {
            call.reject("Grant SMS permission before reading history.");
        } catch (Exception ignored) {
            call.reject("The selected SMS history could not be read.");
        }
    }

    @PluginMethod public void confirmPreview(PluginCall call) {
        try { engine().confirmPreview(call.getString("owner"), call.getArray("ids", new JSArray()), () -> status(call)); }
        catch (SecurityException ignored) { call.reject("Grant SMS permission before importing."); }
        catch (Exception ignored) { call.reject("The selected messages could not be queued. Refresh the preview and try again."); }
    }
}
