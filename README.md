# Notes

A clean, free word processor for organised notes. It runs in any modern browser, installs like an app on phones, tablets and computers, and keeps working offline.

## What it does

- **Folders and notes** in a sidebar, with folders inside folders, search across everything (showing where each note is) and a Trash you can restore from. On a computer, drag a note or a subfolder onto a folder; on a phone use the ••• menu and *Move to folder…*. When Notes is linked to Tidal (see *Settings: Tidal and summaries*), each top-level folder also has a *Flashcards* row that opens its deck.
- **Pins and tags**: pin a note to the top of the sidebar; add tags under a note's title and find notes by tag from the sidebar or by searching `#tag`.
- **Quick switcher**: ⌘O / Ctrl+O jumps to any note by typing part of its name, or starts a new one with that name.
- **Templates**: the arrow beside *New note* offers lecture notes, Cornell notes, a revision sheet, an essay plan, a lab report and more. Any note can be saved as a template of your own (they live in a folder called *Templates*).
- **Writing tools**: headings, fonts and sizes (any size to one decimal place, with + and - buttons beside the size box that step through the usual sizes), bold/italic/underline, colours and highlights, bulleted, numbered and check lists, tables, images, links, quotes and code blocks.
- **Find and replace** inside a note (⌘F / Ctrl+F).
- **Word count** in the top bar. Highlight some text and it shows how many of the note's words are highlighted, as Word does ("12 of 340 words").
- **Pages view**: the button in the top bar lays the note out as real A4 pages with Word's margins, with gaps between them and a *Page 2 of 5* readout. It is remembered on each device. A note with handwriting or free pictures is shown read-only while the view is on (see below).
- **Key facts**: select a key term, a fact or a picture and press the bookmark button on the toolbar (⇧⌘K / Ctrl+Shift+K). It is underlined in the accent colour, a dot marks it in the margin, and a strip by the scroll bar shows where every key fact in the note is. Each subject has a *Key facts* page at the top of its folder in the sidebar, listing the key facts from all its notes and subfolders in the order the notes were written; choose one to jump to it in its note. Press the button again (or with the caret anywhere in a fact) to unmark it.
- **AI summary** of a note, when the server has an Anthropic API key: a short, accurate summary that also reads the pictures and handwriting in the note. The server makes it itself with its own key (`ANTHROPIC_API_KEY`), and each summary is kept on the server apart from the note, marked *Out of date* once the text changes. Only the admin account has summaries (the Summary button shows for nobody else).
- **Equations**: type `$x^2$`, or use Insert → Equation. Formulas are written in LaTeX, with buttons for common symbols.
- **PDFs and slides**: Insert → PDF or slides (or drop a PDF on the page) puts each page into the note as a picture with a line under it, ready to be written on with the pen or typed beside. PowerPoint files need saving as PDF first.
- **Paper**: plain, lined, squared or dotted, from a note's ••• menu.
- **Colours**: palettes for text and highlights, plus a colour wheel for any other colour; recently used ones are remembered.
- **Fonts**: eleven, six of which ship with the app (Inter, Nunito, Atkinson Hyperlegible, Lora, Caveat, JetBrains Mono) so they look the same on every device and work offline.
- **Keyboard shortcuts** for formatting, lists, headings, drawing tools and moving around; Settings → Keyboard shortcuts lists them all (or press ⌘/ or Ctrl+/).
- **Accent colour**: choose the app's colour in Settings.
- **Handwriting**: a pen, highlighter and eraser that work anywhere on the page, and a lasso to select, move or delete what you wrote. With a stylus, just start writing. Hold the pen still at the end of a stroke to tidy it into a straight line, a box, a triangle, an arrow or a circle.
- **Pictures**: resize by dragging a corner, crop, draw or type on them, put them on the left, centre or right, and lift them out of the text to place anywhere: in front of the text, behind it, or with the text flowing around them. A guide line shows when a picture you are dragging is centred on the page or level with a margin.
- **Titles** can be aligned left, centre or right: click the title, then use the alignment button or its shortcuts.
- **Outline** of a note's headings, to jump between sections.
- **Open and save files**: *Open a Word or PDF file…* in the sidebar menu (or *Open a file* when no note is open) makes a new note from each `.docx`, `.pdf`, `.txt` or `.md` file you pick, several at once if you like. A PDF's pages become pictures with a line under each, as above. A text or Markdown file becomes plain paragraphs, one per line, with any Markdown marks left as typed. Save any note as `.docx`, or as a PDF (through Print).
- **Autosave** on the device, plus a one-file backup of all notes that can be restored on any device.
- **Accounts**: you sign in through Tidal (see *Sync between devices*), and each account has its own notes, kept apart from everyone else's, on the server and in the browser.
- **Sync** between your devices through a small server you run yourself.
- **Study timer**, when linked to Tidal: a small pill in the bottom-right corner starts, pauses and ends Tidal's timer for the open note's subject (its top-level folder). After steady work with the timer off, a *Studying?* card offers to start it. Top-level folders and Tidal's subjects are kept in step. See *Settings: Tidal and summaries*.
- **Light and dark** appearance.

