# REC Code — Security

The controls that exist today, the ones that are planned, and the findings
accepted deliberately. Each control names the file that implements it; if
the two disagree, the code is right and this document is a bug.

**Security contact:** _to be named by the college_. Until then, report a
suspected vulnerability privately to the repository owner, never in a
public issue.

---

## 1. What is being protected, and from whom

| Asset | Main threat |
|---|---|
| Assessment and contest integrity | students submitting hostile code; students attacking the web app; a compromised judge host forging results |
| Student data (names, roll numbers, results) | account takeover; injection; data leaving through logs or a judge host |
| Credentials and secrets | leaked `.env` files; secrets committed to git; a judge host holding more than it needs |
| The audit trail | an insider rewriting history |

Student code is the most hostile input in the system. It never runs in the
web process — `apps/web` cannot import `child_process` (lint and
`tests/repo/judge-isolation.test.ts`) — and is judged only on separate,
credential-free judge hosts (§6).

---

## 2. Authentication

* **No public sign-up.** Accounts come from the LMS roster (the identity
  source of record) or the development seed. A roster account arrives with
  no password and signs in through the LMS. A department may instead give
  it an initial or temporary password (below), which the holder must
  replace at the first sign-in with it. Either way, nobody else's choice of
  password is good for more than one sign-in.
* **Passwords: Argon2id, m=19456 KiB, t=2, p=1** (the OWASP minimum),
  via `@node-rs/argon2` (`apps/web/src/lib/auth/password.ts`). Minimum 10
  characters with at least one letter and one number.
* **No user enumeration by timing.** A sign-in for an unknown account is
  verified against a real Argon2id hash of a random string, so both paths
  cost the same.
* **Sign-in rate limits:** per 5 minutes (15 until the December 2026
  trial run), 5 failed attempts per account
  from one hashed client address, 30 per account from all addresses and 100
  per hashed address (`apps/web/src/lib/auth/sign-in-budget.ts`). The
  super-admin can turn the per-account lock off on `/super/settings/policy`
  (`security.loginLockout.enabled`, SECURITY-audited); the 100-per-address
  bucket stays on either way, because it guards the server's Argon2id
  budget rather than an account. Keying the
  strict limit on account and address means a guesser fills their own
  bucket, not their victim's, and a hall behind one NAT address is not
  locked out by its own typos. Wrong second-factor codes are capped
  separately at 10 per account per 15 minutes across challenges, and a
  correct password does not reset that count. Each limit is a Redis sliding
  window shared by every web instance (`apps/web/src/lib/rate-limit.ts`). If Redis is unreachable the limiter
  fails open with a logged warning — refusing every sign-in during a Redis
  outage would turn a cache failure into a full outage — and the Argon2id
  cost still bounds guessing speed.

### The sign-in flow

`/login` is a server-rendered page with no JavaScript
(`apps/web/src/pages/login.tsx`, `docs/ARCHITECTURE.md`); its form is a
plain `POST` to `/api/auth/login` (`apps/web/src/app/api/auth/login/route.ts`,
logic in `apps/web/src/lib/auth/sign-in.ts`; tested in
`apps/web/test/login-route.test.ts`).

* **Login CSRF.** The handler refuses a cross-site post before it reads the
  body: `Sec-Fetch-Site` must be `same-origin`, or, without Fetch Metadata,
  `Origin` must match `Host` (`apps/web/src/lib/help/same-origin.ts`). The
  session cookie is `SameSite=Lax` on top (§3).
