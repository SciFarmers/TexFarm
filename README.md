# TexFarm

A smart LaTeX editor for papers on your own computer, with tracked changes, comments, a built-in terminal for native AI assistants and quick literature lookup, built for macOS and Windows.
Write on the left, read the PDF on the right, and jump between the two.

The SciFarmers team builds this app for its own papers.
We share it so that everyone can use it and help to improve it.
Issues are welcome, but we give no promise of support. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you send code.

![TexFarm with a short paper: files, text and PDF](docs/images/write.png)

**[How to use TexFarm](docs/guide.md)**: a short guide with pictures.
The app has the same guide as a LaTeX project. Click **Open the guide**, build it, and try everything in it.

## What it does

| Part | What you get |
|---|---|
| Flowing text | Hard-wrapped paragraphs fill the pane at any width. The file keeps its line breaks, so git diffs stay small. |
| Source and Visual | Visual mode draws headings, figures and tables with their numbers from the PDF, bold, math, citations and number macros. Type into bold words, headings and table cells as they look. A tick under **Visual** shows the code at the cursor. Align the text left, center or justified; the file does not change. |
| PDF | Build with ⌘Enter. Double-click the PDF to jump to the source, and press ⌘J to go the other way. |
| Tabs | Text, images, PDFs and `.csv` or `.tsv` tables open next to each other. They are still there next time. |
| Look up papers | Click a citation to see the paper and its abstract, and open it by DOI or in Google Scholar. ⌘-click goes to Google Scholar at once. Click a reference to see the section, figure, table or equation. Both work in the PDF too. |
| Completion | Citation keys (search by first author or title), labels, macros and file names. |
| Errors | A list of errors and warnings. Click one to go to its line. **Repair the errors** looks for repairs, such as a missing bracket or `$`. TeX checks each one, and you see them all before your files change. You can undo it. |
| Tectonic check | Finds source that Tectonic cannot build. One click fixes the simple cases and leaves the PDF of pdfLaTeX the same. You can undo it. |
| Review | Shows new text in blue and removed text in red, in the editor and in the PDF. Comment on any words, send the PDF to your co-authors, and read their comments back. |
| Word export | **Export > Word** writes a `.docx` with the text, tables, figures, citations and numbers of the PDF. Drawings and unusual tables go in as images. |
| Built-in terminal for native AI assistants | Your own shell in the project folder. Run Claude Code, Codex or any other assistant in it. It can get your selection or the build errors. Drag it to where you like it. |
| Spelling | Right-click a word with a red line to pick a better one. The dictionaries of your computer do this, so no text leaves it. |
| Shortcuts | Rest the mouse on a button to see what it does and its keys. |
| Safe files | The app saves by itself. It asks before it overwrites a change from another program. Tectonic can write only into its own build folder, so the paper of a stranger cannot change your files. The two arrows over the text undo and redo, like ⌘Z and ⇧⌘Z. On Windows these are Ctrl+Z and Ctrl+Y. |
| Clean up | Click the TexFarm logo and then **Clean up**. It removes old build files, unfinished downloads and saved abstracts. It never touches your papers. |

The app never writes PDF or build files into your project.
They go to the cache folder of the app.
Use **Export > PDF** to get a copy.

## Install

**On a Mac** with Apple silicon and macOS 13.3 or later:

