// Becomes vendor/highlighting.js: Shiki, which colours code with VS Code's own grammars and themes.
// To add a language, add it here and in editor/languages.mjs, then run build/build.sh.
import bat from '@shikijs/langs/bat'
import cpp from '@shikijs/langs/cpp'
import csharp from '@shikijs/langs/csharp'
import css from '@shikijs/langs/css'
import docker from '@shikijs/langs/docker'
import dotenv from '@shikijs/langs/dotenv'
import html from '@shikijs/langs/html'
import ini from '@shikijs/langs/ini'
import javascript from '@shikijs/langs/javascript'
import json from '@shikijs/langs/json'
import jsonc from '@shikijs/langs/jsonc'
import jsx from '@shikijs/langs/jsx'
import kotlin from '@shikijs/langs/kotlin'
import markdown from '@shikijs/langs/markdown'
import powershell from '@shikijs/langs/powershell'
import proto from '@shikijs/langs/proto'
import python from '@shikijs/langs/python'
import rust from '@shikijs/langs/rust'
import scss from '@shikijs/langs/scss'
import shellscript from '@shikijs/langs/shellscript'
import sql from '@shikijs/langs/sql'
import terraform from '@shikijs/langs/terraform'
import toml from '@shikijs/langs/toml'
import tsx from '@shikijs/langs/tsx'
import typescript from '@shikijs/langs/typescript'
import xml from '@shikijs/langs/xml'
import yaml from '@shikijs/langs/yaml'

export const grammars = {
  bat, cpp, csharp, css, docker, dotenv, html, ini, javascript, json, jsonc, jsx, kotlin, markdown,
  powershell, proto, python, rust, scss, shellscript, sql, terraform, toml, tsx, typescript, xml, yaml,
}

export { createHighlighterCore } from 'shiki/core'
export { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
export { shikiToMonaco } from '@shikijs/monaco'
export { default as darkPlus } from '@shikijs/themes/dark-plus'
export { default as lightPlus } from '@shikijs/themes/light-plus'
