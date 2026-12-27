import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dropOffReport, resumeApplication, submitApplication, type Details } from "./applications.ts";
import { saveDetails } from "./details.ts";
import type { Store } from "./store.ts";
import { validateEmail, validatePhone, validatePlate } from "./validation.ts";
import { lookupVehicle, type ClientOptions } from "./vehicle-client.ts";

export type ServerOptions = { apiKey: string; vehicleService: ClientOptions; store: Store; storeTimeoutMs: number };

const MAX_BODY_BYTES = 10_000;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Every outcome the agent has to talk about returns HTTP 200 with a `status` or `valid` field.
 * 4xx means the agent's tool is set up wrong, not that the caller said something wrong.
 */
export function createApi(options: ServerOptions): Server {
  return createServer(async (request, response) => {
    try {
      send(response, 200, await route(request, options));
    } catch (error) {
      if (error instanceof HttpError) return send(response, error.status, { error: error.message });
      console.error(error);
      send(response, 500, { error: "Internal error" });
    }
  });
}

async function route(request: IncomingMessage, options: ServerOptions): Promise<unknown> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname;
  if (request.method === "GET" && path === "/health") return { ok: true };
  if (!sameKey(request.headers["x-api-key"], options.apiKey)) {
    throw new HttpError(401, "Missing or wrong x-api-key header");
  }
  if (request.method === "GET" && path === "/report") {
    const days = Number(url.searchParams.get("days") ?? 7);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new HttpError(400, "days must be 1 to 90");
    return dropOffReport(options.store, days);
  }
  if (request.method !== "POST") throw new HttpError(404, "Not found");
  const body = await readBody(request);

  switch (path) {
    case "/vehicle-lookup": {
      const result = await vehicleLookup(readField(body, "license_plate"), options.vehicleService);
      const { license_plate, manufacturer, model, year, color } = result.vehicle;
      await record(options, body, {
        license_plate, vehicle_manufacturer: manufacturer, vehicle_model: model, vehicle_year: year, vehicle_color: color,
      });
      return result;
    }
    case "/validate-phone": {
      const result = validatePhone(readField(body, "phone"));
      await record(options, body, { phone: result.value });
      return result;
    }
    case "/validate-email": {
      const result = validateEmail(readField(body, "email"));
      await record(options, body, { email: result.value });
      return result;
    }
    case "/save-details": {
      const result = saveDetails(body);
      const { status, reason, ...details } = result;
      if (status !== "nothing_received") await record(options, body, details);
      return result;
    }
    case "/submit-application": {
      const id = requireConversationId(body);
      return orUnavailable(options, submitApplication(options.store, id));
    }
    case "/resume-application": {
      const id = requireConversationId(body);
      const phone = validatePhone(readField(body, "phone"));
      if (!phone.valid) return { status: "invalid_phone", reason: phone.reason };
      const plate = validatePlate(readField(body, "license_plate"));
      if (!plate.valid) return { status: "invalid_plate", reason: plate.reason };
      return orUnavailable(options, resumeApplication(options.store, id, phone.value, plate.value));
    }
    default:
      throw new HttpError(404, "Not found");
  }
}

async function vehicleLookup(input: string, vehicleService: ClientOptions) {
  const plate = validatePlate(input);
  if (!plate.valid) return { status: "invalid_plate", reason: plate.reason, vehicle: noVehicle("") };
  const result = await lookupVehicle(plate.value, vehicleService);
  if (result.status === "found") return result;
  return { ...result, vehicle: noVehicle(result.status === "invalid_plate" ? "" : plate.value) };
}

/**
 * Keeps the progress of the call. A storage problem must not stop the conversation, so it is only
 * logged here. It comes up in /submit-application, which refuses an application with missing details.
 */
async function record(options: ServerOptions, body: Record<string, unknown>, details: Details): Promise<void> {
  const id = conversationId(body);
  if (!id) return;
  await withTimeout(options.store.save(id, details), options.storeTimeoutMs).catch(logStorageError);
}

/** For the steps that depend on storage: the agent must know it did not work, and say so. */
async function orUnavailable<T>(options: ServerOptions, work: Promise<T>): Promise<T | { status: "service_unavailable" }> {
  try {
    return await withTimeout(work, options.storeTimeoutMs);
  } catch (error) {
    logStorageError(error);
    return { status: "service_unavailable" };
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Storage timeout")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function logStorageError(error: unknown): void {
  console.error(JSON.stringify({ event: "storage", error: error instanceof Error ? error.message : "unknown" }));
}

/** Missing or still a {{placeholder}} when a tool is tested outside a conversation. */
function conversationId(body: Record<string, unknown>): string | undefined {
  const id = body.conversation_id;
  return typeof id === "string" && /^[A-Za-z0-9][\w-]{0,99}$/.test(id) ? id : undefined;
}

function requireConversationId(body: Record<string, unknown>): string {
  const id = conversationId(body);
  if (!id) throw new HttpError(400, "Missing field: conversation_id");
  return id;
}

/** Keeps the plate the caller gave and clears the details of a vehicle found earlier in the call. */
function noVehicle(plate: string) {
  return { license_plate: plate, manufacturer: "", model: "", year: "" as const, color: "" };
}

/** Numbers are accepted because a model may send a plate or a phone without quotes. */
function readField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" && typeof value !== "number") {
    throw new HttpError(400, `Missing field: ${field}`);
  }
  return String(value);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Body too large");
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Body must be valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "Body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function sameKey(received: string | string[] | undefined, expected: string): boolean {
  if (typeof received !== "string") return false;
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(received), hash(expected));
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}
