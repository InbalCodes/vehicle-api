import { validateCoverages, validateFullName, validateInsuranceType, type Validation } from "./validation.ts";

const CHECKS: Record<string, (input: string) => Validation> = {
  full_name: validateFullName,
  insurance_type: validateInsuranceType,
  coverages: validateCoverages,
};

export type SavedDetails = { status: "saved" | "invalid" | "nothing_received"; reason?: string; [field: string]: string | undefined };

/**
 * The agent platform saves the returned fields as variables. A field left out keeps its saved value
 * and an empty one clears it, so only the details that were sent now are returned.
 */
export function saveDetails(body: Record<string, unknown>): SavedDetails {
  const fields: Record<string, string> = {};
  const reasons: string[] = [];
  for (const [field, check] of Object.entries(CHECKS)) {
    const input = body[field];
    if (typeof input !== "string" || isUnfilled(input)) continue;
    const result = check(input);
    fields[field] = result.value;
    if (!result.valid) reasons.push(result.reason);
  }
  // Additional coverage exists only in comprehensive insurance.
  if (fields.insurance_type === "mandatory") fields.coverages = "";
  if (reasons.length > 0) return { status: "invalid", reason: reasons.join(" "), ...fields };
  return { status: Object.keys(fields).length > 0 ? "saved" : "nothing_received", ...fields };
}

/** A detail the agent did not collect may arrive blank or as the untouched {{placeholder}}. */
function isUnfilled(input: string): boolean {
  return input.trim() === "" || /^\s*\{\{.*\}\}\s*$/.test(input);
}
