# Notes

A clean, free word processor for organised notes. It runs in any modern browser, installs like an app on phones, tablets and computers, and keeps working offline.

## What it does

- **Folders and notes** in a sidebar, with folders inside folders, search across everything (showing where each note is) and a Trash you can restore from. On a computer, drag a note or a subfolder onto a folder; on a phone use the ••• menu and *Move to folder…*. When Notes is linked to Tidal (see *Linking Tidal and GetFlashed*), each top-level folder also has a *Flashcards* row that opens its deck.
- **Pins and tags**: pin a note to the top of the sidebar; add tags under a note's title and find notes by tag from the sidebar or by searching `#tag`.
- **Quick switcher**: ⌘O / Ctrl+O jumps to any note by typing part of its name, or starts a new one with that name.
- **Templates**: the arrow beside *New note* offers lecture notes, Cornell notes, a revision sheet, an essay plan, a lab report and more. Any note can be saved as a template of your own (they live in a folder called *Templates*).
- **Writing tools**: headings, fonts and sizes (any size to one decimal place, with + and - buttons beside the size box that step through the usual sizes), bold/italic/underline, colours and highlights, bulleted, numbered and check lists, tables, images, links, quotes and code blocks.
- **Find and replace** inside a note (⌘F / Ctrl+F).
- **Word count** in the top bar. Highlight some text and it shows how many of the note's words are highlighted, as Word does ("12 of 340 words").
- **Pages view**: the button in the top bar lays the note out as real A4 pages with Word's margins, with gaps between them and a *Page 2 of 5* readout. It is remembered on each device. A note with handwriting or free pictures is shown read-only while the view is on (see below).
- **Key facts**: select a key term, a fact or a picture and press the bookmark button on the toolbar (⇧⌘K / Ctrl+Shift+K). It is underlined in the accent colour, a dot marks it in the margin, and a strip by the scroll bar shows where every key fact in the note is. Each subject has a *Key facts* page at the top of its folder in the sidebar, listing the key facts from all its notes and subfolders in the order the notes were written; choose one to jump to it in its note. Press the button again (or with the caret anywhere in a fact) to unmark it.
- **AI summary** of a note, when linked to GetFlashed: a short, accurate summary that also reads the pictures and handwriting in the note. It uses the Anthropic API key saved in GetFlashed's Settings, and each summary is kept on the server apart from the note, marked *Out of date* once the text changes.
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
- **Sync** between your devices through a small server you run yourself.
- **Study timer**, when linked to Tidal: a small pill in the bottom-right corner starts, pauses and ends Tidal's timer for the open note's subject (its top-level folder). After steady work with the timer off, a *Studying?* card offers to start it. Top-level folders and Tidal's subjects are kept in step. See *Linking Tidal and GetFlashed*.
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

Then open http://localhost:5173.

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

These start the real Notes server on free ports with temporary data. Five of them also start the real Tidal server, so they need its file: `../tidal/server/server.mjs` (the `tidal` repo checked out beside this one), or the path in `TIDAL_SERVER`:

```bash
TIDAL_SERVER=/path/to/tidal/server/server.mjs npm run test:server
```

Without that file those five are skipped and the rest still run.

GitHub runs `npm test`, `npm run test:server` and `npm run build` (which also type-checks) on every push, from `.github/workflows/checks.yml`. It cannot reach the `tidal` repo, so the five Tidal tests are skipped there; run those on CT 109.

## Sync between devices

