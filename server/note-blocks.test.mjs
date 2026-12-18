// A note as plain blocks for Tidal (note-blocks.mjs). Run with: npm run test:server
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { noteBlocks, noteHeadings, withPictures, htmlToDoc, MAX_TEXT, MAX_IMAGES, MAX_IMAGE_BYTES, MAX_BLOCKS, MAX_HTML } from './note-blocks.mjs'

const doc = (...content) => ({ type: 'doc', content })
const text = (t, ...marks) => (marks.length ? { type: 'text', text: t, marks: marks.map((type) => ({ type })) } : { type: 'text', text: t })
const p = (...content) => ({ type: 'paragraph', content })
const h = (level, ...content) => ({ type: 'heading', attrs: { level }, content })
const li = (...content) => ({ type: 'listItem', content })
const task = (...content) => ({ type: 'taskItem', attrs: { checked: false }, content })
const ul = (...items) => ({ type: 'bulletList', content: items })
const ol = (...items) => ({ type: 'orderedList', attrs: { start: 1 }, content: items })
const tl = (...items) => ({ type: 'taskList', content: items })
const img = (src, attrs = {}) => ({ type: 'image', attrs: { src, alt: null, title: null, width: null, align: null, keyFact: null, ...attrs } })
const cell = (...content) => ({ type: 'tableCell', content })
const th = (...content) => ({ type: 'tableHeader', content })
const row = (...cells) => ({ type: 'tableRow', content: cells })

test('headings and paragraphs, in order, with plain text', () => {
  const blocks = noteBlocks(
    doc(
      h(1, text('Cells')),
      p(text('The '), text('nucleus', 'bold', 'italic'), text(' holds DNA.')),
      h(3, text('  Organelles  ')),
      p(text('Line one'), { type: 'hardBreak' }, text('line two')),
    ),
  )
  assert.deepEqual(blocks, [
    { type: 'heading', level: 1, text: 'Cells' },
    { type: 'para', text: 'The nucleus holds DNA.' },
    { type: 'heading', level: 3, text: 'Organelles' },
    { type: 'para', text: 'Line one line two' },
  ])
})

test('a heading level out of range is kept within 1 to 6', () => {
  assert.deepEqual(noteBlocks(doc({ type: 'heading', attrs: { level: 9 }, content: [text('A')] }, { type: 'heading', content: [text('B')] })), [
    { type: 'heading', level: 6, text: 'A' },
    { type: 'heading', level: 1, text: 'B' },
  ])
})

test('bullet, numbered and task lists become bullets with their depth', () => {
  const blocks = noteBlocks(
    doc(
      ul(li(p(text('One')), ul(li(p(text('One a')), ol(li(p(text('One a i'))))))), li(p(text('Two')))),
      ol(li(p(text('First')))),
      tl(task(p(text('Revise')), tl(task(p(text('Chapter 3')))))),
    ),
  )
  assert.deepEqual(blocks, [
    { type: 'bullet', text: 'One', depth: 0 },
    { type: 'bullet', text: 'One a', depth: 1 },
    { type: 'bullet', text: 'One a i', depth: 2 },
    { type: 'bullet', text: 'Two', depth: 0 },
    { type: 'bullet', text: 'First', depth: 0 },
    { type: 'bullet', text: 'Revise', depth: 0 },
    { type: 'bullet', text: 'Chapter 3', depth: 1 },
  ])
})

test('depth stops at 6, however deep the lists go', () => {
  let list = ul(li(p(text('d9'))))
  for (let d = 8; d >= 0; d--) list = ul(li(p(text(`d${d}`)), list))
  const depths = noteBlocks(doc(list)).map((b) => [b.text, b.depth])
  assert.deepEqual(depths.slice(0, 7), [0, 1, 2, 3, 4, 5, 6].map((d) => [`d${d}`, d]))
  assert.deepEqual(depths.slice(7), [['d7', 6], ['d8', 6], ['d9', 6]])
})

test('a list item with two lines is one bullet', () => {
  assert.deepEqual(noteBlocks(doc(ul(li(p(text('Mitosis')), p(text('makes two cells')))))), [
    { type: 'bullet', text: 'Mitosis makes two cells', depth: 0 },
  ])
})

