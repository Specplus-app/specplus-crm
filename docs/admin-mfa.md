# Admin two-step sign-in (authenticator app / TOTP)

Platform admins (`profiles.role = 'admin'`) must sign in with their password
**and** a 6-digit code from an authenticator app. Shop staff (`shop_user`),
customer quote links, public request forms and password recovery for shop staff
work exactly as before.

Supabase Auth records how a session signed in in the access token's `aal`
claim: `aal1` after a password alone, `aal2` after a verified authenticator
code. Admin access is granted only to `aal2` sessions, and that is enforced in
the database and the Edge Functions, not just by hiding the admin screens.

## What the admin sees

1. Sign in with email and password as usual.
2. The app sends every admin route to **`/admin/security`**:
   - **No authenticator yet:** a QR code (and the text key) to add to an
     authenticator app (Google Authenticator, 1Password, Authy, Microsoft
     Authenticator…). Entering the first code turns two-step sign-in on and
     opens the admin tools.
   - **Authenticator already set up:** a code prompt. A correct code opens the
     admin tools (back to the page they were going to).
3. Once verified, **Sign-in security** in the admin sidebar lists the
   admin's authenticators, adds a **backup authenticator** (a second phone or a
   password manager; strongly recommended) and removes one. The last
   authenticator cannot be removed from the app.

## Where it is enforced

| Layer | Check |
| --- | --- |
| Database (`supabase/migrations/20261208120000_require_admin_mfa.sql`) | `get_current_role()` returns `'admin_mfa_required'` (matches no role) for an admin whose request is not `aal2`. Every admin RLS policy on tables and `storage.objects`, and the shop subscription trigger, go through it. The functions that read `profiles.role` themselves (`clone_vehicle_template`, `mark_quote_sent`, `send_quote_follow_up`, `send_shop_quote_message`, `schedule_authorize`, `schedule_authorize_shop`, `build_sheet_staff_can_manage`, `legacy_photo_staff_for_lead`) also require `aal2` for their admin branch. A password-only admin can read only their own profile row. |
| Edge Functions | `admin-create-user`, `admin-impersonate`, `send-quote` and `send-schedule-options` answer `403 { code: 'mfa_required' }` to an admin whose token is not `aal2` (`supabase/functions/_shared/adminMfa.ts`, read after `auth.getUser` has validated the token). `bootstrap-admin` refuses whenever any admin exists (it previously let a second admin be created once there were two or more). |
| App | `ProtectedRoute` sends admins without an `aal2` session to `/admin/security` (`src/lib/adminMfa.ts`, `src/pages/AdminSecurityPage.tsx`). This is for usability only; the two layers above are the enforcement. |

Server-side code that runs as `service_role` (for example `mark_quote_sent`
called by `send-quote`) is trusted to have checked the admin's `aal2` first,
which the Edge Functions above do.

## Password reset does not skip the second factor

- A reset link only gives a password-only (`aal1`) recovery session. It never
  removes or bypasses the authenticator.
- On `/reset-password`, an account that has an authenticator must also enter
  its current code before the new password is accepted. Supabase Auth itself
  refuses a password change from an `aal1` session when MFA is set up; the page
  asks for the code up front (or when the server answers `insufficient_aal`).
- After the reset, signing in still asks for the authenticator code.

So access to an admin's email inbox alone gets an attacker neither the admin
tools nor a changed password.

## Lost phone: how an admin gets back in

**1. Use a backup authenticator (self-service).** If the admin added a backup
authenticator, they sign in with it, open **Sign-in security**, remove the lost
device and add the new one. This is why the app recommends a backup.

**2. No backup: a factor reset by the platform owner.** The app deliberately
has no "I lost my phone" button and no email-based reset of the second factor:
anything that only needs the password or the email inbox would undo MFA. Instead,
someone with owner access to the production Supabase project (ref
`brzgvpissnewfkhblpvs`) removes the lost factor by hand:

1. **Verify the person out of band**, not by email: a video call, or a call
   to a phone number already on file, with another SpecPlus admin or the owner
   recognising them. Treat a request that arrives only by email or chat as
   unverified (that is exactly what an attacker who stole the password or the
   inbox would send).
2. Only when the admin is ready to set up a new authenticator straight away
   (between removal and re-enrolment, the password alone could enrol a new
   factor), remove their factors and end their sessions. In the Supabase
   Dashboard: **Authentication → Users → the admin → remove the MFA factors**;
   or in the SQL editor:

   ```sql
   -- Replace with the admin's auth user id; check it is the right person first.
   select id, email from auth.users where id = '<admin-user-id>';
   delete from auth.mfa_factors where user_id = '<admin-user-id>';
   delete from auth.sessions    where user_id = '<admin-user-id>';
   ```

3. If the password may also be compromised (or forgotten), have the admin
   reset it with **Forgot password?** right after the factor removal: with no
   factor left, the reset no longer asks for a code.
4. The admin signs in and is immediately sent to set up a new authenticator,
   then adds a backup.
5. Record who asked, who verified them, who removed the factor and when.

This is a manual, audited production action; nothing in the app or this
repository performs it.

## Rollout (not done by this change)

These are production steps for whoever deploys; this branch changes no hosted
settings and applies nothing to production.

1. Confirm **Authentication → Multi-Factor → TOTP** is enabled (enroll and
   verify) for the production project. It is on by default in Supabase; this
   change does not alter it.
2. Deploy the web app first so every admin can set up an authenticator, and ask
   each admin to do so (and to add a backup) promptly. Until an admin has a
   factor, anyone with that admin's password could enrol one.
3. Apply `20261208120000_require_admin_mfa.sql`.
4. Deploy the Edge Functions `admin-create-user`, `admin-impersonate`,
   `bootstrap-admin`, `send-quote` and `send-schedule-options`.

Until steps 3 and 4 are done, the requirement is only shown by the app, not
enforced. Applying them before admins have enrolled is safe but means admins
see no data until they finish setup.

## Tests

- `tests/adminMfa.db.test.ts`: database, for a password-only admin, a verified
  admin, shop staff and anonymous customers.
- `tests/adminMfaEdge.test.ts`: the Edge Functions for the same callers, and
  `bootstrap-admin` with existing admins.
- `tests/adminMfa.test.ts`: the app's guard and reset-page rules.

Other database tests act as an admin with an `aal2` session.
