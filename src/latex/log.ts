export interface Issue {
  severity: "error" | "warning" | "box";
  message: string;
  file?: string;
  line?: number;
}

/** Issues of a TeX log written with -file-line-error and without hard wraps. Tectonic logs work too. */
export function parseLog(log: string): Issue[] {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  const files: (string | undefined)[] = []; // TeX prints "(file" on opening a file and ")" on closing it
  const add = (i: Issue) => {
    const key = `${i.message}|${i.file}|${i.line}`;
    if (!seen.has(key)) issues.push(i);
    seen.add(key);
  };
  const clean = (f?: string) => f?.replace(/^\.\//, "");
  const current = () => clean(files.findLast((f) => f && /\.(tex|bbl|ltx)$/.test(f)));
  const lines = log.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if ((m = /^(.+?\.\w+):(\d+): (.*)$/.exec(l))) {
      let message = m[3];
      // The macro that TeX does not know is the last word of the "l.12 ..." line.
      if (/Undefined control sequence/.test(message)) {
        const near = lines.slice(i + 1, i + 8).find((x) => /^l\.\d+/.test(x));
        const name = near && /(\\[A-Za-z@]+)\s*$/.exec(near)?.[1];
        if (name) message = `Undefined control sequence ${name}`;
      }
      add({ severity: "error", message, file: clean(m[1]), line: +m[2] });
      continue;
    }
    if ((m = /^! (.*)$/.exec(l))) {
      const at = lines.slice(i + 1, i + 12).map((x) => /^l\.(\d+)/.exec(x)).find(Boolean);
      add({ severity: "error", message: m[1], file: current(), line: at ? +at[1] : undefined });
      continue;
    }
    if ((m = /^(?:LaTeX|Package|Class)(?: [\w-]+)?(?: \w+)? Warning: (.*)$/.exec(l))) {
      let message = m[1];
      while (lines[i + 1]?.startsWith("(") && /^\(\w[\w-]*\)\s{2,}/.test(lines[i + 1])) message += " " + lines[++i].replace(/^\([\w-]+\)\s+/, "");
      const at = / on input line (\d+)\.?/.exec(message);
      add({ severity: "warning", message: message.replace(/ on input line \d+/, "").trim(), file: current(), line: at ? +at[1] : undefined });
      continue;
    }
    if ((m = /^((?:Over|Under)full \\[hv]box .*?)(?: (?:in paragraph|in alignment|detected) at lines? (\d+)(?:--\d+)?)?$/.exec(l))) {
      add({ severity: "box", message: m[1], file: current(), line: m[2] ? +m[2] : undefined });
      i++; // the next line is the text of the box, which can hold brackets
      continue;
    }
    for (const p of l.matchAll(/\(((?:\.{0,2}\/)?[^\s()]+\.\w+)?|\)/g)) {
      if (p[0] === ")") files.pop();
      else files.push(p[1]);
    }
  }
  const order = { error: 0, warning: 1, box: 2 };
  return issues.sort((a, b) => order[a.severity] - order[b.severity]);
}