Notes comes with a small server that serves the app and keeps your notes in step across every device you sign in on. It runs on Node 18 or newer (the container's own `nodejs` will do; the newer Node above is for building the app), has no other dependencies, and stores notes as plain files.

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

Install the password script, which you will want if you ever forget the password (see below):

```bash
install -m 700 /opt/notes/deploy/notes-set-password /usr/local/sbin/
```

Choose a long password (at least 8 characters, without `"` or `\`). This asks for it without showing it, and saves it where only root can read it. It starts a new `/etc/notes.env`, so use it only now; to change the password later, use `notes-set-password`, which keeps the file's other lines:

```bash
read -rsp 'Notes password: ' P && install -m 600 /dev/null /etc/notes.env && printf 'NOTES_PASSWORD="%s"\n' "$P" > /etc/notes.env; unset P
```

Then start the server and have it start on boot:

```bash
cp /opt/notes/deploy/notes.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now notes
```

`systemctl status notes` should show it running on port 8787.

### 3. Point your Cloudflare Tunnel at it

Add a public hostname to the tunnel with the service `http://<container address>:8787`. The tunnel provides `https`, which the app needs to install and work offline.

The server asks for its password before any device can read or change notes. For a second lock, put a Cloudflare Access policy on the hostname so only you can reach it at all. With Access on, a device will occasionally show "Sign in again to sync" when its Access session runs out; tapping that signs you back in.

### 4. Use it

Open the hostname on each device, enter the password once, and install the app:

- **iPhone / iPad**: Safari → Share → *Add to Home Screen*
- **Android**: Chrome → menu → *Install app*
- **Mac / Windows**: Chrome or Edge → install icon in the address bar (Safari: File → *Add to Dock*)

The sidebar shows the sync state. Settings → *Stop syncing on this device* signs a device out; its notes stay on it.

### Linking Tidal and GetFlashed

Notes can work with two of the other study apps run beside it: Tidal (a study timer that keeps the list of subjects) and GetFlashed (flashcards). Both are optional. Each is switched on by lines in `/etc/notes.env`, below `NOTES_PASSWORD`. Restart Notes after changing them:

```bash
systemctl restart notes
```

| Setting | What it is |
| --- | --- |
| `TIDAL_URL` | Tidal's address as this server reaches it, for example `http://127.0.0.1:8790`. |
| `TIDAL_SYNC_KEY` | The key Notes uses to talk to Tidal and to GetFlashed. It must be the same key that Tidal and GetFlashed hold, and at least 32 characters (Tidal refuses a shorter one). |
| `FLASHCARDS_URL` | GetFlashed's address as this server reaches it, for example `http://127.0.0.1:3005`. |
| `FLASHCARDS_TIMEOUT_MS` | How long to wait for GetFlashed to make a summary. Default `100000` (100 seconds), a little over GetFlashed's own 90. |
| `FLASHCARDS_UPLOAD_TIMEOUT_MS` | How long the browser has to send its summary request. Default `60000` (60 seconds). |

`TIDAL_URL` and `TIDAL_SYNC_KEY` together link Notes to Tidal; `FLASHCARDS_URL` and `TIDAL_SYNC_KEY` together link it to GetFlashed. Make the key once (for example with `openssl rand -hex 24`) and give the same value to all three apps. Tidal takes it as its own `TIDAL_SYNC_KEY`, and needs `FLASHCARDS_PUBLIC_URL` too if Notes is to link a folder to its deck.

Leave a pair out and that link is simply off, with no error: with no `TIDAL_URL` or no `TIDAL_SYNC_KEY`, `/api/tidal` answers 404 and none of Tidal's parts show in the app; with no `FLASHCARDS_URL` or no `TIDAL_SYNC_KEY`, `/api/summary` answers 404. The server's log says `Notebooks stay in step with Tidal's subjects` on start when the Tidal link is on. `notes-set-password` keeps these lines when it changes the password.

What the links give you:

- **Folders are subjects.** Each top-level folder is a subject in Tidal. About every 15 seconds (sooner after a change here) the server sends Tidal the folders and makes the changes Tidal asks for, so the lists stay in step: a subject made in Tidal appears here as a new folder, a folder made here becomes a subject, and a rename or a new colour on either side reaches the other. Deleting a subject in Tidal removes its folder and subfolders here, and the notes in them go to the Trash. Subfolders never become subjects, and nor does a top-level folder called *Templates*.
- **The Tidal pill** sits in the bottom-right corner while a note is open whose top-level folder is a subject, or while a timer is running. *Start Tidal* times that subject. While it runs the pill shows the time and the subject, with buttons to pause or resume, end the session, and switch to this note's subject; a session on another subject is ended first, so switching loses no time. Opening the pill shows today's study time against the daily goal, the latest sessions, and an *Open Tidal* link when Tidal has a public address. Typing, clicking or scrolling in Notes tells Tidal you are here, so its auto-pause does not stop a session you are working in. The pill talks to the server's `GET` and `POST /api/tidal`, which pass the request on to Tidal with the shared key.
- **The *Studying?* card.** When the timer isn't running, steady typing, clicking, scrolling or touching in a note makes a small card offer to start the timer for the note's subject, to resume a session you paused by hand, or to pick a subject. *Not now* stops it asking for 30 minutes. It never takes the keyboard focus, and it is switched on and off, and timed, in Tidal's Settings (*Study Question*).
- **The Flashcards row.** Each top-level folder gets a row that opens its deck in GetFlashed. It needs Tidal's `FLASHCARDS_PUBLIC_URL` as well as GetFlashed's own link to Tidal.
- **Summaries.** `POST /api/summary` passes a note's summary request to GetFlashed (its `/internal/ai/summary`) with the shared key and returns the answer. The server takes one at a time (a second request gets 429), at most 10 MB, and never logs the note or the reply. It waits up to `FLASHCARDS_TIMEOUT_MS` for GetFlashed.

### Looking after it

- **Back up** `/var/lib/notes`. That folder is all of your notes: `records/` holds the notes and `assets/` their pictures.
- **Update the app**: run `npm run bundle` again, copy the new bundle in, then `rm -rf /opt/notes/dist /opt/notes/server && tar -xzf /root/notes-server.tgz -C /opt/notes --no-same-owner && systemctl restart notes`. Notes are not touched.
  The bundle's `deploy` folder lands in `/opt/notes/deploy`; nothing reinstalls `notes-set-password` or the unit from there, so if either changed, repeat its install line from step 2 (and run `systemctl daemon-reload` after the unit).
- **Update from CT 109**: on the home server the update path is `./deploy.sh notes` in the private `study-bench` repo. It builds the app, backs up `/opt/notes`, copies `dist`, `server` and `deploy` across, checks them, and prints the restart and rollback commands. It never restarts Notes itself. `./deploy.sh notes --dry-run` lists what it would copy and changes nothing.
- **Storage**: Settings shows how much of the notes disk is used. To add more, grow the
  disk from the Proxmox host — for example another 5 GB:
  `pct resize <id> mp0 +5G` (this grows the filesystem too; no restart needed).
- **Logs**: `journalctl -u notes`.

### If you forget the password

Set a new one on the server; this never goes through the sign-in screen, so a lockout can
never block it. On the container:

```bash
notes-set-password
```

It asks for the new password twice (without showing it) and restarts Notes. Every device is then
signed out and asks for the new password, and any sign-in timeout is cleared. It changes only the
password: the other lines of `/etc/notes.env` (the Tidal and GetFlashed settings) are kept, and your
notes are not touched. (Or edit `/etc/notes.env` yourself and run `systemctl restart notes`.)

Wrong passwords are rate-limited: after five wrong tries from one place within 15 minutes,
sign-in is paused for a minute, and the wait doubles with each further try. Tries older than 15
minutes are forgotten, so a pause never lasts longer than that. A correct password clears it. The
pause is per visitor: the tunnel runs on the server's own machine and passes on each visitor's
address, and a connection from anywhere else is counted by its own address, whatever it claims. So
it can't lock you out of your own server for long, and the reset above always works regardless.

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
npm run build && NOTES_PASSWORD="a test password" npm start
```

Then open http://localhost:8787.

## Without a server

The app also works from any static web host (upload the `dist` folder), or on this computer alone. In that case notes stay on each device, and you move them with **Settings → Back up all notes** and **Restore from a backup**. Restoring merges: the newer version of each note wins and nothing is deleted.

## Where notes are kept

Every device stores its notes in the browser, so they open instantly and offline. With the server, a copy of everything also lives in the server's data folder.

Clearing a browser's site data removes the notes stored in that browser. With sync they come back from the server after signing in again; without it, keep a recent backup.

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
| `server/server.mjs` | The sync server |
| `server/server.test.mjs` | The server's tests (`npm run test:server`) |
| `deploy/notes.service` | systemd unit for running the server |
| `deploy/notes-set-password` | Sets or changes the sign-in password and restarts the server |
| `deploy/adding-a-site.md` | How to add another site to the same container and tunnel |
| `.github/workflows/checks.yml` | The checks GitHub runs on every push |
