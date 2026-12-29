/** What the user clicked in the source: citation keys, a label, or the file of a figure. */
export type Target = { kind: "cite"; keys: string[] } | { kind: "ref"; label: string } | { kind: "figure"; name: string };

const COMMAND = /\\([A-Za-z]+)\*?(?:\s*\[[^\]]*\])*\s*\{([^{}]*)\}/g;
/** The citation, reference or figure at `pos`. In a list of citations it is the key under the pointer. */
export function targetAt(text: string, pos: number): Target | null {
  for (const m of text.matchAll(COMMAND)) {
    const end = m.index + m[0].length;
    if (pos < m.index || pos > end) continue;
    const [, name, body] = m;
    if (/cite/i.test(name)) {
      let at = end - 1 - body.length;
      const parts = body.split(",").map((k) => ({ key: k.trim(), from: at, to: (at += k.length + 1) }));
      const hit = parts.find((p) => pos >= p.from && pos < p.to);
      const keys = hit ? [hit.key] : parts.map((p) => p.key);
      return keys.some(Boolean) ? { kind: "cite", keys: keys.filter(Boolean) } : null;
    }
    if (/ref$/i.test(name) && name !== "href" && body.trim()) return { kind: "ref", label: body.trim() };
    if (name === "includegraphics") return { kind: "figure", name: body.trim() };
  }
  return null;
}
