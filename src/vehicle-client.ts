export type Vehicle = {
  license_plate: string;
  manufacturer: string;
  model: string;
  year: number;
  color: string;
};

export type LookupResult =
  | { status: "found"; vehicle: Vehicle }
  | { status: "not_found" }
  | { status: "invalid_plate"; reason: string }
  | { status: "service_unavailable" };

export type ClientOptions = { baseUrl: string; timeoutMs: number; retryDelayMs: number };

const UNAVAILABLE: LookupResult = { status: "service_unavailable" };

/** Two attempts at most: a caller on the line hears every extra second as silence. */
export async function lookupVehicle(plate: string, options: ClientOptions): Promise<LookupResult> {
  const first = await attempt(plate, options);
  if (first.status !== "service_unavailable") return first;
  await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs));
  return attempt(plate, options);
}

async function attempt(plate: string, { baseUrl, timeoutMs }: ClientOptions): Promise<LookupResult> {
  try {
    const response = await fetch(`${baseUrl}/vehicle-info`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ license_plate: plate }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The timeout covers reading the body too.
    const text = await response.text();
    const result = interpret(response.status, text);
    if (result.status !== "found") {
      console.warn(JSON.stringify({ event: "upstream", http: response.status, result: result.status }));
    }
    return result;
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown";
    console.warn(JSON.stringify({ event: "upstream", error: reason, result: "service_unavailable" }));
    return UNAVAILABLE;
  }
}

/**
 * Checked against the real service on 27 December 2026: an unknown plate returns 404 with JSON,
 * and a malformed plate returns 422. `success: false` with 200 was never seen, and is read as "not found".
 */
function interpret(httpStatus: number, text: string): LookupResult {
  if (httpStatus === 404) return isJson(text) ? { status: "not_found" } : UNAVAILABLE;
  if (httpStatus === 400 || httpStatus === 422) {
    return { status: "invalid_plate", reason: "The vehicle service rejected this plate number." };
  }
  if (httpStatus !== 200) return UNAVAILABLE;

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return UNAVAILABLE;
  }
  if (!isRecord(body)) return UNAVAILABLE;
  if (body.success === false) return { status: "not_found" };
  const vehicle = body.success === true ? toVehicle(body.data) : undefined;
  return vehicle ? { status: "found", vehicle } : UNAVAILABLE;
}

function toVehicle(data: unknown): Vehicle | undefined {
  if (!isRecord(data)) return undefined;
  const { license_plate, manufacturer, model, year, color } = data;
  if (
    typeof license_plate !== "string" ||
    typeof manufacturer !== "string" ||
    typeof model !== "string" ||
    typeof year !== "number" ||
    typeof color !== "string"
  ) {
    return undefined;
  }
  return { license_plate, manufacturer, model, year, color };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
