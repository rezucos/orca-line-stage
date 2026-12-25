// Colours of the code: VS Code's grammars and its Dark Modern and Light Modern themes.
import { monaco } from '../vendor/monaco.js'
import { createHighlighterCore, createJavaScriptRegexEngine, darkPlus, grammars, lightPlus, shikiToMonaco } from '../vendor/highlighting.js'

const darkModern = {
  ...darkPlus,
  name: 'dark-modern',
  colors: {
    ...darkPlus.colors,
    'editor.background': '#1e1e1e',
    'editor.foreground': '#cccccc',
    'editorLineNumber.foreground': '#6e7681',
    'editorLineNumber.activeForeground': '#cccccc',
    'diffEditor.insertedLineBackground': '#9bb95533',
    'diffEditor.insertedTextBackground': '#9ccc2c33',
    'diffEditor.removedLineBackground': '#ff000033',
    'diffEditor.removedTextBackground': '#ff000033',
    'diffEditor.diagonalFill': '#cccccc33',
  },
}

const lightModern = {
  ...lightPlus,
  name: 'light-modern',
  colors: {
    ...lightPlus.colors,
    'editor.background': '#ffffff',
    'editor.foreground': '#3b3b3b',
    'editorLineNumber.foreground': '#6e7681',
    'editorLineNumber.activeForeground': '#171184',
    'diffEditor.insertedLineBackground': '#9bb95533',
    'diffEditor.insertedTextBackground': '#9ccc2c40',
    'diffEditor.removedLineBackground': '#ff000033',
    'diffEditor.removedTextBackground': '#ff000033',
    'diffEditor.diagonalFill': '#22222233',
  },
}

export async function setUpHighlighting() {
  const highlighter = await createHighlighterCore({
    engine: createJavaScriptRegexEngine({ forgiving: true }),
    langs: Object.values(grammars),
    themes: [darkModern, lightModern],
  })
  for (const id of Object.keys(grammars)) monaco.languages.register({ id })
  shikiToMonaco(highlighter, monaco)
  followOrcaTheme()
}

/** Orca marks the page with the class `light` or `dark`. */
export function followOrcaTheme() {
  const isLight = document.documentElement.classList.contains('light')
  monaco.editor.setTheme(isLight ? 'light-modern' : 'dark-modern')
}