* **Bounded input.** Only an `application/x-www-form-urlencoded` body of at
  most 16 KiB is read (the form's largest legitimate body is under 10 KiB);
  anything else is answered as a missing field without touching the
  database. Zod then bounds the identifier (254) and password (1,024).
* **Every answer is a `303 See Other`** with a relative `Location`. Success
  goes to `homeForRole(role)` — a fixed path per role — with one narrow
  exception: a `next` that is exactly an assessment's readiness page
  (`/assessments/<slug>/readiness`, matched by
  `apps/web/src/lib/auth/return-path.ts`), where Safe Exam Browser opens a
  paper with no cookies. Any other `next` is ignored, so there is no open
  redirect. Failure goes to `/login?error=<code>` (keeping a valid `next`); the page maps the code to its message
  (`apps/web/src/lib/auth/sign-in-errors.ts`), so nothing a third party puts
  in a link is echoed: an unknown code shows the plain form, `retry` must be
  a whole number of minutes and `ref` must have the support-reference shape.
  Every credential failure (unknown account, wrong password, an account
  without a password) is the same code, `credentials`; an inactive account
  is named only to someone who proved the password.
* **The identifier is never in the URL.** The roll number or email typed
  before a failure is carried in `recx_login_id` — `HttpOnly`,
  `SameSite=Lax`, `Path=/login`, `Max-Age=60`, `Secure` in production — and
  the page clears it as soon as it reads it (shared lab machines); React
  escapes it back into the field.
* **Unexpected errors** go to `/login?error=unavailable&ref=<id>`; the same
  reference is in the server log line.
* **Unchanged from before:** the per-account and per-IP rate limits run
  before Argon2id; unknown and password-less accounts are verified against
  the decoy hash (equal timing); failures on a real account are audited
  (`auth.login_failed`, `SECURITY`) and successes too (`auth.login`).
* **Session rotation.** A successful sign-in deletes whatever session the
  browser carried and mints a new token (§3) before redirecting.

### Changing a password you know (Phase 11b)

`/profile/settings` → "Password", for every signed-in role. Until Phase 11b
nobody could change their own password at all: a super-admin who suspected
theirs was known had to ask for a reset link to replace it.

* **The current password is required** and verified with Argon2id. A change
  that only needed a live session would turn any unlocked laptop in a lab
  into a permanent account takeover.
* That makes the form a guessing oracle, so it is **rate-limited** with
  the sign-in budget (5 per account per address per 5 minutes) and a wrong current password is audited as
  `auth.password_change_failed` (`SECURITY`).
* **Every session ends, including the one making the change**, and the
  person signs in again. Keeping the current session alive would be
  friendlier and would leave whoever prompted the change still signed in on
  their own machine.
* An account with no password is told to ask its department for a temporary
  one rather than asked for a password it does not have.

### Changing a password from the sign-in page (2026-12-01)

`/change-password`, linked from `/login` as "Change your password", takes a
roll number or email, the **current** password and the new one twice. It
replaced the emailed reset link below, because this deployment sends no mail
and that link could never arrive. `apps/web/src/lib/auth/change-password.ts`
has the logic, `/api/auth/change-password` the route, and
`apps/web/test/change-password-public.test.ts` the tests. The old address
`/forgot-password` redirects here.

It is a sign-in in all but its result, and is held to the same rules:

* **It spends the sign-in budget.** It uses the same Redis keys as sign-in,
  per account and address, per account and per hashed address (5, 30 and 100
  per 15 minutes). Separate
  buckets would double the guessing rate by alternating between the pages.
* **No enumeration.** An unknown account, a password-less account and a
  wrong current password are all `credentials`, after a real Argon2id
  verification (against the decoy hash where there is no account), so
  timing says nothing either. An inactive account is named only to somebody
  who proved the password. A wrong current password on a real account is
  audited as `auth.password_change_failed` (`SECURITY`, `via: sign-in page`).
* **A second factor is not bypassed.** An account with a confirmed sign-in
  code is refused (`second-factor`) and told to sign in and use Profile →
  Settings. Otherwise a stolen password alone could lock the owner out.
* **The new password is checked first** (match, policy, not equal to the
  current one), so a typo costs no Argon2id work and none of the budget.
* **Success ends every session** of the account, clears
  `mustChangePassword` (so it also replaces an initial or temporary
  password, which it must differ from), is audited as `auth.password_changed`
  with `via: sign-in page`, and lands on `/login?reset=1`. Same-origin check,
  16 KiB body cap and code-only error query, as for sign-in.

### A forgotten password: the department sets a temporary one (2026-12-01)

With no mail there is no self-service way back from a forgotten password, so
it is the department's: `/admin/students/[id]` → "Set a temporary password"
(`setStudentTemporaryPassword`, `apps/web/src/server/actions/admin-students.ts`).

* **Scoped like everything else there.** An ADMIN reaches only students
  their scope covers; a missing and an out-of-scope id are the same
  not-found. Rate-limited per acting admin (60 an hour).
* **Good for one sign-in.** It sets `mustChangePassword`, the Phase 11f
  initial-password mechanism: every page and action refuses until the student
  chooses their own at `/account/new-password`, and that must differ from
  the temporary one.
* **Every session of the student ends**, and the change is audited as
  `student.password.temporary_set` (`SECURITY`) with the admin's reason,
  never the password. The same policy applies as for any password.
* **Staff accounts are not covered.** This reaches students only. A staff
  member who forgets their password needs a super-admin, and there is no
  page for that yet.

### Setting a password: the one-time link (Phase 11a, dormant since 2026-12-01)

**Dormant.** The route that issued links (`/api/auth/forgot-password`) was
removed on 2026-12-01 because this deployment sends no mail, so no new link
can exist. `/reset-password` and `lib/auth/password-reset.ts` are kept, and
still refuse anything that is not a real, unspent, unexpired link, so mail
can come back without rebuilding them. What follows describes the mechanism
as built.

A roster import creates every student with no password at all — the LMS is
the identity source and no password crosses that boundary
(`apps/web/src/lib/admin/roster.ts`) — so until Phase 11a an imported
student had no way to obtain one and only the seed's accounts could sign
in. `/forgot-password` → mail → `/reset-password` is that way, and it is
the same mechanism for "I never had one" and "I forgot mine"
(`apps/web/src/lib/auth/password-reset.ts`).

* **The token is never stored.** A row holds sha256(token), like a session
  token, a judge node token and a client address. Somebody who reads the
  table cannot sign in as anybody.
* **256 bits, one hour, one use.** 32 CSPRNG bytes, base64url. Spending a
  link is a single conditional `UPDATE … WHERE "consumedAt" IS NULL AND
  "expiresAt" > now`, whose row count decides the race between two browsers
  holding the same link; the loser is told the link is not valid, which is
  true. A trigger (`PasswordReset_spend_once`) refuses clearing
  `consumedAt`, and refuses moving a row to another account or token, so no
  code path can replay or redirect a link.
* **Asking tells the asker nothing.** `?sent=1` is the answer for an
  account that exists, one that may not sign in, and an identifier that was
  never here — including when the rate limit refuses, because a "too many
  requests" answer would confirm the identifier was worth asking about. The
  budget is spent on sha256(identifier), not on the account, so asking
  repeatedly about an address with no account is bounded too.
* **Refusals do not say which.** Expired, already spent, superseded and
  never-existed are one message
  (`apps/web/src/lib/auth/reset-errors.ts`). The page does not validate the
  token before showing the form either: checking first would hand out a
  free oracle for walking tokens.
* **Asking again supersedes.** The earlier links are marked spent, so a
  link mailed an hour ago stops working the moment a fresh one is asked
  for — the state an attacker with old mailbox access would want.
* **Setting a password ends every session** of that account
  (`destroyAllSessions`), after the new hash is committed. If somebody else
  was signed in, that is the moment to remove them.
* **A super-admin reset is announced** to every active super-admin by
  security mail, and both halves are audited as `SECURITY`
  (`auth.password_reset_requested`, `auth.password_reset_completed`) with
  the hashed address.
* **Rate limits:** 3 requests per hashed identifier and 10 per hashed
  address per hour; 20 spend attempts per hashed address per hour.
* **Mail is transactional.** The link is queued in `EmailOutbox` inside the
  same transaction that creates the row, so a rolled-back request never
  sends and a committed one always has its mail queued; the scheduler
  drains it. Nothing but the link is in the body, and the address is
  resolved at send time rather than stored.

### Signing in through REC Learning (OIDC, Phase 16i)

SPEC §1 makes the LMS the identity source of record. `/admin/students/import`
has acted on that since Phase 4 — every roster row needs its `lmsUserId`, and
the accounts it creates have `passwordHash = null` — and until this phase
there was no door those accounts could use. Operationally:
`docs/RUNBOOK.md` §2.21.

**Authorization code with PKCE, and nothing else.** No implicit flow, no
hybrid, no `response_mode=form_post`. The id_token is fetched from the token
endpoint over a back channel, so it never appears in a redirect URL, a
browser history entry or an access log. The client secret travels in a POST
body, server to server, and never reaches a browser.

**Three values, each doing one job.** `/api/auth/oidc/start` mints them,
puts each in an httpOnly cookie scoped to `/api/auth/oidc` and good for ten
minutes, and redirects:

| Value | What it makes impossible |
| --- | --- |
| `state` | A callback somebody else triggered completing in this browser. |
| `nonce` | An id_token captured earlier being replayed. |
| PKCE verifier (S256) | A stolen authorization code being worth anything on its own. |

All three are spent on arrival — the callback reads and **clears** them
before it does anything else, on every path including the successful one. A
state that survives a failed attempt is a state somebody can retry.

**The order of the checks, which is the security property.** The callback
does these in exactly this order and never out of it:

1. read and clear the three cookies;
2. refuse a provider error, by code, logged and never rendered;
3. compare `state` — a forged callback stops here, before anything is
   exchanged;
4. exchange the code over the back channel;
5. check the id_token's **algorithm** against an allow-list of exactly one
   (`RS256`) — `alg: none` and every HMAC variant fail here;
6. check its **signature** against the provider's JWKS, by `kid`;
7. only then read its **claims**: issuer, subject, audience, expiry (120 s
   leeway), age (600 s), and the nonce;
8. only then look for an account.

Nothing reads a claim for any purpose other than finding the key until the
signature has verified, and nothing touches the database until the claims
pass. `apps/web/test/oidc-provider.test.ts` runs this against a real OpenID
provider served on loopback with an RSA key generated in-process: `alg:
none`, an HS256 algorithm swap, a real signature from a key the provider
does not publish, a tampered payload, a `kid` naming the wrong key, and a
mid-rotation JWKS are each a case.

**No library.** `jose` is the obvious choice and is not in this repository.
Node 22 imports a JWK directly (`createPublicKey({ format: "jwk" })`), so
there is no key parsing to get wrong, and the algorithm is a hard-coded list
of one; against that is a new dependency in the ONE application that holds
`DATABASE_URL`. The verification is forty lines, and each negative case
above is a test.

**A sign-in never creates an account.** A subject with no roster row is
refused. `/admin/students/import` stays the only thing that creates
accounts: it reconciles roll numbers, refuses duplicate keys and leaves
conflicts to a super-admin, and none of that can happen inside a sign-in.
The sentence shown is the same for a subject the roster never knew and one
it no longer has, so a signed-in LMS user learns nothing about who else has
an account here.

**It reads one claim.** `sub`, for identity. Scopes asked for are `openid
profile email` and nothing more — no grades, no enrolments, no roster, no
groups. Nothing from the provider becomes a field on an account: a name, an
address or a photo arriving in a token is ignored, because the roster import
owns those and a sign-in is not an import.

**Its own refusals, and what they disclose.** Six codes
(`lms-off`, `lms-unavailable`, `lms-expired`, `lms-failed`,
`lms-not-enrolled`, `lms-inactive`), each a sentence rendered server-side
from the code. The reason an id_token was rejected is logged and is never in
a URL or on the page — a candidate learns that it failed, and an
administrator learns why.

**The same account rules as the password door.** `SIGN_IN_STATUSES`
(`ACTIVE`, `SOFT_RESTRICTED`) is the one definition of "may sign in", used
by both; a refused status is audited as `auth.login_failed` with
`via: "lms"` against that account, so a coordinator can see the attempt. A
success is `auth.login` with `via: "lms"` — which door, so a reader of the
log does not infer it from what is missing. The session is **rotated**: the
session this browser carried is dropped before a new one is minted, and a
session on another device is left alone.

**`mustChangePassword` is ignored here, deliberately.** That flag means
"replace the password you were handed". Somebody who signed in through the
LMS has not been handed one, and sending them to `/account/new-password`
would ask them to invent a credential the platform did not want them to
have. The flag survives untouched, so a later password sign-in still has to
clear it.

**All three names or none.** `LMS_OIDC_ISSUER`, `LMS_OIDC_CLIENT_ID` and
`LMS_OIDC_CLIENT_SECRET`; the app refuses to start on a partial set. With
them missing, `/login` grows no button and both routes answer `lms-off` —
the local password path is the fallback for staff and for an LMS outage, and
it is first on the page.

**The issuer must prove it is the issuer.** Discovery is fetched from
`<issuer>/.well-known/openid-configuration` and **refused** if the document
names a different issuer, which is what stops a misconfigured or
impersonated host handing over endpoints that would then receive a code and
a client secret. Every endpoint must be https; plain http is admitted only
on loopback, so that a test can serve a provider of its own.

### Signing in with Google (December 2026)

The same client as REC Learning's above, with Google's settings: code flow
with PKCE, `state` and `nonce` in one-use httpOnly cookies, RS256 only, the
signature before any claim, and no library. Its cookies have their own names
and path, and discovery and keys are cached per issuer, so neither provider
can finish the other's sign-in. Operationally: `docs/RUNBOOK.md` §2.40.
`apps/web/test/google-sign-in.db.test.ts` runs it end to end, attacks
included.

**An email is identity only when Google vouches for it.** Accounts are
matched on `User.email`, so three things must hold (`googleEmail` in
`@recx/shared`): `email_verified` is exactly `true`; the address is on a
domain the deployment lists; and the token's `hd` claim names one too. `hd`
exists only for accounts the college's Workspace manages. Without that check
a personal Google account made with a college address would pass. The `hd` in
the request is only a hint to Google's account chooser. The address must be
plain ASCII, and the match is exact apart from capitals. A unique index on
`lower(email)` means it can never find two accounts.

**What matching on email accepts.** Whoever holds the college mailbox holds
the account. If the college gives an old address to a new person, the old
record must have its email changed or be archived first. Only a roster
import or an added student writes a student's email, within the importer's
scope and audited, and it refuses staff accounts; students cannot edit their
own. An admin who can change a student's email could already set that
student's password. Like that, a changed email ends the student's sessions
(except an open REC Exam Browser window) and is a SECURITY audit row of its
own, `student.email.changed`, with the old and new address.

**The switch is enforced at the doors, not on the page.** Sign-in, both ways
of changing a password, and both providers' routes each read it from the
database, uncached. Moving it also cancels sign-ins waiting for an
authenticator code, except super-admins'. A failed read fails the sign-in. Under "Google only" a
password is read only when posted from `/login/super`, the super-admins' own
page, which `/login` does not show or mention. There a right password for
anybody else, a wrong one and an unknown account get one answer after the same
work, so the form cannot be used to check passwords. The address is not a
secret and nothing rests on it. Only a super-admin
can change it, audited at SECURITY.

**It cannot lock the college out.** Super-admins keep their passwords (and
their second factor). "Google only" is refused until a real Google sign-in
has succeeded here, and to a super-admin
whose own account has no password. While it is on, the last active
super-admin with a password cannot be demoted or disabled. With Google not
set up on the server, every choice means passwords.

**`mustChangePassword` is still enforced after a Google sign-in**, because the
password a department handed out would still open the account. Under "Google
only" it opens nothing, so a Google session is excused, and a session that
came from that password (`Session.signedInBy`) is ended: its holder may only
have known a shared password. If passwords are allowed again, somebody in the
middle of a paper finishes it before they are asked. An exam browser's window
is never asked, since the session that opened it had passed the check.

**Safe Exam Browser is signed in by a one-time code**
(`apps/web/src/lib/exam/seb-launch.ts`), because it starts with no cookies and
cannot open Google. A code is 256 random bits, made by a signed-in press, stored
as a digest, good for five minutes, one use and one paper or problem, and
cancelled when the session it was made in ends. It is spent only by a request
carrying the Config Key of the settings file this site serves, checked before
the code is, so a link pasted into an ordinary browser signs nobody in. The
Config Key is not a secret (`docs/PROCTORING.md`), so somebody who writes their
own client can still spend a code of their own: they gain a session on the
account they were already signed in to. A student who hands their link to
somebody else within five minutes hands over their sign-in, as with a password;
the audit log records a code used from another address. The session is not
renewable and is deleted when the paper ends.

**The secret** is a file on the server. It is never in the database, on a
screen, in a log or sent to a browser. The settings screen shows only the
address to register.

### A second factor for privileged accounts (TOTP, Phase 16j)

`docs/ROADMAP.md` §3.1 was the entry: a single password stood in front of
impersonation, the roster import commit, result release, the placement
export, the AI provider settings and the judge node controls. Every one of
those is audited, which is how a department finds out afterwards. This is how
it avoids needing to. Operationally: `docs/RUNBOOK.md` §2.22.

**Scope, as that entry scoped it.** `ADMIN` and `SUPER_ADMIN` only
(`SECOND_FACTOR_ROLES`, and a database trigger that refuses a credential for
any other role). Students keep a password: 5,000 students with TOTP is a
help-desk programme rather than a security improvement.

**No Session exists until both factors pass.** This is the design decision
the whole phase rests on. The alternative — a `Session` row with a
`secondFactorAt IS NULL` column that every guard must remember to check —
turns one forgotten check into full administrative access, and this product
has a great many guards. Instead, a correct password for an enrolled account
creates a `SecondFactorChallenge` row and nothing else:

* the browser holds the only copy of a 256-bit token; the row holds sha256
  of it;
* five minutes, five attempts, and the attempt count cannot FALL and the
  expiry cannot WIDEN (a trigger refuses both) — without the first, five
  tries would be five tries per reset;
* the account is re-checked against `SIGN_IN_STATUSES` when the code
  arrives, so a status that changed in between is not a way in;
* every page and every action refuses meanwhile, because the viewer is
  correctly signed out — not because a guard remembered to look.

**RFC 6238, SHA-1, 6 digits, 30 seconds, ±1 step.** Not a preference: it is
what every authenticator application implements, and a second factor only one
app supports is a second factor nobody switches on. The published RFC test
vectors are asserted in `apps/web/test/totp.test.ts`, which is what makes
interoperability a fact rather than a hope. The window means a code is good
for at most 90 seconds.

**One code, one use, enforced by the database.** `TotpCredential.lastCounter`
is the last 30-second step accepted, and a trigger refuses a counter that
does not move forward. The check in TypeScript reads a value a racing request
has not committed; the trigger reads the row it locks. So two requests
holding the same code cannot both succeed, and a code replayed inside its own
90-second window is refused with its own sentence ("wait for the next one")
rather than a generic failure.

**The secret is encrypted at rest.** AES-256-GCM under
`TOTP_ENCRYPTION_KEY`, with associated data binding each ciphertext to its
own account — a column value copied from one row to another fails to decrypt
rather than handing over somebody else's factor. §9 treats a database dump as
a thing that happens (the backups in `docs/RUNBOOK.md` §2.13 are taken on
purpose), and a plaintext column would make every dump a working credential
store. Without the key, `/account/two-factor` says so, the super-admin switch
refuses to turn on, and an enrolled admin signs in on the password alone —
refusing instead would lock every admin out with the page that could fix it
behind the same refusal, and `docs/RUNBOOK.md` §2.22 says that plainly.

**Recovery codes: ten, sha256 only, one use each.** Shown once at
generation and not recoverable afterwards. Spending one is a conditional
`UPDATE` whose row count settles a race, and a trigger refuses un-spending
one or moving it to another account. The audit records the FACT of a recovery
sign-in (`via: "recovery"`) and never which code. They exist so that the
usual case — a lost phone — needs nobody else: there is deliberately no
action anywhere in the product that removes somebody else's second factor.

**Removing one needs a current code, not the password.** Somebody holding
the password and not the phone is exactly who that must refuse.

**Where the requirement is enforced, and in which order.** The policy is a
super-admin setting (`security.secondFactor.requiredForAdmins`,
SECURITY-audited). An admin the policy requires one of, who has not set one
up, is refused by `requirePageRole` (redirected to `/account/two-factor`) and
by `requireActionRole` (`SecondFactorRequiredError`) — **after** the role
check in both, so a caller who is about to be sent away costs no query, and
the guard never touches the database before deciding the role. The action
half is the one that matters most: an admin who never loads a page can still
call an action.

What that leaves open, stated rather than implied: a page guarded by bare
`requireUser` — the dashboard and the profile every signed-in account has —
still opens for an un-enrolled admin. None of the surfaces §3.1 names is
among them, and the alternative was a database read inside the base guard of
the whole product, before it had decided the caller's role. The copy on
`/super/settings/policy` and on the enrolment page says this, so nobody is
told the restriction is wider than it is.

**The switch is asymmetric, on purpose.** Turning it ON makes
un-enrolled admins enrol. Turning it OFF stops that, and does **not** weaken
an account that already has a confirmed credential — `secondFactorDemanded`
reads the credential and not the setting. A single "is 2FA on" check would
have made the policy switch a way to disable everybody's second factor.

**What is not here.** No WebAuthn (TOTP first, as §3.1 said), no SMS, and no
"trust this device". And no QR code: a QR encoder is Reed-Solomon plus a
drawing routine, or a new dependency in the one application that holds
`DATABASE_URL`, and this surface is used by a handful of people perhaps twice
each — so the secret is shown in groups of four to type, with the
`otpauth://` URI beside it. `docs/OPEN-QUESTIONS.md` has that reasoning.

## 3. Sessions

Server-side sessions in Postgres (`apps/web/src/lib/auth/session.ts`), not
JWTs, so an administrator can end a session mid-assessment.

* The cookie `recx_session` holds a random 256-bit token; the database
  stores only its **sha256**. A database read does not yield usable cookies.
* Cookie flags: **`HttpOnly`**, **`Secure` in production**,
  **`SameSite=Lax`**, `Path=/`.
* 14-day expiry, renewed when less than 7 days remain; `lastSeenAt` is
  written at most every 5 minutes.
* `destroyAllSessions(userId)` force-logs-out every device. An account that
  is not `ACTIVE` or `SOFT_RESTRICTED` is treated as signed out on its next
  request, whatever cookie it holds.

## 4. Authorisation and input

* **RBAC is server-side.** Every page calls a guard and every action calls
  `requireActionUser()` / `requireActionRole(...)` / `requireSuperAdmin()`
  from `apps/web/src/lib/auth/guards.ts`. Hiding a link is not access
  control.
* **Zod at every server boundary:** server actions, route handlers, the
  judge protocol (`packages/shared/src/protocol.ts`) and the environment
  (`apps/web/src/lib/env.ts`, `apps/judge-worker/src/config.ts`,
  `apps/scheduler/src/config.ts`).
* **Source size** is capped at 256 KB by zod at submit and by a database
  `CHECK` constraint. Each student may have at most 2 submissions and 1 Run
  in flight at a time.
* Problem statements are rendered from Markdown by `marked` (raw HTML is
  escaped) and then filtered through an allow-list with `sanitize-html`
  (`apps/web/src/lib/markdown.ts`).

### Role × capability matrix

Who may do what is one data module, `apps/web/src/lib/auth/capabilities.ts`.
Every server action, every `/admin` and `/super` page, every admin and
super route handler and every mutating API route belongs to exactly one
capability, or to one of the named lists below the table. Capabilities come
in three tiers:

* **super-admin:** the spec's twelve. Only SUPER_ADMIN holds them. The
  ones wired in a later phase bind nothing until then.
* **staff:** ADMIN and SUPER_ADMIN. AdminScope then narrows which students
  an ADMIN can see or change; that narrowing is data, not a role.
* **self-service:** any signed-in user, acting only on their own rows.

Two tests keep the map honest:

* `apps/web/test/capabilities.test.ts` is a static check that parses the
  code with the TypeScript compiler API. It reads each action's real guard,
  which is the first statement of its `runAction` body. It reads the guard
  modules (`lib/auth/guards.ts`, `lib/auth/scope.ts`) to work out which
  roles that guard admits. Those roles must equal the capability's roles,
  in both directions. The same check covers pages and routes. Any export
  that is unbound or bound twice fails the test.
* `apps/web/test/capability-matrix.test.ts` runs the real guards. It calls
  every bound action, route and page once per role and once signed out:
  * A denied caller gets exactly the Forbidden or Unauthorized result, or
    a redirect to its home page (or to `/login`). This happens before any
    database access, audit row or enqueue.
  * An allowed caller gets past the guard.
  * An impersonating SUPER_ADMIN gets the read-only refusal on every
    mutation.

The table below is generated from the code. A test fails if it drifts; to
regenerate it, run `RECX_UPDATE_DOCS=1` with the capabilities test.

<!-- capability-matrix:start -->
| Capability | Tier | STUDENT | TA_MENTOR | ADMIN | PLACEMENT_OFFICER | SUPER_ADMIN | Bound to |
| --- | --- | :---: | :---: | :---: | :---: | :---: | --- |
| `roles.manage` | super-admin | - | - | - | - | yes | 3 actions, 1 page |
| `settings.write` | super-admin | - | - | - | - | yes | 19 actions, 7 pages |
| `accounts.status` | super-admin | - | - | - | - | yes | 3 actions, 1 page |
| `problems.lifecycle` | super-admin | - | - | - | - | yes | 8 actions |
| `ratings.manage` | super-admin | - | - | - | - | yes | 1 action |
| `integrity.overturn` | super-admin | - | - | - | - | yes | 1 action, 1 page |
| `audit.readFull` | super-admin | - | - | - | - | yes | 1 action, 1 page |
| `users.impersonate` | super-admin | - | - | - | - | yes | 1 action, 1 page |
| `judge.rotateKeys` | super-admin | - | - | - | - | yes | 1 action, 1 page |
| `pii.export` | super-admin | - | - | - | - | yes | 1 action, 1 route, 1 page |
| `calendar.manage` | super-admin | - | - | - | - | yes | 3 actions, 1 page |
| `xp.void` | super-admin | - | - | - | - | yes | 1 action, 1 page |
| `security.secondFactor` | staff | - | - | yes | - | yes | 4 actions |
| `integrity.review` | staff | - | - | yes | - | yes | 2 actions, 2 pages |
| `exam.invigilate` | staff | - | - | yes | - | yes | 5 actions, 1 route, 2 pages |
| `exam.device.enrol` | staff | - | - | yes | - | yes | 1 action, 1 route, 1 page |
| `judge.operate` | staff | - | - | yes | - | yes | 4 actions, 1 page |
| `students.view` | staff | - | - | yes | - | yes | 5 pages |
| `submissions.read` | staff | - | - | yes | - | yes | 2 pages |
| `inactivity.review` | staff | - | - | yes | - | yes | 2 actions, 1 page |
| `cohorts.manage` | staff | - | - | yes | - | yes | 9 actions, 3 pages |
| `students.signOut` | staff | - | - | yes | - | yes | 2 actions, 1 page |
| `students.temporaryPassword` | staff | - | - | yes | - | yes | 1 action, 1 page |
| `roster.import` | staff | - | - | yes | - | yes | 4 actions, 3 pages |
| `plans.manage` | staff | - | - | yes | - | yes | 18 actions, 6 pages |
| `courses.manage` | staff | - | - | yes | - | yes | 37 actions, 2 routes, 5 pages |
| `contests.manage` | staff | - | - | yes | - | yes | 12 actions, 3 pages |
| `assessments.manage` | staff | - | - | yes | - | yes | 23 actions, 1 route, 6 pages |
| `announcements.manage` | staff | - | - | yes | - | yes | 4 actions, 3 pages |
| `accommodations.request` | staff | - | - | yes | - | yes | 2 actions, 3 pages |
| `aptitude.authoring` | staff | - | - | yes | - | yes | 25 actions, 3 routes, 11 pages |
| `problems.author` | staff | - | - | yes | - | yes | 27 actions, 4 pages |
| `problems.validate` | staff | - | - | yes | - | yes | 3 actions, 1 page |
| `problems.review` | staff | - | - | yes | - | yes | 5 actions |
| `problems.publish` | staff | - | - | yes | - | yes | 2 actions |
| `problems.import` | staff | - | - | yes | - | yes | 1 action, 2 routes, 2 pages |
| `problems.defects` | staff | - | - | yes | - | yes | 2 actions |
| `placement.analytics` | placement | - | - | - | yes | yes | 4 pages |
| `placement.drilldown` | placement | - | - | - | yes | yes | 1 page |
| `placement.export` | placement | - | - | - | yes | yes | 1 route, 1 page |
| `placement.mentor.route` | placement | - | - | - | yes | yes | 2 actions |
| `placement.drives` | placement | - | - | - | yes | yes | 2 actions, 3 pages |
| `placement.eligibility.decide` | placement | - | - | - | yes | yes | 1 action |
| `mentor.mentees.view` | mentor | - | yes | yes | - | yes | 2 pages |
| `mentor.discussion.moderate` | mentor | - | yes | yes | - | yes | 5 actions, 1 page |
| `mentor.solution.editorial` | mentor | - | yes | yes | - | yes | 1 action |
| `mentor.doubts.answer` | mentor | - | yes | yes | - | yes | 1 page |
| `mentor.mock.run` | mentor | - | yes | yes | - | yes | 4 actions, 1 route, 1 page |
| `mentor.written.grade` | mentor | - | yes | yes | - | yes | 5 actions, 2 pages |
| `mentor.interviews.review` | mentor | - | yes | yes | - | yes | 1 action, 1 page |
| `judge.submit` | self-service | yes | yes | yes | yes | yes | 2 actions, 2 routes |
| `drafts.save` | self-service | yes | yes | yes | yes | yes | 1 action, 1 route |
| `activity.record` | self-service | yes | yes | yes | yes | yes | 1 route |
| `courses.learn` | self-service | yes | yes | yes | yes | yes | 3 actions, 1 route |
| `exam.heartbeat` | self-service | yes | yes | yes | yes | yes | 10 routes |
| `exam.device.assert` | self-service | yes | yes | yes | yes | yes | 1 route |
| `aptitude.sit` | self-service | yes | yes | yes | yes | yes | 13 actions |
| `integrity.appeal` | self-service | yes | yes | yes | yes | yes | 1 action |
| `notes.manage` | self-service | yes | yes | yes | yes | yes | 4 actions |
| `contests.enter` | self-service | yes | yes | yes | yes | yes | 2 actions |
| `bookmarks.manage` | self-service | yes | yes | yes | yes | yes | 1 action |
| `help.reveal` | self-service | yes | yes | yes | yes | yes | 2 actions |
| `mock.book` | self-service | yes | yes | yes | yes | yes | 3 actions, 1 route |
| `written.answer` | self-service | yes | yes | yes | yes | yes | 2 actions |
| `interviews.share` | self-service | yes | yes | yes | yes | yes | 2 actions |
| `discussion.participate` | self-service | yes | yes | yes | yes | yes | 7 actions |
| `ai.ask` | self-service | yes | yes | yes | yes | yes | 1 action |
| `problems.report` | self-service | yes | yes | yes | yes | yes | 1 action |
| `consent.record` | self-service | yes | yes | yes | yes | yes | 1 action |
| `notifications.manage` | self-service | yes | yes | yes | yes | yes | 2 actions |
| `plans.enroll` | self-service | yes | yes | yes | yes | yes | 3 actions |
| `profile.manage` | self-service | yes | yes | yes | yes | yes | 1 action |
| `account.password` | self-service | yes | yes | yes | yes | yes | 1 action |
| `account.initial-password` | self-service | yes | yes | yes | yes | yes | 1 action |
| `account.leave` | self-service | yes | yes | yes | yes | yes | 3 actions |
| `profile.export` | self-service | yes | yes | yes | yes | yes | 2 actions |

Not capabilities: 11 SUPER_ADMIN supporting actions (`admin-judge#grantJudgeQuotaOverride`, `admin-accommodations#approveAccommodation`, `admin-accommodations#rejectAccommodation`, `admin-accommodations#revokeAccommodation`, `privileged#approvePrivilegedOperation`, `privileged#selfApprovePrivilegedOperation`, `privileged#rejectPrivilegedOperation`, `privileged#cancelPrivilegedOperation`, `super-data#requestSubmissionPurge`, `super-branding#previewBrandTheme`, `super-integrations#sendTestEmail`), 4 supporting pages (`app/super/page.tsx`, `app/super/jobs/page.tsx`, `app/super/vitals/page.tsx`, `app/super/settings/integrations/page.tsx`); impersonator only: `super-impersonate#endImpersonation`; public: `auth#logout`, `app/api/auth/login/route.ts#POST`, `app/api/auth/change-password/route.ts#POST`, `app/api/auth/reset-password/route.ts#POST`, `app/api/health/route.ts#GET`, `app/api/metrics/route.ts#GET`, `app/api/vitals/route.ts#POST`, `app/api/exam/browser/exchange/route.ts#POST`, `app/api/exam/browser/signals/route.ts#POST`, `app/api/exam-browser/download/[platform]/route.ts#GET`, `app/api/auth/oidc/start/route.ts#GET`, `app/api/auth/oidc/callback/route.ts#GET`, `app/api/auth/google/start/route.ts#GET`, `app/api/auth/google/callback/route.ts#GET`, `app/api/auth/second-factor/route.ts#POST`, `app/api/exam/seb-config/[slug]/route.ts#GET`, `app/api/problems/seb-config/[slug]/route.ts#GET`, `app/api/exam/seb-start/[slug]/route.ts#GET`, `app/api/problems/seb-start/[slug]/route.ts#GET`.
<!-- capability-matrix:end -->

## 5. Browser hardening

### Content-Security-Policy

Set per request by `apps/web/src/middleware.ts` (unit-tested in
`apps/web/test/csp.test.ts`):

* **`script-src 'self' 'nonce-<per-request>' '<sha256 of the theme script>' 'strict-dynamic'`.**
  A fresh 128-bit nonce per request; Next stamps it on its own scripts.
  The one inline script (applying the stored light/dark theme before first
  paint) is allow-listed by its **content hash**, so it carries no nonce;
  a test recomputes the hash and fails on any drift. `'strict-dynamic'`
  lets the nonce'd loader pull in its chunks and the self-hosted Monaco
  modules. Development adds `'unsafe-eval'` for hot reload only.
* `default-src 'self'`, `connect-src 'self'`, `img-src 'self' data: blob:`,
  `font-src 'self' data:`, `worker-src 'self' blob:` (Monaco's language
  workers), `frame-src 'none'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`, `frame-ancestors 'none'`, and
  `upgrade-insecure-requests` in production.

**Accepted low-severity finding: `style-src 'self' 'unsafe-inline'`.** This
is deliberate. Once `style-src` carries a nonce (or a hash), browsers ignore
`'unsafe-inline'`, and then every React `style` attribute (progress bars,
avatars, resizable panels) and the styles Monaco injects at runtime are
blocked — nonces cannot apply to style attributes. The cost: an attacker who
could already inject markup could restyle the page. Injected CSS cannot run
script, and CSS-based exfiltration is limited because images, fonts and
connections are all restricted to `'self'`. Revisit if React and Monaco stop
needing inline styles.

### Other headers

From `apps/web/next.config.ts`: `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`,
and `Permissions-Policy: camera=(), microphone=(), geolocation=(),
display-capture=()`. The `X-Powered-By` header is off.

## 6. Judge isolation

Summarised here; the full account is `docs/JUDGE.md`.

No sandbox can be proven impossible to escape: kernel CVEs touching
namespaces, cgroups, eBPF and io_uring appear several times a year. The
documented guarantee is blast-radius containment on a disposable,
credential-free judge host, continuously re-verified by the self-check
suite.

* IOI isolate 2.7 boxes (separate namespaces and cgroup, uid 60000+box, no
  network, read-only system directories, RAM box root, syscall
  restrictions), one fresh run box per test.
* Judge hosts hold **no database URL, no auth secret, no storage master key
  and no PII**. The node token (stored server-side as sha256) can only
  heartbeat, claim a job, fetch that job's blobs while its lease is live,
  post its result and release it.
* Egress is allow-listed to the app host and Redis; sandbox uids are
  dropped explicitly; cloud instance metadata is blackholed
  (`infra/judge/nftables.conf`). Kernel hardening, module blacklist and
  late module lock: `infra/judge/sysctl/`, `infra/judge/modprobe/`,
  `infra/judge/verify-host.sh`.
* Expected output never enters a box and is never returned for a hidden
  test. Input secrecy is best-effort only (`docs/JUDGE.md` §8).

## 7. Privacy

* **Never a raw IP.** Wherever an address is kept (sessions, audit log,
  rate-limit keys) it is `sha256(ip + IP_HASH_PEPPER)` (`hashIp()` in
  `apps/web/src/lib/ip.ts`). `X-Forwarded-For` is trusted only when
  `TRUST_PROXY=true` (behind Caddy).
* Hidden-test output is dropped at the web boundary even if a worker sends
  it; visible-case detail is capped and purged after 30 days.
* Proctoring (Phase 6) collects no webcam, microphone or screen recording by
  default and no content keystrokes or clipboard contents; see
  `docs/PROCTORING.md`.
* **A written answer (Phase 12i) is coursework, and the student is told
  so before they write.** The grader sees their name — there is no
  anonymising here, unlike the interview archive, because a TA writing
  "you have described the API and not the storage" is writing to
  somebody — and `WRITTEN_NOTICES.graderSeesName` says that on the page
  above the box. A student reaches their own answer and nobody else's:
  the read is keyed on `(promptId, authorId)`, there is no surface
  anywhere that shows one student another's answer, and a retired
  question stays readable only by whoever answered it. The answer is a
  student's markdown rendered with `renderUntrustedMarkdown` on the one
  page where a member of staff reads it, and nothing in a request path
  deletes an answer or a question — retiring hides a question and keeps
  every answer written against it. Both are fenced by
  `tests/repo/written-posture.test.ts`. The mark is an input to nothing:
  no XP, no leaderboard, no readiness, no band, no recruiter-visible
  field.
* **A mock interview (Phase 12h) is the one place one student's unfinished
  code is shown live to another person, and both ends are fenced.** The
  candidate's editor is pushed by the candidate (there is no read of a
  student's draft from anywhere else) and is readable only through
  `mirrorFor()`, which answers for that interview's own MENTOR and only
  while it is IN_PROGRESS. The SSE route re-asks it every tick rather than
  deciding once at connect, so the stream dies with the interview. The
  route carries the mentor ROLE guard as well — `requireMentorAction()`,
  the action guard rather than the page one, because an `EventSource` can
  do nothing with a redirect — so the capability registry sees a role on
  it rather than a promise that the body checks. The mirror is one-way:
  nothing in the product writes a candidate's editor from the
  interviewer's side. The interviewer's write-up is feedback for the
  candidate and an input to nothing — no XP, no leaderboard, no readiness,
  no band.
* **The interview archive (Phase 12e) stores who wrote a row and never
  shows them.** The student-facing query does not select a name at all —
  not selected and dropped, not selected — and the anonymous line is built
  from the batch and department, deliberately without the section, since
  batch + department + section identifies three or four people.
  Moderators see the author. The archive also has no free-text body: one
  bounded company-name column and closed lists, so there is nowhere to
  write something about an interviewer or an NDA'd question in the first
  place. Both are fenced by
  `tests/repo/interview-archive-posture.test.ts`.
* **The discussion (Phase 12d) is the first place a student's words are
  shown to other students, and the gate is a chokepoint rather than a
  branch.** Reading a problem's solutions needs a solve; posting needs an
  unassisted one; questions need neither, and only the asker and a mentor
  may reply to one. All of it is `discussionAccess()` reached through the
  help chokepoint, re-asked inside every action body. A hidden post's body
  is never fetched, and nothing in a request path can delete a post — both
  fenced by `tests/repo/discussion-posture.test.ts`. An attached
  submission is checked to be the author's OWN accepted practice
  submission; an id trusted here would be a way to render another
  student's code.
* **Staff may read what a student SUBMITTED, and nothing else they wrote.**
  `tests/repo/admin-scope.test.ts` R5 keeps admin code out of `Note`,
  `CodeDraft`, `SubmissionSource` and `AuditLog`, and exactly two modules
  are exempt from it, by name and with an exact count. Notes and drafts are
  the student's own and stay private to them. (Until December 2026 practice
  code was private too; the college asked for its staff to be able to read
  it.) The first, `server/queries/admin-submissions.ts`, serves
  `/admin/submissions`: one submission at a time, only for a student inside
  the reader's AdminScope, only after an `AuditLog` row
  (`submission.source.read`, SENSITIVE) naming the student; the list itself
  never carries code. The second is the exam answer script
  (`server/queries/admin-attempt-script.ts`, Phase 13h.1): the examiner who
  awards the marks may read what they are awarding them for. It is narrow by
  construction: only
  the submissions that count towards the marks, only for a sitting that is
  OVER (a paper still being sat has no script at all — reading a candidate's
  editor while the clock runs is invigilation, and it belongs on
  `/admin/invigilate`), only for a candidate inside the reader's own
  AdminScope, and only after one `AuditLog` row at SENSITIVE naming the
  candidate, written BEFORE the rows are fetched so a read that failed
  half-way still leaves the record that somebody looked.
