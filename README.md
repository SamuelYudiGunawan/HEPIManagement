# HEPI Property Listings (website)

**This folder is the whole Node website.** Zip it (or push only `website/`) to cPanel. Leave the Apps Script files (`code.gs`, HTML at the repo root) on Google — do not upload those.

Node.js + Fastify. Listing photos and files stay in **Google Drive**. Listing data (Data Properti) lives in **Google Sheets** until `LISTING_STORAGE=mysql`; after that MySQL is the main store and the sheet is kept as a backup copy. Daily Activity and Meeting Attendance can use MySQL after the full history is imported, and so can Data Agen, Review Form, Review Revisi, notifications, push subscriptions and activity reminders. Search, Input Listing, scores, history, and closing work on your own domain. The site is a PWA so you can wrap it as an Android `.apk` later.

The `thumbnail` cell in `Data Properti` points to the edited/designed photo used for the listing. The page may request a resized preview, but Share and Download read the original bytes of that same Drive file ID. The untouched uploaded source is stored separately with a `- Original` filename; it does not replace the edited photo in the sheet.

Keep the GAS web app running until this site is verified, then point agents to the new URL.

## Setup

1. Copy `.env.example` to `.env` and fill in:
   - `GOOGLE_SHEETS_ID` — from the spreadsheet URL (`/d/THIS_ID/edit`)
   - `GOOGLE_DRIVE_ROOT_FOLDER_ID` — already set to the current HEPI root folder
   - `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json` — path to the local service-account key file; keep that file out of git and deployment zips
   - `CRON_SECRET` — random secret for cron endpoints
   - `PUBLIC_ORIGIN` and `PUBLIC_HTTPS` — the public site origin and HTTPS state
   - `TRUST_PROXY_CIDRS` — leave empty for the current direct-origin setup; do not set this to `true` or trust arbitrary forwarded headers
   - Meeting attendance defaults to Wednesday 18:00–22:30 WIB (the day, hours and points can be changed on the Pengaturan page, `FEATURE_PENGATURAN`), within 50 m of the office pin, and the office public IP `182.253.58.67`. Set `ATTENDANCE_OFFICE_IPS` when the ISP assigns a different public IP. Set `ATTENDANCE_REQUIRE_OFFICE_IP=false` only if you need to disable the Wi-Fi IP check; the meeting time and location checks remain active.
