# Changelog

All notable changes to Notes are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-19

The first stable version of Notes: a self-hosted word processor for organised notes that runs in any browser, installs as an app and works offline, and one of four study apps around Tidal. It replaces the earlier single-password Notes, whose notes it copies into the admin's account on its first start.

### Added

#### Notes and folders

- Folders inside folders, in eight colours, moved by dragging or with Move to folder…; deleting a folder moves its notes to the Trash.
- Search across titles, text and tags (`#tag` for a tag), a quick switcher (Ctrl+O), pinned notes, tags, and three sort orders.
- Ten templates, from lecture notes to graph paper, and templates of your own in a Templates folder.
- The Trash, with Restore, Delete forever and Empty Trash.
- New notes that are stored only once something is written in them.

#### Writing

- Text styles (Normal text, three headings, Quote and Code block), eleven fonts (six bundled for offline use), and sizes from 8 to 72 points or any size to one decimal place.
- Bold, italic, underline, strikethrough, superscript, subscript and inline code; 32 text colours, 16 highlights and a colour wheel.
- Alignment, the title included; bulleted, numbered and nested checklists; links; tables; and divider lines.
- Equations in LaTeX, drawn with KaTeX, typed as `$x^2$` or made in an editor with buttons for common symbols.
- Find and replace, a word count for the note and the selection, an outline of the headings, and plain, lined, squared or dotted paper.
- Keyboard shortcuts for text, paragraphs, notes, drawing and pictures, listed in the app.

#### Handwriting and pictures

- A pen, highlighter, eraser and lasso, for a stylus or a finger, with strokes tidied into lines, boxes, triangles, arrows, zigzags, circles and ovals.
- Pictures in the text, or free on the page in front of the text, behind it or with the text wrapping round them, with snapping guides and nudging.
- A picture editor with Crop, Draw, Text and Erase.
- Handwriting and free pictures anchored to the paragraph beside them, keeping a full page's layout on every device.

#### PDFs, Word files and printing

- PDFs and slides inserted as one picture per page, up to 400 pages, ready to write on.
- Opening `.docx`, `.pdf`, `.txt` and `.md` files as new notes, several at once.
- Saving any note as a Word file (A4, 2.54 cm margins).
- Pages view: A4 sheets with Word's margins and a page count, and a page zoom from 50% to 200%.
- Printing and saving as PDF with the same sheets as pages view.

#### Key facts

- Key facts: terms, facts and pictures marked in a note, with a dot in the margin and a strip beside the scroll bar.
- A Key facts page for each subject, gathering every key fact from its notes, which can be printed.

#### Sync and offline use

- A full copy of each account's notes on every device, in the browser, working offline, with an installable app.
- Sync through the Notes server, keeping both versions when a note was changed on two devices.
- Pictures stored and sent once each, apart from the text.
- Backups of all notes in one file, restored by merging.
- New versions that take over without interrupting anyone.

#### Accounts

- Sign-in through Tidal (with Google when Tidal offers it), using PKCE and a per-account grant, with no passwords in Notes.
- New accounts approved in Tidal, with a waiting card until then.
- Each account's notes kept apart, on the server and in the browser.
- Signing out that sends unsent changes first, and keeps them for the same account after a sign-out it did not choose.
- A signed-out preview of the real app, in a browser database that lasts one page load.
- A deleted account's notes removed seven days after Tidal deletes it.

#### Tidal

- Top-level folders kept in step with Tidal's subjects, both ways.
- Tidal's study timer in the top bar, with today's study against the goal and the last five sessions, and the Studying? card.
- AI summaries made by Tidal on the account's own key, reading pictures and handwriting too, kept with the note and marked when out of date.
- A Flashcards row and Test me on this, opening the links Tidal gives.
- Read-only routes from which Tidal passes notes on to Blank, open only to this machine.

#### Interface

- Phone and desktop layouts, and a larger page on wide screens.
- Match device, Light and Dark themes, and nine accent colours or any from a wheel.

#### Operations

- A Node server with no dependencies, keeping each account's notes as plain files.
- A systemd unit, and a drop-in for units from before this version.
- A first-start copy of the single-password Notes' store into the admin's account, checked against the originals before use.
- `npm run bundle`, which packs the built page and the server into one file to copy to a server.
- Page and server test suites, run by GitHub Actions with the build on every push and pull request.

#### Security

- Session tokens kept only as SHA-256 hashes, sign-in state in a signed cookie, and constant-time key checks.
- Security headers on every reply, a Content Security Policy on the page, and same-origin checks on every change.
- Rate limits on sign-in starts and summaries, and a size limit on every request.
- Internal routes refused to anything but this machine.

### Removed

- The shared password (`NOTES_PASSWORD`): Notes signs in through Tidal.
- `TIDAL_SYNC_KEY`: Notes talks to Tidal with its own key, `TIDAL_APP_KEY`.
- Notes' own AI settings (`ANTHROPIC_API_KEY`, `ANTHROPIC_API_URL`, `NOTES_SUMMARY_MODEL` and `NOTES_SUMMARY_TIMEOUT_MS`) and the earlier summary settings (`FLASHCARDS_URL`, `FLASHCARDS_TIMEOUT_MS` and `FLASHCARDS_UPLOAD_TIMEOUT_MS`): Tidal makes the summaries.

[1.0.0]: docs/release-notes/v1.0.0.md
