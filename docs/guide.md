# How to use TexFarm

<!-- Written by scripts/guide.mjs. Change the text there and run: npm run guide -->

The red numbers in each picture belong to the list below it.
The app has this guide as a LaTeX project. Click **Open the guide** on the first screen, build it, and try everything in it.

The pictures show a Mac. The app looks the same on Windows. There, press Ctrl instead of ⌘.

## Install on Windows

The first time, Windows says **Windows protected your PC**. This is not a bug. Windows shows it for new apps without a paid certificate, and we do not have one.

![Install on Windows](images/install-windows.png)

1. Open the installer. It needs no administrator rights.
2. Click **More info**.
3. Click **Run anyway**. If the button is not there, **Smart App Control** is on, and it blocks every app of this kind.

## Install on a Mac

Open the `.dmg` and drag **TexFarm** to Applications. The first time, macOS says **“TexFarm” Not Opened**. This is not a bug. Apple shows it for every app without a paid Apple certificate, and we do not have one. You do this only once:

![Install on a Mac](images/install.png)

1. Click **Done**. Do not click Move to Trash.
2. Open **System Settings**, then **Privacy & Security**.
3. Scroll down to **Security**, and click **Open Anyway** beside TexFarm.
4. Click **Open Anyway** once more, and enter your password.

## Start

Open the app. The first time, it gets two free programs by itself: Tectonic for the PDF and Pandoc for Word.

![Start](images/start.png)

1. **Open folder.** Pick the folder that holds your `.tex` files.
2. **New paper.** Start with a small paper that builds fast and gives a clean Word file.
3. **Open the guide.** This guide is also a LaTeX project in the app. Change it, build it and export it to try everything.
4. **Recent projects.** Next time, one click takes you back.
5. **First start only.** The downloads run here (about 70 MB). You can already open a paper.

## Write and build

**The first build can take a few minutes.** Tectonic gets the LaTeX packages that your paper uses, and the app shows which one. This needs a network. The next builds take seconds, also without a network.

![Write and build](images/write.png)

1. **Files** of your project. Text, images, PDFs and tables open in tabs.
2. **Source or Visual.** Visual shows headings, figures, tables and math as they look.
3. **Format.** Headings, bold, math, citations, search and text alignment.
4. **Build PDF**, or press ⌘S. The app saves by itself.
5. **The PDF.** Double-click a place in it to jump to its source.

## Look up a paper

Every citation leads to its paper, by DOI or through Google Scholar. The guide in the app has classics to try it with: Watson and Crick, Shannon, Turing, Einstein and Darwin.

![Look up a paper](images/cite.png)

1. **Click a citation.** It also works in the PDF, and with figures and references.
2. **Google Scholar** searches for the title and the first author. ⌘-click a citation goes there at once.
3. **DOI** opens the paper at its publisher. The button is there when the `.bib` file has a DOI.
4. **Show in .bib** goes to the entry.

## Export

![Export](images/export.png)

1. **Export** is in the top bar.
2. **PDF or Word.** The Word file has the numbers, tables, figures and references of the PDF. If a part does not fit into Word, the app tells you which one. With a list of contents, Word asks once to update the fields. Click **Yes**, and it adds the page numbers.

## Find an error

![Find an error](images/errors.png)

1. **The number of errors** in the last build. Click to show or hide the list.
2. **One error.** Click it to go to its line.
3. **Check** finds source that Tectonic cannot build, and fixes the simple cases.

## AI assistant

![AI assistant](images/assistant.png)

1. **Show or hide it**, or press ⌘K.
2. **Choose the program** that you use, such as Claude Code. Install it and sign in to it first.
3. **Start** runs it in the folder of your paper.
4. **Revise selection** sends it the place of the text that you selected. You see the request before it goes out.
