// Preserve C tokens and preprocessing lines while removing layout/comments.
const token =
  /^(?:(?:u8|u|U|L)?(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|[A-Za-z_]\w*|(?:\d|\.\d)(?:[eEpP][+-]|[A-Za-z0-9_.])*|%:%:|>>=|<<=|\.\.\.|->|\+\+|--|<<|>>|<=|>=|==|!=|&&|\|\||\*=|\/=|%=|\+=|-=|&=|\^=|\|=|##|<:|:>|<%|%>|%:|[^\s])/;
function lex(s) {
  const out = [];
  while (s.length) {
    const ws = s.match(/^\s+/);
    if (ws) {
      s = s.slice(ws[0].length);
      continue;
    }
    const m = s.match(token);
    if (!m) throw Error("Unable to compact C token");
    out.push(m[0]);
    s = s.slice(m[0].length);
  }
  return out;
}
export function compactC(source) {
  // Line splicing and line-number-sensitive programs retain their original layout.
  if (
    /\\\r?\n|\b__LINE__\b|^\s*#\s*line\b|^\s*#.*\/\*|^\s*#\s*define\b.*#|\?\?[=/'()!<>-]/m.test(
      source,
    )
  )
    return source;
  let block = false;
  return (
    source
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => {
        if (!block && /^\s*#/.test(line)) return line.trim();
        let clean = "";
        for (let i = 0; i < line.length;) {
          if (block) {
            const end = line.indexOf("*/", i);
            if (end < 0) break;
            block = false;
            i = end + 2;
            clean += " ";
            continue;
          }
          if (line.startsWith("//", i)) break;
          if (line.startsWith("/*", i)) {
            block = true;
            i += 2;
            clean += " ";
            continue;
          }
          if (line[i] === '"' || line[i] === "'") {
            const quote = line[i];
            clean += line[i++];
            while (i < line.length) {
              const c = line[i++];
              clean += c;
              if (c === "\\" && i < line.length) clean += line[i++];
              else if (c === quote) break;
            }
          } else clean += line[i++];
        }
        const tokens = lex(clean);
        let out = "",
          previous = "";
        for (const current of tokens) {
          const joined = previous ? lex(previous + current) : [];
          const space =
            previous &&
            (joined.length !== 2 ||
              joined[0] !== previous ||
              joined[1] !== current ||
              (previous === "/" && (current === "*" || current === "/")));
          out += (space ? " " : "") + current;
          previous = current;
        }
        return out;
      })
      .filter(Boolean)
      .join("\n") + "\n"
  );
}
