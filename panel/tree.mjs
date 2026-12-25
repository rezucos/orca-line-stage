/**
 * Puts a flat list of files into folders. A folder is { name, path, folders, files, fileCount }, and
 * the answer is the top one. Folders and files are sorted by name.
 */
export function buildTree(files) {
  const top = newFolder('', '')

  for (const file of files) {
    const parts = file.path.split('/').filter((part) => part !== '') // a nested repository is "name/"
    const name = parts.pop()

    let folder = top
    folder.fileCount++
    for (const part of parts) {
      folder = openFolder(folder, part)
      folder.fileCount++
    }
    folder.files.push({ ...file, name })
  }

  return tidy(top)
}

function newFolder(name, path) {
  return { name, path, folders: [], files: [], fileCount: 0 }
}

function openFolder(parent, name) {
  let folder = parent.folders.find((child) => child.name === name)
  if (!folder) {
    folder = newFolder(name, parent.path ? `${parent.path}/${name}` : name)
    parent.folders.push(folder)
  }
  return folder
}

function tidy(folder) {
  const byName = (a, b) => a.name.localeCompare(b.name)
  folder.folders = folder.folders.map(joinWithOnlyChild).map(tidy).sort(byName)
  folder.files.sort(byName)
  return folder
}

/** A folder with nothing but one folder inside becomes one row: "src/app". */
function joinWithOnlyChild(folder) {
  const hasOnlyOneFolder = folder.files.length === 0 && folder.folders.length === 1
  if (!hasOnlyOneFolder) return folder

  const child = folder.folders[0]
  return joinWithOnlyChild({ ...child, name: `${folder.name}/${child.name}` })
}