test('quotes and code blocks become paras; code keeps its lines', () => {
  const blocks = noteBlocks(
    doc(
      { type: 'blockquote', content: [p(text('To be or not')), p(text('to be'))] },
      { type: 'codeBlock', attrs: { language: null }, content: [text('def f(x):\n    return x * 2\n\n')] },
      { type: 'mathBlock', attrs: { tex: 'E = mc^2' } },
      p(text('Area is '), { type: 'mathInline', attrs: { tex: '\\pi r^2' } }),
    ),
  )
  assert.deepEqual(blocks, [
    { type: 'para', text: 'To be or not' },
    { type: 'para', text: 'to be' },
    { type: 'para', text: 'def f(x):\n    return x * 2' },
    { type: 'para', text: 'E = mc^2' },
    { type: 'para', text: 'Area is \\pi r^2' },
  ])
})

test('a list inside a quote is still bullets', () => {
  assert.deepEqual(noteBlocks(doc({ type: 'blockquote', content: [ul(li(p(text('Quoted point'))))] })), [
    { type: 'bullet', text: 'Quoted point', depth: 0 },
  ])
})

test('a table is one para per row with cells joined by " | "', () => {
  const blocks = noteBlocks(
    doc({
      type: 'table',
      content: [
        row(th(p(text('Term'))), th(p(text('Meaning')))),
        row(cell(p(text('Osmosis'))), cell(p(text('Water moving')), p(text('across a membrane')))),
        row(cell(p()), cell(p())),
        row(cell(p(text('Diffusion', 'keyFact'))), cell(p())),
      ],
    }),
  )
  assert.deepEqual(blocks, [
    { type: 'para', text: 'Term | Meaning' },
    { type: 'para', text: 'Osmosis | Water moving across a membrane' },
    { type: 'para', text: 'Diffusion', keyFact: true },
  ])
})

test('a keyFact mark on any words makes the block a key fact; on a heading it is not kept', () => {
  const blocks = noteBlocks(
    doc(
      h(2, text('Big idea', 'keyFact')),
      p(text('The mitochondria is '), text('the powerhouse', 'keyFact', 'bold')),
      p(text('Nothing here', 'bold')),
      p(text(' ', 'keyFact'), text('Only a space was marked')),
      ul(li(p(text('Point'), text(' that matters', 'keyFact')))),
    ),
  )
  assert.deepEqual(blocks, [
    { type: 'heading', level: 2, text: 'Big idea' },
    { type: 'para', text: 'The mitochondria is the powerhouse', keyFact: true },
    { type: 'para', text: 'Nothing here' },
    { type: 'para', text: 'Only a space was marked' },
    { type: 'bullet', text: 'Point that matters', depth: 0, keyFact: true },
  ])
})

test('pictures keep their src, a caption from alt or title, and the keyFact attribute', () => {
  const id = 'a'.repeat(40)
  assert.deepEqual(noteBlocks(doc(img(`asset:${id}`, { alt: 'A cell', keyFact: true }), img('https://example.test/x.png', { title: 'From the web' }), img(''))), [
    { type: 'image', src: `asset:${id}`, caption: 'A cell', keyFact: true },
    { type: 'image', src: 'https://example.test/x.png', caption: 'From the web' },
  ])
})

test('empty blocks are dropped', () => {
  assert.deepEqual(noteBlocks(doc(p(), p(text('   ')), h(2), ul(li(p())), { type: 'horizontalRule' }, p(text('Kept')))), [{ type: 'para', text: 'Kept' }])
})

test('text over 4000 characters is cut', () => {
  const long = 'x'.repeat(MAX_TEXT + 500)
  const [para, bullet] = noteBlocks(doc(p(text(long)), ul(li(p(text(long))))))
  assert.equal(para.text.length, MAX_TEXT)
  assert.equal(bullet.text.length, MAX_TEXT)
  // Never half of a character made of two.
  const emoji = noteBlocks(doc(p(text('a'.repeat(MAX_TEXT - 1) + '\u{1F600}'))))[0].text
  assert.equal(emoji, 'a'.repeat(MAX_TEXT - 1))
})

test('anything that is not a note gives no blocks, and a shape nested absurdly deep does not throw', () => {
  for (const content of [null, undefined, 42, [], {}, { type: 'doc' }, { type: 'doc', content: 'nope' }, '']) assert.deepEqual(noteBlocks(content), [])
  let deep = p(text('bottom'))
  for (let n = 0; n < 5000; n++) deep = { type: 'blockquote', content: [deep] }
  assert.doesNotThrow(() => noteBlocks(doc(deep)))
})

