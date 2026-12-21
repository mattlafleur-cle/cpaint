# Forest City CPA work board

An internal web app for tracking clients, their recurring tasks, and which bookkeeper owns each client. Staff sign in with an email and password.

## What it does

- **Client groups:** every client is in **Main** or **Tax Work Only**, with optional subgroups inside each that admins manage on the Team tab. The switch at the top right (All, Main, Tax Work Only) limits every tab and the header counts to one group, and each browser remembers the last choice.
- **Assignments:** one column per active bookkeeper plus an Unassigned column. Reassign a client from its card. Tax Work Only clients without a bookkeeper sit in their own column and are not counted as unassigned.
- **Clients:** a searchable list with bookkeeper, open tasks and next due date. You can paste in a whole list of clients at once.
- **Tasks:** grouped into overdue, due this week and later, with templates for common work (monthly close, payroll, 941s, 1099s, Form 990). When a repeating task (monthly, quarterly, annual) is marked done, the database schedules the next one.
- **Team:** each person's role, client capacity and current load. Admins also approve new logins here.
- **Assignment history:** every change to a client's bookkeeper is recorded with who made it and when. It shows in the client's edit window and is kept even after a team member is removed.
- Screens update live when someone else makes a change.

A task with no assignee of its own goes to the client's bookkeeper, so reassigning a client moves its routine work with it.

## Who can do what

| | Waiting for approval | Staff | Admin |
|---|---|---|---|
| See firm data | No | Yes | Yes |
| Add and edit clients, reassign clients | No | Yes | Yes |
| Add, edit, complete and delete tasks | No | Yes | Yes |
| Delete clients | No | No | Yes |
| Add, edit and remove team members | No | No | Yes |
| Add, rename and delete subgroups | No | No | Yes |
| Approve logins, make admins, revoke access | No | No | Yes |

Anyone can create an account, but new accounts see nothing until an admin approves them. The database enforces these rules (`supabase/schema.sql`), not just the screens.

## How it's built

- `public/` is the whole app: plain HTML, CSS and JavaScript with no build step. `public/vendor/` holds the Supabase browser library (v2.119.2, MIT license) so the app doesn't load code from a public CDN.
- `supabase/schema.sql` creates the tables, access rules and automation (the history log and recurring tasks).
- Supabase handles logins (email and password, confirmation emails, password resets) and stores the data in Postgres.
- Netlify hosts the static files (`netlify.toml`), with security headers that block other sites from loading or framing it.

## Setup (about 30 minutes, one time)

### 1. Create the Supabase project
1. Sign up at supabase.com and create a project. Pick a US East region. Save the database password in your password manager.
2. Open **SQL Editor > New query**, paste all of `supabase/schema.sql`, and click **Run**.
3. Open **Project Settings > API** and copy the **Project URL** and the **anon** (or **publishable**) key.

### 2. Configure logins
1. **Authentication > Sign In / Providers > Email:** keep **Confirm email** on. Set the minimum password length to 10.
2. **Authentication > Emails > SMTP Settings:** connect a real email sender (for example Resend, Postmark, or your Google Workspace or Microsoft 365 account). Supabase's built-in sender only delivers to members of your Supabase organization and is heavily rate limited, so without this, staff won't get confirmation or password-reset emails.
3. After step 3 below, go to **Authentication > URL Configuration**. Set **Site URL** to the app's web address and add the same address followed by `/**` under **Redirect URLs**.

### 3. Put the app online
1. Edit `public/config.js` and paste in the Project URL and key from step 1. The key is designed to be public: the database's access rules protect the data.
2. In Netlify, choose **Add new project > Import an existing project**, connect this GitHub repository, and deploy. Leave the build command empty. `netlify.toml` already points Netlify at `public/`.
3. In Netlify, open **Project configuration > Access & security** and make sure visitor or password protection is off. Otherwise staff are sent to a Netlify login before they reach the app's own sign-in.
4. Optional: add a custom domain such as `work.forestcitycpa.com` under **Domain management**, then update the Site URL from step 2.3.

### 4. Make yourself the first admin
1. Open the app, choose **Create an account**, and confirm your email.
2. In Supabase **SQL Editor**, run this with your own email:
   ```sql
   update public.profiles set is_active = true, is_admin = true where email = 'you@yourfirm.com';
   ```
3. Refresh the app. From now on, approve everyone else on the **Team** tab.

### 5. Load your firm
1. **Team** tab: add each bookkeeper. Enter the email they'll sign in with to give them a "My work" filter on the Tasks tab.
2. **Clients** tab: use **Paste a list** to add your clients, then assign them on the **Assignments** tab.
3. Ask staff to create accounts, then approve them on the **Team** tab.

## Costs

Supabase's free plan works, but it pauses projects after a week without use and doesn't include backups. Because this holds client information, use the Pro plan, which includes daily backups. Netlify's free plan is enough for a small team. Check both providers' current pricing before you sign up.

## Data care

Keep tax ID numbers, bank account numbers and passwords out of the notes fields. Store those in your secure systems, and record here only where they live.

## Changing the database later

Edit `supabase/schema.sql` and run the whole file again in the SQL Editor. It's written to be safe to rerun.

Smaller upgrade files for databases set up earlier:

- `supabase/migrate-01-client-groups.sql` adds client groups and subgroups (December 2026). Running the whole `schema.sql` again does the same thing.
