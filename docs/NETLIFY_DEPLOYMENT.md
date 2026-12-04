# GitHub and Netlify releases

Production is the existing [Expense Tracker site](https://jovial-pie-81292d.netlify.app/). GitHub `main` is the production source once the Netlify project is linked. The cloud build uses the in-place workspace mode, which retains the current Supabase project, PowerSync origin, Google callback URL, and browser storage identifiers. The deployment only publishes frontend files.

## Link the existing project

1. Open the existing [Netlify project’s Deploys page](https://app.netlify.com/projects/jovial-pie-81292d/deploys). Record the currently published deploy ID or permalink. Use **Lock to stop auto publishing** on that deploy while validating the first Git release. [Netlify deploy management](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)
2. In **Project configuration → Environment variables**, add the four values below for **Production** builds. Use the verified local in-place environment or the existing provider dashboards. Leave **Contains secret values** unchecked for these browser-facing settings. Keep the values out of GitHub and chat. [Netlify environment variables](https://docs.netlify.com/build/environment-variables/get-started/)

   | Netlify variable | Value source |
   | --- | --- |
   | `EXPENSE_PRODUCTION_SUPABASE_URL` | Existing in-place `VITE_SUPABASE_URL`, without a trailing slash |
   | `EXPENSE_PRODUCTION_SUPABASE_PUBLISHABLE_KEY` | Existing in-place `VITE_SUPABASE_ANON_KEY`, the browser publishable key |
   | `EXPENSE_PRODUCTION_POWERSYNC_URL` | Existing in-place `VITE_POWERSYNC_URL` |
   | `EXPENSE_PRODUCTION_STATEMENT_IMPORT_ENABLED` | `true`, matching the published app |

3. In **Project configuration → Developer settings → Continuous deployment → Repository**, select **Link repository** and authorize the Netlify GitHub App for `rushiasodariya-commits/Expense-Tracker`. Choose `main` as the production branch. Leave the base directory at the repository root. The project reads the build commands and `netlify-publish` directory from `netlify.toml`. Enable Deploy Previews for PRs targeting `main` and leave branch deploys disabled. [Netlify repository linking](https://docs.netlify.com/build/git-workflows/repo-permissions-linking/) · [Deploy Previews](https://docs.netlify.com/deploy/deploy-types/deploy-previews/)
4. Require **Verify release** on `main` in GitHub branch protection. Require pull requests and an up-to-date branch, apply the rule to administrators, and leave force push and branch deletion disabled. The workflow runs lint, TypeScript, unit tests, SQL fixtures, dependency audit, validated builds and browser smoke tests. The Netlify production build independently runs lint, TypeScript, unit and SQL tests, the dependency audit, and the production artifact validator before it can produce a deploy. [GitHub protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
5. For a pending pull request, review its Deploy Preview and confirm that `/release.json` reports `netlify-preview` before merging. The preview uses the demo workspace. If the verified changes are already on `main`, use **Deploys → Trigger deploy → Deploy project** to start the first Git-backed production build while publishing is locked. [Netlify deploy management](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)
6. On the successful deploy permalink, check the root page, manifest, worker and `/release.json`. The marker should report `netlify-inplace` and the full `main` commit. Publish the verified deploy and confirm the same commit on the [production release marker](https://jovial-pie-81292d.netlify.app/release.json). Confirm Google sign-in on the existing production URL and sync with an authorized synthetic account before enabling automatic publishing.

The app uses hash routes and returns Google OAuth to `/`. The installed PWA handles the `receive-share` POST in its worker. Netlify serves missing files with their normal HTTP status. The build ships the site’s CSP and revalidation rules in `_headers` and gives versioned assets an immutable cache lifetime. A waiting worker can apply the update after the user saves and selects **Reload app**, or after the last old tab closes. The first transition from an older build may require closing all open tabs for this site once. A waiting worker keeps its update separate from the active application until activation.

## Future updates

Create a branch from current `main`. Run `npm ci`, `npm run verify`, and `npx --no-install playwright-core install --only-shell chromium` followed by `npm run test:release-browser`. Open a pull request. Review the synthetic Deploy Preview and pass the required check before merging. Netlify builds and publishes the merge automatically. Check the Netlify deploy detail and the public `release.json` for the same commit.

## Rollback

Lock automatic publishing in the existing Netlify project. Open **Deploys**, select the saved known-good deploy, and use **Publish deploy**. Verify the site at the same URL and check the production release marker when that deploy includes one. Let running PWAs install the reverted worker and reload after saving. Leave Supabase, Google, PowerSync and browser storage in place. Revert the faulty Git change through a new PR so GitHub and Netlify agree before unlocking automatic publishing. [Netlify rollback and locks](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)
