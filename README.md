# Notes

Notes is a self-hosted word processor for organised notes. It runs in any browser, installs as an app on phones, tablets and computers, and keeps working offline. Notes go in folders inside folders, with rich text, tables and equations, handwriting with a pen or a finger, pictures that can sit anywhere on the page, and PDFs and slides to write on; an A4 pages view prints as it looks, and Word files go in and out. Each device keeps a full copy of its account's notes, and a small server keeps the devices in step. Notes is one of four study apps around Tidal and depends on Tidal alone: people sign in through it, each top-level folder is one of its subjects, the top bar runs its study timer, and it makes the AI summaries with each account's own key. The page is React and TypeScript with the Tiptap editor, built with Vite; the server is a single Node process with no dependencies, and keeps each account's notes as plain files.

**Version 1.0.0.** See [CHANGELOG.md](CHANGELOG.md) and the [release notes](docs/release-notes/v1.0.0.md).

## Highlights

- **A word processor for notes.** Folders inside folders, headings, eleven fonts at any size, colours and highlights, lists and checklists, tables, links, equations, find and replace, and ten templates, from lecture notes to a lab report.
- **Handwriting anywhere on the page.** A pen, highlighter, eraser and lasso, for a stylus or a finger, with lines and shapes tidied when the pen is held still. Pictures sit in the text, in front of it, behind it, or with the text flowing round them.
- **PDFs, slides and Word files.** Each page of a PDF becomes a picture to write on. Word, PDF, text and Markdown files open as notes, and any note saves as a Word file or, through printing, as a PDF.
- **Pages view and printing.** A4 sheets with Word's margins and a page count, and printouts that match them.
- **Key facts.** Mark a term, a fact or a picture in any note, and see every key fact of a subject together on one page.
- **Offline first.** Each device keeps a full copy and works without a connection. The server keeps the devices in step, and keeps both versions when a note was changed on two devices at once.
- **Built around Tidal.** Sign-in through Tidal, folders in step with Tidal's subjects, Tidal's study timer in the top bar, and AI summaries that read the pictures and handwriting too.
- **Small and self-contained.** A server with no dependencies, plain files on disk, and a Content Security Policy on the page.

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Deployment](#deployment)
- [Testing](#testing)
- [Project structure](#project-structure)
- [API overview](#api-overview)
- [Security and privacy](#security-and-privacy)
- [Versioning](#versioning)
- [Licence](#licence)

## Features

The page has two parts: the sidebar, with search, the folders and the Settings menu, and the open note, with its top bar and toolbar. Below 860 pixels wide it switches to a phone layout. Every account has its own notes, kept apart from everyone else's on the server and in the browser. Shortcuts are written here as on Windows and Linux; on a Mac, ⌘ takes the place of Ctrl, and ⌥ of Alt.

### Notes and folders

- **The sidebar** has Search all notes, Pinned, the folders, Unfiled (notes in no folder), Tags and the Trash. Search looks through titles, text and tags, and shows each match with its folder and the words around it; `#tag` finds a tag, and Enter opens the best match. Ctrl+Shift+F searches all notes.
- **Folders** go inside folders, in eight colours. A folder's menu has New subfolder, Rename, Move to folder… (for a subfolder) and Delete folder, which moves the notes in it and its subfolders to the Trash. With a mouse on a wide screen, notes and subfolders can be dragged onto a folder; elsewhere, Move to folder… does the same.
- **New notes.** New note (Ctrl+Alt+N) opens a draft, which is stored once something is written in it; a draft left blank simply goes, without passing through the Trash. A reload opens the same note again.
- **Pins and tags.** A pinned note stays at the top of the sidebar. Tags go under a note's title, and Tags in the sidebar lists them.
- **Quick switcher.** Ctrl+O finds a note by part of its name, or starts a new note with that name.
- **Sorting**: Newest first, Last edited or Title (A–Z), from the Settings menu.
- **Templates.** The arrow beside New note offers ten: Lecture notes, Cornell notes, Revision sheet, Reading notes, Essay plan, Lab report, Weekly plan, Group meeting, Lined paper and Graph paper. Save as a template adds a note to your own, kept in a top-level folder called Templates.
- **The Trash.** A note in the Trash can be restored or deleted for good (Delete forever), and Empty Trash clears it.
- **Note options**, the menu in a note's top bar: Find in note, Download as Word (.docx), Print or save as PDF, Test me on this, Pin to the top, Duplicate, Save as a template, Move to folder…, Move to Trash, and the paper: Plain, Lined, Squared or Dotted.
- An empty account starts with a "Welcome to Notes" note in a "Getting started" folder.

### Writing

- **Text styles**: Normal text, Heading 1, 2 and 3, Quote and Code block.
- **Fonts**: eleven. Six are bundled with the app (Inter, Nunito, Atkinson Hyperlegible, Lora, Caveat and JetBrains Mono), so they look the same on every device and work offline; the other five (Default, Arial, Georgia, Times New Roman and Mono) use the device's own fonts.
- **Sizes** in points: the menu offers 8 to 72, any size to one decimal place can be typed in, and the buttons beside the box step through the usual sizes (Ctrl+Shift+. and Ctrl+Shift+,). New text is 12 points.
- **Formatting**: bold, italic, underline, strikethrough, superscript, subscript, inline code and Clear formatting. Text colours (32) and highlights (16) come with a colour wheel for any other colour, and the colours used recently are kept to hand.
- **Paragraphs**: alignment left, centre, right or justified (the title can be aligned too); bulleted, numbered and checklists, nested with Tab and Shift+Tab; and links (Ctrl+K).
- **Insert**: Picture…, PDF or slides…, Table, Equation and Divider line. A new table is three by three; inside one, the Table menu adds and deletes rows and columns, turns the header row on or off, and deletes the table.
- **Equations** in LaTeX, drawn with KaTeX. Type `$x^2$` for one within a line, or `$$` and a space on an empty line for one on a line of its own. Insert → Equation (Ctrl+Shift+M) opens an editor with buttons for common symbols.
- **Find and replace**: Ctrl+F finds in the note, and Ctrl+Alt+F also replaces.
- **Word count** in the top bar: "N words", or "X of N words" while text is selected.
- **Outline** (Ctrl+Alt+O): the note's headings, to jump between sections. It can stay open beside the note.
- **Saving**: each change is saved on the device half a second after typing stops, and Ctrl+S saves at once. The top bar says New, Saving… or Saved.
- **Keyboard shortcuts**: Keyboard shortcuts in the Settings menu, or Ctrl+/, lists them all, grouped as Text, Paragraphs, Notes, Drawing and Pictures, and written for the device.

### Handwriting

- **Drawing.** Draw, on the toolbar, or Ctrl+Shift+D, opens the draw bar: the Pen (P; six colours, three sizes), the Highlighter (H; four colours, three sizes), the Eraser (E), which removes whole strokes, and the Lasso (L), which selects strokes to move or delete. Esc finishes.
- **A stylus just writes.** Touching the page with a pen turns drawing on by itself, and fingers then scroll the page. Drawing with a finger can be turned off.
- **Tidy shapes.** Hold the pen still at the end of a stroke to tidy it into a straight line (made exactly level or upright when it nearly is), a box, a triangle, an arrow, a zigzag, a circle or an oval. Small strokes stay as handwriting.

### Pictures

- **Adding one.** Insert → Picture…, paste or drop it on the page. It is scaled to at most 1600 pixels on its longer side.
- **In the text**, a picture is resized from a corner and placed left, centre or right.
- **Free on the page**, a picture can go anywhere: In front of the text, Behind it, or Wrap, where the text flows around it and moves as it moves. Put in text returns it to the flow of the note. While a picture is dragged it snaps to the middle of the page and to the margins, with a guide line to show which; holding Alt places it freely, and the arrow keys nudge a selected picture (with Shift, further).
- **The picture editor**: Crop, Draw, Text and Erase.

### How handwriting and free pictures behave

- They are anchored to the paragraph beside them, so they move with it when text above changes.
- A note that has them keeps a full page's layout on every device, so everything stays lined up with the text. On a small screen the page shrinks to fit, and a button in the top bar shows it at full size.
- In pages view, such a note is a read-only preview, because their places are stored against the text with no page gaps in it. Drawing turns pages view off while you draw, and back on afterwards.
- Printing keeps them where they are. A Word file can't hold handwriting over text, so in a Word file each piece of handwriting, and each free picture, comes after the paragraph it belongs to.

### PDFs, Word and text files

- **PDFs and slides.** Insert → PDF or slides…, or dropping a PDF on the page, puts each page into the note as a picture with an empty line under it, ready to write on or type beside, up to the first 400 pages. Slides need saving as a PDF first. A PDF locked with a password is refused ("That PDF is locked with a password.").
- **Opening files.** Open a Word or PDF file…, in the Settings menu, makes a new note from each `.docx`, `.pdf`, `.txt` or `.md` file chosen, several at once, each named after its file. A Word file keeps its headings, lists, tables, pictures and basic formatting; a PDF becomes pages as above; a text or Markdown file becomes one paragraph per line, with any Markdown marks left as typed.
- **Word files out.** Download as Word (.docx) writes an A4 document with 2.54 cm margins. Equations are written as their formula, font sizes are rounded to the nearest half point, and handwriting and free pictures come after the paragraph they belong to.

### Pages view and printing

- **Pages view**, a button in the top bar, lays the note out as A4 sheets with Word's margins (2.54 cm), gaps between them and "Page X of Y". It is remembered on each device.
- **Zoom**: from 50% to 200%, on screens wider than a phone (phones pinch to zoom).
- **Printing.** Print or save as PDF (Ctrl+P) gives the same sheets as pages view, with the same breaks and page count.

### Key facts

- **Marking.** Select a term, a fact or a picture and press Key fact on the toolbar (Ctrl+Shift+K). It is underlined in the accent colour, a dot marks it in the margin, and a strip beside the scroll bar shows where every key fact in the note is. Pressing it again, with the caret anywhere in a fact, unmarks it. Shift-click a picture to stretch the selection over pictures side by side, so that they are marked as one fact.
- **The Key facts page.** Each subject (a top-level folder) has a Key facts row at the top of its folder in the sidebar. It opens every key fact from the subject's notes and subfolders, note by note in the order they were written, each shown as it looks in its note; choosing one opens it in its note. The page can be printed or saved as a PDF.

### Studying with Tidal

Once Notes and Tidal are linked (see [step 6](#6-link-notes-and-tidal)), Notes works with Tidal's subjects, timer and settings. Notes talks to Tidal only; the Flashcards row and Test me on this open links that Tidal gives.

- **Folders are subjects.** Each top-level folder is a subject in Tidal, except one called Templates; subfolders never are. Every 15 seconds for each account used in the last 30 days, and a second after a folder changes, the server sends Tidal the account's folders and makes the changes Tidal asks for: a subject added in Tidal appears as a new folder, a top-level folder made here becomes a subject, and a rename or a new colour on either side reaches the other. A subject deleted in Tidal removes its folder and subfolders here, and their notes go to the Trash. A change from Tidal is skipped when the folder was changed here meanwhile, and a new folder from Tidal never replaces one that exists.
- **The Tidal button** sits in the top bar while the open note is in a subject, or while the timer runs. *Start Tidal* times the open note's subject. While a session runs, the button shows its time and subject, with Pause or Resume, End session, and *Switch to* the open note's subject when that is another one. Opening it shows Today against the daily goal, the last five sessions and Open Tidal. Typing, clicking and scrolling in Notes tell Tidal you are there (at most every 30 seconds), so Tidal's auto-pause does not stop a session you are working in.
- **The Studying? card.** With the timer off, steady work in a note (typing, clicking, scrolling or touching) brings up a small card that offers to start the timer for the note's subject, to resume a paused session, or to pick a subject. *Not now* stops it asking for 30 minutes, and Tidal quietens the question in its other apps too. Whether it asks, and after how many minutes, are Tidal's settings.
- **Flashcards.** When Tidal has a deck in GetFlashed for a subject, the subject's folder has a Flashcards row that opens the deck. Notes only shows the link Tidal gives it; with none, there is no row.
- **Test me on this.** When Tidal gives Blank's address, Test me on this, in Note options, opens Blank in a new tab to test you on the note, and a small button beside each heading in the outline does the same for that heading. It is offered for notes in a subject's folders, not for notes in the Trash or in Templates. Tidal reads the note from Notes and passes it to Blank; Notes never talks to Blank.

### AI summaries

- **Summary**, a button in the top bar, opens the summary panel. *Summarise* asks for a short summary of the note: a two-sentence overview and three to eight key points, in plain text. It reads the pictures and handwriting as well as the text: up to 20 pictures, handwriting and free pictures first, sent at up to 1568 pixels.
- **On the account's own key.** Tidal makes the summary with the Anthropic key the account saved in Tidal's Settings. Until one is saved, the panel says "Add your AI key in Tidal." with a link to Tidal's settings.
- **Kept with the note.** A summary is kept on the server and on the device. It shows *Out of date* once the note's text changes, and *Refresh* makes a new one. When not every picture could be read, it says "Read X of Y pictures".
- **Limits.** The server makes one summary at a time, and each account can ask for 30 an hour. Nothing from the note or the summary is written to the server's log. The signed-out preview has no summaries.

### Accounts and signing in

There are no passwords in Notes: people sign in through Tidal, and Tidal's admin approves every new account.

- **Signing in.** Signed out, the sign-in card ("Keep your notes") offers Continue with Google (when Tidal offers Google), Sign in with Tidal and Create an account. Each sends the browser to Tidal, which checks who the person is and sends the browser back signed in. The steps are in [How Notes and Tidal talk](#how-notes-and-tidal-talk).
- **Waiting for approval.** A new account can sign in, but sees the preview with a waiting card until the admin approves it in Tidal. The card checks every 30 seconds and opens the account's notes as soon as it is approved.
- **Staying signed in.** A device stays signed in until its session has gone 90 days unused. An account keeps its newest 50 sessions.
- **When access ends.** Tidal ends an account's access when its password is changed or reset, on Sign out everywhere, and when the account is declined or deleted. Notes asks Tidal about an account in use at most once a minute, and signs out every device of an account whose access has ended. While Tidal can't be reached, everyone signed in carries on.
- **Signing out.** Sign out, in the Settings menu, ends this device's session only. It first sends any changes not yet sent; if some can't be sent, it asks "N changes haven't reached the server. Sign out anyway?". Signing out then removes the account's notes from this browser (the server keeps what it was sent). The account's other tabs are asked first to finish what they are doing, and one that does not answer within 2 seconds is not waited for.
- **A sign-out you did not choose** (Tidal ended the access, the session ran out, or another account signed in in the same browser) keeps this device's unsent changes, and sends them the next time the same account signs in on the device. Another account never opens them.
- **The signed-out preview.** Signed out, Notes is a preview of the real app: the welcome note and its folder, with everything the editor has, in a browser database that lasts only for that page (`folio-demo-<random>`). Nothing typed there is saved or sent, and no account's notes are opened.
- **Deleted accounts.** Once Tidal lists an account as deleted, its sessions end at once; seven days later its notes are removed from the server. The admin's notes are never removed.

### Sync between devices

- **A copy on every device.** Each device keeps a full copy of its account's notes in the browser, so notes open at once and work offline. Changes are sent 2.5 seconds after an edit, every 30 seconds, when the window comes back into view, and when the device comes back online. The sidebar shows Synced, Syncing…, "Offline. Saved on this device" or "Sync problem. Tap to retry".
- **Conflicts.** If one note was changed on two devices before they synced, both versions are kept: the one that reached the server first stays as the note, and the other appears beside it with "(conflicted copy)" after its title, and a message on that device.
- **Pictures** (pages of PDFs included) are stored once each, apart from the text, so a note with fifty slides in it is only a few kilobytes to sync when a word changes, and each picture is sent once. A device that has a note but not yet one of its pictures shows a dashed box until the picture arrives.
- **Installing.** Notes is a Progressive Web App, so browsers that install web apps can install it (on an iPhone or iPad, with Add to Home Screen in Safari's Share menu), and the installed app opens offline. When a new version is deployed, the page switches to it without interrupting anyone: at once if it has not been used yet, otherwise the next time it is in the background.

### Offline, backups and working without a server

- **Offline.** A device that has signed in before opens its last account's notes without a connection, and sends its changes when it is next online.
- **Without a server**, nobody can sign in: served from a static web host alone, the page is only the signed-out preview.
- **Backups.** Back up all notes, in the Settings menu, saves one file, `notes-backup-<date>.json`, with every folder and note on the device and the pictures in them that the device holds. Restore from a backup… merges a backup into the open account, on any device: the newer version of each note wins and nothing is removed, so a backup can be restored more than once, or used to carry notes between devices. Backups from earlier versions of Notes restore too.
- Clearing a browser's site data removes the notes stored in that browser. After signing in again they come back from the server, except changes that had not been sent.

### Layout and appearance

- **Phones**: below 860 pixels wide, the phone layout.
- **Wide screens** (1600 pixels across or more, at a normal pixel density): the whole page is shown 1.2 times larger.
- **Appearance**: Match device, Light or Dark, and an accent colour, one of nine (orange to begin with) or any colour from a wheel. Both are applied before the page first draws.
- **Storage**, in the Settings menu: for the admin, how full the disk holding the notes is; for everyone else, how much of their picture limit they use (see [Storage and the picture limit](#storage-and-the-picture-limit)).

## Architecture

```mermaid
flowchart LR
    browser["Browser: the Notes page, with its own copy of the notes"] -->|"/api with the notes_session cookie"| server["Notes server (Node)"]
    server --> files[("NOTES_DATA: plain files, a folder per account")]
    browser -->|"sign-in"| tidal["Tidal"]
    server -->|"/internal with the app key and a grant"| tidal
    tidal -->|"/internal/tidal/notes, from this machine"| server
```

### Front end

- **React 19 and TypeScript**, built by Vite into `dist/`; `npm run build` checks the types with `tsc` first.
- **The editor** is Tiptap 3, on ProseMirror, with Notes' own extensions for handwriting and free pictures, key facts, equations, find and replace, and pages view. Equations are drawn with KaTeX, PDFs read with pdf.js (`pdfjs-dist`), Word files read with mammoth and written with `docx`. Icons come from `lucide-react`, and the bundled fonts from Fontsource, served from the same origin.
- **Storage in the browser.** Each account has two IndexedDB databases, `folio:<account id>` for the notes and `folio-assets:<account id>` for the pictures ("Folio" was the app's first name). They are opened only after the server has said who is signed in; offline, the page opens those of the account last signed in on the device.
- **An installable app.** A service worker (from `vite-plugin-pwa`) caches the page for offline use (each file up to 4 MB) and updates itself. `/api/` and `/auth/` always go to the network. pdf.js's fonts and decoders are copied into `public/pdfjs/` before each build (`scripts/copy-pdfjs.mjs`), and fetched only when a PDF needs them.

### Server

`server/server.mjs` is one Node process built only on Node's own modules (such as `node:http`, `node:fs` and `node:crypto`) and the global `fetch`, so nothing is installed on the server. It serves:

- the built page from `dist/`: any path without a file extension gets `index.html`, and the hashed files under `/assets/` are cached for a year;
- the page's JSON API under `/api`, with the session cookie;
- the sign-in through Tidal, at `/auth/start` and `/auth/callback`;
- the read-only routes for Tidal under `/internal/tidal/`.

When Tidal is linked (`TIDAL_URL` and `TIDAL_APP_KEY` are set), it also keeps each recently used account's folders in step with Tidal's subjects (every 15 seconds), and asks Tidal every hour, first a minute after the start, for the accounts it has deleted.

### Storage

The server keeps everything as plain files in `NOTES_DATA`. Folders are made with mode 700 and files with mode 600. Every file but the change log is written whole, to a temporary file that is then renamed; the change log is added to a line at a time.

```
NOTES_DATA/
  accounts.json                 what Tidal said about each account, and its grant
  sessions.json                 SHA-256 hashes of the session tokens, never the tokens
  flow-key                      signs the sign-in cookie; made on the first start
  accounts/<Tidal account id>/  one folder per account
    records/notebook/           one file per folder, named by a hash of its id
    records/note/               one file per note, named the same way
    assets/                     one file per picture, named by its SHA-256, with a .type file beside it
    summaries/                  one file per kept summary
    index.jsonl                 the change log, which numbers every change for sync
    meta.json                   the store's id, which every device checks
```

An account's folder is named by its Tidal id, a UUID checked before it is ever used as a name, and is chosen from the session, never from the request. A picture's name is the first 40 hexadecimal characters of the SHA-256 of its contents, so each picture is stored once per account. A sync reply carries at most 500 records or about 8 million characters, and says when there are more. The server keeps every picture it has been sent, including ones no note uses any more.

### How Notes and Tidal talk

Notes calls Tidal's `/internal/*` routes with `Authorization: Bearer <TIDAL_APP_KEY>`, and for anything of an account's own adds the account's grant as `X-Tidal-Grant`. Notes never talks to GetFlashed or Blank.

**Signing in**, an authorisation code flow with PKCE:

1. Sign in with Tidal, Continue with Google and Create an account go to `/auth/start?via=password`, `google` or `signup`. Notes makes a random state and a PKCE verifier (32 random bytes each), keeps them in the `notes_flow` cookie (signed with HMAC-SHA256, for 10 minutes, sent back only to `/auth`), and sends the browser to Tidal's `/connect?app=notes&state=<state>&code_challenge=<challenge>&via=<via>`, the challenge being base64url(SHA-256(verifier)).
2. The person signs in or creates an account in Tidal and approves, and Tidal sends the browser back to `/auth/callback?code=<code>&state=<state>`.
3. Notes checks the state against the cookie, which is then used up, and swaps the code and the verifier at Tidal's `POST /internal/connect/token`, with its key, for the account and a grant. A declined account is refused. Notes keeps the grant, makes a new session and sets the `notes_session` cookie.

A sign-in that fails goes back to `/?signin=failed`, and the page says "Signing in didn't finish. Try again."; when Tidal can't be reached, "Tidal can't be reached right now. Try again in a little while."; and past 30 starts from one address in 15 minutes, "Too many sign-in attempts. Try again in a few minutes." The log says why, never with the code, the state or the grant.

**What Notes asks of Tidal:**

| Call | When |
| --- | --- |
| `POST /internal/connect/token` | At each sign-in, with the key alone. |
| `GET /internal/account` | At most once a minute for an account in use, to learn whether its access still stands. Only a 403 `grant_ended` with the reason `revoked`, `declined` or `deleted` signs the account out; anything else, Tidal being unreachable included, leaves it signed in. |
| `GET /internal/timer?app=notes`, `POST /internal/timer` | The Tidal button and the Studying? card, through `/api/tidal`. A start carries the open note's title (up to 120 characters), which Tidal shows with the session. |
| `POST /internal/reconcile/notes` | The account's folders, every 15 seconds for each account used in the last 30 days, and a second after a folder changes. Tidal's answer is checked first: names of 1 to 80 characters, colours as `#rrggbb`, and at most 500 changes of each kind. |
| `POST /internal/ai` | A summary, on the strong tier, with at most 4096 tokens. |
| `GET /internal/deleted-accounts` | Every hour, with the key alone. |
| `GET /api/auth-options` | Tidal's public answer on whether to offer Google, asked at most every 5 minutes. |

Each call waits up to 10 seconds, and a summary up to 95 seconds (Tidal waits up to 90 for Anthropic, and Cloudflare cuts a browser request at about 100).

**What Tidal reads.** Tidal reads an account's notes from Notes, to pass them on to Blank, at `GET /internal/tidal/notes` and `GET /internal/tidal/notes/<id>` (see [Internal API](#internal-api)). It sends Notes' own key, `TIDAL_APP_KEY`, as a Bearer token, and the account in `X-Tidal-Account`. These routes answer only connections from this machine that did not come through the tunnel, so Notes and Tidal run on the same machine.

**The admin.** The account named by `TIDAL_ADMIN_ACCOUNT_ID` is the admin in Notes: it has no picture limit, Settings shows it the disk, its notes are never removed for a deletion, and the notes of the single-password Notes are copied into it.

## Getting started

### Requirements

- **Node 22.13 or newer** (`engines` in `package.json`), to build the page, run the tests and run the server. The service runs on Node 24.
- **npm**, to install the page's dependencies and build it. The server itself has no dependencies.
- **Tidal**, for anyone to sign in. Without it the page is the signed-out preview only.

### Run it locally

Install the page's dependencies and build it once, then start the server. It needs an admin account id, a lowercase UUID, before it will start; for a first look, any will do:

```bash
npm install
npm run build
TIDAL_ADMIN_ACCOUNT_ID="$(node -e 'console.log(crypto.randomUUID())')" npm start
```

Then open http://localhost:8787. With no Tidal, the page is the signed-out preview: the whole editor, with nothing saved. Without `npm run build` the server has no page to show and answers `The app has not been built yet. Run "npm run build" and copy the dist folder here.` Data goes to `data/` in this folder, which git ignores.

To sign in, run Tidal beside it with Notes linked: give Tidal `TIDAL_NOTES_URL=http://localhost:8787` and a `TIDAL_NOTES_KEY` of 32 or more characters, and start Notes with the same key, Tidal's addresses and the admin's id in that Tidal (see [step 6](#6-link-notes-and-tidal)):

```bash
TIDAL_ADMIN_ACCOUNT_ID=<the admin's id in Tidal> TIDAL_URL=http://127.0.0.1:8790 TIDAL_PUBLIC_URL=http://127.0.0.1:8790 TIDAL_APP_KEY=<the same key> npm start
```

Open Notes at the address Tidal has for it (`TIDAL_NOTES_URL`): the sign-in comes back there, and its cookie belongs to that address.

### Working on the page

The page is in `src/`. `public/` holds the files copied into `dist/` as they are: the icons and `theme.js`, which applies the saved theme and accent before the page draws. To change the page, run the server in one terminal and Vite's dev server in another:

```bash
NOTES_SERVER=http://localhost:8787 npm run dev
```

Then open the address it prints. It reloads as you edit and passes `/api` and `/auth` on to `NOTES_SERVER`; without `NOTES_SERVER` there is no server behind it, and the page is the signed-out preview.

- `npm run build` checks the types with `tsc` and builds the page into `dist/`, which the server serves (`NOTES_DIST` moves it). Before `npm run dev` and `npm run build`, `scripts/copy-pdfjs.mjs` copies the PDF reader's fonts and decoders into `public/pdfjs/`, which git ignores.
- `npm run bundle` builds the page and packs `notes-server.tgz` with `dist/`, `server/` (without its tests) and `deploy/`, ready to copy to a server.
- `npm run stable` serves a second, fixed copy of the page from `stable/` (which git ignores) on http://localhost:4321, beside the dev server. Make it with `npm run build && rm -rf stable && cp -r dist stable`.

### Configuration

The server reads these environment variables. Tidal's addresses lose any `/` at their end. A value that breaks its rule stops the start with a one-line message and exit status 78.

**The server**

| Variable | Default | Purpose |
| --- | --- | --- |
| `TIDAL_ADMIN_ACCOUNT_ID` | none | **Required.** The admin's account id in Tidal, a lowercase UUID (see [step 3](#3-the-settings-file)). Without it, or with anything but a lowercase UUID, Notes does not start. |
| `PORT` | `8787` | The port to listen on. |
| `HOST` | `0.0.0.0` | The address to listen on: every address, unless set. `127.0.0.1` keeps Notes to this machine (see [step 5](#5-the-tunnel)). |
| `NOTES_DATA` | `data/` here | Where the notes are kept (see [Storage](#storage)). |
| `NOTES_DIST` | `dist/` here | Where the built page is (made by `npm run build`). |

**Tidal**

| Variable | Default | Purpose |
| --- | --- | --- |
| `TIDAL_URL` | none | Tidal's address as this server reaches it, such as `http://127.0.0.1:8790`, for the calls between the servers. |
| `TIDAL_PUBLIC_URL` | none | Tidal's public address, where the browser is sent to sign in, and the link to the account in the Settings menu. |
| `TIDAL_APP_KEY` | none | Notes' key to Tidal, the same as Tidal's `TIDAL_NOTES_KEY`, 32 or more characters. Tidal sends the same key when it reads notes from Notes. |

Without all three, nobody can sign in. The server still starts, and shows the signed-out preview.

**Limits**

| Variable | Default | Purpose |
| --- | --- | --- |
| `NOTES_PICTURE_LIMIT_BYTES` | `1073741824` (1 GB) | How many bytes of pictures one account may keep on the server. The admin has no limit. |
| `NOTES_SUMMARY_UPLOAD_TIMEOUT_MS` | `60000` | How long a browser has to send its summary request, in milliseconds (60 seconds). |

These two take a whole number above zero; an empty one counts as not set.

Vite's dev server reads one more, `NOTES_SERVER` (not set by default): the server it passes `/api` and `/auth` on to.

## Deployment

These steps make Notes a systemd service on a Linux server or container, as root there, on the same machine as Tidal. They assume it already has a Cloudflare Tunnel or another way in from the internet with HTTPS. The page is built first, on the machine you build on, from a checkout of this repo; `<server>` below stands for the server's address over SSH.

### 1. Node 24 in `/opt/node24`

Notes needs Node 22.13 or newer, and the unit (`deploy/notes.service`) starts `/opt/node24/bin/node`. A server set up for Tidal as its README describes already has it. Otherwise put Node 24 there; these commands install 24.22.0, and for another 24.x, change the version in each name.

```bash
apt update && apt install -y curl xz-utils
cd /root && curl -fsSLO https://nodejs.org/dist/v24.22.0/node-v24.22.0-linux-x64.tar.xz -O https://nodejs.org/dist/v24.22.0/SHASUMS256.txt
grep ' node-v24.22.0-linux-x64.tar.xz$' SHASUMS256.txt | sha256sum -c -
tar -xJf node-v24.22.0-linux-x64.tar.xz -C /opt && ln -sfn /opt/node-v24.22.0-linux-x64 /opt/node24
```

The checksum line must say `OK` before you unpack.

### 2. The user and the files

```bash
useradd --system --home /var/lib/notes --create-home --shell /usr/sbin/nologin notes && chown notes:notes /var/lib/notes && chmod 700 /var/lib/notes
```

`/var/lib/notes` holds everyone's notes and pictures. To keep them on a disk or volume of their own, mount it there before this line (`useradd` then warns that the folder exists, which is harmless).

Build the bundle on the build machine and copy it across. It holds the built page (`dist/`), the server (`server/`, without its tests) and `deploy/`; nothing needs installing on the server.

```bash
npm ci && npm run bundle
scp notes-server.tgz root@<server>:/root/
```

Then, on the server:

```bash
mkdir -p /opt/notes && tar -xzf /root/notes-server.tgz -C /opt/notes --no-same-owner
```

### 3. The settings file

`/etc/notes.env` holds the settings that are not in the unit. Make it readable by root only:

```bash
install -m 600 /dev/null /etc/notes.env
```

Then add the settings with an editor, one per line:

```
TIDAL_ADMIN_ACCOUNT_ID=<the admin's account id in Tidal>
TIDAL_URL=http://127.0.0.1:8790
TIDAL_PUBLIC_URL=https://<Tidal's public address>
TIDAL_APP_KEY=<Notes' key, the same as TIDAL_NOTES_KEY in Tidal's settings (step 6)>
```

To find the admin's id, sign in to Tidal as the admin and open `https://<Tidal's public address>/api/me`: it is `user.id`, in the account whose `role` is `admin`.

`NOTES_DATA` and `PORT` are set in the unit; leave them out of this file, which would override them (systemd lets `EnvironmentFile=` override `Environment=`). `NOTES_PICTURE_LIMIT_BYTES` goes here if the default does not suit.

### 4. The unit

```bash
cp /opt/notes/deploy/notes.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now notes
```

That starts Notes now and on every boot. The unit runs it as the `notes` user from `/opt/notes`, with `NOTES_DATA=/var/lib/notes` and `PORT=8787`, on Node 24 with `--expose-gc` (so memory goes back straight after each summary request, which can be about 10 MB), restarts it 3 seconds after a failure, and sets `NoNewPrivileges`. `systemctl status notes` should show it running, and `journalctl -u notes` should say `Notes is running on http://localhost:8787`.

A start that needs a person, such as a missing or wrong setting or a first-start copy that did not match (see [Upgrading](#upgrading)), says why in one line and exits with status 78. The unit's `RestartPreventExitStatus=78` stops systemd retrying, since a retry would fail the same way. Fix the cause, then `systemctl start notes`.

### 5. The tunnel

Add a public hostname to the tunnel with the service `http://localhost:8787`. The tunnel provides HTTPS, which the page needs to install as an app and work offline. Put nothing in front of the hostname that asks visitors to sign in, such as an access policy: the sign-in has to reach Notes, and the server itself refuses every request for notes that has no valid session.

The unit does not set `HOST`, so Notes listens on every address. When the tunnel runs on the same machine, keep Notes to it with `systemctl edit notes`, adding:

```
[Service]
Environment=HOST=127.0.0.1
```

Then `systemctl restart notes`. Tidal reaches Notes at `http://127.0.0.1:8787` either way.

### 6. Link Notes and Tidal

Notes and Tidal share one key. Make it (`openssl rand -hex 24`) and put it in both settings files: in Tidal's `/etc/tidal.env` as `TIDAL_NOTES_KEY`, with Notes' public address as `TIDAL_NOTES_URL` and `TIDAL_NOTES_INTERNAL_URL=http://127.0.0.1:8787`; and in `/etc/notes.env` as `TIDAL_APP_KEY`, beside `TIDAL_URL` and `TIDAL_PUBLIC_URL` (step 3). Then restart both:

```bash
systemctl restart tidal notes
```

Tidal sends the browser back to `TIDAL_NOTES_URL` after a sign-in, and reads notes at `TIDAL_NOTES_INTERNAL_URL` to pass them on to Blank. Two links in Notes depend on Tidal's own settings (see Tidal's README): the Flashcards row needs GetFlashed's public address in Tidal, and Test me on this needs Blank linked to Tidal.

### Running it

#### Updating

Build a new bundle and copy it to the server as in step 2, then, on the server:

```bash
rm -rf /opt/notes/dist /opt/notes/server && tar -xzf /root/notes-server.tgz -C /opt/notes --no-same-owner && systemctl restart notes
```

The notes in `/var/lib/notes` are not touched. The page is read from disk on every request, so the new page is served as soon as it is unpacked, and installed copies switch to it by themselves. Nothing reinstalls the unit: if `deploy/notes.service` changed, repeat the `cp` line from step 4 with its `systemctl daemon-reload`.

On the build machine, in a checkout of the private `study-bench` repo at origin/main, `DEPLOY_SRC=<checkout of Notes' merged main> ./deploy.sh notes` does the same in one step: it builds the page, backs up `/opt/notes` (keeping the newest 10 backups, in `/root/backups/pre-notes-*`), copies `dist`, `server` and `deploy` across, checks them, and prints the restart and rollback commands. It never restarts Notes, so finish with `systemctl restart notes` on the server. `./deploy.sh notes --dry-run` lists what it would copy and changes nothing.

#### Backups

Back up `/var/lib/notes`: every account's notes, pictures and summaries, with `accounts.json`, `sessions.json` and `flow-key`. A copy taken while devices sync can catch an account between two writes; for an exact copy, stop Notes first. Each device can also save a backup of its own (Back up all notes, in the Settings menu).

#### Storage and the picture limit

Settings → Storage shows the admin how full the disk holding `/var/lib/notes` is, and everyone else how much of their picture limit they use. Only pictures count; text always saves. Over the limit, a new picture is refused with a message and stays on the device it was added on. The server keeps every picture it has been sent, including ones no note uses any more, and they all count, so an account at its limit needs a higher one: raise `NOTES_PICTURE_LIMIT_BYTES` in `/etc/notes.env` and restart Notes. For more room on the disk, grow the disk or volume that holds `/var/lib/notes`.

#### Logs

`journalctl -u notes`. Besides the start-up lines, it says why a sign-in failed, when Tidal ended an account's access, when the folders could not be synced with Tidal, and each deleted account whose notes were removed (`Removed the notes of a deleted account (<id>).`). Nothing from a note, a picture or a summary is logged, and never a sign-in code, state, grant or key.

#### If someone can't sign in

Passwords belong to Tidal, so a forgotten one is reset in Tidal, and nothing in Notes changes. Sign-in starts are limited to 30 per address in 15 minutes. If Tidal can't be reached, the sign-in says so, and everyone already signed in carries on: only Tidal saying that an account's access has ended (revoked, declined or deleted) signs it out.

### Upgrading

Notes before this version had one shared password (`NOTES_PASSWORD`) and one store of notes. This version signs in through Tidal and keeps a store per account. Bring Tidal up to 1.0.0 first: Notes signs in, and makes its summaries, through it.

#### From the single-password Notes

1. **Backups first.** Copy `/etc/notes.env` aside, stop Notes (`systemctl stop notes`) and copy `/var/lib/notes` aside.
2. **Settings.** Link Notes and Tidal ([step 6](#6-link-notes-and-tidal)), and add `TIDAL_ADMIN_ACCOUNT_ID`, `TIDAL_URL`, `TIDAL_PUBLIC_URL` and `TIDAL_APP_KEY` to `/etc/notes.env` ([step 3](#3-the-settings-file)). Delete the settings this version no longer reads (see [Settings no longer read](#settings-no-longer-read)); while `NOTES_PASSWORD` or `TIDAL_SYNC_KEY` is still there, each start warns. Keep the copy of the old file from step 1: going back needs it.
3. **Node and the unit.** Install Node 24 ([step 1](#1-node-24-in-optnode24)), then either install this version's unit ([step 4](#4-the-unit)) or add the drop-in below to the old one.
4. **Update and start.** With the old server still stopped, copy the new files across (see [Updating](#updating)) and start Notes. The old server must stay stopped from the backup to this first start: the copy happens at that start, and anything written to the old server afterwards would not be in it.

The first start finds the old store (`records/` in `/var/lib/notes`, with no `accounts/` beside it) and copies it, that is `records/`, `assets/`, `summaries/`, `index.jsonl` and `meta.json`, into `accounts.partial/<admin id>/`. It compares the copy with the originals (the files, their sizes and their SHA-256 hashes), and only then renames it to `accounts/<admin id>/`. The log says `Copied the old notes into the admin's account: N records, N pictures, N summaries.` The originals are only read, never moved, changed or deleted. A copy cut short is thrown away and made again at the next start. A copy that does not match, or a link or other special file in the old store, stops the start with exit status 78 and changes nothing. The copy keeps `meta.json`, the store's id, so the devices that synced with the old server recognise the new one.

On the devices, the old page may show its "Sign in to sync" prompt once, on its first refusal from the new server; choose *Not now*. The page then updates itself and reloads. The admin's first sign-in on a device that holds the old notes takes that copy over as it stands, unsent changes and sync position included, so nothing on the device is lost; no other account opens it.

#### Installing the drop-in

`deploy/notes-accounts.conf` brings a unit from before this version, which runs `/usr/bin/node`, up to date without replacing it: it runs Node 24 from `/opt/node24` with `--expose-gc`, and stops systemd retrying a start that exits with 78. As root, with Notes stopped:

```bash
install -d /etc/systemd/system/notes.service.d && install -m 644 /opt/notes/deploy/notes-accounts.conf /etc/systemd/system/notes.service.d/accounts.conf && systemctl daemon-reload
```

`systemctl cat notes` shows it under the unit. To undo it, delete that file and run `systemctl daemon-reload`. A unit installed from this version's `deploy/notes.service` already has all of this.

#### Settings no longer read

| Setting | Why |
| --- | --- |
| `NOTES_PASSWORD` | Notes signs in through Tidal. Each start warns while it is set. |
| `TIDAL_SYNC_KEY` | Notes talks to Tidal with its own key, `TIDAL_APP_KEY`. Each start warns while it is set. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_API_URL`, `NOTES_SUMMARY_MODEL`, `NOTES_SUMMARY_TIMEOUT_MS` | Tidal makes the summaries, with each account's own key. Ignored without a warning. |
| `FLASHCARDS_URL`, `FLASHCARDS_TIMEOUT_MS`, `FLASHCARDS_UPLOAD_TIMEOUT_MS` | Earlier versions' summary settings. Ignored without a warning. |

### Going back

After the switch, new edits exist only in `accounts/<admin id>/`. To go back to the single-password Notes, as root on the server, stop Notes and copy the admin's store back over the originals:

```bash
systemctl stop notes
cd /var/lib/notes/accounts/<admin id> && cp -a records assets summaries index.jsonl meta.json /var/lib/notes/
```

Then put back the `/etc/notes.env` copied aside before the upgrade, put the old code back (with the rollback command `deploy.sh` printed, or from the old bundle), and start it. The old version needs `NOTES_PASSWORD`, and syncs with Tidal only through `TIDAL_SYNC_KEY`, which Tidal then needs too (see Tidal's README). Copy back before starting the old version: started first, it would carry on from the old files, and the newer edits would stay behind in `accounts/`. Only the admin's notes go back, since the old version has one store; other accounts' notes stay in `accounts/`.

This version copies the old store only on a start that finds no `accounts/` folder, so going forward again does not bring in edits made in the old version meanwhile.

## Testing

| Command | What it runs |
| --- | --- |
| `npm test` | The page's tests in `src/`, with Vitest: in jsdom where they need a page, with `fake-indexeddb` for the browser database. |
| `npm run test:server` | `server/*.test.mjs` with Node's own test runner, one file at a time. Most of them start the real Notes server on free ports with temporary data, against a stand-in for Tidal (`server/testing/fake-tidal.mjs`) that answers as Tidal does for Notes' key, so they need nothing else checked out. |
| `npm run build` | The type check (`tsc --noEmit`) and the production build. |

GitHub runs both test suites and the build on every push and pull request, from `.github/workflows/checks.yml`, on Node 22 with a read-only token.

## Project structure

| Path | Contents |
| --- | --- |
| `index.html` | Vite's starting file for the page (the built one is `dist/index.html`) |
| `src/main.tsx`, `src/App.tsx` | The page's entry point and top level: the sidebar, the open note, dialogs, files and backups |
| `src/editor/` | The editor and toolbar, and its extensions: find and replace, key facts, equations, the word count, pages view and printing |
| `src/ink/` | Handwriting, free pictures, tidy shapes and the picture editor |
| `src/components/` | The sidebar and folder rows, menus and dialogs, the sign-in and waiting cards, the Tidal button and Studying? card, the summary panel, the Key facts page, the quick switcher and the keyboard shortcuts |
| `src/io/` | Word import and export, and reading PDFs |
| `src/lib/` | The browser database, pictures, the notes library, sync, accounts and signing out, the signed-out preview, Tidal, summaries, templates, the welcome note and helpers |
| `src/styles.css`, `src/fonts.css` | All styling, including dark mode and print; the bundled fonts |
| `public/` | Files copied into `dist/` as they are: the icons and `theme.js` |
| `dist/` | The built page, made by `npm run build` (git ignores it) |
| `vite.config.ts`, `tsconfig.json` | The build, the app manifest and service worker, the dev server's proxy and the page tests' settings; the type checks |
| `scripts/copy-pdfjs.mjs` | Copies the PDF reader's fonts and decoders into `public/pdfjs/` before each build and dev start |
| `scripts/make-icons.mjs` | Draws the PNG icons in `public/` (run by hand: `node scripts/make-icons.mjs`) |
| `server/server.mjs` | The server: the routes, the first start, pictures, summaries, the timer, and the page |
| `server/*.mjs` | Its parts: `config` (the settings), `http`, `auth` (sign-in through Tidal), `accounts` (accounts, grants and sessions), `store` (one account's notes), `migrate` (the first-start copy), `deleted` (deleted accounts), `tidal-client`, `tidal-sync` (folders and subjects), `tidal-inbound` and `note-blocks` (what Tidal may read), and `summary-ai` |
| `server/*.test.mjs`, `server/testing/` | The server's tests, and their stand-in for Tidal and helpers (not in the bundle) |
| `deploy/notes.service` | systemd unit |
| `deploy/notes-accounts.conf` | systemd drop-in for a unit from before this version (see [Installing the drop-in](#installing-the-drop-in)) |
| `.github/workflows/checks.yml` | The checks GitHub runs on every push and pull request |
| `docs/release-notes/` | The notes for each release |

## API overview

### Conventions

- Requests and replies are JSON, except pictures, which are sent as they are. An error is `{ "error": "<sentence>" }`, and an unexpected one is 500 `Something went wrong on the server.`
- A change (`POST`, `PUT`, `PATCH` or `DELETE`) sent from another site's page, with an `Origin` other than this server's own, is refused with 403 `Cross-site request refused.`
- Bodies are limited to 32 MB for a sync, 64 MB for a picture, 10 MB for a summary and 10,000 bytes for the timer. A larger one is 413, and one that is not valid JSON is 400.
- The routes marked *Approved* need a signed-in, approved account: without a session they answer 401 `Sign in first.`, and a waiting account gets 403 `Your account is waiting for approval.` The page names the account it is working for in `X-Notes-Account`; when that is not the session's account, the answer is 409 `account_changed` and nothing is read or written.

### Page API

| Route | Who | What it does |
| --- | --- | --- |
| `GET /api/status` | Anyone | `{ "folio": 2 }`: how the page recognises its server. |
| `GET /api/auth-options` | Anyone | `{ google }`: whether to offer Continue with Google, as Tidal says. |
| `GET /api/me` | Anyone | `{ account, tidalUrl }`: the signed-in account, or `null`, and Tidal's public address. |
| `POST /api/logout` | Anyone | Ends this device's session and clears the cookie. |
| `POST /api/sync` | Approved | `{ server, device, since, changes }`: stores this device's changes and answers with `{ id, seq, more, accepted, changes }`, everything changed since `since`. A different store id, or a `since` ahead of the server, is 409 `{ reset: true }`. |
| `GET`, `HEAD`, `PUT /api/asset/<id>` | Approved | One picture, by the first 40 hexadecimal characters of its SHA-256. A `PUT` stores it (201); one whose contents do not match the id is 422, and one over the account's picture limit 507. |
| `GET /api/storage` | Approved | `{ total, used, available }`: the disk for the admin, the picture limit for everyone else. |
| `GET /api/summary?note=<id>` | Approved | The note's kept summary, or 404. |
| `POST /api/summary?note=<id>&hash=<hash>&read=<n>&total=<n>` | Approved | `{ title, text, images }`: has Tidal make a summary, keeps it and answers `{ noteId, text, textHash, at, read, total }`. One at a time per server (429 while one is being made) and 30 an hour per account (429). |
| `GET /api/tidal` | Approved | Tidal's answer to `GET /internal/timer?app=notes`, passed on as it is: the timer, the daily goal, the Studying? settings, the subjects with their decks, the recent sessions, and the public addresses of Tidal, GetFlashed and, when linked, Blank. |
| `POST /api/tidal` | Approved | `{ action, notebookId, detail }`, passed on to Tidal's `POST /internal/timer`, where action is `start`, `pause`, `resume`, `stop`, `activity` or `snooze`. |

When Tidal ends the account's access during `/api/tidal` or `/api/summary`, the answer is 401 `Sign in first.` and the account's sessions end. When Tidal can't be reached, `/api/tidal` answers 502 `Tidal can’t be reached right now.`; when Tidal is not set up on the server, both answer 404 `Tidal is not set up on this server.`

### Browser routes

| Route | What it does |
| --- | --- |
| `GET /auth/start?via=password`, `google` or `signup` | Starts a sign-in through Tidal. |
| `GET /auth/callback?code&state` | Where Tidal sends the browser back. It sets `notes_session` and opens the page, or goes to `/?signin=failed`. |

### Internal API

For Tidal, from this machine only, with Notes' key (`Authorization: Bearer <TIDAL_APP_KEY>`) and the account in `X-Tidal-Account`. A request from any address but this machine's own, or one that came through the tunnel (it carries `cf-connecting-ip`), is 403 `Internal routes are not open from outside.`; with no key set the routes answer 503, with a wrong or missing key 401 `Wrong key.`, and with an account that is not a UUID 400. They read, and never write.

| Route | What it does |
| --- | --- |
| `GET /internal/tidal/notes` | `{ notes: [{ id, title, notebookId, notebook, updatedAt, headings }] }`: the account's notes whose folders lead up to a subject, not in the Trash or in Templates, newest first, at most 2000, with their titles and headings only. `notebookId` is the subject's folder. |
| `GET /internal/tidal/notes/<id>` | `{ note: { id, title, notebookId, updatedAt, blocks } }`: one such note as blocks of headings, paragraphs, bullets and pictures. Each block's text is cut at 4000 characters, a note gives at most 2000 blocks, and at most 40 pictures (PNG, JPEG, GIF or WebP) up to 12 MB in all; pictures from other sites are left out. |

## Security and privacy

- **No passwords.** Notes keeps none: people sign in through Tidal.
- **Tokens.** A session token is 32 random bytes that exist only in the browser's cookie; the server keeps a SHA-256 hash of it, so a copy of `sessions.json` cannot be used to sign in, and every sign-in makes a new one. The sign-in itself uses PKCE and a random state, held in a cookie signed with HMAC-SHA256 under `flow-key` and used once. Tidal's key is compared in constant time.
- **Grants.** Each account's Tidal grant is kept in `accounts.json`, mode 600, and sent only to Tidal.
- **Cookies** (`notes_session` and `notes_flow`) are `HttpOnly` and `SameSite=Lax`, with no `Domain`, and `Secure` when the request came over HTTPS.
- **Headers.** Every reply carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`, and the page is served with the Content Security Policy `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`. `'wasm-unsafe-eval'` lets the PDF reader run its image decoders, and does not allow ordinary `eval`.
- **Requests.** Changes must come from the page's own origin, every request body has a size limit, and summaries (one at a time, 30 an hour per account) and sign-in starts (30 per address in 15 minutes) are rate limited. The limits are kept in memory, so a restart resets them.
- **Network.** Notes sits behind the tunnel, which provides HTTPS, and with `HOST=127.0.0.1` nothing on the network can reach it directly. `/internal/tidal/` answers only connections from this machine that did not come through the tunnel, and needs Notes' key. The visitor's address from the tunnel (`cf-connecting-ip`) is trusted only on a connection from this machine.
- **Accounts kept apart.** An account's notes are a folder of their own, named by its Tidal id, which is checked as a lowercase UUID, and taken from the session, never from the request. A note's file is named by a hash of its id, and a picture by the hash of its contents, checked when it arrives. In the browser each account has its own databases, opened only after the server has said who is signed in.
- **On the server.** The service runs as its own system user with `NoNewPrivileges`; the data folders are mode 700, the files mode 600, and `/etc/notes.env` readable by root only.
- **Privacy.** Nothing from a note, a picture or a summary is written to the log. Tidal is sent the names and colours of an account's folders, to keep the subjects in step; the open note's title when Notes starts the timer; and, for a summary, the note's title, text and pictures, which Tidal sends to Anthropic with the account's own key. Tidal can read an account's notes in subject folders, to pass them on to Blank. The signed-out preview opens no account's notes.

## Versioning

Notes follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The current version is **1.0.0**, as `package.json` says. Every release is recorded in [CHANGELOG.md](CHANGELOG.md), and each release's notes are in [`docs/release-notes/`](docs/release-notes/).

## Licence

Notes is released under the [MIT Licence](LICENSE): use it, change it and share it, as long as the copyright notice stays with it. The packages it is built with keep their own licences.
