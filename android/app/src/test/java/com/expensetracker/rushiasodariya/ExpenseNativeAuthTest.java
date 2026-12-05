package com.expensetracker.rushiasodariya;

import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class ExpenseNativeAuthTest {
    private static final String SESSION = "sb-aaaaaaaaaaaaaaaaaaaa-auth-token";

    @Test public void allowsExistingSessionAndVerifierKeys() {
        assertTrue(ExpenseNativePlugin.isAuthStorageKey(SESSION));
        assertTrue(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-user"));
        assertTrue(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-code-verifier"));
    }

    @Test public void allowsSupabasePkceFlowStorage() {
        assertTrue(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flows-code-verifier"));
        assertTrue(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flow-0123456789abcdef0123456789abcdef-code-verifier"));
        assertTrue(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flow-example_u-1-code-verifier"));
    }

    @Test public void rejectsUnrelatedKeysAndInvalidFlowSlots() {
        assertFalse(ExpenseNativePlugin.isAuthStorageKey("oauth_started"));
        assertFalse(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flows"));
        assertFalse(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flow-short-code-verifier"));
        assertFalse(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flow-" + "a".repeat(65) + "-code-verifier"));
        assertFalse(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flow-invalid..slot-code-verifier"));
        assertFalse(ExpenseNativePlugin.isAuthStorageKey(SESSION + "-flow-valid123-code-verifier-extra"));
    }
}
