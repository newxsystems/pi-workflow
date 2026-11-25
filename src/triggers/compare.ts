// Constant-time comparison for webhook signatures and API tokens, also when the two values differ in length.
import { timingSafeEqual } from "node:crypto";

/**
 * Whether two byte strings are equal, in a time that depends only on the longer one.
 * Both sides are padded to the same length before the comparison, so a length mismatch is not an early answer.
 */
export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  const length = Math.max(left.length, right.length);
  const paddedLeft = Buffer.alloc(length);
  const paddedRight = Buffer.alloc(length);
  paddedLeft.set(left);
  paddedRight.set(right);
  // timingSafeEqual always runs over the padded values; the length check is answered afterwards.
  const equal = timingSafeEqual(paddedLeft, paddedRight);
  return equal && left.length === right.length;
}

/** Compares two text values as UTF-8 bytes. */
export function constantTimeTextEqual(left: string, right: string): boolean {
  return constantTimeEqual(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}
