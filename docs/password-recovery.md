# CRM password recovery

Staff (`admin` and `shop_user`) can reset a forgotten password from the sign-in
page. The flow uses Supabase Auth's built-in recovery email; no Edge Function,
migration or new secret is involved.

## Flow

1. **Sign in → "Forgot password?"** opens `/forgot-password` (the email already
   typed on the sign-in form is carried over).
2. The page calls `supabase.auth.resetPasswordForEmail(email, { redirectTo })`
   with `redirectTo = <current origin>/reset-password`.
   It always shows the same confirmation ("If an account exists for …"),
   whether or not the address has an account, and also when Supabase answers
   with an error such as a per-address rate limit. Only a request that never
   reached Supabase (offline) shows an error, with a retry.
3. Supabase emails a one-time link. Opening it verifies the token on Supabase
   and redirects to `/reset-password#access_token=…&type=recovery`.
4. `/reset-password` shows the new-password form **only** when the browser's
   session is the one that recovery redirect delivered (same access token).
   The form is then bound to that **Supabase session** — the access token's
   `session_id` claim plus the user id — not just to the user. Token refreshes
   keep the same `session_id`; anything else ends the form with "Your password
   reset session ended…" and a **Request a new reset link** button:
   - signing out (in this or another tab),
   - switching to another account while the form is open,
   - signing back into the same account in a new session.

   A reload in the same tab keeps working through a `sessionStorage` marker
   that stores that `{ userId, sessionId }` pair; it only restores the form for
   that exact session. Opening the page any other way, even while signed in,
   does not show the form.
5. Expired or already-used links arrive as
   `#error=access_denied&error_code=otp_expired…`; the page says the link has
   expired and offers **Request a new reset link** (back to `/forgot-password`).
   Any other link error, or a token Supabase rejected, is shown as "not valid"
   with the same button. If the recovery session expires before the form is
   submitted, the page switches to the same message.
6. On submit the page re-reads the session and checks it is still the bound
   one. It then sends `PUT /auth/v1/user` with **that session's own access
   token**, not through the shared auth client, so the update cannot apply to
   whichever session the client holds at that moment. If the session no longer
   matches, nothing is sent and the form ends as above.
7. After the update succeeds, the app calls `POST /auth/v1/logout?scope=global`
   with the same token, which ends all of the user's sessions. It then clears
   this tab's copy of the session, unless that copy now belongs to a different
   account, and returns to `/login` with a success notice. The normal sign-in
   path (including pending self-signup shop setup) then runs with the new
   password.

Safety net: if Supabase falls back to the project's **Site URL** (because the
`redirectTo` was not allow-listed), a recovery redirect that lands on any other
path is moved to `/reset-password` before the auth client starts, so the user
still gets the reset form instead of being silently signed in.

Code: `src/lib/passwordRecovery.ts` (pure rules, tested in
`tests/passwordRecovery.test.ts`), `src/pages/ForgotPasswordPage.tsx`,
`src/pages/ResetPasswordPage.tsx`, routes in `src/App.tsx`, URL snapshot in
`src/lib/supabase.ts`.

## Accounts with an authenticator (admins)

Admins sign in with an authenticator code as well as a password (see
`docs/admin-mfa.md`). A reset link does not skip that: on `/reset-password` an
account with an authenticator must also enter its current code before the new
password is saved (Supabase Auth refuses the change from a password-only
session otherwise), and signing in afterwards still asks for the code. The code
is verified on the same recovery session, so the session binding above is
unchanged. Shop staff without an authenticator see no difference. An admin who
lost their authenticator follows the recovery steps in `docs/admin-mfa.md`.

## Recovery callback URLs to allow-list (manual, not done by this change)

`redirectTo` is built from the origin the user is on, so every origin where
staff sign in must have its `/reset-password` URL in the Supabase project's
**Authentication → URL Configuration → Redirect URLs**. Supabase ignores a
`redirectTo` that is not on that list and uses the Site URL instead.

### Production Supabase project (`brzgvpissnewfkhblpvs`)

```
https://crm.specplus.app/reset-password
https://quotes.specplus.app/reset-password
```

`crm.specplus.app` is the staff CRM origin. `quotes.specplus.app` serves the
same app (public quote pages); it is listed because staff can also reach
`/login` there. Drop it if sign-in on that domain is not supported.

### TEST Supabase project

```
https://*-spec-plus.vercel.app/reset-password
http://localhost:5173/reset-password
```

The first entry covers every SpecPlus Vercel preview deployment (branch and
per-deployment URLs both end in `-spec-plus.vercel.app`, the same suffix the
app already trusts for previews). Supabase's `*` does not match `.` or `/`, so
it does not admit other `*.vercel.app` sites. The second is the local Vite dev
server. Add the exact origin of any other TEST frontend the same way:
`<origin>/reset-password`.

Confirm which Supabase project the Vercel preview deployments use; the preview
entry belongs on that project.

### Other hosted settings to check (no change expected)

- The **Reset Password** email template should keep using
  `{{ .ConfirmationURL }}` (the default), which carries the `redirectTo` above.
- Custom SMTP / email rate limits decide how many reset emails can be sent per
  hour; the app shows the same confirmation either way.

## Manual check on TEST

1. Sign-in page shows **Forgot password?**; it opens `/forgot-password`.
2. Submitting a known address and an unknown address shows the same message.
3. The email link for the known address opens `/reset-password` with the form;
   saving a new password returns to `/login` with a success notice, and the new
   password signs in.
4. Opening the same email link again shows the expired/used message and a
   **Request a new reset link** button.
5. Visiting `/reset-password` directly (signed in or out) shows the
   "open the link from your email" message, not the form.
6. With the reset form open, sign into a different account in a second tab:
   the form switches to "Your password reset session ended…". Repeat with a
   fresh link, signing back into the *same* account in the second tab: same
   result. In both cases the original account's password is unchanged.
7. Reloading the reset page in the same tab while the form is open keeps the form.
8. Normal sign-in, **Create Account**, and customer links
   (`/<shopSlug>`, `/customize/<shopId>`, `/q/<token>`) behave as before.

## Notes

- `/forgot-password` and `/reset-password` are static routes, so they take
  precedence over `/:shopSlug`. A shop whose slug is exactly `forgot-password`
  or `reset-password` would be shadowed; `normalize_shop_slug` does not reserve
  these names yet.
