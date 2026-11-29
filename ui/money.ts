// One money format for the viewer: dollars, with more decimals the smaller the amount, so cents do not read as $0.00.
export function money(value: number): string {
  return value >= 1 ? `$${value.toFixed(2)}` : value >= 0.01 ? `$${value.toFixed(3)}` : `$${value.toFixed(4)}`;
}
