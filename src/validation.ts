export type Validation = { valid: true; value: string } | { valid: false; value: ""; reason: string };

/** The empty value is there so the agent's saved variable does not keep an earlier answer. */
const invalid = (reason: string): Validation => ({ valid: false, value: "", reason });

/** Israeli plates have 7 or 8 digits. Callers and transcripts add spaces and dashes. */
export function validatePlate(input: string): Validation {
  const plate = input.replace(/[\s.-]/g, "");
  if (!/^\d+$/.test(plate)) return invalid("The plate must contain digits only.");
  if (plate.length !== 7 && plate.length !== 8) {
    return invalid(`The plate must have 7 or 8 digits, received ${plate.length}.`);
  }
  return { valid: true, value: plate };
}

/** Accepts Israeli mobile and landline numbers, local or international. Returns +972 format. */
export function validatePhone(input: string): Validation {
  const compact = input.replace(/[\s().-]/g, "");
  const local = compact.replace(/^(?:\+|00)?9720?/, "0");
  if (!/^\d+$/.test(local)) return invalid("The phone number must contain digits only.");
  if (!/^0(?:5\d{8}|7\d{8}|[23489]\d{7})$/.test(local)) {
    return invalid("This is not a complete Israeli phone number.");
  }
  return { valid: true, value: `+972${local.slice(1)}` };
}

/** Checks the format only. It cannot tell whether the mailbox exists. */
export function validateEmail(input: string): Validation {
  const email = input.trim().toLowerCase();
  const [name = "", domain = "", ...rest] = email.split("@");
  const nameOk = /^[a-z0-9_%+'-]+(?:\.[a-z0-9_%+'-]+)*$/.test(name);
  const domainOk = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain);
  if (rest.length > 0 || !nameOk || !domainOk || email.length > 254) {
    return invalid("The email must look like name@example.com.");
  }
  return { valid: true, value: email };
}

export function validateFullName(input: string): Validation {
  const name = input.trim().replace(/\s+/g, " ");
  if (name.length > 100 || !/^[\p{L}\p{M}'’.-]+(?: [\p{L}\p{M}'’.-]+)+$/u.test(name)) {
    return invalid("The full name must have a first and a last name, letters only.");
  }
  return { valid: true, value: name };
}

export function validateInsuranceType(input: string): Validation {
  const type = input.trim().toLowerCase();
  if (type !== "comprehensive" && type !== "mandatory") {
    return invalid("The insurance type must be comprehensive or mandatory.");
  }
  return { valid: true, value: type };
}

const COVERAGES = ["windshield", "extended_third_party", "replacement_vehicle"];

/** Takes the full list the caller wants, separated by commas, or "none". */
export function validateCoverages(input: string): Validation {
  const chosen = input.split(",").map((item) => item.trim().toLowerCase().replace(/[\s-]+/g, "_")).filter(Boolean);
  if (chosen.length === 1 && chosen[0] === "none") return { valid: true, value: "none" };
  if (chosen.length === 0 || !chosen.every((item) => COVERAGES.includes(item))) {
    return invalid(`The coverages must be "none" or a list of: ${COVERAGES.join(", ")}.`);
  }
  return { valid: true, value: COVERAGES.filter((item) => chosen.includes(item)).join(", ") };
}
