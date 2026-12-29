\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{farmthesis}[2026/01/01 A class that lies beside the paper]
\DeclareOption*{\PassOptionsToClass{\CurrentOption}{report}}
\ProcessOptions\relax
\LoadClass{report}
\RequirePackage{nomencl}
\makenomenclature
\renewcommand{\nomname}{List of Abbreviations}
\renewcommand{\nompreamble}{These short forms come back later.}
\makeatletter
\gdef\@month{}
\DeclareRobustCommand*{\month}[1]{\gdef\@month{#1}}
\gdef\@lotTitle{List of Tables}
\newcommand{\makeTables}{
\addcontentsline{toc}{chapter}{\@lotTitle}
\listoftables
\clearpage
}
\newcommand{\acknowledgements}[1]{
\pagestyle{empty}
\chapter*{Acknowledgements}
#1
\clearpage
}
\newcommand{\makeNomenclature}[1]{
\addcontentsline{toc}{chapter}{\nomname}
\printnomenclature
\clearpage
}
\newbox\farm@box
\newcommand{\statement}[1]{\global\setbox\farm@box\hbox{#1}}
\makeatother
