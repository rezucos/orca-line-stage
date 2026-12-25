// Which language a file is in, by its name. The languages are the ones in build/highlighting.js.

const LANGUAGE_FILES = {
  bat: ['.bat', '.cmd'],
  cpp: ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp'],
  csharp: ['.cs', '.csx'],
  css: ['.css'],
  docker: ['.dockerfile', 'dockerfile'],
  dotenv: ['.env'],
  html: ['.html', '.htm', '.vue', '.cshtml'],
  ini: ['.ini', '.conf', '.cfg', '.properties', '.editorconfig', '.gitconfig', '.npmrc'],
  javascript: ['.js', '.mjs', '.cjs'],
  json: ['.json', '.webmanifest'],
  jsonc: ['.jsonc', 'tsconfig.json', 'jsconfig.json'],
  jsx: ['.jsx'],
  kotlin: ['.kt', '.kts'],
  markdown: ['.md', '.markdown'],
  powershell: ['.ps1', '.psm1', '.psd1'],
  proto: ['.proto'],
  python: ['.py'],
  rust: ['.rs'],
  scss: ['.scss'],
  shellscript: ['.sh', '.bash', '.zsh', '.bashrc', '.zshrc'],
  sql: ['.sql'],
  terraform: ['.tf', '.tfvars'],
  toml: ['.toml'],
  tsx: ['.tsx'],
  typescript: ['.ts', '.mts', '.cts'],
  xml: ['.xml', '.xaml', '.svg', '.config', '.props', '.targets', '.csproj', '.fsproj', '.vcxproj', '.resx', '.slnx', '.nuspec'],
  yaml: ['.yml', '.yaml'],
}

const languageByEnding = new Map()
for (const [language, endings] of Object.entries(LANGUAGE_FILES)) {
  for (const ending of endings) languageByEnding.set(ending, language)
}

export function languageOf(path) {
  const name = path.split('/').at(-1).toLowerCase()
  const extension = name.slice(name.lastIndexOf('.'))
  return languageByEnding.get(name) ?? languageByEnding.get(extension) ?? 'plaintext'
}
