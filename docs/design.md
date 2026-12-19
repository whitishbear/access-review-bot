# Design notes

Why the bot works the way it does. Good material for the write-up.

## 1. The free tier gap

Entra ID Free has no access reviews (Entra ID Governance) and no `signInActivity` on users (P1). Okta Integrator Free has no Identity Governance either. So the bot keeps its own evidence:

- **Keycloak sign-in events.** `access-review.tf` turns on `LOGIN`, `LOGIN_ERROR`, `LOGOUT` and `CLIENT_LOGIN` events, kept 400 days. The bot asks for each user's newest `LOGIN` (`GET /admin/realms/northwind/events?type=LOGIN&user=<id>&max=1`). `CLIENT_LOGIN` isn't used yet: it is there for project 6 (machine identities).
- **Keycloak admin events with details.** Every role or group grant is stored with the role names, the time, the admin's user ID and IP. That turns "bob has it-admin" into "bob got it-admin by hand at 22:17 from 127.0.0.1", which is what a reviewer needs.
- **The evidence window.** The bot records when it first saw events enabled. A missing sign-in only counts as dormant once that window is longer than `DORMANT_DAYS`; before that, privileged accounts get a low "not seen yet" note.

## 2. HR is the source of truth, and Terraform is not a reviewer

The lab builds users, groups and roles from `hr/employees.csv` with Terraform. Two consequences:

1. **Terraform won't remove access it didn't grant.** `keycloak_user_roles` uses `exhaustive = false` and Okta's `okta_group_memberships` only tracks the members it lists. A role granted by hand in the console stays forever. Only a review (or a detective control like this bot) finds it.
2. **Revoking HR-granted access in the IdP doesn't stick.** The next `terraform apply` puts it back. So a revoke of a role HR lists becomes an HR change: the bot writes `employees.proposed.csv` with only that role removed, and verifies after the HR change is merged and applied.

Tested on a real Keycloak 26.6.3: after the HR change, `terraform plan` shows the role mapping being removed, and after apply `npm run report` marks the item "HR change made, verified gone". After the bot removes a hand-granted role directly, `terraform plan` says No changes.

## 3. Who reviews

| | Stage 1 | Stage 2 (privileged roles, after "keep") |
|---|---|---|
| Normal case | The person's manager (HR) | The role owner (`policy/entitlements.json`) |
| No manager (heads of department) | First fallback reviewer | |
| Not in HR (orphan) | The account owner (IT) | |
| Would review themselves, or did stage 1 | Next one up the management chain, then the next fallback | Same |
| No answer by day 10 | Escalated to the reviewer's manager, once | Same |

Managers know whether the job needs it; owners know what the role can do. The two stages are always two different people. If nobody independent is left, the manager's "keep" stands and the item's history says the second check was skipped, so the gap shows in the report instead of blocking the review.

## 4. Fighting rubber-stamping

- Birthright access is never shown (it would be 50 "yes" clicks a quarter).
- Flagged items come first, with the reason in plain words.
- A comment is required to revoke, and to keep anything high or critical.
- No "approve all" button. (`npm run demo:keep-unflagged` exists for recordings only, and the audit log names the script, not the reviewer.)
- No answer means revoke (`onNoResponse`), so ignoring the email isn't a way to keep access.

## 5. Closed loop

Most review tools stop at "decision recorded". Here, after `apply` the bot takes a fresh snapshot and checks each revoke is really gone. An HR change or a manual Entra step stays "still present" until someone does it, and `npm run report` re-checks.

## 6. Audit log

Each entry's hash covers its contents and the previous hash (SHA-256). Changing an old decision breaks every hash after it; `npm run verify-log` finds the first broken entry, and `npm run demo:tamper` shows it on a copy. The report prints the last hash: once the report is committed to git, the log can't be rewritten without the commit disagreeing.

## 7. Least privilege

| Identity | Rights | Why not less |
|---|---|---|
| `access-review` (Keycloak) | Sign-in only | |
| `access-review-bot` (Keycloak) | `view-users`, `view-events`, `manage-users` | `manage-users` is needed to remove roles and disable accounts. Role details come from the user's own mappings, so `view-realm` isn't needed |
| Entra app registration | `User.Read.All`, `Application.Read.All` | `Application.Read.All` is the least privilege for `appRoleAssignedTo`. No write: `AppRoleAssignment.ReadWrite.All` would let the bot grant itself anything |
| Okta API token | The rights of the admin who made it | Okta tokens can't be scoped. In production: an OAuth service app with `okta.users.read` and `okta.groups.manage` |

## 8. Compared with a real IGA product

Entra ID Governance, SailPoint and Saviynt do the same loop at scale, with access request workflows, peer-group outlier analysis, and connectors to hundreds of apps. The ideas here are the same ones: an authoritative source, birthright vs requested access, risk-ranked items, multi-stage certification, fail-closed, closed-loop remediation, and evidence for the auditor.