* **The AI helper (Phase 12b) is the one feature that sends student work to
  a third party, and it is off until a super-admin turns it on.** What is
  sent, per question: the public problem statement, that student's own
  draft, the verdict of their own last practice submission and the sample
  case it failed — never hidden test data, never another student's work,
  never anything identifying the student. It answers in PRACTICE only; the
  database refuses a row saying otherwise (`AiAssist_practice_only_check`).
  One module makes the call (`apps/web/src/lib/ai/provider.ts`), which is
  what `tests/repo/ai-helper-posture.test.ts` keeps true, and an answer is
  stored (a student may reread it) while the draft that prompted it is not.
  Operations: `docs/RUNBOOK.md` §2.16.

## 8. Audit log

Every sensitive mutation calls `audit()` (`apps/web/src/lib/audit.ts`), which
never throws (auditing must not break the operation) but logs any failure
loudly.

* Rows are appended to a **per-UTC-day hash chain**:
  `hash_n = sha256(hash_{n-1} + "\n" + canonical(entry_n))`, with
  `hash_0 = sha256("recx-audit-genesis:" + day)` and object keys sorted
  recursively (`packages/db/src/audit-chain.ts`, re-exported by
  `apps/web/src/lib/audit-chain.ts`, unit-tested). Writers for
  the same day serialise on a Postgres advisory lock.