### How handwriting and free pictures behave

- They are attached to the paragraph they sit beside, so they move with it when you add or remove text above.
- A note that has them keeps the layout of a full page on every device, so everything stays lined up with the text. On a phone that page is shrunk to fit; the magnifier button in the top bar switches to full size.
- A PDF (Print) keeps them exactly where they are. A Word file can't hold handwriting over text, so there each piece of handwriting becomes a picture placed after the paragraph it belongs to.
- A free picture starts in front of the text. Select it to choose **In front**, **Behind** or **Wrap**:
  - *Wrap* makes the text flow around the picture, and re-flow as you drag it. The text runs down the wider side of the picture; if neither side has room for a readable column, it goes above and below instead. This works in paragraphs, headings, lists and quotes; tables and code blocks keep their shape and move below the picture.
  - *Behind* puts the picture under the text. Pick it up by pressing a part of it that no words cover; once it is selected, drag it from anywhere. On a touch screen, tap it first, then drag.
  - "Put in text" returns a picture to the flow of the note, as a line of its own.
- While you drag a picture it snaps to the middle of the page and to the left and right margins, and a line shows which. Hold Alt to place it freely, or nudge a selected picture with the arrow keys (Shift for bigger steps).
- In a Word file, a free picture is placed after the paragraph it sits beside; Word's own floating layout is not written.
- With pages view on, a note that has them is a read-only preview, because their places are stored against the text with no page gaps in it. *Draw* turns the view off while you draw and back on after; to move a free picture, turn the view off.

## Run it on this computer

You need Node 22.13 or newer (check with `node --version`). The packages in `package-lock.json` ask for it, `pdfjs-dist` among them, and `package.json` says so under `engines`. This applies to building the app and running its tests, not to the sync server below.

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. The page needs a Notes server to sign in (see below): to develop against one that is running, start it with `NOTES_SERVER=http://localhost:8787 npm run dev`.

`npm run stable` serves a finished build from a folder called `stable` (not in git) on http://localhost:4321, so it can run beside `npm run dev`. It needs that folder to exist. Make it from a build:

```bash
npm run build && rm -rf stable && cp -r dist stable
```

## Tests

```bash
npm test
```

runs the app's tests (Vitest, under `src/`). The server has its own tests:

```bash
npm run test:server
```

These start the real Notes server on free ports with temporary data. Tidal is a small fake one (`server/testing/fake-tidal.mjs`) that answers as the real Tidal does for Notes' key, so the suite needs nothing else checked out and runs the same on CT 109 and on GitHub.

GitHub runs `npm test`, `npm run test:server` and `npm run build` (which also type-checks) on every push, from `.github/workflows/checks.yml`.

## Sync between devices

Notes comes with a small server that serves the app, signs people in through Tidal, and keeps each account's notes in step across every device it is signed in on. It runs on Node 18 or newer (the container's own `nodejs` will do; the newer Node above is for building the app), has no other dependencies, and stores notes as plain files.

There is no password in Notes. The Tidal section at the bottom of the sidebar offers *Sign in with Tidal*, *Continue with Google* (when Tidal offers it) and *Create a Tidal account*; Tidal checks who you are and sends the browser back, and Notes keeps the session in a cookie (`notes_session`, 90 days, renewed as you use it) that scripts on the page can't read. A new Tidal account has to be approved by the admin before it can open Notes; until then it sees the preview below, with a waiting message in the sidebar. *Sign out* in Settings ends this device's session only.

**Signed out, Notes is a preview of the real app:** the welcome note and its "Getting started" folder can be edited with everything the editor has, but nothing is saved. The page works in a throwaway browser database (`folio-demo-<random>`, deleted when the page closes and at the next load), makes no sync, picture, storage, summary or Tidal calls, and never touches an account's database or the old `folio` ones. The Tidal sign-in choices sit at the bottom of the sidebar, where the account row is when signed in (a compact *Sign in* shows in the top bar while the sidebar is shut), and a waiting account sees its waiting message there.

