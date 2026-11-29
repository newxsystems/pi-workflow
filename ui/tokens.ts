// Token counts as a reader scans them: whole below a thousand, then 12.5k, 16k, 1.25M, rounding before it says 1000k.
export function tokens(value: number): string {
  if (value < 1_000) return String(value);
  const thousands = Math.round(value / 100) / 10;
  return thousands < 1_000 ? `${thousands}k` : `${Math.round(value / 10_000) / 100}M`;
}