test('headings are listed with their level and text', () => {
  assert.deepEqual(noteHeadings(doc(h(1, text('A')), p(text('x')), h(2, text('B')), h(2))), [
    { level: 1, text: 'A' },
    { level: 2, text: 'B' },
  ])
})

/* ---------- HTML ---------- */

test('an imported note held as HTML comes out the same way', () => {
  const html =
    '<h1>Cells &amp; tissues</h1><p>The <strong>nucleus</strong> holds&nbsp;DNA.</p>' +
    '<ul><li><p>One</p><ul><li>One a</li></ul></li><li>Two</li></ul>' +
    '<ol><li>First</li></ol>' +
    '<blockquote><p>Quoted</p></blockquote>' +
    '<pre><code>x = 1\ny = 2</code></pre>' +
    '<table><thead><tr><th>Term</th><th>Meaning</th></tr></thead><tbody><tr><td><p>Osmosis</p></td><td>Water</td></tr></tbody></table>' +
    '<p></p><h2>  </h2><p>Line<br>break</p>'
  assert.deepEqual(noteBlocks(html), [
    { type: 'heading', level: 1, text: 'Cells & tissues' },
    { type: 'para', text: 'The nucleus holds DNA.' },
    { type: 'bullet', text: 'One', depth: 0 },
    { type: 'bullet', text: 'One a', depth: 1 },
    { type: 'bullet', text: 'Two', depth: 0 },
    { type: 'bullet', text: 'First', depth: 0 },
    { type: 'para', text: 'Quoted' },
    { type: 'para', text: 'x = 1\ny = 2' },
    { type: 'para', text: 'Term | Meaning' },
    { type: 'para', text: 'Osmosis | Water' },
    { type: 'para', text: 'Line break' },
  ])
})

test('in HTML, bold is not a key fact, but the key fact span and attribute are', () => {
  const html = '<p><strong>Bold only</strong></p><p>A <span data-key-fact="" class="key-fact">fact</span></p><img src="asset:' + 'b'.repeat(40) + '" data-key-fact="" alt="Diagram">'
  assert.deepEqual(noteBlocks(html), [
    { type: 'para', text: 'Bold only' },
    { type: 'para', text: 'A fact', keyFact: true },
    { type: 'image', src: `asset:${'b'.repeat(40)}`, caption: 'Diagram', keyFact: true },
  ])
})

test('in HTML, a picture inside a paragraph splits it, and task lists, entities and stray markup are read', () => {
  const html =
    '<p>Before<img src="https://example.test/a.png">after</p>' +
    '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Task &#8211; one &#x41;</p></li></ul>' +
    '<script>alert("no")</script><style>p{}</style><!-- note -->' +
    '<div>Loose words <em>here</em></div><p>Unclosed<p>Second'
  assert.deepEqual(noteBlocks(html), [
    { type: 'para', text: 'Before' },
    { type: 'image', src: 'https://example.test/a.png' },
    { type: 'para', text: 'after' },
    { type: 'bullet', text: 'Task – one A', depth: 0 },
    { type: 'para', text: 'Loose words here' },
    { type: 'para', text: 'Unclosed' },
    { type: 'para', text: 'Second' },
  ])
})

test('htmlToDoc gives editor-shaped JSON', () => {
  assert.deepEqual(htmlToDoc('<h2>A</h2><p>b</p>'), {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
    ],
  })
})

/* ---------- Pictures ---------- */

function pictureFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-blocks-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const add = (bytes, type = 'image/png') => {
    const id = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 40)
    fs.writeFileSync(path.join(dir, id), bytes)
    if (type !== null) fs.writeFileSync(path.join(dir, `${id}.type`), type)
    return id
  }
  return { assetFile: (id) => path.join(dir, id), add }
}

