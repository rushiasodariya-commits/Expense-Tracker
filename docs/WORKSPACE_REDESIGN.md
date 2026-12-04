# Workspace redesign

The redesign retains Expense Tracker’s mint palette and adds a consistent type, spacing and control system across its two themes. Phone navigation stays at the bottom and uses the device safe area. At desktop widths, a persistent left navigation rail leaves the full height for the current view. No third-party fonts, asset requests or UI libraries were added.

| Workspace | Changes |
| --- | --- |
| Dashboard | Available balance and monthly movement share one summary. The budget and friends balances are separate from activity. Quick-entry categories and recent transactions stay within reach. Pending statement reviews link directly to the Inbox. |
| History | Search and sort are prominent, deeper filters fold away, and date subtotals are separated from each transaction row. Refunds, income, unresolved payments and other cash movements have distinct symbols and text. |
| Quick Entry and edit | Quick Entry keeps the primary save action available on shorter phones. The advanced sheet groups form controls and retains its heading. Editing an existing posting starts with its actual category and clean description. |
| Settings | Accounts, budgets and categories come before workspace tools. Manager controls have clearer labels and larger targets. The SQLite integrity action runs a real read-only check and reports its result in place. |
| Reports and Friends | Report totals and period controls stay prominent. Chart legends use theme-aware labels and keyboard-operable buttons. The Friends workspace separates directory and payment actions from activity on larger screens. |
| Statements | The import, Inbox, history and merchant-rule views keep stable touch targets, recognizable selections and accessible focus changes. Accounting review stays close to the final confirmation. |
| Sign-in | The Google button and privacy links stay near the explanation of private sync. The screen respects the device theme. |

Amounts still use the existing ledger and reporting code. The CSS does not alter the PWA identity or depend on an external asset. Zod uses its interpreter explicitly, which removes the browser’s blocked JIT probe under the existing production Content Security Policy.

## Reviewing the visual changes

Use the demo build and synthetic records. The screenshot harness creates matched captures for dark desktop, dark mobile, compact dark mobile and light mobile. It checks navigation hit areas, overflowing content, template state, keyboard focus and CSP. Build the functional Git checkpoint and the proposed branch into different output directories for an independent comparison.

```text
node tests/redesign-browser.mjs <build-directory> <capture-directory>
node tests/redesign-compare.mjs <before-captures> <after-captures>
node tests/redesign-performance.mjs <before-build> <after-build> <results-json>
```

These scripts use a local Playwright Core installation. Use `EXPENSE_PLAYWRIGHT_MODULE` to point to its `index.mjs` when it lives outside this checkout. Set `EXPENSE_EDGE_PATH` to select local Edge. [QA and results](QA_REPORT.md#workspace-redesign)
