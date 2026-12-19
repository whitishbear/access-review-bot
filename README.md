# Access review bot

Periodic access reviews (user access certification) for the [Northwind Lab](https://github.com/whitishbear/iam-lab), built on free tiers only.

Every quarter, someone has to answer "does each person still need the access they have?". Microsoft sells that as Entra ID Governance; the free tier has no access reviews and doesn't even record when a user last signed in (`signInActivity` needs P1). This bot does the whole loop itself, across Keycloak, Okta and Entra ID:

1. **Collect** who has what, from every identity provider, next to the HR feed that says who should.
2. **Flag** what looks wrong: access HR doesn't explain, orphan accounts, leavers who still sign in, separation-of-duties conflicts, access nobody uses, people who moved department.
3. **Ask** the right people: the manager first, then the role's owner for privileged roles. Nobody reviews their own access. Reminders, escalation, and no answer means revoke.
4. **Revoke** what reviewers rejected, in the right place, then **verify** with a fresh snapshot that it is really gone.
5. **Prove** it: a report per campaign and a hash-chained audit log.

Write-up: [gilbertobi.com/blog](https://gilbertobi.com/blog) (coming). "Northwind" is a fictional company; every person in it is synthetic test data.

## How it fits together

```
 hr/employees.csv (iam-lab)            Keycloak  (events + admin API)      Okta (optional)   Entra ID (optional, read only)
          |                                 |                                   |                    |
          +---------------+-----------------+-----------------------------------+--------------------+
                          |
                    collect (snapshot)  -->  rules (6, one file each)  -->  findings
                          |
                    campaign: one item per piece of non-birthright access
                          |
          reviewers sign in (OIDC, access-review client)  ---  keep / revoke, comment
          stage 1 manager  ->  stage 2 role owner (privileged)  ->  reminders, escalation
                          |
                    close: no answer = revoke  -->  remediation plan
                          |
       +------------------+-------------------+----------------------+
   remove in Keycloak/Okta        HR change (proposed CSV)        manual step (Entra)
       |                                  |
       +----------- fresh snapshot: verified gone? -----------> report.md + decisions.csv + audit hash
```

### Where a revoke goes

This is the part most tools get wrong in a lab where Terraform builds access from HR:

| The access is... | Revoke means | Why |
|---|---|---|
| Listed in `hr/employees.csv` (`roles` column) | An **HR change**: the bot writes `employees.proposed.csv`; you merge it in iam-lab and `terraform apply` | Removing it in Keycloak would come back on the next `terraform apply`. The source of truth must change |
| Not in HR (granted by hand) | **Removed directly** through the Keycloak or Okta API | Terraform doesn't manage it, so it stays gone |
| An orphan account, or a leaver still enabled | **Account disabled** (and its sessions ended) | Agrees with HR: nobody, or a leaver |
| In Entra ID | **Manual step** in the report | The bot is read only in the tenant on purpose |

After `apply`, the bot takes a new snapshot and marks each revoke "verified gone" or "still present". `npm run report` re-checks later, for example after the HR change is merged and applied.

## Evidence

| Question | Keycloak | Okta | Entra ID Free |
|---|---|---|---|
| When did they last sign in? | Last `LOGIN` event (events kept 400 days, enabled by iam-lab `access-review.tf`) | `lastLogin` on the user | Unknown: `signInActivity` needs P1 |
| Who granted this role, and when? | Admin events (with details) | Not collected | Assignment date |
| Is the account enabled? | Yes | Status | `accountEnabled` |

"Never signed in" only counts as dormant once the bot has watched for longer than `DORMANT_DAYS` (default 90), so a fresh lab doesn't call everyone dormant.

## Rules

One file each in `src/rules/`:

| Rule | Severity | What it catches |
|---|---|---|
| `leaver-with-access` | critical | HR says leaver, account still enabled or still holds access (JML failed or was undone) |
| `orphan-account` | high, critical with privileges | Enabled account HR doesn't know |
| `not-in-hr` | high for privileged roles, else medium | A role or group HR doesn't explain, with who granted it |
| `sod-conflict` | high | Two roles from `policy/sod.json` held by one person, in any IdP (it-admin in Okta + finance-approver in Keycloak counts) |
| `dormant` | high with privileges, else medium | No sign-in for `DORMANT_DAYS` |
| `mover` | medium | Changed department since the last campaign |

Birthright access (the `employee` role and the department group HR assigns) is never put in front of a reviewer.

## Policy

`policy/` is plain JSON, meant to be edited:

- `entitlements.json`: each role's description, owner and whether it is privileged. A role not listed counts as privileged.
- `sod.json`: role pairs one person must not hold.
- `campaign.json`: duration (14 days), reminders (every 3 days), escalation (day 10), `onNoResponse` (`revoke`), when a comment is required, fallback reviewers, the lab domain and exclusions (for example a break-glass account).

## Run it

Needs Node.js 22.13 or later (built-in SQLite) and the Northwind Lab with `terraform/keycloak/access-review.tf` applied.

```powershell
npm install
.\scripts\write-env.ps1        # .env from the lab's Terraform output
npm test

npm run findings               # snapshot + findings, changes nothing
npm run campaign:start         # emails go to data/outbox/ (MAIL_MODE=outbox)
npm run dev                    # reviewers sign in at http://localhost:3007
npm run campaign:status
npm run campaign:remind        # also runs every hour inside npm run dev / npm start
npm run campaign:close         # no answer = revoke, then a remediation plan
npm run campaign:apply         # shows the plan, asks for "yes", verifies
npm run report                 # reports/<campaign>/report.md and decisions.csv
npm run verify-log             # checks the audit hash chain
```

`--now 2027-01-10T09:00:00Z` on `findings`, `campaign:remind`, `campaign:close` and `campaign:apply` rehearses a later date (dormancy, reminders, escalation) without waiting.

Docker: `docker compose up -d --build` runs the page and the hourly tick; it joins the lab's network so the tunnel can publish `review.gilbertobi.com`. CLI commands then run inside it: `docker compose exec review node src/cli.js status`.

Okta: set `OKTA_ORG_URL` and `OKTA_REVIEW_TOKEN` (Security > API > Tokens). Entra ID: apply iam-lab `terraform/entra` (it adds a read-only app registration), then run `write-env.ps1 -Force` again.

## Security notes

- Two Keycloak clients: the page reviewers sign in to has no admin rights; the bot's machine client has only `view-users`, `view-events` and `manage-users`.
- Reviewers can only decide items routed to them (checked on the server), with a CSRF token per session; no JavaScript in the page and a strict CSP.
- Comments are required to revoke, and to keep anything high risk, so "approve all" isn't possible.
- The campaign progress page (`/campaigns`) shows everyone's access: localhost only unless `REPORT_PUBLIC=on`.
- The audit log is a SHA-256 hash chain. Each report prints the last hash; committing the report anchors it.
- In Entra ID the bot is read only (`User.Read.All`, `Application.Read.All`). Okta API tokens carry the rights of the admin who made them: in production use an OAuth service app with only `okta.users.read`, `okta.groups.manage`.

## Limits

- Okta and Entra ID connectors are written against the documented APIs and unit-tested with mocked responses, not yet run against the live tenants.
- Keycloak admin events name the admin by user ID only (the master realm is out of the bot's reach).
- Client roles, OpenFGA delegations (project 4) and SCIM targets (project 1) aren't collected yet.
- One process, one SQLite file: fine for a lab, not for 10,000 people.

## License

[MIT](LICENSE)