2. In [Google Cloud Console](https://console.cloud.google.com/) create a project, enable **Google Sheets API** and **Google Drive API**, create a **service account**, download the JSON key.
3. Share the spreadsheet and the Drive root folder with the service account email (Editor).
4. Install and run:

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## What to upload (cPanel / git)

Include:

- `server.js`, `package.json`, `.env.example`, `.gitignore`, `README.md`
- `lib/`, `html/` (new pages), `static/` (css/js/icons), `scripts/`, `database/`, `data/`

Do **not** upload: `.env`, `node_modules/`, `service-account.json`, `android/` (the Android app is built on a computer, not on the host), or the GAS files outside this folder.

Zip from this folder (so `server.js` is at the zip root):

```bash
cd website
zip -r ../hepi-website.zip . \
  -x "*.DS_Store" ".env" "*/.env" \
  "service-account.json" "*/service-account.json" \
  "activity-backup-private.pem" "*/activity-backup-private.pem" \
  "*.enc.json" "decrypted-backup.json" \
  "node_modules/*" "*/node_modules/*" "data/*.json" "data/*.lock" \
  "android/*"
```

On the host run `npm install` after upload. Put secrets in hPanel env vars, not in the zip.

## Deploy on Niagahoster Bisnis

1. cPanel → **Setup Node.js App** (Node 20 or newer; Fastify 5 requires Node.js 20+).
2. Upload `hepi-website.zip` or set application root to this `website` folder. Start command: `npm start` or `node server.js`.
3. Set env vars in the Node app dashboard. **Do not paste the service-account JSON there** — CloudLinux writes `export ...` into a bash wrapper and the private key newlines make Node fail to start (503). Upload `service-account.json` next to `server.js` (File Manager, permissions `600`) and only set:

   - `GOOGLE_SHEETS_ID`
   - `GOOGLE_DRIVE_ROOT_FOLDER_ID`
   - `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json`
   - `CRON_SECRET`
   - `SSO_GOOGLE_CLIENT_ID`
   - `SSO_GOOGLE_CLIENT_SECRET`
   - `SSO_GOOGLE_REDIRECT_URI=https://management.hepiproperty.com/auth/google/callback`
   - `SESSION_SECRET` (generate a random 32+ byte value)
   - `PUBLIC_ORIGIN=https://management.hepiproperty.com`
   - `PUBLIC_HTTPS=true`
   - Leave `TRUST_PROXY_CIDRS` empty for now. `management.hepiproperty.com` currently points directly to the origin and does not use Hostinger CDN.
   - `TZ=Asia/Jakarta`

   Values must be one line, no spaces around `=`, no JSON. Keep `TRUST_PROXY_CIDRS` empty; do not set it to `true` or trust forwarded headers based on guessed IPs. Revisit this only if the subdomain is later put behind a confirmed proxy/CDN and direct access to the origin is restricted.
4. Point the domain at the Node app. Enable HTTPS. Save env vars, then **NPM Install** and **Restart**.

CloudLinux Node.js Selector creates its own `public/` folder. Our assets are in `static/` so they do not clash. If the site shows **It works!**, delete `public/index.html` that the selector added, then restart the app.

Application root for subdomain `management.hepiproperty.com` is currently:

`/home/u7047694/public_html/management.hepiproperty.com`

That folder must contain `server.js` (not a nested extra `website/` folder). It is also the subdomain's public web folder, and LiteSpeed serves any file that exists there directly, before the Node app sees the request. Without the rule below, anyone can download `server.js`, `lib/`, `stderr.log` and everything in `data/` (logs with agent emails, import state). Add this to the `.htaccess` in that folder, outside the `CLOUDLINUX PASSENGER CONFIGURATION` block, which hPanel manages:

```apache
# HEPI: the Node app serves every page and file itself. Refuse direct
# downloads of anything stored in this folder (source, logs, data/).
<IfModule mod_rewrite.c>
RewriteEngine On
RewriteCond %{REQUEST_URI} !^/$
RewriteCond %{REQUEST_FILENAME} -f [OR]
RewriteCond %{REQUEST_FILENAME} -d
RewriteRule ^ - [F,L]
</IfModule>
```

Then check: `https://management.hepiproperty.com/` and `/manifest.webmanifest` still load, while `/server.js`, `/stderr.log` and `/data/import-state.json` answer 403. Moving the application root outside `public_html` in hPanel also fixes this, but needs the env vars, cron jobs and Run JS Script set up again.

Files the Node app serves must live in `static/`. LiteSpeed also serves the selector's `public/` folder directly, so a file there hides the app's own copy at the same address (the rule above does not cover `public/`). Keep `public/` empty. The first deploy left a copy of the old `static/` there (`manifest.webmanifest`, `sw.js`, `styles.css`, `js/`, `icons/icon-192.png`, `icons/icon-512.png`), which kept the old blue "H" icon on phones installed before 28 September 2026.

### App icon

- Pages always link `/manifest.webmanifest`. Chrome ties an installed app to that address, so never rename the manifest file.
- To change the icon, add new icon files with a new name (for example `hepi-icon-192-v7.png`) and point the manifest at them. Chrome (version 144 and newer) only downloads icons whose address changed. It checks when the app is opened from the home screen and may ask the user to confirm the new icon ("Review app update" in the ⋮ menu).
- iPhone/iPad home screen icons, and home screen shortcuts made by Brave, Samsung Internet and other browsers, never update. Remove the icon and add it to the home screen again.
- The service worker never caches the manifest or icons.
5. cPanel **Cron Jobs**, every 10 minutes:

```
curl -fsS -H "X-Cron-Token: CRON_SECRET" "https://YOUR-DOMAIN/api/cron/import"
```

The handler:

- Sunday at 02:00 (Asia/Jakarta): starts the weekly full Drive scan
- At 22:00 (Asia/Jakarta): sends an activity reminder to each active agent/admin account, including adminkantor, that has not entered activity for that day. The same cron call checks this and only sends once per person per day.
- Between 08:00 and 20:00 (Asia/Jakarta): sends the lease reminders of TERSEWA listings that are due (`FEATURE_TERSEWA`)
- Monday between 08:00 and 09:00 (Asia/Jakarta): sends HPSAM and HPELS last week in one push, once (`FEATURE_RINGKASAN`)
- Keeps the slow lookup of areas without a point on the map going, in the background (`FEATURE_PETA`; see Peta Listing below)
- The cron does not scan automatically when a `.txt` file changes; listing and revision submissions update their own data directly
- If the weekly batch hits the time limit, the next cron continues that weekly queue

Until this cron is stable, you can leave GAS import on.

## Move Activity and Attendance to MySQL

The app defaults to Google Sheets until `ACTIVITY_STORAGE=mysql` is set. Listing data has its own switch (see **Move Data Properti to MySQL**); photos and documents stay in Google Drive.

1. In hPanel, create a MySQL database and user. Import [`database/activity-schema.sql`](database/activity-schema.sql) through phpMyAdmin. If you already created the tables from an earlier version of the schema, run [`database/activity-schema-upgrade-signed-counts.sql`](database/activity-schema-upgrade-signed-counts.sql) before importing; this allows historical negative activity corrections such as `-1` to be stored. The runtime app only needs `SELECT`, `INSERT`, and `UPDATE` on these two tables; schema setup is done separately.
2. Set `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`, `MYSQL_CONNECTION_LIMIT=5`, and `MYSQL_SSL` in the Node app environment. Keep the database limited to local hosting access unless remote access is required for a controlled recovery.
3. Keep the current Google Sheets tabs unchanged as the archive. Run the migration script first without flags to validate dates and field lengths. It resolves duplicate date/agent rows by keeping the entry with the latest submitted timestamp; an exact timestamp tie is resolved by keeping the later Sheets row. The older duplicate remains untouched in Google Sheets. In CloudLinux **Setup Node.js App**, use **Run JS Script** and select `migrate:activity` (or run `npm run migrate:activity` from the app environment). This is a dry run; it does not write rows. Fix any other reported source rows before importing:

   ```bash
   npm run migrate:activity
   npm run migrate:activity:import
   ```

   The import only writes to empty MySQL tables and checks the final row counts. It aborts on invalid source data. Run it during a quiet maintenance window so no new activity or attendance is submitted between the final Sheets read and cutover. The script reads Google Sheets credentials from the Node environment or a protected local `.env`; never put secrets in shell history or send them in chat.

   The migration npm scripts use Node's `--disable-wasm-trap-handler` option because some CloudLinux process limits are smaller than the virtual address space Undici otherwise reserves for WebAssembly. The option is scoped to the migration commands; it does not change the website's normal Node startup.
4. Compare the imported counts with the two Sheets tabs, then set `ACTIVITY_STORAGE=mysql` and restart the app. If the new database is unavailable or the tables are missing, the app fails closed instead of silently writing to the old Sheets.
5. Keep the original Sheets tabs read-only as the rollback archive until the database has been used successfully for a while.

For a quiet cutover, set `MAINTENANCE_MODE=true` in the Node.js app environment. Only an account whose current agent-sheet status is exactly `admin` can access the app; other visitors receive a maintenance page. Google sign-in remains available so the admin can log in. Set `MAINTENANCE_MODE=false` after the migration and checks are complete. Confirm your own agent account has status `admin` before enabling this switch.

## Move Agents, Reviews and Notifications to MySQL

The app defaults to Google Sheets for these until `APP_DATA_STORAGE=mysql` is set. It uses the same MySQL database and `MYSQL_*` settings as activity. Photos, form files and narrative `.txt` files stay in Google Drive; the tables store only their Drive IDs. The old Apps Script (`code.gs`) is no longer used, so nothing else reads these Sheets tabs.

Moved tabs: `Data Agen`, `Form Listing Queue`, `Revisi Listing`, `Push Subscriptions`, `Notifications` (last 30 days only) and `Activity Reminders` (last 14 days only). The `pin` column of Data Agen is not copied; login uses Google.

1. In phpMyAdmin, import [`database/app-schema.sql`](database/app-schema.sql) into the existing database. The runtime app needs `SELECT`, `INSERT` and `UPDATE` on all its tables, plus `DELETE` on `hepi_notifications`, `hepi_activity_reminders` and `hepi_push_subscriptions` for the automatic cleanup.
2. Deploy this version with `APP_DATA_STORAGE=sheets` (unchanged behaviour), then run the dry run from **Setup Node.js App → Run JS Script** (`migrate:app`) or:

   ```bash
   npm run migrate:app
   ```

   It lists row counts, warnings (for example duplicate rows the website already ignores) and any blocking issues. Fix blocking issues in Sheets and run it again.
3. During a quiet window set `MAINTENANCE_MODE=true`, restart, run `npm run migrate:app:import`, then set `APP_DATA_STORAGE=mysql`, `MAINTENANCE_MODE=false` and restart. The import only writes into empty tables, runs in one transaction and checks the final row counts. Google Sheets is left unchanged as the rollback archive.
4. To roll back, set `APP_DATA_STORAGE=sheets` and restart. Anything entered after the cutover exists only in MySQL.

After the cutover, `HPSAM` (or the codes in `AGENT_MANAGER_CODES`) manages agents at `/kelola-agen`: add agents, edit name/status/phone/login emails, and deactivate agents. Agent codes cannot be changed, an account cannot deactivate itself, and every change is recorded in `hepi_agent_audit`. Renaming an agent hides listings still stored under the old name in Data Properti until that column is updated, so the page asks for confirmation. Editing Data Agen in Google Sheets has no effect after the cutover; if the page is ever unreachable, the `hepi_agents` table can be edited in phpMyAdmin.

### Keeping the database small

Hostinger shared hosting limits each database to about 3 GB and suspends writes above it. Normal use is well under 100 MB per year; these safeguards keep it that way:

- Text limits: narratives up to 100,000 characters, notes and feedback up to 5,000 characters (Google Sheets itself stops at 50,000 per cell).
- The 10-minute cron runs a cleanup once a day during the 03:00 WIB hour: notifications older than `NOTIFICATION_RETENTION_DAYS` (30), activity reminders older than `ACTIVITY_REMINDER_RETENTION_DAYS` (14) and push subscriptions of inactive agents are deleted in batches of 1,000 rows. The cron response includes a `databaseCleanup` summary.
- The same daily run sends a notification to the agent managers when the database passes `DB_SIZE_ALERT_MB` (1,536 MB). `/kelola-agen` shows the current size per table.
- Review Form and Review Revisi rows are kept permanently; they are business records and stay small.
- `LOG_LEVEL` defaults to `warn`, so the hosting log no longer records every request. Expected 4xx answers (not logged in, no access, invalid input) are not logged as errors.

## Move Data Properti to MySQL

The app reads and writes the `Data Properti` sheet until `LISTING_STORAGE=mysql` is set. With MySQL, search, "Listing & Revisi Hari Ini", SOLD, HOT, revisions, takedown and the Drive import all use the `hepi_listings` table, which is much faster than reading the whole sheet. Photos and `.txt` narratives stay in Google Drive; the table stores the same columns as the sheet, including the Drive IDs.

**The sheet stays up to date as a backup copy.** About a minute after any listing change (several SOLD/HOT taps in that minute share one copy), the website copies MySQL to the `Data Properti` sheet (same columns and order). When the number of listings is unchanged and at most 200 rows differ from the last copy, only those rows are written; otherwise, and at least once a day, the whole sheet is rewritten and rows of deleted listings are cleared at the bottom. The 10-minute import cron checks again, so a copy missed by an app restart is caught up, and its response includes `listingSheetBackup`; when nothing changed since the last copy it skips reading the table (checked in full every 6 hours anyway). If Google Sheets is unavailable, the website keeps working and the next run copies again. If the table suddenly holds less than half the listings of the last copy (from 50 listings up), the copy stops so a broken import cannot empty the backup; after a real mass delete, set `LISTING_SHEET_BACKUP_ALLOW_DROP=true` for one run. The website never reads the sheet in this mode, so **do not edit Data Properti in Google Sheets after the switch**: those edits are overwritten by a later copy (at the latest by the daily full rewrite). `LOG SOLD` and `LOG HOT` stay in Google Sheets and are written in the background, so a slow Sheets API no longer delays the SOLD and HOT buttons.

1. In phpMyAdmin, import [`database/listing-schema.sql`](database/listing-schema.sql) into the existing database. The runtime app needs `SELECT`, `INSERT`, `UPDATE` and `DELETE` on `hepi_listings` (`DELETE` is used by takedown).
2. Deploy this version with `LISTING_STORAGE=sheets` (unchanged behaviour), then run the dry run from **Setup Node.js App → Run JS Script** (`migrate:listings`) or:

   ```bash
   npm run migrate:listings
   ```

   It prints the number of listings and warnings for rows it will leave out or merge. A row without a valid file ID is left out. When a file ID appears on more than one row, only the last row is kept; it keeps SOLD/HOT if any copy had it and the newest `last_updated`. Fix anything unexpected in the sheet and run it again.
3. In Google Sheets, make a copy of the spreadsheet (**File → Make a copy**) as an extra rollback point.
4. During a quiet window set `MAINTENANCE_MODE=true` and restart (this also pauses the import cron), run `npm run migrate:listings:import`, then set `LISTING_STORAGE=mysql`, `MAINTENANCE_MODE=false` and restart. The import only writes into an empty table, runs in one transaction and checks the final row count. If the table is missing, the app does not start instead of falling back to the sheet.
5. Check that search shows the listings, then mark one listing SOLD and back. Within about two minutes the Data Properti sheet shows the change.

To roll back, set `LISTING_STORAGE=sheets` and restart: the website then uses the backup sheet, which has every change up to the last copy. To switch to MySQL again later, empty `hepi_listings` first (the import refuses a table that has rows) and repeat step 4.

The maintenance scripts `dedupe-listings.js`, `repair-folder-links.js` and `migrate-legacy-folders.js` edit the sheet directly, so with `LISTING_STORAGE=mysql` they refuse `--apply`. `share-existing-thumbnails.js` only reads the sheet and still works.

## Private Form Listing Folders

By default, Form Listing uploads sit in `FORM LISTING` inside the listing root and every file has an "anyone with the link" share, so everyone who can open the listing root can also see every agent's forms. With `FORM_LISTING_ROOT_FOLDER_ID` set, they move to a separate private root instead:

```
<private root>/<KODE>/<Bulan Tahun>/<submission>/form.* + Foto Property/
```

- Each `<KODE>` folder is shared as **Viewer**, without Drive's invitation email, with the emails of that agent in Data Agen, and only while the agent is active. Other agents cannot open it.
- Active admin and adminkantor get Viewer access to the whole root, so the 📁 button on Review Form keeps working. Set `FORM_LISTING_SHARE_REVIEWERS=off` to keep them out of Drive; they can still review everything on the website.
- New uploads no longer get public links (this applies even before the private root is set). The website shows form files and photos through `/api/form-listing/file/<id>`, which only answers for the submitting agent and admin/adminkantor.
- Saving an agent in Kelola Agen updates that agent's folder (and the root when a role changes) right away. The 10-minute cron also re-checks every folder once a day in the 03:00 WIB hour, which picks up edits made directly in the database. A sync removes access that is not on the list: "anyone with the link", other people's emails, and agents who were deactivated or lost an email. It never removes the folder owner or the Google account the app runs as. Email addresses without a Google account cannot be shared without an invitation email; those show up as a warning in Kelola Agen.

Setup, once:

1. In the Google account the app uses, create a new folder **outside** the listing root, for example `FORM LISTING PRIVAT` in My Drive. Do not share it. Put its ID in `FORM_LISTING_ROOT_FOLDER_ID` and restart the app. New uploads go there from now on.
2. Check what the move will do (dry run, no changes):

   ```bash
   npm run move:form-listing
   ```

   It lists how many submissions will move, Review Form rows whose folder it cannot find, files in unexpected places, folder codes that are not in Data Agen, and which emails each folder will be shared with.
3. Move everything and apply access:

   ```bash
   npm run move:form-listing:apply
   ```

   Each submission folder is moved whole (form file and `Foto Property` together), then the public links on the folder and its files are removed. Moving first matters: in the old place the files may also inherit "anyone with the link" from the listing root, which Drive does not let you remove file by file. Folder and file IDs do not change, so Review Form data needs no edits. Emptied old folders go to Drive's trash (restorable for about 30 days); anything the script did not recognise stays in the old place for you to check.

   **Run JS Script** only shows the output when the script ends, so progress is also written to `data/move-form-listing.log` (open it in File Manager while it runs; it shows `Dipindah N/total` with an estimate of the time left). The script exits by itself when done. If some items fail, run the same command again: it continues with what is still in the old place, and retries link removal that failed after a move (remembered in `data/move-form-listing-state.json`).
4. To re-apply access by hand at any time (for example after editing Data Agen in phpMyAdmin), run `npm run sync:form-listing-access`.

Revision reference photos (`REVISI FOTO`), Saran photos (`SARAN`) and listing photos are not affected.

### Upload speed

- The app remembers each agent's month folder ID (`<KODE>/<Bulan Tahun>`, or `FORM LISTING/<Bulan Tahun>/<KODE>` without the private root) in `data/drive-folder-cache.json`, so an upload no longer searches Drive for the same folders every time. A normal upload makes about 4 Drive round trips instead of about 8; only an agent's first upload of the month does the full lookup. Each upload re-checks the remembered folders alongside its first Drive request, so a folder that was trashed, renamed or moved in Drive is looked up again. Deleting the file is safe; it is rebuilt on the next uploads.
- New submissions no longer wait for the app-wide write lock, so they do not queue behind the cron import or other agents' saves. Editing an existing submission still uses the lock.

## Encrypted Drive Backups

Backups contain the MySQL data that is enabled: Activity and Attendance (`ACTIVITY_STORAGE=mysql`), Data Agen with its change log, Review Form, Review Revisi and push subscriptions (`APP_DATA_STORAGE=mysql`), Data Properti (`LISTING_STORAGE=mysql`), and Log Harian, Pemilik, Leads, Jadwal Survey, Kebutuhan Buyer, Saran, Tersewa lease dates, Favorit, Pengaturan, Target with the leads and closing values it counts, izin/sakit and the log of Koreksi, Pengumuman with who has read them, the points of Peta Listing and the agents' contact texts (the `work` section, whenever their tables exist; Google Calendar sign-in tokens, Coach AI chats and the AI usage counts are left out). Photos of Saran and Pengumuman stay in Drive and are not in the backup file. Notifications and activity reminders are short-lived and are not backed up. Backups are compressed and encrypted before upload. The website uses an RSA public key; keep the matching private key only on a trusted computer.

1. Create a private Drive folder that is not shared with agents. Set its ID as `ACTIVITY_BACKUP_FOLDER_ID`.
2. Generate a key pair on a trusted computer, storing the private key outside the website project:

   ```bash
   node scripts/generate-activity-backup-key.js ~/activity-backup-private.pem
   ```

   Add the printed one-line public key value to the hosting environment as `ACTIVITY_BACKUP_PUBLIC_KEY_B64`. Keep the private key offline and make a second secure copy; the hosting app cannot decrypt the backup without it.
3. After switching to MySQL, add a daily cPanel cron job at a quiet time, for example 02:30 WIB (cron `30 2 * * *` on a WIB server). Daily is safer than weekly: a bad day loses at most one day of data.

   ```bash
   curl -fsS -X POST -H "X-Cron-Token: CRON_SECRET" "https://YOUR-DOMAIN/api/cron/activity-backup"
   ```

   The endpoint requires the cron token in a header, at least one of the three storage switches set to MySQL, Google Drive credentials, the private folder ID, and the public key. New backup files are named `hepi-data-<timestamp>.enc.json`.

   After each successful upload, older backups are rotated. The newest backup of each of the last `BACKUP_KEEP_DAILY` (7) days, `BACKUP_KEEP_WEEKLY` (8) weeks and `BACKUP_KEEP_MONTHLY` (12) months is kept, which is about 25 files with a daily cron. Everything older is moved to Drive's trash, where it can still be restored for about 30 days. Only files named `hepi-data-*.enc.json` or `hepi-activity-*.enc.json` are touched, the newest backup is always kept, and at most 100 files are trashed per run. Set `BACKUP_ROTATION=off` to keep every backup. The cron response includes a `rotation` summary.
4. To recover a backup, download the encrypted file from Drive and decrypt it on the trusted computer:

   ```bash
   node scripts/decrypt-activity-backup.js backup.enc.json ~/activity-backup-private.pem decrypted-backup.json
   node scripts/restore-activity-backup.js decrypted-backup.json
   node scripts/restore-activity-backup.js decrypted-backup.json --restore
   ```

   Restore accepts both the older activity-only files and the newer files. It only writes into empty tables and requires database access from the computer running the command. If Hostinger blocks remote database access, use a controlled recovery session and keep the temporary decrypted file outside the public web root, then securely remove it.

## Security Notes

- SQL values use prepared statements; user data is never concatenated into SQL. Database table names are fixed in code.
- Rate limits are applied per signed-in agent where possible and per normalized IP otherwise. They reduce abusive application traffic; network-level DDoS protection must come from Hostinger or a CDN/WAF in front of the origin.
- `management.hepiproperty.com` currently resolves directly to the origin, with no Hostinger CDN in front. Keep `TRUST_PROXY_CIDRS` empty so Fastify does not trust public `X-Forwarded-*` headers. Set `PUBLIC_HTTPS=true` and the exact `PUBLIC_ORIGIN` on production so secure cookies and same-origin checks use the public HTTPS site. If Hostinger's internal Node.js routing makes all requests appear to come from one IP, confirm its proxy behavior with Hostinger before changing proxy trust; do not guess an allowlist.
- Check [Hostinger CDN status](https://www.hostinger.com/support/hostinger-cdn-how-to-confirm-its-active-and-what-it-speeds-up/) at **Websites → Manage site → Performance → CDN**. A response with `x-hcdn-request-id` confirms that the request passed through its CDN. Hostinger documents [network-level DDoS protections](https://www.hostinger.com/support/5634639-what-is-a-ddos-attack-and-how-to-prevent-it-at-hostinger/) for its web hosting; the CDN helps absorb/filter traffic but does not make dynamic app/database work faster. Use only one CDN/proxy layer at a time.
- Hostinger documents that [Node apps receive visitor IP/protocol through forwarded headers](https://www.hostinger.com/support/hostinger-cdn-visitor-ip-addresses-in-logs-and-analytics/) when its CDN is active. Keep proxy trust restricted to Hostinger's confirmed proxy addresses; direct requests to the origin must not be allowed to spoof those headers.
- State-changing API requests require the configured same-origin `Origin` header. Dynamic responses include basic security headers, and unexpected server errors do not expose internal messages.
- Signed login sessions expire after 30 days, so agents will need to sign in again after this change.
- If the older compromised site shared this hosting account, secure the hosting/domain accounts and rotate passwords, deployment keys, OAuth secrets, and any Google credentials that may have been stored there before deploying this project.
- Security controls reduce exposure but cannot guarantee that a website will never be attacked. Confirm Hostinger's active CDN/WAF and incident cleanup with the provider.

## Pages

| URL | Page |
|---|---|
| `/` | Cari listing |
| `/activity` | Daily activity |
| `/scores` | Skor agen |
| `/absen` | Absensi meeting (default Rabu, 18.00–22.30 WIB; see Pengaturan) |
| `/history` | History: every month since September 2026 (`APP_START_MONTH` in `lib/config.js`), and for agents each month's numbers against the month before (a running month against the same days) |
| `/closing` | Closing (admin and `CLOSING_AGENT_CODES`, default HPHER) |
| `/inputlisting` | Input listing (admin / adminkantor) |
| `/form-listing-review` | Review Form (admin / adminkantor) |
| `/revisi-review` | Review Revisi (admin / adminkantor) |
| `/kelola-agen` | Kelola Agen (`AGENT_MANAGER_CODES`, default HPSAM; MySQL only) |
| `/leads` | Leads (`FEATURE_LEADS`; each agent's own; MySQL only) |
| `/jadwal` | Jadwal Survey (`FEATURE_SURVEY`; each agent's own; MySQL only) |
| `/pemilik` | Pemilik listing (`FEATURE_PEMILIK`; each agent's own listings; MySQL only) |
| `/log-harian` | Log Harian (`FEATURE_ADMIN_LOG`; adminkantor, and the summary for `SUPER_CODES`; MySQL only) |
| `/log-harian/form` | The adminkantor Log Harian form, read-only, for `SUPER_CODES` (Menu → Form Log Harian) |
| `/saran` | Kirim Saran (`FEATURE_SARAN`; every role sends, `SUPER_CODES` read them all; MySQL only) |
| `/kebutuhan` | Kebutuhan Buyer (`FEATURE_BUYER`; each agent's own; MySQL only) |
| `/pengingat` | Pengingat (`FEATURE_PENGINGAT`; what is still waiting for the signed-in account; MySQL only) |
| `/pengumuman` | Pengumuman Kantor (`FEATURE_PENGUMUMAN`; every role reads, `SUPER_CODES` write; MySQL only) |
| `/peta` | Peta Listing (`FEATURE_PETA`; every role; MySQL only) |
| `/kalkulator` | Kalkulator KPR & Biaya Transaksi (`FEATURE_KALKULATOR`; every role; works without MySQL) |
| `/dashboard` | Dashboard Manajemen (`FEATURE_DASHBOARD`; `SUPER_CODES` only; MySQL only) |
| `/favorit` | Favorit (`FEATURE_FAVORIT`; each account's own saved listings; not for adminkantor; MySQL only) |
| `/pengaturan` | Pengaturan (`FEATURE_PENGATURAN`; score weights, targets and the meeting schedule; `SUPER_CODES` only; MySQL only) |
| `/koreksi` | Koreksi Aktivitas & Absen (`FEATURE_KOREKSI`; `SUPER_CODES` only; needs `ACTIVITY_STORAGE=mysql`) |
| `/target` | Target (`FEATURE_TARGET`; each agent's own; not for adminkantor; needs `ACTIVITY_STORAGE=mysql`) |
| `/coach` | Coach AI (`FEATURE_COACH`; each agent's own chat; not for adminkantor; needs `FEATURE_TARGET`) |

Cari Listing downloads the listing list once per visit (brotli-compressed for browsers that accept it, gzip otherwise; tapping CARI while it is still loading waits for the same download) and draws the results 60 cards at a time; the next 60 come when the end of the list scrolls into view or with "Muat lagi".

On Cari Listing each listing shows "Iklan dibuat" (its month folder) and "Iklan diupdate", the month (for example "Desember 2026", written like "Iklan dibuat") a revision was last applied to it (Data Properti `last_updated`, also what the "Terbaru" sort uses), or "-" if it never was.

The heart on a listing's photo (every card layout and the detail page) keeps it in Favorit (`FEATURE_FAVORIT`).

### Listing cards (Menu → Tampilan kartu listing)

Cari Listing has two card layouts, chosen per phone in the Menu:

- **Ringkas** (default): area, type and a short price ("Rp 1,5 M", "Rp 575 jt") with the price per m², small chips for LT, LB, KT, KM, hadap and furnished, and one footer line "agent · Dibuat Des 2026 · Diupdate Jan 2027" ("Diupdate" only when the listing was revised). One row of icon buttons, then Lainnya, which opens a sheet with every other action (and Ganti agen / Takedown for adminkantor).
- **Lengkap**: the card as it was before, with every button on the card.

**Atur tombol kartu** (Menu, under Tampilan kartu listing, or at the bottom of Lainnya) picks up to 4 buttons for the Ringkas row, in the agent's own order (↑ moves one left); the rest go to Lainnya. The choices are Detail, Share, WA, TXT, Folder, Foto (Unduh foto), Revisi, SOLD (which is TERSEWA on a Sewa listing, see `FEATURE_TERSEWA`), KPR (on Jual listings, `FEATURE_KALKULATOR`), and HOT for those who may mark it. The default is Detail, Share, WA and TXT, and "Kembalikan default" goes back to it. The choice is kept per phone (`hepi_cardButtons`), like the card style. A button that cannot be used on a listing (no WhatsApp number, no folder, another agent's listing for Revisi) shows greyed out on the card.

The listing detail page follows the same choice. With Ringkas it shows the photo (on the left on a computer), the full price and the price per m², a tile per spec (LT, LB, KT, KM, hadap, furnished, and sertifikat, listrik, air and garasi when Data Properti has them), the agent with "Iklan dibuat" / "Iklan diupdate", WhatsApp and Share as the two main buttons, every other action as an icon tile (Salin TXT, Folder, Unduh foto, Revisi, SOLD or TERSEWA, KPR, HOT, Pemilik, Ganti agen / Takedown), then the description. With Lengkap it is the old detail page. Accounts on the old menu (`FEATURE_NAV=off`) keep Lengkap, since they have no Menu to switch it.

A revision request (✏️ REVISI on Cari Listing) can carry up to 5 reference photos, shrunk on the phone and viewable with 👁️ before sending, like Tambah Listing. One photo is stored as before; several go to the request's folder in `REVISI FOTO` (`foto1`…`foto5`) and the request keeps the folder's ID. Revisi and Review Revisi open them in the photo viewer with left/right arrows. The reviewer's own "Upload foto baru" still replaces the listing's photo with one photo.

## Role menu (`FEATURE_NAV`)

`FEATURE_NAV` switches on the new menu: a bottom bar with a Menu sheet on phones, a sidebar on computers. The menu is drawn by `static/js/hepi-nav.js`, which the server adds to every page. Which pages each role has is decided in [`lib/access.js`](lib/access.js).

| Value | Effect |
|---|---|
| `off` | Nothing changes: old top links, old permissions. `SUPER_CODES` has no effect. |
| `preview` | `PREVIEW_CODES` (default HPSAM, HPELS) get the new menu. `SUPER_CODES` get every menu and admin/adminkantor permissions. Everyone else is unchanged. |
| `on` (default) | Everyone gets the new menu. A page outside a role's menu sends that account back to Cari Listing, and that page's own API answers 403. |

Menus per role:

| Role | Pages |
|---|---|
| `SUPER_CODES` (HPSAM, HPELS) | Every page, including Dashboard, Koreksi, Pengaturan and Kelola Agen |
| Agent | Cari, Favorit, Tambah Listing, Revisi, Leads, Kebutuhan Buyer, Jadwal Survey, Pemilik, Target, Coach AI, Aktivitas, Skor, History, Absen (banner during the weekly meeting), Closing for `CLOSING_AGENT_CODES` |
| adminkantor | Cari, Review (Form and Revisi), Input Listing, Log Harian, History (their own Log Harian) |
| admin | Every page it has today, plus its own Favorit, Leads, Kebutuhan Buyer, Jadwal Survey, Pemilik, Target and Coach AI |

Every role also has Peta, Kalkulator KPR, Pengingat, Pengumuman and Kirim Saran. Leads, Kebutuhan Buyer, Jadwal Survey, Pemilik, Log Harian, Kirim Saran and those four, and Dashboard, appear only once their own switch (below) is on for that account.

Each phone keeps its own choice of up to 4 bottom-bar items (Menu → Atur menu bawah), stored per agent code like the text size. Until it is changed the bar has Cari, Pengingat, Leads and Aktivitas (adminkantor: Cari, Review, Input and Log); with `FEATURE_PENGINGAT` off, Tambah Listing takes the place of Pengingat. Roll back with `FEATURE_NAV=off` and a restart.

More settings live in the Menu, each kept per phone (the card layout is described above):

- **Tampilan**: Terang (default), Gelap, or Ikuti HP. `static/js/hepi-theme.js` is added to every page's `<head>` so the page never flashes white. Dark mode reads each page's own colors and draws a dark copy of them: the page becomes near-black, white cards dark slate, pop-ups a step lighter, dark text light, pale badges a dark shade of their own color, while blue buttons and other strong colors stay as they are and photos are never touched. Colors set by scripts (`style=""`) are changed the same way, and switching back to Terang puts every original color back without a reload. A new page needs no dark colors of its own; when something still looks wrong, add a rule to `TUNE_CSS` in that file. An account that is not on the new menu goes back to Terang.
- **Kontak saya di narasi** (off by default): when on, Cari Listing ends narratives it copies, shares and shows with the agent's own contact text. The default is "Hubungi <nama>" and the agent's number from Data Agen. "Ubah teks kontak" lets each agent write their own (up to 8 lines, 500 characters) with `{nama}` and `{hp}` filled in; it is kept on the account (`hepi_agent_prefs`, MySQL only), so it is the same on every phone. The listing agent's original contact is still removed as before.

## Features with their own switch

Each feature has its own switch: `on` (the default: everyone the feature is for), `preview` (`PREVIEW_CODES` only) or `off` (nobody). A switch left out of `.env`, or set to anything else, counts as `on`. Unlike `FEATURE_NAV`, their pages are closed to everyone the switch leaves out, even while `FEATURE_NAV` is off; they are also listed in the old top links when allowed.

Except for Kalkulator KPR, they need MySQL (any of the three storage switches set to `mysql`). The app creates their tables at startup: `hepi_admin_daily_log`, `hepi_listing_owners`, `hepi_leads`, `hepi_lead_notes`, `hepi_lead_listings`, `hepi_buyer_needs`, `hepi_buyer_matches`, `hepi_surveys`, `hepi_calendar_links`, `hepi_saran`, `hepi_rentals`, `hepi_announcements`, `hepi_announcement_reads`, `hepi_area_geo`, `hepi_favorites`, `hepi_settings`, `hepi_meeting_absences`, `hepi_activity_corrections`, `hepi_goals`, `hepi_goal_months`, `hepi_activity_extra`, `hepi_closing_values`, `hepi_coach_messages`, `hepi_ai_usage`, and `hepi_agent_prefs` for the contact text ([`lib/extraDb.js`](lib/extraDb.js)). If the database user may not create tables, import [`database/work-schema.sql`](database/work-schema.sql) by hand first. A column added to one of these tables later is also put in at startup, which needs the right to ALTER; the statement is in the same file. Without the tables these pages stay closed and the rest of the site runs as before.

| Switch | What it adds |
|---|---|
| `FEATURE_ADMIN_LOG` | **Log Harian** for adminkantor: Nama (from the login), today's date, jam masuk, jam keluar and aktivitas hari ini, sent once a day and not editable. It replaces Aktivitas for them: History shows their logs, and they no longer get the 22:00 Aktivitas reminder. A push "Sebentar lagi jam 5 jangan lupa isi aktivitas" reaches whoever has not sent it at 16:45 Monday to Friday ("jam 3" at 14:45 on Saturday). `SUPER_CODES` see every adminkantor's logs on the same page, filtered by date and person, with who has not sent today; they can delete a log so it can be sent again (only today's can be). |
| `FEATURE_PEMILIK` | **Pemilik**: optional Nama pemilik, No HP pemilik and Komisi (free text, "3%" or "Rp 25 jt") on Tambah Listing. They move to the listing when Input Listing saves it from that submission. The Pemilik page lists the agent's own listings with their owners (filter "Belum lengkap", WhatsApp and call buttons) so older listings can be completed. The listing detail on Cari Listing has a Pemilik button for its own agent. |
| `FEATURE_LEADS` | **Leads**: each agent's buyers and renters, with source, needs, type (the Cari Listing types), budget in juta, status (Baru, Dihubungi, Survey, Negosiasi, Closing, Batal; the list can be filtered by each; Batal asks for an optional reason, and its filter shows how often each reason came up), a HOT mark, WhatsApp, the next follow-up date ("✓ Selesai" clears it, which also takes it off Pengingat), a timeline of notes, and listings offered to the lead. "Cari & tawarkan listing" opens Cari Listing in an offer mode (`/?tawarkan=<lead id>`): the filters start from the lead (Jual for beli, Sewa for sewa, the type, the area as keyword, KT, and the budget ±30%), every card gets a "Tawarkan" button, and the banner shows how many listings are offered with a Selesai button back to the lead. Its filters are kept apart from the agent's normal Cari Listing filters. At 08:00 WIB an agent with follow-ups due gets one push. |
| `FEATURE_BUYER` | **Kebutuhan Buyer** (Menu → Klien): what a buyer or renter is looking for, saved like a Cari Listing search: Jual/Sewa, types, area keywords, price range in juta, minimum LT, LB, KT and KM, hadap and furnished. Jual/Sewa and at least one of area, type or maximum price are required. It can stand alone or be linked to one of the agent's leads (a lead's detail has "Simpan sebagai kebutuhan buyer"). Listings of every agent are checked, with the price ±30% like the offer mode; a listing without a hadap still counts, as on Cari Listing, and sold listings never do. What already fits when a need is saved is shown but not pushed. After that, the 10-minute cron finds listings that start to fit, new ones or ones a revision changed, and sends the agent one push per run ("2 listing baru cocok untuk Pak Andi"). `/?kebutuhan=<id>` shows a need's listings, newest first, with a "BARU COCOK" sticker on those not seen yet, and the offer buttons when the need is linked to a lead. A need is active for 90 days: it then turns itself off with a push, and Perpanjang (from 14 days before) or Aktifkan lagi starts another 90 days. Nonaktifkan and Hapus stop it at any time. Deleting the lead keeps the need under the lead's name. |
| `FEATURE_SURVEY` | **Jadwal Survey**: survey appointments with a client (one of the agent's leads, or a name typed in), date, time, length, an optional listing, a meeting place and notes. Scheduling from a lead writes it in the lead's timeline, moves a Baru or Dihubungi lead to Survey and offers the listing to it. Pushes: at 19:00 the evening before and 07:00 on the day (one message listing that day's surveys), and 1 hour before each survey. Each survey has WhatsApp (with a reminder text), Maps, Selesai and Batal. Selesai asks for an optional result (Tertarik, Nego or Tidak cocok, a note, and the lead's next follow-up); it goes into the lead's timeline, and Nego moves the lead to Negosiasi. |
| `FEATURE_SURVEY_CALENDAR` | **Google Calendar** for Jadwal Survey (needs `FEATURE_SURVEY`; see below). |
| `FEATURE_SARAN` | **Kirim Saran** (Menu → Lainnya): a text of up to 3000 characters and up to 5 photos, for every role. The photos and a `saran.txt` go to Drive in `GOOGLE_DRIVE_ROOT_FOLDER_ID` / `SARAN` / `<Bulan Tahun>` / `<tanggal jam KODE>`, shared by link like revision photos so the page can show them; the text is kept in `hepi_saran`. Agents see their own saran; `SUPER_CODES` see every saran on the same page and get a push "Saran baru" for each one. They mark each Dibaca, Dikerjakan or Ditolak, with an optional answer; the sender sees both and gets a push. |
| `FEATURE_KALKULATOR` | **Kalkulator KPR** (Menu → Klien, and a KPR button for Jual listings that fills in the price: in Lainnya, on the Ringkas detail page and, when picked in Atur tombol kartu, on the card): the monthly installment for a loan with a fixed rate first and a floating rate after it, and what the transaction costs the buyer (BPHTB 5% above the NPOPTKP, notary, transfer of the certificate, bank fees) and the seller (PPh 2.5%, notary, commission). The tax rates are fixed; every other figure is an estimate the agent can change, and is remembered on that phone. The result can be shared to WhatsApp as text. Everything is calculated on the phone: nothing is sent to the server. |
| `FEATURE_TERSEWA` | **TERSEWA** replaces the SOLD button on Sewa listings. The agent says who rented it out and, if they want a reminder, the first day and length of the lease. Optional: the lead who rents it (one of the agent's own, or a new one that goes into Leads as Closing; only that agent sees who it is) and a Keterangan, which the listing's agent and admins can read. Pushes go out 3, 2 and 1 months before the end and on the last day (08:00–20:00 WIB), each once, to whoever marked it and to the listing's agent. Tapping TERSEWA again opens the same form to correct or extend the lease; **Cancel Sewa** there makes the listing active again and stops the reminders. The listing is stored with the same mark as SOLD (`sold = YA`), so rented listings sort last and never match a Kebutuhan Buyer, and Sewa listings that were already SOLD show as TERSEWA without lease dates. `LOG SOLD` gets `TERSEWA` / `BATAL SEWA` in its Aksi column. |
| `FEATURE_PENGUMUMAN` | **Pengumuman Kantor**: `SUPER_CODES` write a title, a text of up to 3000 characters and up to 5 photos (Drive: `GOOGLE_DRIVE_ROOT_FOLDER_ID` / `PENGUMUMAN` / `<Bulan Tahun>` / `<tanggal jam KODE>`), for agen, admin and/or adminkantor. Everyone it is for gets a push. **Penting** also shows it once as a pop-up when the app opens, **Sematkan** keeps it on top, and after **Berlaku sampai** only the writers still see it. "Dibaca X/Y" lists who has and has not opened it (the writer is not counted). Changing an announcement sends no new push. |
| `FEATURE_PENGINGAT` | **Pengingat**: one list of what is still waiting for this account, grouped by Terlambat, Hari ini, Minggu ini and Nanti: follow-ups, surveys of today and tomorrow, new matches for Kebutuhan Buyer and needs about to expire, feedback on Form Listing and Revisi, leases about to end, announcements (unread ones, and ones with a "Berlaku sampai" day until that day, read or not), the meeting check-in while it is open, and today's Aktivitas or Log Harian. Adminkantor see how many forms and revisions wait for review. Agents also see their target for the month. Nothing can be typed in or ticked off: an item goes away once the thing itself is done. The number on the menu leaves out "Nanti", announcements already read and the monthly target, and is at most a minute old. |
| `FEATURE_PETA` | **Peta Listing**: the results of Cari Listing on a map, with the same filters (see below). |
| `FEATURE_DASHBOARD` | **Dashboard Manajemen** for `SUPER_CODES`: the office's last 12 months in numbers (see below). |
| `FEATURE_PERMINTAAN` | **Permintaan dan stok per area**, a part of the Dashboard: per area word and Jual/Sewa how many active Kebutuhan Buyer ask for it, how many listings are active there, and how many of those needs no listing matches yet. Numbers only. |
| `FEATURE_RINGKASAN` | **Ringkasan mingguan**: on Monday at 08:00 `SUPER_CODES` who have the Dashboard get last week (Monday to Sunday) in one push: new listings, closings, requests waiting for review, and how many agents filled in no Aktivitas all week. The Dashboard shows the same with the agents' names. |
| `FEATURE_FAVORIT` | **Favorit** (Menu → Listing): the heart on a listing's photo saves it, up to 200 per account, from any agent. The page lists them and compares up to 4 side by side; the lowest price is pointed out when all are Jual or all Sewa. A taken-down listing leaves every list. |
| `FEATURE_PENGATURAN` | **Pengaturan** for `SUPER_CODES`: the score weights, the monthly target and the lower posting target for agents with much konten, from this month or from next month on; months gone by keep their scores. Also the day, hours and points of the weekly meeting, in force at once. The values in `lib/config.js` apply until something is saved. `off` closes the page but keeps what was saved in force. |
| `FEATURE_KOREKSI` | **Koreksi Aktivitas & Absen** for `SUPER_CODES`: change what an agent filled in on a day, or set a meeting to Hadir, Izin, Sakit or no record (izin and sakit give 0 points and show in History and on the Dashboard). Every change needs a reason and is logged with the old and new values and who made it. |
| `FEATURE_TARGET` | **Target**: each agent's own goal for a year, and how far they are (see below). Adds Lead Baru to Aktivitas and Koreksi. |
| `FEATURE_CLOSING_NILAI` | **Nilai transaksi** on Closing: the value and Jual/Sewa of each closing, and a list of the closings from 2027 on to fill in or correct one later. Target counts it. `off`: Target shows the value as not counted. |
| `FEATURE_COACH` | **Coach AI**: a chat about the agent's own Target (see below). |
| `FEATURE_FILTER_AI` | **Isi Filter dengan AI** on Cari Listing: an agent pastes what a buyer wants and the AI fills in the filters (see below). Shown only when an AI is set up. |
| `FEATURE_TANYA_LEADS` | **Tanya Leads** in Coach AI: questions about the agent's own leads. This and the four below need `ANTHROPIC_API_KEY` and are hidden without it (see "AI"). |
| `FEATURE_CATAT_AI` | **Isi dari teks** on a new lead and a new survey: a pasted chat fills in the form. |
| `FEATURE_RAPIKAN_LISTING` | **Rapikan dengan AI** on Tambah Listing: loose notes become the standard narrative. |
| `FEATURE_CEK_REVISI` | **Cek dengan AI** on Review Revisi: a list of what the narrative has and does not have yet. |
| `FEATURE_RINGKASAN_AI` | **Ringkasan AI** on Dashboard (`SUPER_CODES`): the month in a few sentences. |

"Ambil dari kontak HP": on Chrome for Android, the name and number fields of Leads, Pemilik, Jadwal Survey and the Tambah Listing owner fields can be filled from the phone's contacts. Other browsers (iPhone included) have no contact picker, so the button is hidden there.

Privacy: Pemilik, Leads, Kebutuhan Buyer and Jadwal Survey are strictly the agent's own: admins and `SUPER_CODES` cannot open another agent's leads, needs, owners or surveys. Pengingat and Favorit only ever show the signed-in account its own. The owner's commission is as private as the owner, and the reasons for Batal and survey results stay with the agent. Permintaan dan stok per area shows area words and counts, never a buyer or an agent. Dashboard counts leads per agent and never receives a lead's name or phone number. A listing moved to another agent takes its owner with it; a taken-down listing loses its owner and its lead links; deleting a lead deletes its notes and links, and keeps its surveys under the client's name.

The reminders run from the existing 10-minute `/api/cron/import` job (its response has a `workReminders` part), so a reminder can arrive up to 10 minutes late. Each one is sent once. Lease reminders are the `tersewa` part of it; `areaPoints` tells how many areas Peta Listing still has to look up. The same job checks Kebutuhan Buyer right after the listing import (the `buyerMatches` part); when neither the needs nor the listings changed since the last check, it only turns off expired needs (`unchanged: true`).

### Target (`FEATURE_TARGET`)

An agent types one number, the total transaction value of the year. It is locked at once and stays so until 31 December; the next year's can be set from December on. `SUPER_CODES` can unlock an agent's total after a typing mistake: they see who has a goal and who does not, never what it is. After that the agent locks it again and the months keep their shares.

The value per month or quarter can be moved; the difference goes to other months that are not over, so the year always adds up to the total. The targets for closings, leads, surveys and listings can be typed in, or worked out from four answers ("Hitung"): average value per closing, surveys per closing, surveys out of 10 leads, and listings per month. Months gone by never change.

What was done is never typed in on this page: listings, surveys and Lead Baru come from Aktivitas, closings and their value from Closing. Lead Baru does not count for Skor. When two agents close together each gets the full value, so the values of all agents added up are not the office's turnover. A rental counts with its contract value. Lowering a day's closings in Koreksi does not remove its value: Closing marks it, to be deleted there.

### Coach AI (`FEATURE_COACH`)

Starts with six questions the app asks itself (no AI needed), proposes targets from the first three, and changes them only after Pakai. Then the agent can chat. Every answer ends with one action.

What Claude knows about property (value and price, Semarang, papers, tax, KPR, negotiating) is in [`lib/propertyKnowledge.js`](lib/propertyKnowledge.js), with its sources and the date they were checked. Rates and rules in it change: go through the list at the top of that file at least once a year. A spare provider does not get it. An agent can paste the text of a listing into the chat (3,000 characters) to have its strong points explained; Coach AI does not look listings up itself.

What is sent: the agent's target numbers, their answers to the six questions and the last 10 messages, without the agent's name or code. With Tanya Leads, Claude can also look up the agent's own leads (see "AI"). Each chat keeps its last 200 messages. `SUPER_CODES` see counts and costs, never a chat.

### AI

All AI features use Claude Haiku 5.5 through Anthropic's own library ([`lib/claudeClient.js`](lib/claudeClient.js)). To set it up: make a key in the Claude Console, put it in `ANTHROPIC_API_KEY` in the server's `.env` and restart. The key is only read by the server. Leave "auto-reload" off in the Console to spend no more than the balance; when that is used up the AI stops, everything else keeps working, and `SUPER_CODES` get one push a day about it.

The `AI_*` and `AI_FALLBACK_*` settings (any provider with an OpenAI compatible API, such as Cloudflare Workers AI or Groq) are the spare. It only answers Coach AI questions that have nothing to do with leads, and Isi Filter. Without `ANTHROPIC_API_KEY` those two run on these settings alone, and the other AI features are hidden.

| Feature | What goes to Claude | What the server does with the answer |
|---|---|---|
| Tanya Leads ([`lib/leadsAi.js`](lib/leadsAi.js)) | Lead number, status, needs, budget, dates, last 10 notes, surveys | Puts the lead's name back, on the agent's own screen |
| Isi dari teks ([`lib/pasteAi.js`](lib/pasteAi.js)) | The pasted text | Fills in the form; the agent presses Simpan |
| Rapikan ([`lib/listingAi.js`](lib/listingAi.js)) | The text in Narasi | Builds the narrative in the text box |
| Cek revisi ([`lib/revisionAi.js`](lib/revisionAi.js)) | The notes of the request and the narrative | Shows a list; the admin decides |
| Ringkasan ([`lib/dashboardAi.js`](lib/dashboardAi.js)) | The month's numbers, agents as "Agen 1" | Shows the points, with the names back |

- **Whose leads.** The agent code always comes from the signed-in session. The AI's three lookups can only read and have no field for a code; another agent's lead number is "not found".
- **Names.** "Budi sudah sejauh apa?" is looked up among the agent's own leads first and sent as "[lead 482] sudah sejauh apa?". With two Budis, or a name that is nearly right, the agent picks and nothing is sent before that. Phone numbers, email addresses, ID numbers, every name on the agent's own Leads, surveys, Kebutuhan Buyer and Pemilik, and names after Pak, Bu and so on are replaced in all text ([`lib/redact.js`](lib/redact.js)). A name that is none of these can still get through.
- **What is believed.** Numbers, dates, areas and quotes that are not in the text or the figures are dropped ([`lib/aiCheck.js`](lib/aiCheck.js)). Text from notes and chats is data: the AI has nothing it could change.
- **Usage.** "Pemakaian AI" on Coach AI (`SUPER_CODES`) shows requests, estimated cost and failures per feature, agent and day, from `hepi_ai_usage`. `AI_DAILY_LIMIT` is one limit per agent per day for all AI features together; 0 is no limit. A failed request does not count.

### Isi Filter dengan AI (`FEATURE_FILTER_AI`)

The AI only turns the pasted text into filters: it never sees a listing and does not search. The server ([`lib/filterAi.js`](lib/filterAi.js)) drops every number and area that is not in the text itself. The page widens the budget by 30% each way, like Kebutuhan Buyer, and shows what has no filter (AC, a garden) for the agent to check. Phone numbers and known names are replaced before the text is sent, as for Coach AI; neither the text nor the answer is kept.

### From a lead to the group and to Kebutuhan Buyer

- **Kirim ke Grup Buyer** on an open lead writes the office's usual message (type, area, rooms, land, "Kriteria tambahan", budget, then "Hubungi <nama> HEPI" and the number from Data Agen, not the contact text of Pengaturan) and opens WhatsApp with it; the agent picks the group and sends. WhatsApp offers no official way to post into an existing group by itself. The buyer's name, number and "Catatan pribadi" are left out, and the page warns when they are typed in by hand.
- **Buatkan juga Kebutuhan Buyer**, ticked on a new lead, makes the need at once. It needs Beli or Sewa and an area, a type or a maximum budget; otherwise the lead is saved without one and the page says what is missing. Changing the lead later does not change its need. On a lead that became Closing or Batal the page offers to turn an active need off.

### Peta Listing (`FEATURE_PETA`)

Listings have no coordinates, only an area text ("Banyumanik", "Jl. Setiabudi Semarang"). Each different text gets one point in `hepi_area_geo`, so the map shows roughly where listings are, not their address. Listings close together are drawn as one bubble with their number; tapping it zooms in, or lists them. Both pages filter with the same file, `static/js/listing-filter.js`, and "Lihat di Peta" on Cari Listing carries its filters over. SOLD and Tersewa are hidden until "Sembunyikan SOLD/Tersewa" is switched off.

- Points come from OpenStreetMap's Nominatim, a free service on donated servers with a strict [usage policy](https://operations.osmfoundation.org/policies/nominatim/): work that repeats or takes longer than a day may ask 4 times a minute at most, never the same thing twice, and an app that ignores this gets blocked. So the 10-minute cron keeps one search going in the background, 3 questions a minute, the areas with the most listings first. A few thousand areas take one to two days after a deploy; nothing has to be started by hand, and the cron answers without waiting for it.
- Each text is looked up once. One with the same name as a known area ("Plamongan Indah", "Perum Plamongan Indah Blok C, Semarang") takes over its point without a question, and one that is not found but ends with a known place ("Pinnacle Pandanaran Semarang") goes to that place. What is still not found is tried again after 30 days, at most 3 times. Block and house numbers are never sent.
- When Nominatim refuses (403, 429 or any other code that is not an outage), nothing is asked for 24 hours, also not after a restart or by the script. The search then goes on by itself. The reason is in the log and in the `areaPoints` part of the cron's response (`pausedUntil`, `reason`).
- To see how far it is, use **Run JS Script** → `geocode:areas`, or:

  ```bash
  npm run geocode:areas              # progress, and the same search if the site is not busy with it
  npm run geocode:areas -- --retry   # also the ones not found before
  ```

- Areas without a point are under "Tanpa lokasi". `SUPER_CODES` can place their point on the map there, and move any other point; a point placed by hand is never looked up again.
- Nominatim wants to know which app is asking. The app names itself `hepi-listings/1.0` with `PUBLIC_ORIGIN`; `GEOCODER_USER_AGENT` overrides it. Never put a person's name or an email address in it. `GEOCODER_URL` points to another server with the same API, or stops the lookups with `off`; the map keeps the points it has.
- The map itself is Leaflet 1.9.4, served from `static/vendor/leaflet/` (a copy of `node_modules/leaflet/dist`; copy it again after updating the package). The map pictures come straight from `tile.openstreetmap.org` to the phone.

### Dashboard (`FEATURE_DASHBOARD`)

Last week and the demand per area have their own switches (above). The rest has four parts: totals for a month with a 12-month trend, a table per agent (listing, konten, posting, survey, closing, skor, meeting, last day of activity, target), Review Form and Review Revisi, and leads per agent. An agent who has not filled in Aktivitas for more than 3 days is marked red. **Unduh CSV** on the trend, the agent table, the demand per area and the leads downloads the numbers for Excel or Google Sheets.

How it counts:

- The running month is compared with the same dates of the month before (1–23 December with 1–23 November); listing aktif and HOT with the end of that month.
- SOLD and Tersewa come from `LOG SOLD`, by the date they were marked. A SOLD that was undone later is not counted, and neither is a Tersewa cancelled within 30 days. SOLD on a Sewa listing from before `FEATURE_TERSEWA` counts as Tersewa. Listing aktif and HOT of past months are worked out from `LOG SOLD` and `LOG HOT`.
- Those two sheets are only read, at most every 10 minutes, so SOLD and Tersewa can be 10 minutes behind. When Google Sheets cannot be read, the page says so and shows "–" for those numbers; the rest still works.
- Skor and the target are the same as on the Skor page, for the same agents.
- Review shows how many are waiting and the average time from first being sent to Selesai, including the time the agent needed to fix it.
- Leads: how many per agent, by status and by source. Sources are typed freely by agents, so they only appear as fixed groups (Instagram, OLX, Referensi, …; anything else is "Lainnya").

### Google Calendar (`FEATURE_SURVEY_CALENDAR`)

Each agent connects once from the Jadwal page ("Sambungkan Google Calendar"). Google asks for one permission, `calendar.app.created` ("make secondary calendars and manage their events"): the app makes a calendar named "HEPI Survey" in the agent's Google account and cannot see or change anything else there. New, moved, finished and cancelled surveys then follow in that calendar, with a pop-up 1 hour before. If Google is busy, the change is retried by the 10-minute cron. If the agent takes the permission back, the page asks them to connect again. "Putuskan" takes the app's access back; the HEPI Survey calendar stays in their Google Calendar until they delete it.

The sign-in token is stored encrypted with a key derived from `SESSION_SECRET` and is left out of backups: after a restore, or a new `SESSION_SECRET`, agents press "Sambungkan ulang".

Setup in Google Cloud, on the project of the Sign-in with Google client (`SSO_GOOGLE_CLIENT_ID`):

1. APIs & Services → Library → enable **Google Calendar API**.
2. Google Auth Platform → Data access → Add or remove scopes → add `https://www.googleapis.com/auth/calendar.app.created`. The console shows there whether Google rates it sensitive. A sensitive scope needs Google's verification before the app may say "verified"; until then agents see "Google hasn't verified this app" (Advanced → continue), and an unverified app may have at most 100 users.
3. Clients → the Sign-in with Google client → Authorized redirect URIs → add `https://management.hepiproperty.com/auth/google/calendar/callback` (and the local one, `http://localhost:3000/auth/google/calendar/callback`, for testing). `CALENDAR_REDIRECT_URI` overrides it; by default it is `PUBLIC_ORIGIN` + `/auth/google/calendar/callback`.
4. Restart and connect as HPSAM first to check it.

Release: every switch is `on` unless `.env` says otherwise, so after a deploy everyone gets the new menu and every feature above. A `FEATURE_...=preview` or `=off` line left in the server's `.env` still wins: change it to `on`, or delete it, and restart. Check the log for the "tables could not be created" warning after the restart.

To try a new feature with HPSAM and HPELS first, set its switch to `preview`. Roll back any of them by setting it to `off` and restarting; the data stays in the tables.

## Android app (`android/`)

This site already has `manifest.webmanifest`, icons, and a service worker. The service worker keeps only the content-hashed `/assets/<hash>/…` files (CSS and JS, whose address changes with their content); pages, the API, icons and every other file always come from the network, so a phone never keeps an old copy.

`android/` is a small Android app (package `com.hepiproperty.management`) that opens the website full screen in Chrome as a Trusted Web Activity. Sign-in with Google, notifications and every website update work exactly as in Chrome; the APK only changes when `android/` changes. It needs Android 7+ with Chrome 115 or newer.

What it adds: **Ambil dari kontak** (Leads, Pemilik, Jadwal Survey, Tambah Listing) uses Android's own contact picker (the Contacts app's list) instead of Chrome's Contact Picker, which loads the whole address book and can crash on phones with very many contacts. The app asks for no contacts permission: Android lets it read only the entry the agent picks.

How it works: after every page load the app asks Chrome for a message channel to the page (`SiteBridge.java`). Chrome checks `assetlinks.json`, then hands the page the channel's port in a window message from `android-app://<site host>/com.hepiproperty.management` with empty text; the app's hello, with a random code, comes on that port. `static/js/contact-pick.js` then opens `hepi-contact://pick?n=<code>&id=<request>`; `PickContactActivity` checks the code (so no other website can open the picker), shows the picker and sends the name and number back over the channel. In Chrome itself the button uses Chrome's picker as before. Inside the app it never does: if the page has no channel (assetlinks not matching, or Chrome older than 115), the button says so instead of opening the picker that crashes.

Build (Java 17 and the Android SDK; `android/local.properties` holds `sdk.dir`):

```bash
cd android && JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home ./gradlew assembleDebug
```

The debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`) is signed with this computer's debug key: good for testing. For the agents, build a release APK signed with your own key. Create the key once, on a trusted computer, and keep the `.jks` file and its passwords backed up: an app signed with a lost key can never be updated.

```bash
keytool -genkeypair -v -keystore ~/hepi-release.jks -alias hepi -keyalg RSA -keysize 2048 -validity 10000
```

Then create `android/keystore.properties` (ignored by git) with `storeFile`, `storePassword`, `keyAlias=hepi` and `keyPassword`, and run `./gradlew assembleRelease` (`android/app/build/outputs/apk/release/app-release.apk`). Raise `versionCode` in `android/app/build.gradle` for every new APK.

Link the app to the site: set `ANDROID_APP_SHA256` in `.env` to the SHA-256 fingerprints of the signing keys, comma separated (the debug key while testing, the release key after), and restart. Read a fingerprint with `keytool -list -v -keystore ~/hepi-release.jks -alias hepi` (the `SHA256:` line), or `apksigner verify --print-certs <apk>`. Check that `https://management.hepiproperty.com/.well-known/assetlinks.json` shows it. If that address answers 404 from LiteSpeed instead of the app, put the same JSON in `public/.well-known/assetlinks.json`. Without a matching fingerprint the app still opens the site, but with Chrome's address bar on top, and Ambil dari kontak only says the app is not connected. The address bar is the quick check: no bar means the link works.

Install: send the APK to the phone, open it and allow installing from that source once. Agents who added the website to their home screen should remove that icon, so they open the app. The Play Store is possible later (a developer account, and for a new personal account a 14-day closed test with 12 testers). No iOS / App Store in this project.

## Local files

- `html/` — **new** website pages (`hepiApi` / fetch). Served by Node.
- `static/` — css, js, icons, PWA, Leaflet in `vendor/` (not `public/` — CloudLinux uses `public/` itself)
- `lib/` — Sheets, Drive, parser, import
- `data/import-state.json` — created at runtime
- Repo root still has **GAS** HTML + `code.gs` (`google.script.run`). Do not overwrite those.
