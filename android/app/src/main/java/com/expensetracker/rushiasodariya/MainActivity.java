package com.expensetracker.rushiasodariya;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle state) {
        registerPlugin(ExpenseNativePlugin.class);
        registerPlugin(SmsSyncPlugin.class);
        super.onCreate(state);
        // Let the topmost Radix dialog apply its normal dismissal and save guards.
        // Only traverse entries created by the app's hash router.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "(() => {" +
                    " if (document.querySelector('[role=dialog][data-state=open]')) {" +
                    "   document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));" +
                    "   return true;" +
                    " }" +
                    " if (history.state?.idx > 0) { history.back(); return true; }" +
                    " return false;" +
                    "})()", handled -> {
                        if ("true".equals(handled) || isFinishing() || isDestroyed()) return;
                        setEnabled(false);
                        try { getOnBackPressedDispatcher().onBackPressed(); }
                        finally { setEnabled(true); }
                    });
            }
        });
    }

    @Override protected void onNewIntent(Intent intent) {
        setIntent(intent);
        super.onNewIntent(intent);
    }
}