Each device keeps its own full copy and works offline; changes are sent when it is next online. If the same note is edited on two devices before they sync, both versions are kept: one stays as the note, the other appears beside it as "(conflicted copy)".

### 1. Make the bundle (on this computer)

```bash
npm run bundle
```

This builds the app and creates `notes-server.tgz` with everything the server needs.

### 2. Set up the container

In a new Proxmox container (Debian 12 or 13, or Ubuntu; 1 core, 512 MB and a few GB of disk are plenty), first give the notes a disk of their own. On the Proxmox host, add a 5 GB volume from `<storage>` (any storage that can hold container disks), mounted where the notes are kept:

```bash
pct set <id> -mp0 <storage>:5,mp=/var/lib/notes,backup=1
```

This is the `mp0` that `pct resize <id> mp0` grows later (see *Looking after it*), and `backup=1` puts it in the container's backups. Skip it and the notes sit on the container's root disk, where there is no `mp0` to resize.

Then, in the container, as root:

```bash
apt update && apt install -y nodejs
```

`df -h /var/lib/notes` should list a disk of its own. If it lists the root disk, restart the container (`pct reboot <id>` on the host) so the volume is mounted, and check again.

Copy `notes-server.tgz` into the container (for example `scp` it to the Proxmox host and `pct push <id> notes-server.tgz /root/notes-server.tgz`), then:

```bash
useradd --system --home /var/lib/notes --create-home --shell /usr/sbin/nologin notes && chown notes:notes /var/lib/notes && chmod 700 /var/lib/notes
```

`useradd` warns that the home directory already exists. That is the new volume, so the warning is harmless.

```bash
mkdir -p /opt/notes && tar -xzf /root/notes-server.tgz -C /opt/notes --no-same-owner
```

Make `/etc/notes.env`, readable by root only, with the settings from *Settings: Tidal and summaries* below: at least `TIDAL_URL`, `TIDAL_PUBLIC_URL`, `TIDAL_APP_KEY` and `TIDAL_ADMIN_ACCOUNT_ID` (and `ANTHROPIC_API_KEY` for summaries). Tidal must already know Notes: its own `TIDAL_NOTES_URL` and `TIDAL_NOTES_KEY` are the other half.

```bash
install -m 600 /dev/null /etc/notes.env && nano /etc/notes.env
```

The server will not start without `TIDAL_ADMIN_ACCOUNT_ID`, or with a key that is set but shorter than 32 characters. It says why in the log and exits with status 78, and the unit's `RestartPreventExitStatus=78` stops systemd retrying (a retry would only fail the same way). Fix the setting and run `systemctl start notes`.

Then start the server and have it start on boot:

```bash
cp /opt/notes/deploy/notes.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now notes
```

`systemctl status notes` should show it running on port 8787.

### 3. Point your Cloudflare Tunnel at it

Add a public hostname to the tunnel with the service `http://<container address>:8787`. The tunnel provides `https`, which the app needs to install and work offline.

Put nothing in front of the hostname (no Cloudflare Access policy): the sign-in page has to be reachable, and the server itself refuses every request to the notes that has no valid session.

### 4. Use it

Open the hostname on each device, choose *Sign in with Tidal*, and install the app:

- **iPhone / iPad**: Safari → Share → *Add to Home Screen*
- **Android**: Chrome → menu → *Install app*
- **Mac / Windows**: Chrome or Edge → install icon in the address bar (Safari: File → *Add to Dock*)

The sidebar shows the sync state. Settings shows who is signed in, a link to your Tidal account, and *Sign out*.

**Signing out** first sends any changes this device hasn't sent. If some can't be sent (you are offline, say), it asks "N changes haven't reached the server. Sign out anyway?"; answering no changes nothing. Answering yes ends the session and deletes this account's notes from this device's browser (the server still has what it was sent, and other accounts on the device are not touched). Other tabs of the same account are asked first to write out what they are typing, finish syncing and close their copy of the database, so the count includes them; a tab that doesn't answer within 2 seconds is not waited for, and if one was there but didn't finish, the question says another tab is open.

**A sign-out you didn't ask for** (Tidal ended your access, the session ran out, or someone signed in as another account in the same browser) keeps this device's copy when it holds unsent changes, and says so in the sidebar's Tidal section: "You were signed out. N changes on this device haven't reached the server yet; sign in again as <name> to send them." They are sent the next time that same account signs in on the device. Another account that signs in meanwhile gets its own copy and never opens it. With nothing unsent, the copy is deleted as at a normal sign-out.

