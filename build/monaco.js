// Becomes vendor/monaco.js: the editor of VS Code and the parts of it the diff tab needs.
// Its files are imported by path, because the package does not offer single features by name.
import './node_modules/monaco-editor/esm/vs/editor/browser/coreCommands.js'
import './node_modules/monaco-editor/esm/vs/editor/browser/widget/diffEditor/diffEditor.contribution.js'
import './node_modules/monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js'
import './node_modules/monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard.js'
import './node_modules/monaco-editor/esm/vs/editor/contrib/contextmenu/browser/contextmenu.js'
import './node_modules/monaco-editor/esm/vs/editor/contrib/find/browser/findController.js'
import './node_modules/monaco-editor/esm/vs/editor/contrib/multicursor/browser/multicursor.js' // marks other places with the selected text
import './node_modules/monaco-editor/esm/vs/editor/contrib/wordOperations/browser/wordOperations.js'
import './node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css'

export * as monaco from './node_modules/monaco-editor/esm/vs/editor/editor.api.js'
export { StandaloneServices } from './node_modules/monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
export { linesDiffComputers } from './node_modules/monaco-editor/esm/vs/editor/common/diff/linesDiffComputers.js'
export { DetailedLineRangeMapping, RangeMapping } from './node_modules/monaco-editor/esm/vs/editor/common/diff/rangeMapping.js'
export { LineRange } from './node_modules/monaco-editor/esm/vs/editor/common/core/ranges/lineRange.js'
