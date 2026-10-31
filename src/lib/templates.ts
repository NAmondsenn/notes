import type { NewNote } from './library'
import type { NoteMeta, Notebook, Paper } from './types'
import { htmlToText } from './util'

export interface Template {
  id: string
  name: string
  /** One line saying what it is for. */
  hint: string
  /** The note's starting text. "{date}" becomes today's date. */
  html: string
  paper?: Paper
}

const task = '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul>'
const bullet = '<ul><li><p></p></li></ul>'
const numbered = '<ol><li><p></p></li></ol>'
const lines = (n: number) => '<p></p>'.repeat(n)
const row = (cells: string[], tag = 'td', width?: number) =>
  `<tr>${cells.map((c, i) => `<${tag}${width && i === 0 ? ` colwidth="${width}"` : ''}><p>${c}</p></${tag}>`).join('')}</tr>`

export const TEMPLATES: Template[] = [
  {
    id: 'lecture',
    name: 'Lecture notes',
    hint: 'Key ideas, notes, questions and a summary',
    html:
      '<p><strong>Course:</strong> </p><p><strong>Date:</strong> {date}</p>' +
      `<h2>Key ideas</h2>${bullet}<h2>Notes</h2><p></p>` +
      `<h2>Questions to follow up</h2>${task}<h2>Summary</h2><p></p>`,
  },
  {
    id: 'cornell',
    name: 'Cornell notes',
    hint: 'Cues on the left, notes on the right, summary below',
    html:
      '<p><strong>Topic:</strong> </p><p><strong>Date:</strong> {date}</p>' +
      `<table><tbody>${row(['Cues and questions', 'Notes'], 'th', 190)}` +
      `<tr><td colwidth="190">${lines(8)}</td><td>${lines(8)}</td></tr></tbody></table>` +
      '<h2>Summary</h2><p></p>',
  },
  {
    id: 'revision',
    name: 'Revision sheet',
    hint: 'Definitions, key facts, mistakes to avoid, practice questions',
    html:
      '<p><strong>Topic:</strong> </p>' +
      `<h2>Definitions</h2><table><tbody>${row(['Term', 'Meaning'], 'th', 190)}${row(['', ''], 'td', 190).repeat(4)}</tbody></table>` +
      `<h2>Key facts and formulas</h2>${bullet}<h2>Worked example</h2><p></p>` +
      `<h2>Mistakes to avoid</h2>${bullet}<h2>Practice questions</h2>${task}`,
  },
  {
    id: 'reading',
    name: 'Reading notes',
    hint: 'A source, its main points, quotes and your own thoughts',
    html:
      `<table><tbody>${[['Title', ''], ['Author', ''], ['Year', ''], ['Pages', '']].map((r) => row(r, 'td', 130)).join('')}</tbody></table>` +
      `<h2>Summary</h2><p></p><h2>Main points</h2>${bullet}` +
      '<h2>Quotes</h2><blockquote><p></p></blockquote><p>Page: </p>' +
      `<h2>My thoughts</h2><p></p><h2>Questions</h2>${bullet}`,
  },
  {
    id: 'essay',
    name: 'Essay plan',
    hint: 'Question, argument and a paragraph-by-paragraph plan',
    html:
      '<h2>Question</h2><p></p><h2>My argument</h2><blockquote><p></p></blockquote>' +
      `<h2>Plan</h2><table><tbody>${row(['Paragraph', 'Point', 'Evidence', 'Why it matters'], 'th', 110)}` +
      `${['Introduction', '1', '2', '3', 'Conclusion'].map((label) => row([label, '', '', ''], 'td', 110)).join('')}</tbody></table>` +
      `<h2>Counter-arguments</h2>${bullet}<h2>Sources</h2>${numbered}`,
  },
  {
    id: 'lab',
    name: 'Lab report',
    hint: 'Aim, method, results and conclusion',
    html:
      '<p><strong>Date:</strong> {date}</p><h2>Aim</h2><p></p><h2>Hypothesis</h2><p></p>' +
      `<h2>Equipment</h2>${bullet}<h2>Method</h2>${numbered}` +
      `<h2>Results</h2><table><tbody>${row(['Measurement', 'Trial 1', 'Trial 2', 'Average'], 'th')}${row(['', '', '', '']).repeat(3)}</tbody></table>` +
      '<h2>Analysis</h2><p></p><h2>Conclusion</h2><p></p><h2>What I would change</h2><p></p>',
  },
  {
    id: 'week',
    name: 'Weekly plan',
    hint: 'Classes and tasks for each day, and what is due',
    html:
      '<p><strong>Week of:</strong> {date}</p>' +
      `<table><tbody>${row(['Day', 'Classes', 'To do'], 'th', 110)}` +
      `${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Weekend'].map((day) => row([day, '', ''], 'td', 110)).join('')}</tbody></table>` +
      `<h2>Due this week</h2>${task}<h2>Notes</h2><p></p>`,
  },
  {
    id: 'meeting',
    name: 'Group meeting',
    hint: 'Agenda, decisions and who is doing what',
    html:
      '<p><strong>Date:</strong> {date}</p><p><strong>Who was there:</strong> </p>' +
      `<h2>Agenda</h2>${numbered}<h2>Notes</h2><p></p><h2>Decisions</h2>${bullet}<h2>Actions</h2>${task}`,
  },
  {
    id: 'lined',
    name: 'Lined paper',
    hint: 'An empty ruled page for handwriting',
    html: '',
    paper: 'lined',
  },
  {
    id: 'grid',
    name: 'Graph paper',
    hint: 'An empty squared page for diagrams and sums',
    html: '',
    paper: 'grid',
  },
]

/** Notes kept in a notebook with this name are offered as templates of your own. */
export const TEMPLATES_NOTEBOOK = 'Templates'

/** A subfolder with this name is an ordinary folder inside a subject, so only a top-level folder counts. */
export const isTemplatesFolder = (nb: Notebook) => !nb.parentId && nb.name.trim().toLowerCase() === TEMPLATES_NOTEBOOK.toLowerCase()

export function templatesNotebook(notebooks: Notebook[]): Notebook | undefined {
  return notebooks.find(isTemplatesFolder)
}

/** The user's own templates: the notes in their Templates notebook. */
export function ownTemplates(notebooks: Notebook[], notes: NoteMeta[]): NoteMeta[] {
  const home = templatesNotebook(notebooks)
  if (!home) return []
  return notes
    .filter((n) => n.notebookId === home.id && n.trashedAt == null)
    .sort((a, b) => (a.title || 'Untitled').localeCompare(b.title || 'Untitled', undefined, { numeric: true }))
}

/** What a new note made from a built-in template starts with. */
export function fromTemplate(template: Template): NewNote {
  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const html = template.html.replace(/\{date\}/g, date)
  return { title: '', content: html, text: htmlToText(html), paper: template.paper }
}
