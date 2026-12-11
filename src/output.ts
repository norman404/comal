const RESET = "\x1b[0m";
const COLORS: ReadonlyMap<string, string> = new Map([
  ["app", "\x1b[36m"],
  ["worker", "\x1b[32m"],
  ["minerva", "\x1b[35m"],
  ["go", "\x1b[34m"],
]);
const COMAL_COLOR = "\x1b[33m";
const useColor = process.stdout.isTTY === true;

export function print(source: string, line: string): void {
  const tag = "[" + source + "]";
  console.log((useColor ? (COLORS.get(source) ?? COMAL_COLOR) + tag + RESET : tag) + " " + line);
}
