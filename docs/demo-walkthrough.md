# Demo walkthrough

Eleven short demos, in order, each with the command and what you should see. Expected output comes from my test run on Keycloak 26.6.3 with the Northwind realm after projects 1 to 4; IDs, times and hashes will differ.

Before each demo, start a transcript for the write-up:

```powershell
Start-Transcript -Path C:\Users\Admin\blog-notes\p5-demoN-<name>.txt -Append
# ... demo ...
Stop-Transcript
```

## 0. Setup (once)

1. The lab is up and `terraform/keycloak/access-review.tf` is applied (HANDOVER.md).
2. `.\scripts\write-env.ps1`, `npm install`, `npm test` (29 pass).
3. The reviewers need a password: alice.chen, carol.nguyen, erin.walsh, kevin.brooks, leah.morgan, paul.ng. Send each a welcome email from jml-scim (`npm run welcome -- alice.chen`, ...), or in the Keycloak admin console: Users > the user > Credentials > Set password, Temporary off.
4. Start from an empty bot: `Remove-Item -Recurse -Force data` (only if you ran it before).
5. Keep `npm run dev` running in its own window (page on http://localhost:3007).

## 1. A clean lab has nothing to report

```powershell
npm run findings
```

```
Snapshot 1: keycloak. 50 accounts (50 in scope), 66 entitlements, 50 people in HR.
Keycloak evidence: sign-in events on (seen since 2026-12-17), admin events on.
0 findings.
```

Point to make: HR is the source of truth and Terraform built the realm from it, so everything is explained.

## 2. Drift, the way it happens in real life

Two things the review should catch:

- An admin hands out access in the console. Do it by hand on camera (Users > bob.martin > Role mapping > Assign role > it-admin), or run all four at once:

  ```powershell
  $env:DEMO_ADMIN_USER = 'admin'; $env:DEMO_ADMIN_PASSWORD = '<lab admin password>'
  npm run demo:drift
  ```

  It gives bob.martin `it-admin`, gives erin.walsh `finance-approver`, creates `temp.contractor` with `it-admin`, and adds maya.singh to Sales.

- A leaver whose offboarding hasn't run. In iam-lab, change frank.diaz's `status` to `leaver` on a branch, open the PR and merge it, but **don't run terraform apply yet** (that's the JML lag the review catches).

```powershell
npm run findings
```

```
7 findings.
  critical leaver-with-access  keycloak frank.diaz      HR lists frank.diaz as a leaver, but in keycloak the account is still enabled and it still holds Marketing.
  critical orphan-account      keycloak temp.contractor temp.contractor in keycloak matches nobody in the HR feed. Holds it-admin.
  high     not-in-hr           keycloak bob.martin      Holds it-admin in keycloak, but HR lists no extra roles. Granted 2026-12-17 22:25 UTC by user b7b867e8 from 127.0.0.1.
  high     not-in-hr           keycloak erin.walsh      Holds finance-approver in keycloak, but HR lists it-admin. Granted ...
  high     sod-conflict        keycloak erin.walsh      erin.walsh holds both it-admin and finance-approver (this is the it-admin side). Could create an account for someone and then approve payments to them.
  high     sod-conflict        keycloak erin.walsh      ... (this is the finance-approver side) ...
  medium   not-in-hr           keycloak maya.singh      In group Sales, but HR puts maya.singh in EPD. Granted ...
```

"Granted ... by user b7b867e8" is the admin's user ID in the master realm, from Keycloak's admin events.

## 3. Start the campaign

```powershell
npm run campaign:start -- --name "Q4 2026 access review"
npm run campaign:status
```

```
Started campaign 2026-12-17-a: 21 items for 7 reviewers, due 2026-12-31. 0 findings noted without a review item.
Emails written to data/outbox/ (MAIL_MODE=outbox).
2026-12-17-a "Q4 2026 access review": open, due 2026-12-31
  alice.chen     open         3
  carol.nguyen   open         5
  erin.walsh     open         2
  grace.park     open         1
  kevin.brooks   open         1
  leah.morgan    open         1
  thomas.wood    open         8
```

Open one of the `.eml` files in `data/outbox\` (Outlook or Thunderbird opens them). With `MAIL_MODE=smtp` they really go out through Brevo and land in your inbox via Cloudflare Email Routing. Show http://localhost:3007/campaigns: the progress page (localhost only).

Why thomas.wood has 8: heads of department have no manager in HR, so their access goes to the first fallback reviewer (`policy/campaign.json`).

## 4. A manager's review, and the rubber-stamp guard

Sign in at http://localhost:3007 as **alice.chen**. Bob's `it-admin` is at the top, flagged high, with the reason and who granted it.

1. Choose **Keep**, no comment, Save. Expected: `This item is high risk: say why the person still needs it.`
2. Keep with "Covering IT on-call this month". Expected: `Kept. It goes to erin.walsh, the role owner, for a second check.`

## 5. The role owner's second check, and an orphan account

Sign out, sign in as **erin.walsh** (owner of it-admin, and IT's account reviewer).

1. Bob's it-admin shows "Second check: you own this role. Kept by alice.chen." Revoke: "On-call does not need admin rights". Expected: `Saved: revoked.`
2. `temp.contractor`: "Not in the HR feed", critical. **Disable account**: "No contract on file".

## 6. Separation of duties, and no self-review

Sign in as **carol.nguyen** (Erin's manager):

1. Erin's `finance-approver`: Revoke, "Separation of duties: IT admins do not approve payments".
2. Erin's `it-admin`: Keep, "She is our IT administrator". Expected: `Kept. It goes to thomas.wood, the role owner, for a second check.` The owner of it-admin is Erin herself, and Carol did stage 1, so it goes to the fallback.
3. Dan Okafor's `hr-admin`: Revoke, "Moved to payroll work, no longer edits records". (HR lists this role: watch where it goes in demo 8.)

Then **kevin.brooks**: revoke Maya's Sales group ("Sales pilot ended"). And **leah.morgan**: Frank Diaz's account, **Disable account** ("Left the company").

## 7. Reminders and escalation, without waiting two weeks

```powershell
npm run demo:keep-unflagged
npm run campaign:remind -- --now 2026-12-28T09:00:00Z
```

```
18 answers recorded. Still open (flagged):
  high     erin.walsh it-admin -> thomas.wood
