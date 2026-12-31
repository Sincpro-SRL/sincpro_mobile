import { DomainValidationError } from "@sincpro/mobile/exceptions";
import type { Operator } from "@sincpro/mobile/offline";
export function registerOf({ company, register }: Operator) {
  return JSON.stringify([company, register]);
}
export function checkKey(id: string) {
  if (typeof id !== "string" || !id.trim())
    throw new DomainValidationError("Missing identifier");
}
