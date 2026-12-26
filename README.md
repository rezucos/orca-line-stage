# Line Stage

Stage and unstage single lines in [Orca](https://onorca.dev), the way VS Code does it. And even better.

![A diff with a "+" beside each change, and the list of changed files](docs/screenshot.png)

Orca's Source Control stages whole files. Line Stage adds a diff tab where you pick exactly what goes
into the next commit: one change, a few selected lines, or a single line.

## Features

- **Stage a change** with the `+` beside it, or unstage it with `−`.
- **Stage selected lines**: select them and press the button that appears.
- **VS Code's diff view**, side by side or inline, with syntax highlighting for 27 languages.
- **Changed files as a tree**, split into Changes and Staged. Stage a file, a folder or everything at once.
- **Commits you have not pushed yet** are in a layer of their own below Staged, with their diffs.
- **Find what you select**: other places with the selected text are marked, and `Ctrl+F` searches for it.
- **Renamed files** are one row with `R`, and their diff shows only what has changed inside.
- **Pictures**: PNG and JPEG files are shown before and after the change. For SVG files, and XML files with SVG
  images inside, there is a preview button at the top.
- **New files too**: a file git does not track yet can be staged line by line.

## Install

You need Orca 1.4.300 or newer, and Git.

```sh
orca plugin install rezucos/orca-line-stage
```

Orca shows the access the plugin asks for and prints the command that approves it. Run that command to
finish the installation.

To update later, run `orca plugin update rezucos.line-stage`.

## Use

1. Open **Line Stage** in the right sidebar.
2. Click a file to open its diff.
3. Press `+` beside a change, or select lines and press the button beside the selection.

Open a file from **Staged** to unstage its lines in the same way.

| To | Do this |
| --- | --- |
| Select one line | Click its number |
| Go to the next or previous change | `Alt+F5` or `Shift+Alt+F5`, or the arrows at the top |
| Switch between side by side and inline | The view button at the top |
| Switch between code and pictures of an SVG or XML file | The preview button at the top |
| Stage or unstage the whole file | The last button at the top |

When a line was replaced, its old and new versions are staged together.

### Stage only some lines

Select the lines you want. Here two lines go into the commit and the debug output stays out of it:

![Two selected lines with a blue "+" beside them](docs/select-lines.png)

### Find text

Select a word to see where else it is used, and press `Ctrl+F` to go through all the places:

![The search field and the marked places in the code](docs/search.png)

### See pictures

A PNG or JPEG file is shown before and after the change:

![A banner before and after the change](docs/preview-image.png)

SVG files, and XML files with SVG images inside, open as code, so their lines can be staged as usual. The
preview button at the top shows the images:

![Two icons from an XML file, before and after the change](docs/preview-svg.png)

## Access and privacy

The plugin runs `git` on your computer with your user account. It sends nothing over the network. Staging
changes only Git's index, never your files.

To open its tab, it keeps a small `.line-stage` folder in the workspace. Git ignores that folder, and you can
delete it at any time.

## Limitations

- Only workspaces on this computer are supported, not SSH or WSL.
- Binary files can only be staged whole.
- Conflicts have to be resolved before a file can be staged by lines.

## Development

```sh
node --test test/*.test.mjs      # run the tests; some of them need Chrome
build/mutation.sh                # check the tests themselves with Stryker; needs npm
orca plugin install .            # install from this folder
build/build.sh                   # rebuild vendor/ after changing build/; needs npm
```

`src/` is the worker that runs Git, `panel/` is the sidebar and `editor/` is the diff tab. `vendor/` holds
[Monaco](https://github.com/microsoft/monaco-editor) and [Shiki](https://github.com/shikijs/shiki), built by
`build/build.sh`.

## License

[MIT](LICENSE). The licenses of Monaco and Shiki are in `vendor/`.