test('asset pictures become data URLs from the picture store; other sites and missing pictures are dropped', async (t) => {
  const folder = pictureFolder(t)
  const png = folder.add(Buffer.from('png bytes'))
  const jpeg = folder.add(Buffer.from('jpeg bytes'), 'image/jpeg')
  const svg = folder.add(Buffer.from('<svg/>'), 'image/svg+xml')
  const untyped = folder.add(Buffer.from('no type'), null)
  const inline = `data:image/gif;base64,${Buffer.from('gif').toString('base64')}`
  const blocks = noteBlocks(
    doc(
      p(text('Before')),
      img(`asset:${png}`, { alt: 'Cell', keyFact: true }),
      img(`asset:${jpeg}`),
      img(`asset:${svg}`),
      img(`asset:${untyped}`),
      img(`asset:${'c'.repeat(40)}`),
      img('https://example.test/x.png'),
      img('asset:../../etc/passwd'),
      img(inline),
      img('data:image/svg+xml;base64,PHN2Zy8+'),
      p(text('After')),
    ),
  )
  assert.deepEqual(await withPictures(blocks, { assetFile: folder.assetFile }), [
    { type: 'para', text: 'Before' },
    { type: 'image', src: `data:image/png;base64,${Buffer.from('png bytes').toString('base64')}`, caption: 'Cell', keyFact: true },
    { type: 'image', src: `data:image/jpeg;base64,${Buffer.from('jpeg bytes').toString('base64')}` },
    { type: 'image', src: inline },
    { type: 'para', text: 'After' },
  ])
})

test('at most 40 pictures a note; the rest are dropped', async (t) => {
  const folder = pictureFolder(t)
  const ids = Array.from({ length: MAX_IMAGES + 5 }, (_, n) => folder.add(Buffer.from(`picture ${n}`)))
  const out = await withPictures(noteBlocks(doc(...ids.map((id) => img(`asset:${id}`)), p(text('End')))), { assetFile: folder.assetFile })
  assert.equal(out.filter((b) => b.type === 'image').length, MAX_IMAGES)
  assert.equal(out.at(-1).text, 'End')
  assert.equal(out[MAX_IMAGES - 1].src, `data:image/png;base64,${Buffer.from(`picture ${MAX_IMAGES - 1}`).toString('base64')}`)
})

test('at most 12 MB of pictures a note; one that does not fit is dropped and a smaller one after it still fits', async (t) => {
  assert.equal(MAX_IMAGE_BYTES, 12 * 1024 * 1024)
  const folder = pictureFolder(t)
  const big = folder.add(crypto.randomBytes(7 * 1024 * 1024))
  const second = folder.add(crypto.randomBytes(6 * 1024 * 1024))
  const small = folder.add(crypto.randomBytes(1024))
  const out = await withPictures(noteBlocks(doc(img(`asset:${big}`), img(`asset:${second}`), img(`asset:${small}`))), { assetFile: folder.assetFile })
  assert.equal(out.length, 2)
  assert.equal(Buffer.from(out[0].src.split(',')[1], 'base64').length, 7 * 1024 * 1024)
  assert.equal(Buffer.from(out[1].src.split(',')[1], 'base64').length, 1024)
})

test('an HTML note with an asset picture gets its data URL too', async (t) => {
  const folder = pictureFolder(t)
  const id = folder.add(Buffer.from('webp'), 'image/webp')
  const out = await withPictures(noteBlocks(`<p>See</p><p><img src="asset:${id}"></p>`), { assetFile: folder.assetFile })
  assert.deepEqual(out, [
    { type: 'para', text: 'See' },
    { type: 'image', src: `data:image/webp;base64,${Buffer.from('webp').toString('base64')}` },
  ])
})

/* ---------- Fix round: limits ---------- */

test('a note is cut at 2000 blocks, and headings past that are not listed', () => {
  assert.equal(MAX_BLOCKS, 2000)
  const content = doc(...Array.from({ length: 2500 }, (_, n) => p(text(`line ${n}`))), h(2, text('Too late')))
  const blocks = noteBlocks(content)
  assert.equal(blocks.length, MAX_BLOCKS)
  assert.equal(blocks.at(-1).text, 'line 1999')
  assert.deepEqual(noteHeadings(content), [])
  // Bullets and table rows count too.
  const list = noteBlocks(doc(ul(...Array.from({ length: 2100 }, (_, n) => li(p(text(`b${n}`)))))))
  assert.equal(list.length, MAX_BLOCKS)
  const html = noteBlocks('<p>x</p>'.repeat(3000))
  assert.equal(html.length, MAX_BLOCKS)
})

