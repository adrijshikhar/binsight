export function formatRawJSON(raw: string): string {
  let result = ''
  let depth = 0
  let quoted = false
  let escaped = false
  for (const char of raw) {
    if (quoted) {
      result += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') {
      quoted = true
      result += char
    } else if (char === '{' || char === '[') {
      result += `${char}\n${'  '.repeat(++depth)}`
    } else if (char === '}' || char === ']') {
      result += `\n${'  '.repeat(--depth)}${char}`
    } else if (char === ',') result += `,\n${'  '.repeat(depth)}`
    else if (char === ':') result += ': '
    else if (!/\s/.test(char)) result += char
  }
  return result
}
