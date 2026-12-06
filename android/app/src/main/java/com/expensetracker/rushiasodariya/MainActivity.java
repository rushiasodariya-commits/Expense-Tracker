package com.expensetracker.rushiasodariya;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle state) {
        registerPlugin(ExpenseNativePlugin.class);
        registerPlugin(SmsInboxTestPlugin.class);
        super.onCreate(state);
    }

    @Override protected void onNewIntent(Intent intent) {
        setIntent(intent);
        super.onNewIntent(intent);
    }
}