test('an empty or unreadable picture is never sent', async (t) => {
  const folder = pictureFolder(t)
  const empty = folder.add(Buffer.alloc(0))
  const blocks = noteBlocks(
    doc(img('data:image/png;base64,'), img('data:image/png;base64,='), img('data:image/png;base64,A'), img('data:image/png;base64,!!!!'), img(`asset:${empty}`), p(text('Kept'))),
  )
  assert.deepEqual(await withPictures(blocks, { assetFile: folder.assetFile }), [{ type: 'para', text: 'Kept' }])
})

/* ---------- Fix round: HTML that would be slow to read ---------- */

/** Runs `fn`, and fails if it took longer than `ms` (a reader that slows down with the square of the length takes minutes here). */
function within(ms, fn) {
  const start = process.hrtime.bigint()
  const result = fn()
  const took = Number(process.hrtime.bigint() - start) / 1e6
  assert.ok(took < ms, `took ${Math.round(took)} ms, more than ${ms} ms`)
  return result
}

test('tags that never close are read in time that grows with the length, not its square', () => {
  const floods = {
    'unclosed tags': '<p>' + '<a '.repeat(400_000),
    'unclosed tags with names': '<p>' + '<a b c=d '.repeat(150_000),
    'unclosed double quotes': '<p>' + '<a x="'.repeat(200_000),
    'unclosed single quotes': '<p>' + "<a x='".repeat(200_000),
    'unclosed closing tags': '</a  '.repeat(250_000),
    'unclosed declarations': '<!x'.repeat(400_000),
    'unclosed comments': 'x<!--'.repeat(250_000),
    'bare "<"': '< '.repeat(600_000),
  }
  for (const [name, html] of Object.entries(floods)) {
    assert.ok(html.length > 1_000_000, name)
    within(3000, () => noteBlocks(html))
  }
})

test('many skipped elements (pictures drawn in svg, styles, scripts) do not slow the read', () => {
  const n = 100_000
  const floods = {
    svg: '<p>x</p>'.repeat(n) + '<svg><path d="M0 0"/></svg>'.repeat(n),
    style: '<p>x</p>'.repeat(n) + '<STYLE>p{}</STYLE>'.repeat(n),
    script: '<script>1</script><p>x</p>'.repeat(n),
    'unclosed svg': '<p>x</p>' + '<svg>'.repeat(n * 3),
    'unclosed script': '<script>' + '<p>x</p>'.repeat(n * 2),
  }
  for (const [name, html] of Object.entries(floods)) {
    const blocks = within(3000, () => noteBlocks(html))
    assert.ok(blocks.every((b) => b.text === 'x'), name)
  }
  assert.deepEqual(noteBlocks('<p>a</p><svg><text>hidden</text></SVG ><p>b</p>'), [
    { type: 'para', text: 'a' },
    { type: 'para', text: 'b' },
  ])
})

test('elements nested very deep, or closed many times, are read quickly', () => {
  within(3000, () => noteBlocks('<section>'.repeat(200_000) + '<p>deep</p>' + '</p>'.repeat(200_000)))
  within(3000, () => noteBlocks('<div>'.repeat(200_000) + 'x' + '</span>'.repeat(200_000)))
  within(3000, () => noteBlocks('<ul><li>'.repeat(100_000)))
})

test('only the first 2 MB of an HTML note are read, ending at a whole tag', () => {
  assert.equal(MAX_HTML, 2 * 1024 * 1024)
  const before = '<h1>Start</h1><p>' + 'x'.repeat(MAX_HTML) + '</p>'
  const blocks = within(3000, () => noteBlocks(before + '<h2>After the cut</h2>'))
  assert.equal(blocks[0].text, 'Start')
  assert.equal(blocks.some((b) => b.text === 'After the cut'), false)
  assert.ok(blocks.every((b) => !b.text.includes('<')))
  // A short note keeps its end.
  assert.equal(noteBlocks('<p>a</p><h2>End</h2>').at(-1).text, 'End')
})

test('an attribute holding "<" no longer reads as a tag, and real pictures and links still do', () => {
  assert.deepEqual(noteBlocks('<p>a</p><img src="https://x.test/a.png" alt="a<b"><p>b</p>').map((b) => b.type), ['para', 'para', 'para'])
  assert.deepEqual(noteBlocks(`<p>See <a href="https://x.test/?a=1&amp;b=2">this</a></p><img src="asset:${'d'.repeat(40)}" alt='Two "words"'>`), [
    { type: 'para', text: 'See this' },
    { type: 'image', src: `asset:${'d'.repeat(40)}`, caption: 'Two "words"' },
  ])
})
