import { Refusal } from "./outcome.ts";
import type { Rate } from "./types.ts";

export const MAX_MINOR = 999_999_999_999_999_999n;

/** Minor units of a string the engine has already accepted. */
export const minor = (text: string): bigint => BigInt(text.replace(".", ""));

export function format(value: bigint, scale: number): string {
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  const point = digits.length - scale;
  return `${value < 0n ? "-" : ""}${digits.slice(0, point)}${scale ? `.${digits.slice(point)}` : ""}`;
}

/** Parses a positive posting amount written with exactly `scale` decimals. */
export function parseAmount(text: string, scale: number, field: string, currency: string): bigint {
  const lexical = scale ? new RegExp(`^(0|[1-9][0-9]*)\\.[0-9]{${scale}}$`) : /^(0|[1-9][0-9]*)$/;
  if (!lexical.test(text))
    throw new Refusal("InvalidAmount", `${field} "${text}" is not a plain ${currency} amount`, {
      remedy: `Write ${currency} with exactly ${scale} decimals and no sign, exponent or grouping`,
    });
  const value = minor(text);
  if (value === 0n || value > MAX_MINOR)
    throw new Refusal("InvalidAmount", `${field} "${text}" is outside 1 to ${MAX_MINOR} minor units`, {
      remedy: value ? "Split the posting" : "Remove the zero line",
    });
  return value;
}

/** Divides non-negative integers, rounding once with ties to the even integer. */
export function roundEven(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const twice = (numerator % denominator) * 2n;
  return twice > denominator || (twice === denominator && quotient % 2n === 1n) ? quotient + 1n : quotient;
}

/** Functional minor units for original minor units at `n/d` functional major per original major. */
export const convert = (units: bigint, rate: Rate, scale: number, functionalScale: number): bigint =>
  roundEven(
    units * BigInt(rate.n) * 10n ** BigInt(functionalScale),
    BigInt(rate.d) * 10n ** BigInt(scale),
  );
