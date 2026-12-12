package com.expensetracker.rushiasodariya;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public final class SmsSyncStoreTest {
    @Test public void interruptedPageCanBeRetriedAndSurvivesReopen() throws Exception {
        var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        var vault = new ExpenseVault(context);
        String alice = UUID.randomUUID().toString();
        String bob = UUID.randomUUID().toString();
        var first = fixture("a");
        var second = fixture("b");
        try (var store = new SmsSyncStore(context, vault)) {
            store.savePage(alice, 4, List.of(first));
            try {
                store.savePage(alice, 10, List.of(second, new JSONObject()));
                fail("The page should fail atomically");
            } catch (org.json.JSONException expected) {
                assertEquals(4, store.state(alice).checkpoint());
                assertEquals(1, store.pendingCount(alice));
            }
        }
        try (var reopened = new SmsSyncStore(context, vault)) {
            assertEquals(4, reopened.state(alice).checkpoint());
            reopened.savePage(alice, 10, List.of(first, second));
            assertEquals(2, reopened.pendingCount(alice));
            assertEquals(0, reopened.pendingCount(bob));
            assertEquals(10, reopened.state(alice).checkpoint());
            reopened.acknowledge(bob, List.of(first.getString("id")), 1);
            assertEquals(2, reopened.pendingCount(alice));
            reopened.acknowledge(alice, List.of(first.getString("id")), 1);
            assertEquals(second.getString("id"), reopened.pending(alice).getJSONObject(0).getString("id"));
        }
    }

    @Test public void historicalSelectionQueuesOnlyConfirmedItems() throws Exception {
        var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String owner = UUID.randomUUID().toString();
        try (var store = new SmsSyncStore(context, new ExpenseVault(context))) {
            var selected = fixture("a");
            store.stage(owner, List.of(selected, fixture("b")));
            assertEquals(0, store.pendingCount(owner));
            JSONArray ids = new JSONArray().put(selected.getString("id"));
            store.acceptPreview(owner, ids);
            store.acceptPreview(owner, ids);
            assertEquals(1, store.pendingCount(owner));
            assertEquals(0, store.state(owner).checkpoint());
        }
    }

    private static JSONObject fixture(String character) throws Exception {
        return new JSONObject().put("id", String.join("", java.util.Collections.nCopies(64, character)))
            .put("amount_cents", 12550).put("confidence", 65);
    }
}