### Settings: Tidal and summaries

Notes signs in through Tidal, so the Tidal settings are required; summaries are optional. Notes depends on no other app: it talks only to Tidal, and to the Anthropic API for summaries. All of the settings are lines in `/etc/notes.env`. Restart Notes after changing them:

```bash
systemctl restart notes
```

| Setting | What it is |
| --- | --- |
| `TIDAL_URL` | Tidal's address as this server reaches it, for example `http://127.0.0.1:8790`. Server-to-server calls only. |
| `TIDAL_PUBLIC_URL` | Tidal's public address, where the browser is sent to sign in, for example `https://tidal.amondsen.uk`. |
| `TIDAL_APP_KEY` | The key Tidal gave Notes (Tidal's `TIDAL_NOTES_KEY`), at least 32 characters. |
| `TIDAL_ADMIN_ACCOUNT_ID` | The admin's Tidal account id, a lowercase UUID. Required: the server refuses to start without it. The admin has no picture limit, has summaries, and is the account whose old notes are copied in (see below). |
| `ANTHROPIC_API_KEY` | This server's own Anthropic API key, for AI summaries. Without it summaries are off. Spaces around it are trimmed; one with a space or control character inside stops the server at start (exit 78). It is used only in the server's calls to the Anthropic API: it never reaches the browser or the log. |
| `NOTES_SUMMARY_MODEL` | The model that makes summaries. Default `claude-sonnet-5-5`, which reads pictures and handwriting well. Another model must take pictures and the `effort` setting (the default does). |
| `NOTES_SUMMARY_TIMEOUT_MS` | How long to wait for the Anthropic API to make a summary. Default `90000` (90 seconds). |
| `NOTES_SUMMARY_UPLOAD_TIMEOUT_MS` | How long the browser has to send its summary request. Default `60000` (60 seconds). |
| `NOTES_PICTURE_LIMIT_BYTES` | How many bytes of pictures one account may keep. Default `1073741824` (1 GB); the admin has no limit. Over it, a new picture is refused with a message and text still saves. |

`NOTES_PASSWORD` and `TIDAL_SYNC_KEY` are gone: Notes no longer has a shared password, and talks to Tidal with its own key. Delete both lines if an old `/etc/notes.env` still has them (the server ignores them and says so in the log).

A setting that is wrong stops the server at start with one line in `journalctl -u notes` and exit status 78, which the unit does not retry. The same goes for an old-notes copy that did not match (below) and for sign-in data that can't be opened.

Leave `ANTHROPIC_API_KEY` out and summaries are simply off, with no error: `/api/summary` answers 404 and everything else works. To add the key later, put the line in `/etc/notes.env` (keeping its owner and mode) and restart Notes. Without `TIDAL_URL` or `TIDAL_APP_KEY`, nobody can sign in.

What the links give you:

- **Folders are subjects.** Each top-level folder is a subject in Tidal. For each account, about every 15 seconds (sooner after a change here), the server sends Tidal that account's folders and makes the changes Tidal asks for, so the lists stay in step: a subject made in Tidal appears here as a new folder, a folder made here becomes a subject, and a rename or a new colour on either side reaches the other. Deleting a subject in Tidal removes its folder and subfolders here, and the notes in them go to the Trash. Subfolders never become subjects, and nor does a top-level folder called *Templates*.
- **The Tidal pill** sits in the bottom-right corner while a note is open whose top-level folder is a subject, or while a timer is running. *Start Tidal* times that subject. While it runs the pill shows the time and the subject, with buttons to pause or resume, end the session, and switch to this note's subject; a session on another subject is ended first, so switching loses no time. Opening the pill shows today's study time against the daily goal, the latest sessions, and an *Open Tidal* link when Tidal has a public address. Typing, clicking or scrolling in Notes tells Tidal you are here, so its auto-pause does not stop a session you are working in. The pill talks to the server's `GET` and `POST /api/tidal`, which pass the request on to Tidal with Notes' app key and the signed-in account's grant.
- **The *Studying?* card.** When the timer isn't running, steady typing, clicking, scrolling or touching in a note makes a small card offer to start the timer for the note's subject, to resume a session you paused by hand, or to pick a subject. *Not now* stops it asking for 30 minutes. It never takes the keyboard focus, and it is switched on and off, and timed, in Tidal's Settings (*Study Question*).
- **The Flashcards row.** Each top-level folder gets a row that opens its deck in the flashcards app, at the address and deck Tidal reports for that subject. Notes only shows the link Tidal gives it; when Tidal gives none, there is no row.
- **Summaries.** `POST /api/summary` checks a note's summary request (its text, title and up to 20 PNG or JPEG pictures of at most 5 MB each), sends it to the Anthropic Messages API with `ANTHROPIC_API_KEY`, and keeps and returns the answer. Only the admin account may ask. The server takes one at a time (a second request gets 429), at most 10 MB, and at most 30 an hour reach the API. It never logs the note, the reply or the key. It waits up to `NOTES_SUMMARY_TIMEOUT_MS` for the API; a summary that was refused or cut off is never kept.

### Looking after it

- **Back up** `/var/lib/notes`. That folder is everyone's notes, and `accounts.json` and `sessions.json` beside them. See *Where notes are kept* for the layout.
- **Update the app**: run `npm run bundle` again, copy the new bundle in, then `rm -rf /opt/notes/dist /opt/notes/server && tar -xzf /root/notes-server.tgz -C /opt/notes --no-same-owner && systemctl restart notes`. Notes are not touched.
  The bundle's `deploy` folder lands in `/opt/notes/deploy`; nothing reinstalls the unit from there, so if it changed, copy it again from step 2 (and run `systemctl daemon-reload`).
- **Update from CT 109**: on the home server the update path is `./deploy.sh notes` in the private `study-bench` repo. It builds the app, backs up `/opt/notes`, copies `dist`, `server` and `deploy` across, checks them, and prints the restart and rollback commands. It never restarts Notes itself. `./deploy.sh notes --dry-run` lists what it would copy and changes nothing.
- **Installing the drop-in** (the accounts version on a unit that still runs `/usr/bin/node`): `deploy/notes-accounts.conf` makes the unit run Node 24 from `/opt/node24` (with `--expose-gc`, so memory goes back straight after each AI summary) and stops systemd retrying a start that needs a person (exit 78). As root on the container, with Notes stopped: `install -d /etc/systemd/system/notes.service.d && install -m 644 /opt/notes/deploy/notes-accounts.conf /etc/systemd/system/notes.service.d/accounts.conf && systemctl daemon-reload && systemctl start notes`. To undo it, delete that one file and run `systemctl daemon-reload`. Check with `systemctl cat notes`, which shows the drop-in under the unit.
- **Storage**: Settings shows how much of the notes disk is used. To add more, grow the
  disk from the Proxmox host — for example another 5 GB:
  `pct resize <id> mp0 +5G` (this grows the filesystem too; no restart needed).
- **Logs**: `journalctl -u notes`.

### If you can't sign in

Passwords belong to Tidal, so a forgotten one is reset there (Tidal's own sign-in page); nothing on the Notes server needs changing, and no one can be locked out of it by a wrong guess here. Sign-in starts are limited to 30 per address in 15 minutes. If Tidal can't be reached, the sign-in section says "Tidal can't be reached right now" and anyone already signed in carries on working: only Tidal saying an account's access has ended (revoked, declined or deleted) signs it out.

### Lock it down to the tunnel only

By default the server listens on all addresses, so on your LAN it can also be reached directly
at `http://<container-ip>:8787`, skipping Cloudflare. To allow **only** the tunnel (which runs
in the same container), point the tunnel's public hostname at `localhost:8787` instead of the
container's IP, then add `Environment=HOST=127.0.0.1` to the service:

```bash
systemctl edit notes   # add the two lines below, save
#   [Service]
#   Environment=HOST=127.0.0.1
systemctl restart notes
```

Now nothing on the LAN can reach it; only the tunnel can.

To try the server on this computer first:

```bash
npm run build && TIDAL_ADMIN_ACCOUNT_ID=<a UUID> TIDAL_URL=http://127.0.0.1:8790 TIDAL_PUBLIC_URL=http://localhost:8790 TIDAL_APP_KEY=<32 or more characters> npm start
```

Then open http://localhost:8787.

## Without a server

Notes needs its server to sign in, so the app can't be used from a static web host alone: opened without the server it shows the signed-out preview. A device that has signed in before keeps working offline, from its own copy, until it is next online. Move notes between devices with **Settings → Back up all notes** and **Restore from a backup**. Restoring merges: the newer version of each note wins and nothing is deleted.

## Where notes are kept

Every device stores its notes in the browser, so they open instantly and offline. Each account has a database of its own there (named with the account id), opened only after the server has said who is signed in, so two accounts on one device never see each other's notes. The admin's first sign-in on a device that already has the older single database takes it over as it stands (unsent changes and sync position included), so nothing is downloaded again or lost. Nobody else opens it. The server keeps a copy of everything in its data folder:

```
NOTES_DATA/
  accounts.json            each account's grant and status
  sessions.json            hashes of the session tokens, never the tokens
  flow-key                 signs the short sign-in cookie, made at first start
  accounts/<Tidal account id>/
    records/  assets/  summaries/  index.jsonl  meta.json
```

The folder name is the account's Tidal id (a UUID, checked before it is ever used as a name). Pictures are per account, so one account's picture never matches another's.

**First start after upgrading.** If `NOTES_DATA/records` exists (the single store from before accounts) and `accounts/` does not, the whole store is copied into `accounts/<admin id>/`, keeping `meta.json` so existing devices' sync positions stay valid. It is copied into `accounts.partial/` first and renamed only after a check of records, pictures, summaries and bytes. A copy cut short is thrown away and made again, and on any mismatch the server refuses to start (exit 78). The originals are never moved, changed or deleted, so the old version can go back to them. The log says `Copied the old notes into the admin's account` when it has run.

**Switching over.** Stop the old server before the first start of the new one: the copy happens at that start, and anything written to the old server afterwards would not be in it. After the switch, his devices may show the old page's password prompt once, on its first 401 from the new server; press *Not now*. The service worker then updates the page and reloads it, and the admin's first sign-in adopts what the device already holds.

**Going back to the old Notes.** After the switch, new edits exist only in `accounts/<admin id>/`, and devices that adopted the old database hold them as they were sent. To go back: stop the new Notes, copy `accounts/<admin id>/records`, `assets`, `summaries`, `index.jsonl` and `meta.json` back over the originals in `NOTES_DATA`, then start the old version. The server id is the same and its counter carries on, so devices carry on from where they were with nothing downloaded again. Copy back before starting the old one: started first, it would go on with the old files and the newer edits would be left behind in `accounts/`.

Clearing a browser's site data removes the notes stored in that browser. After signing in again they come back from the server; keep a recent backup if you rely on a device alone.

Pictures (including pages of PDFs) are stored once each, apart from the text of the notes they appear in. A note with fifty slides in it is then only a few kilobytes to save and to sync when a word changes; each picture is sent to the server once. A device that has a note but not yet one of its pictures shows a dashed box until the picture arrives. The server keeps every picture it has been sent, including ones no note uses any more.

Some things do not carry into Word files: equations are written out as their formula, handwriting and free pictures are placed after the paragraph they belong to, and font sizes are rounded to the nearest half point.

## Printing

Print or save as PDF gives the same sheets as pages view: the same line on top of each page and the same page count. This is tested in Chromium, which covers Chrome and Edge. Safari and Firefox are checked by hand and carry no promise. A picture with ink on it that is taller than a sheet can't be split, so it can add a page in print. With pages view off, printing is as it always was.

## Project layout

| Path | Contents |
| --- | --- |
| `src/App.tsx` | App shell: sidebar, dialogs, import and backup actions |
| `src/editor/` | The editor, toolbar and editor extensions |
| `src/components/` | Sidebar, menus and dialogs |
| `src/ink/` | Handwriting, free pictures and the picture editor |
| `src/lib/` | Storage (IndexedDB), the picture store, the notes library, templates, sync and helpers |
| `src/io/` | Word export and import, and reading PDFs |
| `scripts/copy-pdfjs.mjs` | Copies the PDF reader's fonts and decoders into `public/pdfjs` before each build |
| `scripts/make-icons.mjs` | Draws the app icons in `public/` (run by hand: `node scripts/make-icons.mjs`) |
| `src/styles.css` | All styling, including dark mode and print |
| `server/server.mjs` | The sync server: routes and start-up |
| `server/*.mjs` | Its parts: `config`, `auth` (sign-in through Tidal), `accounts` (grants and sessions), `store` (one account's notes), `migrate` (the first-start copy), `tidal-client`, `tidal-sync`, `deleted`, `http` |
| `server/*.test.mjs` | The server's tests (`npm run test:server`) |
| `deploy/notes.service` | systemd unit for running the server |
| `deploy/adding-a-site.md` | How to add another site to the same container and tunnel |
| `.github/workflows/checks.yml` | The checks GitHub runs on every push |
