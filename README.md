# Expense Tracker

Expense Tracker is an offline-first personal finance app. It keeps an authorized workspace in browser-local PowerSync SQLite and syncs it to an independently configured Supabase project.

See [GitHub and Netlify releases](docs/NETLIFY_DEPLOYMENT.md) for the production build, pull request checks, deployment previews and rollback.

See [Android and UPI release](docs/ANDROID_UPI_RELEASE.md) for signed APK builds, Automatic Tracking, the Transaction Inbox and the release checklist.

## Preview with synthetic data

Use Node.js 24 or later. From the folder containing `package.json`:

```powershell
npm.cmd ci
npm.cmd run demo
```

Open [http://127.0.0.1:5173/](http://127.0.0.1:5173/) and tap **+** for Quick Entry or a category on Home. On Windows, `Start-Expense-Tracker.cmd` also starts the demo. The demo ignores environment files and uses its own local database. The installed dependencies can be reused when `node_modules` is already present.

Try **Accounts → Payment import → Statement import** with a synthetic CSV, XLS, XLSX or text PDF. See [Statement import](docs/STATEMENT_IMPORT.md) for the review workflow and release gate.

Open **Insights → Reports** to choose a reporting period, compare personal spending and cash flow, explore the heatmap, or download a CSV. Use **Accounts → Home widgets** to show, hide, or reorder optional cards. Category colors and settings are saved per workspace on the device.

## Checks and local production preview

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build -- --mode demo --outDir dist-demo
npm.cmd run preview -- --mode demo --outDir dist-demo --host 127.0.0.1 --port 4173
```

For a production-mode build that ignores environment files, set `$env:EXPENSE_TRACKER_CONFIG_FREE_BUILD='1'` and run `npm.cmd run build`. Use the demo build above to preview with synthetic data.

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/) for the installable demo build. Its service worker starts after the first successful load.

See [Handover](docs/HANDOVER.md) for the synthetic statement, demo checklist and release steps. See [Workspace redesign](docs/WORKSPACE_REDESIGN.md) for design changes and browser measurements.

For real records, follow [Production setup](PRODUCTION_SETUP.md) after backend approval. For the release gate and verification, see [Final audit](FINAL_AUDIT.md), [implementation progress](IMPLEMENTATION_PROGRESS.md) and the [QA report](docs/QA_REPORT.md).