* This is **tamper-evident, not tamper-resistant.** Editing or deleting a row
  breaks every later link of that day. But a database superuser can rewrite
  a whole day and recompute its chain, and nothing detects that until the
  day's terminal hash has been exported off the machine. Exporting terminal
  hashes off-box is planned (Phase 10); until it ships, the chain detects
  edits by anyone who does not also recompute it, and nothing more.
* The append code lives in `@recx/db` (`packages/db/src/audit.ts`,
  `audit-chain.ts`) so the scheduler can audit too (impersonation expiry,
  privileged-operation expiry, failed security email); `@/lib/audit` keeps
  its API and adds `auditMany()` (several rows, one transaction, one lock).
* **Metadata holds ISO strings, never `Date` objects** (a `Date` hashes as
  `{}` but is stored as a string, so its row would fail verification), and
  never secrets, tokens, passwords, email addresses or disability labels.
* `/super/audit` verifies any day on demand with the same arithmetic, a page
  of rows at a time (`audit.chain_verified`, NORMAL; a break is recorded as
  `audit.chain_break_detected`, SECURITY).

## 8a. Super-admin governance (Phase 4)

The `/super` tree is a separate layout with a persistent "Super-admin — all
actions are audited" strip. The twelve SUPER_ADMIN-exclusive capabilities
are one exported constant (`apps/web/src/lib/auth/capabilities.ts`); a
static test proves every action it names starts its `runAction` body with
`requireSuperAdmin()`, and a runtime test calls every listed action as every
role. Every `/super` page calls `requireSuperAdminPage()` itself.