1. Download the `.dmg` from [scifarmers.org](https://scifarmers.org/tools/texfarm/), open it and drag **TexFarm** to Applications.
2. Open the app. macOS says **“TexFarm” Not Opened**. This is not a bug: we do not have a paid Apple certificate. Click **Done**.
3. Open **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**. You do this only once.

![The steps in macOS: Done, Privacy & Security, Open Anyway, and Open Anyway once more](docs/images/install.png)

**On Windows** 10 or 11:

1. Download the installer from [scifarmers.org](https://scifarmers.org/tools/texfarm/) and open it. It needs no administrator rights.
2. Windows says **Windows protected your PC**, for the same reason. Click **More info**, and then **Run anyway**.

You do not need to install anything else.
On the first start, the app downloads two free programs by itself (about 70 MB):

- [Tectonic](https://tectonic-typesetting.github.io) makes the PDF. It gets the LaTeX packages of your paper when it needs them.
- [Pandoc](https://pandoc.org) makes the Word file.

You can write while they load. Without a network, the app tries again later.
**The first build of a paper can take a few minutes**, because Tectonic gets the packages. The app shows which one. The next builds take seconds.
With [TeX Live](https://tug.org/texlive) or [MacTeX](https://tug.org/mactex), you can also choose pdfLaTeX, XeLaTeX or LuaLaTeX in the top bar.

**Updates.** The app looks for a new version when it starts, and once a day.
Click **Update and restart**, and it does the rest. The button beside the version, at the bottom right, looks at once. It never updates without your click.

To build the app yourself, install Node and Rust and run `npm install`.
Then run `npm run dmg` on a Mac, or `npx tauri build` on Windows.

## Use

Click **Open folder** and pick the folder that holds your `.tex` files.
Next time, pick it from the recent projects. Click the TexFarm logo and then **Start page** to get back to that list.
The app finds the main document by itself.
On Windows, press Ctrl instead of ⌘.

| Keys | Action |
|---|---|
| ⌘Enter | Save and build the PDF |
| ⌘S | Save. The app also saves by itself |
| ⌘E | Switch between Source and Visual |
| ⌘J | Show this line in the PDF |
| Double-click in the PDF | Show this place in the source |
| ⌘B, ⌘I, ⌘/ | Bold, italic, comment |
| ⌘-click | Open a citation in Google Scholar, or go to a label or file |
| ⌘+, ⌘−, ⌘0 | Make the app larger, smaller or normal |
| ⌘W, ⌃Tab | Close the tab, go to the next tab |
| ⌘K | Show or hide the terminal |
| ⌘F | Find in the PDF or in the source, wherever the mouse is |
| ⌥⌘Q | Hard-wrap the paragraph in the file |
| ⌘\\ | Show or hide the files |

**Font**, at the bottom right, offers 20 fonts for the text that you write. Source and Visual keep a font each.
**Look**, next to it, changes the colours of the app: Fresh mint, White paper, Warm sun or Quiet night. Quiet night can follow the dark mode of your computer.

Drag the bars between the panes to resize them.
Double-click a bar to reset it.

## Built-in terminal for native AI assistants

1. Install the assistant that you like and sign in to it in a terminal.
2. Press ⌘K and start it, for example with `claude` or `codex`.
3. Select text and click **Revise selection**, or click **Fix build errors**. Add your request and press Enter.

The terminal stands below the PDF. Drag its bar to put it below the text, below both, on the left or on the right.
**Move** does the same, and can put it where the PDF is.

The editor shows the changes of the assistant as soon as they are on disk.
Keep your paper in git, so that you can look at each change and take it back.
The app never sees your API keys, but the assistant sends your text to its own provider.
Google Scholar gets the title and first author of a paper only when you click it.
For an abstract that your `.bib` file does not have, the app sends the DOI, title and first author of that paper to Europe PMC, OpenAlex, Crossref, arXiv or Semantic Scholar. It does this once for all papers of your `.bib` files when you open a project, so that a click shows the abstract at once. A tick on the card turns this off.

## Review with your co-authors

1. Click **Review** in the top bar. The app asks which version to compare with: the one of now, which you can name, or an older folder. Then it opens the PDF with changes. Every version with a name stays in the list, also after **Stop**, until you delete it. The pencil beside a version renames or deletes it.
2. Write on. New text is blue, and removed text is red with a line through it. Your `.tex` files stay clean.
3. Select words in the text or in the PDF, and click **Comment**.
4. **Export > PDF with changes and comments** makes one PDF for your co-authors. Every PDF reader shows the comments.
5. **Import**, over the PDF, reads the comments that your co-authors wrote into it. **Approve** also makes the change when they crossed out, inserted or replaced words. ⌘Z takes it back.
6. **Export > Comment report** lists every comment with names, dates and decisions, as PDF and `.tex`.

**Writing** hides all of this.

## Word export

Click **Export** in the top bar and choose Word.

- Text, tables and equations stay editable. Figures, tables, equations and theorems keep the numbers of the PDF.
- A thesis keeps its title page, abbreviations, contents and lists of figures and tables. Word asks once to update the fields. Click **Yes**, and it adds the page numbers.
- Citations look as in the PDF, with names or with numbers.
- Links work as in the PDF. Hold ⌘ and click a citation, a figure number or a line of the contents to go there.
- What Word cannot hold, such as algorithms and nested tables, becomes an image that LaTeX draws.
- A formula that Word cannot write becomes an image too, and the app says how many there are.
- The app compares the Word file with the PDF. It lists words, numbers and units that are missing, and a click shows the place.
- A problem in one place does not stop the export.

No converter is perfect. Read the Word file once before you send it.

## Moving a paper to Tectonic

Most papers need no change.
The app checks the source when you open a project, and shows what does.
To check again, use the menu **Tectonic** in the top bar.

| Problem | What to do |
|---|---|
| pdfTeX commands, the `pdftex` option, some `microtype` options, `latin1` | **Fix all** does it |
| `biblatex` | Nothing. The app gets Biber once, about 92 MB on a Mac and 45 MB on Windows |
| `minted` | Use `listings` |
| EPS figures, PSTricks | Convert the figures to PDF |
| Lua code | Keep LuaLaTeX from TeX Live or MacTeX |

## Limits

- Line and page breaks can differ a little between Tectonic and pdfLaTeX. Check the final PDF with the engine that your journal uses.
- The app does not run your `build.sh`. It compiles the `.tex` files as they are.
- There is no spell-check language setting or live sharing.
- **Approve** changes the text only for words that a co-author marked to delete, insert or replace, and only when the app is sure of the place. For any other comment it records your decision, and you change the text yourself.

## Acknowledgements

TexFarm stands on the work of others. Thank you to everyone who writes and maintains these projects.

**Inside the app**

| Project | What it does here | Licence |
|---|---|---|
| [Tauri](https://tauri.app) | The app window and its link to the system | MIT or Apache-2.0 |
| [CodeMirror](https://codemirror.net) and [Lezer](https://lezer.codemirror.net) | The text editor | MIT |
| [PDF.js](https://mozilla.github.io/pdf.js/) by Mozilla | Shows the PDF | Apache-2.0 |
| [KaTeX](https://katex.org) | Draws math in Visual mode | MIT |
| [xterm.js](https://xtermjs.org) | The terminal | MIT |
| [portable-pty](https://github.com/wezterm/wezterm) from WezTerm | Runs the terminal | MIT |
| [fflate](https://github.com/101arrowz/fflate) | Reads and writes Word files | MIT |
| [Manrope](https://github.com/sharanda/manrope), [Newsreader](https://github.com/productiontype/Newsreader), [Inter](https://rsms.me/inter/), [Source Serif](https://github.com/adobe-fonts/source-serif), [Be Vietnam Pro](https://github.com/bettergui/BeVietnamPro), [Literata](https://github.com/googlefonts/literata), [JetBrains Mono](https://www.jetbrains.com/lp/mono/) and 14 more | The fonts, packed by [Fontsource](https://fontsource.org) | OFL-1.1 |

These bring smaller libraries with them.
The menu entry **Licences** lists every one, with its licence text and a link to its source.

**Separate programs that the app downloads**

| Program | What it does here | Licence |
|---|---|---|
| [Tectonic](https://github.com/tectonic-typesetting/tectonic) | Makes the PDF | MIT, with parts under other open-source licences |
| [Pandoc](https://github.com/jgm/pandoc) by John MacFarlane | Makes the Word file | GPL-2.0 or later |

They are not part of TexFarm. The app gets the official releases, checks them, and does not change them.

Thank you also to Donald Knuth for TeX, to the LaTeX Project, and to the authors of the packages on [CTAN](https://ctan.org).
All names belong to their owners. None of these projects has checked or endorsed TexFarm.

## Licence

Copyright 2026 The SciFarmers Group.
TexFarm is free, but commercial use is not allowed.
The source up to version 0.8 is public on [GitHub](https://github.com/SciFarmers/TexFarm). Newer versions come as installers.

| Who | May use it |
|---|---|
| You, for study, research or a hobby | Yes, free |
| Universities, schools, public research, charities, government | Yes, free |
| Companies, for their business | Only with our written permission |

You may change it and share it under the same terms.
Nobody may sell it without our permission.
The [LICENSE](LICENSE) is the PolyForm Noncommercial License 1.0.0, and its text decides.
Your papers are yours. The licence says nothing about them.
