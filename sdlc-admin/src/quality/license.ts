const identifier = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;
const operators = new Set(["AND", "OR", "WITH"]);

export function isLicenseIdentifier(value: string): boolean {
  return identifier.test(value) && !operators.has(value);
}

/** Validate the supported SPDX-style expression grammar, without asserting an identifier is genuine. */
export function licenseTokens(value: string): string[] {
  const tokens: string[] = [];
  const tokenPattern = /\s+|[()]|[A-Za-z0-9][A-Za-z0-9.+-]*/gy;
  let position = 0;
  while (position < value.length) {
    tokenPattern.lastIndex = position;
    const match = tokenPattern.exec(value);
    if (!match) throw new Error("Invalid license expression");
    position = tokenPattern.lastIndex;
    if (!/^\s+$/.test(match[0])) tokens.push(match[0]);
  }
  if (tokens.length > 200) throw new Error("License expression too complex");
  let cursor = 0;
  const ids: string[] = [];
  const readId = () => {
    const token = tokens[cursor++];
    if (!token || !isLicenseIdentifier(token)) throw new Error("Invalid license identifier");
    ids.push(token);
  };
  const expression = (depth: number): void => {
    if (depth > 20) throw new Error("License expression too deep");
    const term = () => {
      if (tokens[cursor] === "(") {
        cursor++;
        expression(depth + 1);
        if (tokens[cursor++] !== ")") throw new Error("Invalid license expression");
      } else {
        readId();
        if (tokens[cursor] === "WITH") { cursor++; readId(); }
      }
    };
    term();
    while (tokens[cursor] === "AND" || tokens[cursor] === "OR") { cursor++; term(); }
  };
  expression(0);
  if (cursor !== tokens.length) throw new Error("Invalid license expression");
  return ids;
}
