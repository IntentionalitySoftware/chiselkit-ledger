import type { Code, Details, Failure, Outcome } from "./types.ts";

export class Refusal extends Error {
  readonly code: Code;
  readonly details: Details;
  constructor(code: Code, message: string, details: Details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const failure = (refusal: Refusal): Failure => ({
  ok: false,
  code: refusal.code,
  message: refusal.message,
  ...(Object.keys(refusal.details).length ? { details: refusal.details } : {}),
});

export function attempt<T>(step: () => T): Outcome<T> {
  try {
    return { ok: true, value: step() };
  } catch (error) {
    if (error instanceof Refusal) return failure(error);
    throw error;
  }
}

/** Adds the position of the offending edit or line to a refusal raised inside `step`. */
export function located<T>(where: Details, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof Refusal) throw new Refusal(error.code, error.message, { ...where, ...error.details });
    throw error;
  }
}

export function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
