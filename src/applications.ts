import type { Store } from "./store.ts";

/** One application per conversation. An empty string means the detail was cleared or left open. */
export type Application = {
  conversation_id: string;
  created_at: string;
  updated_at: string;
  insurance_type?: string;
  license_plate?: string;
  vehicle_manufacturer?: string;
  vehicle_model?: string;
  vehicle_year?: number | "";
  vehicle_color?: string;
  full_name?: string;
  phone?: string;
  email?: string;
  coverages?: string;
  confirmed_at?: string;
  /** The earlier call this one continues, and the later call that continued this one. */
  resumed_from?: string;
  resumed_by?: string;
  resume_attempts?: number;
};

export type Details = Omit<Partial<Application>, "conversation_id" | "created_at" | "updated_at">;
export type Step = "insurance_type" | "vehicle_details" | "customer_details" | "additional_coverage" | "confirmation";

const RESUME_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RESUME_ATTEMPTS = 3;
const DETAILS = [
  "insurance_type", "license_plate", "vehicle_manufacturer", "vehicle_model", "vehicle_year", "vehicle_color",
  "full_name", "phone", "email", "coverages",
] as const;

/** The first step that is not complete yet. */
export function nextStep(application: Details): Step {
  if (!application.insurance_type) return "insurance_type";
  if (!application.license_plate) return "vehicle_details";
  if (!application.full_name || !application.phone || !application.email) return "customer_details";
  if (application.insurance_type === "comprehensive" && !application.coverages) return "additional_coverage";
  return "confirmation";
}

/**
 * Records the final confirmation. The model decides when to call this, but the code decides whether
 * the application can be accepted: a detail the agent never collected sends it back to the caller.
 */
export async function submitApplication(store: Store, id: string) {
  const application = await store.get(id);
  const missing: string[] = [];
  if (!application?.insurance_type) missing.push("insurance_type");
  if (!application?.full_name) missing.push("full_name");
  if (!application?.phone && !application?.email) missing.push("phone or email");
  if (application?.insurance_type === "comprehensive" && !application.coverages) missing.push("coverages");
  if (missing.length > 0) return { status: "incomplete", missing: missing.join(", ") };

  // These may stay open after failed attempts, or when the vehicle service is down.
  const followUp: string[] = [];
  if (!application?.license_plate) followUp.push("license_plate");
  if (!application?.vehicle_manufacturer) followUp.push("vehicle check");
  if (!application?.phone) followUp.push("phone");
  if (!application?.email) followUp.push("email");
  if (!application?.confirmed_at) await store.save(id, { confirmed_at: new Date().toISOString() });
  return { status: "submitted", follow_up: followUp.join(", ") };
}

/**
 * Continues an application from a call that dropped. Both the phone and the plate must match, and
 * the answer never says which one was wrong.
 */
export async function resumeApplication(store: Store, id: string, phone: string, plate: string) {
  const current = await store.get(id);
  const attempts = (current?.resume_attempts ?? 0) + 1;
  if (attempts > MAX_RESUME_ATTEMPTS) return { status: "too_many_attempts" };
  await store.save(id, { resume_attempts: attempts });

  const since = new Date(Date.now() - RESUME_WINDOW_MS).toISOString();
  const [earlier] = (await store.findByCaller(phone, plate))
    .filter((found) => found.conversation_id !== id && !found.confirmed_at && !found.resumed_by && found.updated_at >= since)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  if (!earlier) return { status: "not_found" };

  // What the caller already said in this call wins over the earlier call.
  const details: Record<string, string | number> = {};
  for (const field of DETAILS) details[field] = current?.[field] || earlier[field] || "";
  if (details.insurance_type === "mandatory") details.coverages = "";
  await store.save(id, { ...details, resumed_from: earlier.conversation_id });
  await store.save(earlier.conversation_id, { resumed_by: id });
  return { status: "resumed", next_step: nextStep(details), details };
}

/** What the insurer sees: how many calls finished, and at which step the others stopped. */
export async function dropOffReport(store: Store, days: number) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const applications = await store.createdSince(since);
  const stoppedAt: Record<Step, number> = {
    insurance_type: 0, vehicle_details: 0, customer_details: 0, additional_coverage: 0, confirmation: 0,
  };
  for (const application of applications) {
    if (!application.confirmed_at && !application.resumed_by) stoppedAt[nextStep(application)] += 1;
  }
  return {
    days,
    // A dropped call and the call that continued it are one application.
    applications: applications.filter((application) => !application.resumed_by).length,
    confirmed: applications.filter((application) => application.confirmed_at).length,
    confirmed_after_resume: applications.filter((application) => application.confirmed_at && application.resumed_from).length,
    stopped_at: stoppedAt,
  };
}
