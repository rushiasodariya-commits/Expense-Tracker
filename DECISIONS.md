# Architectural Decisions

This document records the architectural and technical decisions made during the implementation of the Offline-First Expense Tracker.

## 1. Routing for private static hosting
**Decision:** Use `HashRouter` instead of `BrowserRouter`.
**Rationale:** Hash routes work on static hosting without route rewrites and retain the PWA base path. The app requires independent authentication and server data controls. The original automatic publishing workflow was removed in Phase 5.

## 2. PWA Offline Fallback
**Decision:** Standard `vite-plugin-pwa` configuration.
**Rationale:** The `generateSW` strategy precaches the shell and the SQLite runtime. Financial queries read local data. A separate service-worker handler accepts opted-in shares, and an on-demand cache serves same-origin OCR executable assets. Initial enrollment, remote sync and private receipt transfers require connectivity.

## 3. PowerSync Client-Side Library
**Decision:** Used `@powersync/web` directly inside a custom Provider rather than `@powersync/react`.
**Rationale:** The user explicitly requested using TanStack Query for server/sync-derived state. Implementing `@powersync/web` and wrapping it in standard React Query hooks achieves the goal cleanly without bringing in another abstraction layer for data fetching, while ensuring reactivity by invalidating the query cache on mutation.

## 4. Supabase Cron Jobs
**Decision:** Record subscription expenses only after user confirmation. Migration 00008 prepares removal of the two legacy cron jobs. The obsolete Edge Function was removed from local source.
**Rationale:** A scheduled due date is an estimate until a payment occurs. Confirmed postings retain the occurrence ID and update the subscription atomically. The independent backend must keep the legacy scheduler disabled.

## 5. UI Primitives
**Decision:** Radix UI `Dialog` for modals; Custom CSS for design system.
**Rationale:** Native controls and Radix dialogs preserve keyboard behavior. The approved near-black and mint design uses shared CSS tokens and mobile-first tap targets.

## 6. OCR Implementation
**Decision:** Tesseract.js inside a Web Worker.
**Rationale:** The worker recognizes prepared images using bundled same-origin executable scripts. The parser favors explicit totals and leaves conflicting amounts blank for manual review. Full recognition may require an initial English language-data download.
