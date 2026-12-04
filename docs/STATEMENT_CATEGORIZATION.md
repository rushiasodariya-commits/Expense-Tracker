# Statement categorization and reimbursements

The browser runs the categorization and reimbursement engines locally. The dictionary and rules are deterministic. The engines use no network calls, paid APIs, analytics or model training.

## Merchant and category evidence

- Normalize case, accents, punctuation and common legal suffixes. Recognize whole-word aliases, preferring the more specific alias where one contains another. Recognized aliases share one merchant key, including aliases such as Grofers and Blinkit. Rows without a stable merchant name can stay ungrouped. A payment handle can support a known alias or a transient counterparty match. Merchant labels and learned merchant keys produced by the engine omit payment handles.
- Apply matching rules owned by the current user. A matching block rule suppresses the suggestion. Text and direction conditions allow several rules for one merchant. A matching text condition has priority over a direction condition, and a rule with both conditions has highest priority. Conflicting rules of equal priority require review.
- Use explicit past confirmations when available. Matching sanitized memo text narrows the history before falling back to confirmations for the merchant and direction. Conflicting categories remain unresolved. Statement amount and timing never choose a category.
- Consider merchant aliases and recognizable text. General marketplaces and processors lack a default category. For example, Amazon and Paytm alone cannot identify what was purchased, while Amazon Prime Video or an explicit metro recharge provides more context. Category families resolve to existing ledger category names, with ambiguous duplicates requiring review.
- Suggest category and accounting treatment independently. Peer payments stay unresolved even if a phrase suggests a category. Explicit refund, reversal, transfer, investment, verification and salary wording can support a distinct cash-flow suggestion during review. A category is advisory evidence about purpose and carries no authority to change direction, balances or classification.

The UI can label determinate merchant aliases and explicit rules as high confidence, text and prior confirmations as review, and conflicting or insufficient evidence as unresolved. These labels describe the kind of evidence available. They are heuristic and uncalibrated.

## Reimbursement evidence

Compare incoming credits to earlier or same-day outgoing expenses. Limit the search to 60 calendar days with stronger contextual evidence. Weak evidence expires after 35 days, and an approximate amount alone expires after 14 days. Search across month boundaries using statement calendar dates.

- Exact amounts compare available minor units. Approximate amounts allow a difference of at most two percent of the expense's remaining amount, with a cap of ₹5. Common split fractions from halves through fifths compare against the original expense, rounded to the nearest paise. Split rounding tolerance is capped at ₹1 and one percent of the expected share.
- Additional evidence includes an explicit split or refund description, matching statement reference, matching merchant, same purchase purpose, or a previously confirmed counterparty relationship available to the current user. Refunds and reversals require a matching merchant or reference in the suggestion engine. Explicit salary, gift, loan, cashback and investment credits are excluded from reimbursement suggestions.
- The screen can show up to three alternatives per incoming credit, ordered by stronger evidence and then date proximity. Each proposed amount is bounded by both balances available for allocation. Several incoming credits can propose the same expense, so confirmation must enforce the remaining balance again. The ledger should only store accepted directed links from a credit to an expense. Math or a matching name alone cannot authorize a link.
- A confirmed credit uses the expense category and the credit's posting date. For example, a February ticket purchase counts toward February gross expenses. A March reimbursement reduces March net spending in that category and appears in March cash inflow. An all-period report includes both movements and excludes the reimbursement from income.

## Evaluation

`src/lib/statements/suggestions.test.ts` measures categorization against 16 labeled synthetic debit narrations covering aliases, ambiguous merchants and individuals. The engine suggested a category for seven rows, all seven matching their labels. The other nine rows remained unresolved.

| Metric | Observed on the synthetic corpus |
| --- | ---: |
| Accuracy among suggested categories | 7 of 7 (100%) |
| Suggestion coverage | 7 of 16 (43.75%) |
| Category unresolved rate | 9 of 16 (56.25%) |

Other synthetic cases cover owner isolation, one merchant with several category assignments, exact and approximate matches, a one-third split, multiple partial reimbursements, cross-month matches, refunds, exhausted capacity and unrelated or invalid candidates. The curated corpus serves as a regression check. Its rates do not measure accuracy on real statements.

### Independent parser-to-categorizer audit

`src/lib/statements/suggestions.holdout.test.ts` passes 34 independently written narrations through statement normalization before categorizing them. Twenty have specific ground-truth spending categories. The other fourteen include ambiguous purchases, person-to-person payments and movements outside spending. Four of the twenty known-purpose rows use opaque local merchant descriptions and remain unresolved after the fixes.

| Metric | Initial audit | After fixes on the same cases |
| --- | ---: | ---: |
| Accuracy among suggested categories | 11 of 13 (84.62%) | 16 of 16 (100%) |
| Suggestion coverage | 13 of 34 (38.24%) | 16 of 34 (47.06%) |
| Category unresolved rate | 21 of 34 (61.76%) | 18 of 34 (52.94%) |
| Recall among known purposes | 11 of 20 (55.00%) | 16 of 20 (80.00%) |

The audit caught a processor-mediated peer payment whose memo mentioned a merchant, and a card purchase whose category text conflicted with the merchant. The categorizer now preserves uncertainty for the processor payment and ignores generic card and rail fields when locating the merchant. All fourteen explicit flow expectations passed after these fixes. Reusing the audit rows verifies the corrections. The after-fix results are regression results on synthetic data.
## Post-testing refinement benchmark

Both runs evaluated the same 38 synthetic CSV-shaped rows with the same categories, from the parser onward. The set includes aliases, truncated names, trade names, payment processors, individuals and cash movements. The labels are synthetic and the comparison measures this dataset.

| Metric | Previous | Refined |
| --- | ---: | ---: |
| Evaluated | 38 | 38 |
| Category suggestions | 4 | 21 |
| Correct suggestions | 4 | 21 |
| Incorrect suggestions | 0 | 0 |
| Rows without a category suggestion | 34 | 17 |
| Precision among suggestions | 100% | 100% |
| Suggestion coverage | 10.5% | 55.3% |
| High-confidence expense suggestions | 2 (5.3%) | 15 (39.5%) |
| Other category suggestions requiring review | 2 | 6 |

Rows without a category include eligible non-expense movements. Merchant rules stay on this device, scoped to the signed-in user. **Remember similar transactions** records a confirmed example. **Remember this merchant on this device** saves a debit rule after the ledger change succeeds. Conditional rules remain available. A generic business term, a masked identifier or proximity in date and amount still cannot establish purpose on its own. The previous 34-row comparison now suggests 17 categories, all matching their labels, and all 14 checked cash-flow labels still match.