Reminded 1 reviewer(s), escalated 1 item(s).
  item 6: thomas.wood -> paul.ng
```

`demo:keep-unflagged` keeps every item with no findings (the audit log and report say "recorded by demo-script", not the reviewer). Then on day 11 Thomas still hasn't answered, so the item goes to the next person who can review it independently. Sign in as **paul.ng** and keep Erin's it-admin ("Confirmed with Carol, IT admin is her job").

Point to make: if nobody answers, `onNoResponse: revoke` removes the access at close. Ignoring the email is not a way to keep it.

## 8. Close, revoke, and check it worked

```powershell
npm run campaign:close
npm run campaign:apply
```

```
Remediation plan for 2026-12-17-a:
  remove-role  keycloak Remove realm role it-admin from bob.martin
  hr-change    keycloak Remove hr-admin from dan.okafor in hr/employees.csv, merge, terraform apply
  remove-role  keycloak Remove realm role finance-approver from erin.walsh
  disable      keycloak Disable frank.diaz in keycloak and end its sessions
  remove-group keycloak Remove maya.singh from Sales in keycloak
  disable      keycloak Disable temp.contractor in keycloak and end its sessions
Carry out this plan? Only "yes" is accepted: yes
  done      bob.martin it-admin
  hr-change dan.okafor hr-admin
  ...
Verified with a fresh snapshot: 5 gone, 1 still there (HR changes and manual steps stay until done).
Report: reports/2026-12-17-a/report.md
```

Show in Keycloak: bob has no it-admin, temp.contractor and frank.diaz are disabled. Open `reports\2026-12-17-a\report.md` in VS Code (Markdown preview).

## 9. The HR change, through Terraform

Dan's `hr-admin` comes from the HR feed, so removing it in Keycloak would come back on the next `terraform apply`. The bot wrote the fix instead:

```powershell
cd C:\Users\Admin\iam-lab
git switch main; git pull; git log --oneline -1
git switch -c hr/q4-review-dan-okafor
Copy-Item C:\Users\Admin\access-review-bot\reports\2026-12-17-a\employees.proposed.csv hr\employees.csv
git diff            # one line: dan.okafor loses hr-admin
git commit -am "Q4 access review: remove hr-admin from dan.okafor"
git push -u origin hr/q4-review-dan-okafor
```

Merge the PR, then from up-to-date main:

```powershell
git switch main; git pull; git log --oneline -1
.\scripts\load-env.ps1
terraform -chdir=terraform/keycloak plan
```

Expected: `Plan: 0 to add, 1 to change, 1 to destroy.` The change is frank.diaz's groups (the leaver merge from demo 2 finally applied); the destroy is `keycloak_user_roles.extra["dan.okafor"]` (his only extra role). Anything else: stop. Apply, then plan again: No changes. Back in the bot:

```powershell
npm run report
```

```
Re-checked: 6 gone, 0 still there.
```

## 10. Dormant access, rehearsed

```powershell
npm run findings -- --now 2027-04-01T09:00:00Z
```

Expected: about 49 findings. Everyone who hasn't signed in since the events were turned on is now flagged: high for privileged roles, medium otherwise. The people you signed in as in demos 4 to 7 show "Last signed in ... days ago" instead. (This stores a snapshot dated in the future; it doesn't affect campaigns.)

## 11. Tamper-evident audit log

```powershell
npm run verify-log
npm run demo:tamper
```

```
Audit log intact: 53 entries, last hash b8400d8e...
Real log:     intact, 53 entries
Copy, after changing entry 13 (erin.walsh's revoke -> keep):
              BROKEN at entry 13: entry was changed after it was written
```

The report ends with the same last hash: commit the report and the log can't be quietly rewritten.

## 12. Okta and Entra ID (when connected; not yet tested live)

Set `OKTA_ORG_URL` and `OKTA_REVIEW_TOKEN`, apply iam-lab `terraform/entra` and run `.\scripts\write-env.ps1 -Force`. Then grant a pilot user an extra group in Okta by hand (Directory > Groups > nw-role-finance-approver > Assign people > erin.walsh) and run `npm run findings`. Expected: `not-in-hr` for Okta, and an `sod-conflict` across Keycloak (it-admin) and Okta (finance-approver). Entra users show "last sign-in unknown". If either fails, send me the output.