### Read-only impersonation

* A super-admin may view the platform as one user, **read-only**, for at
  most **15 minutes**, with a mandatory reason (20–500 characters). Never a
  `SUPER_ADMIN` target, never yourself, only an `ACTIVE` or
  `SOFT_RESTRICTED` account. The target is not notified.
* It is a row (`ImpersonationSession`) plus a pointer on the super-admin's
  own `Session`. The database fixes the 15-minute box, refuses
  self-impersonation, never extends, reopens or deletes a row.
* `getCurrentUser()` re-checks every request (window, impersonator still an
  ACTIVE SUPER_ADMIN, the `impersonation` flag, the target's status) and
  ends it (`EXPIRED` / `REVOKED`) the moment one fails.
* **Read-only is enforced in `requireActionUser()`**, which every action
  guard and every mutating route handler goes through: it throws
  `ImpersonationReadOnlyError` while the pointer is set. The one action
  that works is `endImpersonation` (guard `requireImpersonator()`). A
  repository test sweeps every server action under impersonation.
* Start and end are SECURITY audit rows. Exactly one path writes the end
  row (a conditional update on `endedAt IS NULL`): the user ending it, sign
  out (`SIGNED_OUT`), a failed re-check, or the scheduler's sweep.
* A full-width banner shows on every surface while it lasts.

### Two-person approval (PrivilegedOperation)

* Bulk status changes over 25 accounts, submission purges, global
  rejudges, PII exports and problem/version deletions are **requested** by
  one super-admin and **approved** by another within **24 hours**. Rating
  recompute joins in Phase 5.
* The target set is resolved when the request is made (a filter becomes an
  id list) and hashed (`payloadSha256`); the approver approves that digest.
* The database enforces it again: requester ≠ approver unless the row is
  flagged break-glass (CHECK), the 24-hour window (CHECK and trigger on the
  database clock), immutable request fields, the status machine, no DELETE.
* Executors run in batches and re-check their rules (never your own
  account, never the last active super-admin, frozen problem revisions are
  retired, never deleted; purges are refused under legal hold).

### Break-glass

* The requester may self-approve in an emergency, with a justification of
  at least 20 characters, while the `breakGlassSelfApproval` flag is on.
* It is **allowed, never quiet**: a SECURITY audit row
  (`privileged.break_glass`), an in-app notification and a queued email to
  **every ACTIVE super-admin**, written in the same transaction as the
  approval.

### Security email (outbox)

* Mail is queued in `EmailOutbox` inside the transaction that causes it and
  sent by the scheduler (`MAIL_TRANSPORT`: `smtp`, `log` in development
  only, refused in production, or `disabled`). Rows name the recipient by
  user id; the address is read at send time and is never stored in the row,
  logged or audited. Errors are stored with addresses and URLs masked.
* After 8 failed attempts a `security.*` email is `FAILED` and
  SECURITY-audited (`email.delivery_failed`). With no transport, rows wait
  and `/super` shows a danger alert; the in-app notifications always go out.

### PII export and judge keys

* A PII export holds only a minimised column set, is generated at download
  time and never stored: the requester only, within 24 hours, at most 3
  downloads (a conditional database increment), each a SECURITY audit row,
  `Cache-Control: no-store`, formula-escaped CSV.
* A judge-node token rotated from `/super/settings/judge` is shown once and
  never stored, logged or audited; only its sha256 is kept.

## 9. Secrets

* **Nothing secret is committed.** `.env` and `.env.*` are gitignored
  except `*.env.example`, which contain only placeholders and
  development-only values (every development credential is named
  `…-dev-only`).
* Each process gets only what it needs: the judge worker has no database
  credentials; the scheduler uses the direct database URL; only the web app
  holds `IP_HASH_PEPPER` and `AI_API_KEY`.
* **The AI helper's key is environment-only.** It is never written to
  `PlatformSetting`, because a key in a settings row is a key in every
  backup and on every admin's screen; the super-admin surface chooses which
  model answers and cannot read, set or clear the key. Outside the env
  schema it is read in exactly one module — the provider — and a presence
  check elsewhere decides whether to show the feature at all.
* Judge node tokens and session tokens are stored only as sha256 hashes.
  On a judge host the node token lives in `/etc/recjudge/worker.env`
  (root, 0600); after first boot the host's cloud-init copies of user-data
  are deleted and the metadata service is blackholed.
* Compose and CI use development-only credentials and never touch a
  deployment.

## 10. Dependencies and supply chain

* `pnpm install --frozen-lockfile` in CI: the lockfile is the only source of
  versions. `engine-strict` pins Node 22.
* Security-relevant components are pinned exactly and verified: isolate by
  tag **and** commit; toolchains by GPG signature **and** sha256; Node.js on
  judge hosts by the official `SHASUMS256.txt`; Monaco `0.52.2` (self-hosted,
  no CDN); Prisma `6.16.2`.
* Adding a dependency needs a reason in review; prefer the platform and
  existing packages.
* **The editor keymaps (Phase 12j) are pinned exactly and self-hosted.**
  `monaco-vim` 0.4.4 and `monaco-emacs` 0.3.0 are copied into
  `/monaco/keymaps` at build time and loaded through Monaco's own AMD
  loader; `@replit/codemirror-vim` 6.4.0 and `@replit/codemirror-emacs`
  6.1.0 are dynamic imports in the CodeMirror chunk. No keymap is fetched
  unless a student has chosen one, none is served from a CDN (a jsdelivr
  URL would work on a developer's machine and fail on an exam LAN), and
  `tests/repo/editor-keymap-posture.test.ts` refuses a CDN host and a
  top-level import of any of the four.

---

## 10a. Observability is a datastore, and it is treated as one (Phase 10)

Prometheus is scraped by another host, retained for months and rendered on
dashboards people photograph into chat. It is the least access-controlled
datastore in the system, so what reaches it is a security decision rather
than an engineering convenience.

**No metric label may identify a person.** Not a user id, a college id, a
handle, an attempt id or a submission id. The whole label vocabulary of the
platform is six names — `queue` (a judge lane), `worker` (a host name),
`language` (a catalogue key), `verdict`, `type` (a proctor signal type) and
`reason` (a sign-in failure code) — and every one is a bounded set that is
not a person. `buildMetrics` **throws at startup** on a forbidden label, so a
process that would publish a student's id to the monitoring host does not
start; `apps/web/test/metrics-contract.test.ts` asserts it over the served
exposition text rather than over the declaration, because the text is what
leaves the process.

That rule decides two specific designs:

* `proctor_event_total{type}` carries the TYPE only. A per-attempt proctor
  counter would be a per-student behavioural record in the one place no
  retention policy reaches.
* **Field vitals carry no user id at all** (`POST /api/vitals`): a metric, a
  value and a route PATTERN, bucketed before storage, with the dynamic
  segment collapsed in the browser — `/problems/two-sum` is reported as
  `/problems/[slug]`. A `WebVital` row per page view per student would answer
  "whose editor is slow" and would be a browsing history with a performance
  column. The cost is stated in `docs/OPEN-QUESTIONS.md`: that question is
  unanswerable from this data, by design.

**`/metrics` is not public.** On the two Node processes it binds 127.0.0.1
and compose publishes it to the monitoring network only; on web — the one
host with a public listener — it is a route handler behind a bearer token
(`METRICS_TOKEN`, its own secret). With the token unset the endpoint is
DISABLED rather than open, and a wrong token gets a **404 rather than a
401**, because a 401 advertises that an endpoint worth guessing a token for
exists.

**`/api/health` is unauthenticated and says nothing a visitor could not
infer**: states and counts, never a name, an id or a slug. `activeContest`
is a boolean and `activeContests` a count — an operator needs to know
whether something is running and a stranger must not learn which.

**The vitals endpoint is unauthenticated and writes.** What makes that safe
is the shape of what it can do: three fields and no more (a fourth key is
refused rather than stripped), a closed list of metrics and of routes so the
caller never names the Redis key, a rate limit per hashed address, and 204
for everything — what it accepts and what it drops — so it cannot be used to
enumerate anything.

## 10b. The judge worker's dependency surface stays small (Phase 10)

The judge worker keeps **under twenty direct dependencies** — six today —
and `tests/repo/judge-dependencies.test.ts` asserts both the count and the
list. It has been true since Phase 2 and was never asserted, which is how a
number that is true by accident becomes false without anybody noticing.

The reason it matters on this process and not on the web app: the worker
runs a stranger's code on a host with a setuid sandbox, and every direct
dependency is a package that gets to run *before* the sandbox does. A
supply-chain compromise in the web app is a serious incident; one in the
judge worker is arbitrary code on the machine whose whole job is to contain
arbitrary code. The same fence refuses a database client, an HTTP server or
anything else that could turn networking on, one level above the
environment check that already refuses a key matching `/DATABASE|NET/i`.

---

## 10c. The SQL judge holds a database credential, and what that buys (Phase 12k)

SPEC's anti-requirements say a judge host holds no database credentials.
`apps/sql-judge` is the one exception, because its sandbox IS a database,
so the rule is narrower rather than waived:

* **Two credentials, both the sandbox's.** `RECX_SQL_OWNER_URL` creates
  the per-submission schemas and runs the author's setup; `RECX_SQL_STUDENT_URL`
  runs the student's statement as a role that owns nothing, inherits
  nothing (so `set_config('role', …)` buys nothing) and can create
  nothing. A separate connection rather than `SET ROLE`, because a session
  whose `session_user` is privileged has something to go back to.
* **It refuses to start with an application secret in its environment.**
  `DATABASE_URL`, `DATABASE_URL_DIRECT`, `AUTH_SECRET`, `IP_HASH_PEPPER`,
  `AI_API_KEY`, `EXPORT_SIGNING_KEY` and the storage keys are each refused
  by name, and `tests/repo/sql-judge-posture.test.ts` refuses the KEY ever
  being added to its own environment schema.
* **It refuses to start against the application's database.** A boot check
  looks for `User`, `Submission`, `Problem`, `AssessmentAttempt` and
  `AuditLog`; if any exists, the process exits with the reason rather than
  carrying on with a "sandbox" that is the real thing. That one is not
  overridable, development or not.
* **No `@recx/db`, no Prisma, and `pg` nowhere else.** The judge cannot
  reach application data by construction, not by intention.
* **The limits are the database's.** `statement_timeout = 5s`,
  `lock_timeout`, `idle_in_transaction_session_timeout`,
  `default_transaction_read_only`, a `READ ONLY` transaction and a row cap.
  Nothing reads the student's SQL to decide what it may do: a blocklist of
  `DROP|DELETE|UPDATE` would miss a write in a CTE and refuse the word in a
  comment.
* **Every case is a fresh schema and a fresh connection**, dropped and
  closed in a `finally`, with a sweep at boot for anything a crash left.
  Session state — a `SET`, a temp table, an advisory lock — is the "pooled
  warm container" mistake in another shape.
* **An error message is not a channel.** A database error is sanitised (the
  job's schema name and any sandbox role name replaced) and capped before a
  student sees it, and a hidden case's failure says which row differed and
  nothing in it.
* **An adversarial self-check runs on the node**, not only in CI: eleven
  statements (writing, creating, two commands, `pg_read_file`, `pg_authid`,
  `COPY … PROGRAM`, `set_config('role', …)`, a spin, another job's schema)
  every six hours, reported in the heartbeat.

---

## 10d. The dependency audit actually runs now (Phase 18)

SPEC 0 lists `pnpm audit --audit-level=high` among the blocking checks. It
was never wired into CI, and nothing else ran it, so for the life of the
project the answer to "are there known vulnerabilities in our dependencies"
was nobody's job. When it was finally run it answered: **three critical and
six high**.

Fixed, in order of what it actually bought:

| Advisory | Severity | Where it reached | Done |
|---|---|---|---|
| Next.js image optimisation RCE with SVG, and a Server Actions DoS | critical + high | the web app, in production | `next` 15.5.27 -> **15.5.29**, and the declared floor raised from `^15.5.4` so an install cannot resolve back below the patch |
| postcss sourceMappingURL path traversal (x2) | high | build time, through Next and tsup | pinned `>=8.5.18 <9`; 8.4.31 is gone from the tree |
| deepmerge-ts stack exhaustion | high | the **Prisma CLI's** config loader, not the runtime client | pinned `>=8.0.0 <9` |
| effect AsyncLocalStorage contamination | high | same parent, same reach | pinned `>=3.20.0 <4` |
| tinypool prototype-pollution RCE (x2) | critical | vitest's worker pool: dev only | pinned `>=2.1.2 <3`, proved by running the suites on it |
| cross-spawn (added 2026-12-03) | critical | ESLint: dev only | pinned `>=7.1.0 <8`; lint runs on it |
| tar, nineteen advisories (added 2026-12-03) | high | electron-builder and node-gyp, which package the REC Exam Browser: build time only | pinned `>=8.0.2 <9`, a major above the 7.x they declare. Their `create` and `extract` calls were checked against 8.1.0; a full `release:dir` was not completed (the download was reset), so package the browser once before its next release |
| domutils excessive CPU use (x2, published 2026-12-22) | high | the web app, through sanitize-html -> htmlparser2, which only re-exports it; the sanitiser itself uses the parser | pinned `>=4.1.0 <5`; the Markdown and sanitiser tests run on it |
| tar memory disclosure and a crash on a broken archive (published 2026-12-29) | high | packaging REC Exam Browser only, through electron-builder; not in any server image that runs | pinned `>=8.1.5 <9` |
| js-yaml 4 excessive CPU use (published 2026-12-30) | high | ESLint only, reading our own configuration | pinned `>=4.3.3 <5` |

**The overrides are bounded to their majors, and that is not cosmetic.** The
first attempt wrote `effect: ">=3.20.0"`, which resolved to effect **4.x**
and broke `prisma generate` outright: `@prisma/config` is built against 3.x
and effect 4 changed `Struct`. An unbounded override is a silent major
upgrade of somebody else's dependency.

**One high is accepted rather than fixed**, and it is listed by id in
`pnpm.auditConfig.ignoreGhsas` so that "ignored" is a decision somebody
wrote down:

* **GHSA-mrhx-c7xc-m3w5 — zod can exhaust memory validating oversized
  constrained collections.** There is no patched 3.x: the fix is zod **4**,
  and zod validates every server boundary in this repository — the judge
  protocol, every route, every action. That is a migration with its own
  gate, not a line in an audit. What bounds it meanwhile is 10e below: zod
  never sees a body this app has not already refused by size. Remove the
  entry when the zod 4 migration lands.

* **GHSA-rwwr-mcmf-whxp — plist can recurse without bound parsing a binary
  plist.** It reaches this repository only through electron-builder, which
  builds the REC Exam Browser installer and pins `plist@3.1.0` exactly, in
  its newest release too (26.18.0). The fix is plist **5**, an ES-module-only
  rewrite that electron-builder does not load. What makes it safe meanwhile:
  plist runs only on the build machine, never in the live site, and the
  only plist it is handed is this repository's own checked-in XML
  (`apps/exam-browser/build/entitlements.mac.plist`) — never a binary plist,
  never one from outside. Remove the entry when electron-builder moves to a
  patched plist.

The check blocks now. `.github/workflows/ci.yml` runs
`pnpm audit --audit-level=high` on the Linux runner before lint, so the next
advisory is a failed build rather than a discovery.

---

## 10e. Every request body is bounded before it is read (Phase 18)

**A route handler has no body limit of its own.** Next's 1 MB default belongs
to server actions; a `route.ts` buffers whatever arrives. Worse,
`request.json()`, `request.text()`, `request.formData()` and
`request.arrayBuffer()` each consume the entire stream before they resolve —
so a size check written *after* one of them bounds what is processed, never
what is allocated.

The audit found, on a product that runs invigilated exams:

* **ten** route handlers reading a body with no cap at all, including every
  live-exam route (`hb`, `mcq`, `run`), the exam browser's signal batches,
  the mock-interview snapshot that fires from a candidate's editor every few
  seconds, and the unauthenticated exam-browser token exchange;
* **three** more (`activity`, `vitals`, the aptitude import) that awaited the
  whole body and then measured it — two of them comparing `text.length`,
  which is UTF-16 code units rather than bytes, so a body of multi-byte
  characters measured short;
* **five** separate copies of a correct streaming reader, which is the reason
  nobody noticed the routes that had none.

One candidate posting one very large body could have exhausted the web
process serving the sitting to everybody else in the hall. The sender is
authenticated and identified, which makes it a poor way to cheat and no
reason at all to leave open.

**What there is now.** `apps/web/src/lib/http/body.ts` is the single
streaming reader: it checks `content-length` because it is free, then ignores
it — it is the sender's claim, absent under chunked encoding and a lie
whenever that is convenient — and counts bytes as they arrive, cancelling the
stream the moment the cap is passed. `readFormBody` (the auth forms),
`readJsonBody`, `readBoundedText` and the judge protocol's own reader all go
through it. The problem-archive upload is the one body never held in memory
at all: `spoolRequestBody` streams it to disk under its own cap.

Every cap is derived, not chosen: a snapshot route uses `SNAPSHOT_MAX_BYTES`,
the exam submit uses 200x it, the aptitude import uses
`APTITUDE_IMPORT_LIMITS.maxBytes`, and a route carrying nothing but ids and
counters uses `MAX_JSON_BYTES` (16 KB).

**The fence is the part that lasts.** `tests/repo/request-bodies.test.ts`
refuses a raw reader in any route handler, refuses a hand-rolled
`request.body` loop outside the helper, and asserts the streaming primitive
exists in exactly one module. It found a route the manual sweep had missed
while it was being written.

**And a second fence below it.** `deploy/Caddyfile` sets
`request_body { max_size 320MB }` — above `IMPORT_LIMITS.archiveBytes`
(256 MB) so a legitimate archive still uploads, and there so that a route
added without a cap still cannot hand the web process an unbounded body.

---

## 11. Still planned, after Phase 10

Phase 10 closed the observability and operations half of the list this
section used to hold (§10a, §10b, and `docs/RUNBOOK.md` §2.12–2.13). What is
left is listed here so nobody assumes otherwise, with what each one is
waiting on — "planned" with no condition attached is how an item stays on a
list for two years.

| Item | What it adds | Waiting on |
|---|---|---|
| **OIDC sign-in** via the LMS | single sign-on; passwords become a fallback | the college's identity provider, and a decision about who owns the mapping from an LMS identity to a `User` row |
| **Rate limits on every route** | today: sign-in, the privileged operations, and `/api/vitals`. The judge endpoints are authenticated by a node token and bounded by the lease, which is not the same thing | nothing external; it is a slice of work, and the shape is `lib/rate-limit.ts` plus a rule per route |
| **Redis ACLs for judge nodes** | limits a node's Redis user to the queue keys and progress channels; today a compromised node's token is narrow but its Redis access is not | a deployment, because the ACL has to be provisioned where Redis runs |
| **Audit terminal-hash export** | ships each day's terminal hash off-box, closing the superuser gap in §8 | somewhere off-box to ship it to; the monitoring host is the obvious candidate and does not exist yet |
| **GlitchTip** (not Sentry SaaS) | stack traces with student data stay on college infrastructure | a host to run it on |
| **Dependabot** | automated dependency and Actions update PRs | nothing: `.github/dependabot.yml` is committed and takes effect the first time this repository is pushed |
| **sops + age** | encrypted deployment secrets, decrypted only on the target host | the `age` key pair. `deploy/compose.*.yml` already takes every credential through Docker secrets and names this as the mechanism; nothing is encrypted in the repository yet because there is nothing deployed |

## 12. Accepted findings

| Finding | Severity | Why accepted | Revisit when |
|---|---|---|---|
| `style-src 'unsafe-inline'` | Low | §5: a style nonce would break React style attributes and Monaco. SPEC §10's own instruction: try the nonce-only policy, and if the editor breaks keep this and document the trade rather than spending a week on it — a low-severity finding against a non-working editor is not a trade worth making | React/Monaco no longer need inline styles |
| A superuser can rewrite an audit day before export | Medium | §8: needs off-box export, which needs somewhere off-box. Phase 10 did NOT close this — §11 says what it waits on | the terminal-hash export ships (a monitoring host is the obvious destination) |
| Hidden-test input secrecy is best-effort | Medium for assessments | a program is handed its input | per-attempt test data for assessments |
| A compromised judge host can forge results for jobs it claims | Medium | the residual risk of any remote judge; contained to claimed jobs | rejudge-on-second-node for assessments |
| Sign-in rate limiter fails open when Redis is down | Low | §2: availability over strictness, Argon2id cost still applies | — |
| zod memory exhaustion on oversized constrained collections (GHSA-mrhx-c7xc-m3w5) | High, bounded to Low here | §10d: there is no patched zod 3.x — the fix is zod 4, which validates every boundary in this repository and is a migration with its own gate. Meanwhile §10e means zod never sees a body the app has not already refused by size, so the collection it could be handed is bounded before it reaches the parser | the zod 4 migration lands; remove the id from `pnpm.auditConfig.ignoreGhsas` with it |
| plist unbounded recursion on binary input (GHSA-rwwr-mcmf-whxp) | High, bounded to Low here | §10d: reached only through electron-builder, which pins plist 3.1.0 even in its newest release; the fix is plist 5, which it cannot load. plist runs only at installer build time and is handed only this repository's own XML entitlements file | electron-builder moves to a patched plist; remove the id from `pnpm.auditConfig.ignoreGhsas` with it |
