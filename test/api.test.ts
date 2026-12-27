import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createApi } from "../src/server.ts";
import { memoryStore, type Store } from "../src/store.ts";

const DOCUMENTED = {
  success: true,
  data: { license_plate: "12345678", manufacturer: "Toyota", model: "Corolla", year: 2020, color: "White" },
};
// What the real service returned on 27 December 2026.
const REAL_FOUND = {
  success: true,
  data: { license_plate: "12345678", manufacturer: "טויוטה", model: "קורולה", year: 2020, color: "לבן" },
};
const REAL_NOT_FOUND = { detail: { success: false, error: "רכב עם מספר 12345678 לא נמצא במאגר" } };
const REAL_INVALID = { detail: [{ type: "value_error", loc: ["body", "license_plate"], msg: "Value error, מספר רכב חייב להיות 7 או 8 ספרות" }] };
// What the real service returned on 23-24 December 2026.
const OUTAGE_PAGE = "<html><head><title>503 Server Error</title></head><body>Error: Server Error</body></html>";

async function listen(t: TestContext, server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Starts our API in front of a fake vehicle service that gives one reply per call. */
async function setup(t: TestContext, ...replies: RequestListener[]) {
  return setupWith(t, memoryStore(), ...replies);
}

async function setupWith(t: TestContext, store: Store, ...replies: RequestListener[]) {
  const plates: string[] = [];
  const baseUrl = await listen(t, createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    plates.push(JSON.parse(text).license_plate);
    const reply = replies[Math.min(plates.length, replies.length) - 1];
    assert.ok(reply, "unexpected call to the vehicle service");
    reply(request, response);
  }));
  const api = await listen(t, createApi({ apiKey: "test-key", vehicleService: { baseUrl, timeoutMs: 150, retryDelayMs: 5 }, store, storeTimeoutMs: 50 }));
  const post = async (path: string, body: unknown, key = "test-key") => {
    const response = await fetch(api + path, {
      method: "POST",
      headers: { "x-api-key": key },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { http: response.status, body: await response.json() };
  };
  const report = async (query = "") =>
    (await fetch(`${api}/report${query}`, { headers: { "x-api-key": "test-key" } })).json();
  return { api, post, plates, report };
}

const json = (status: number, body: unknown): RequestListener => (_, response) => {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
};
const html = (status: number): RequestListener => (_, response) => {
  response.writeHead(status, { "Content-Type": "text/html" }).end(OUTAGE_PAGE);
};
const hang: RequestListener = () => {};

const noVehicle = (license_plate: string) => ({ license_plate, manufacturer: "", model: "", year: "", color: "" });
const lookup = { license_plate: "123-45-678" };

test("found: cleans the plate and returns the vehicle", async (t) => {
  const { post, plates } = await setup(t, json(200, DOCUMENTED));
  assert.deepEqual(await post("/vehicle-lookup", lookup), {
    http: 200,
    body: { status: "found", vehicle: DOCUMENTED.data },
  });
  assert.deepEqual(plates, ["12345678"]);
});

test("not found: 404 or success false, without a retry", async (t) => {
  for (const reply of [json(404, REAL_NOT_FOUND), json(200, { success: false })]) {
    const { post, plates } = await setup(t, reply);
    assert.deepEqual(await post("/vehicle-lookup", lookup), { http: 200, body: { status: "not_found", vehicle: noVehicle("12345678") } });
    assert.equal(plates.length, 1);
  }
});

test("found: Hebrew vehicle details arrive unchanged", async (t) => {
  const { post } = await setup(t, json(200, REAL_FOUND));
  assert.deepEqual((await post("/vehicle-lookup", lookup)).body, { status: "found", vehicle: REAL_FOUND.data });
});

test("invalid plate: rejected by the vehicle service, without a retry", async (t) => {
  const { post, plates } = await setup(t, json(422, REAL_INVALID));
  assert.equal((await post("/vehicle-lookup", lookup)).body.status, "invalid_plate");
  assert.equal(plates.length, 1);
});

test("invalid plate: never reaches the vehicle service", async (t) => {
  const { post, plates } = await setup(t);
  const result = await post("/vehicle-lookup", { license_plate: "123" });
  assert.equal(result.http, 200);
  assert.equal(result.body.status, "invalid_plate");
  assert.deepEqual(result.body.vehicle, noVehicle(""));
  assert.equal(plates.length, 0);
});

test("service unavailable: two attempts, then a clear answer", async (t) => {
  const failures = { outage: html(503), hang, "html with 200": html(200), "html 404": html(404), "missing fields": json(200, { success: true, data: {} }) };
  for (const [name, reply] of Object.entries(failures)) {
    const { post, plates } = await setup(t, reply);
    assert.deepEqual(await post("/vehicle-lookup", lookup), { http: 200, body: { status: "service_unavailable", vehicle: noVehicle("12345678") } }, name);
    assert.equal(plates.length, 2, name);
  }
});

test("recovers when the second attempt works", async (t) => {
  const { post } = await setup(t, html(503), json(200, DOCUMENTED));
  assert.equal((await post("/vehicle-lookup", lookup)).body.status, "found");
});

test("phone and email", async (t) => {
  const { post } = await setup(t);
  assert.deepEqual((await post("/validate-phone", { phone: "054-1234567" })).body, { valid: true, value: "+972541234567" });
  for (const [path, body] of [["/validate-phone", { phone: "054-123" }], ["/validate-email", { email: "dana at example" }]] as const) {
    const result = await post(path, body);
    assert.equal(result.http, 200);
    assert.equal(result.body.valid, false);
    assert.equal(result.body.value, "", "an invalid answer must clear the saved value");
  }
});

test("wrong setup gets 4xx", async (t) => {
  const { api, post } = await setup(t);
  assert.equal((await post("/vehicle-lookup", lookup, "wrong")).http, 401);
  assert.equal((await post("/vehicle-lookup", "not json")).http, 400);
  assert.equal((await post("/vehicle-lookup", "null")).http, 400);
  assert.equal((await post("/vehicle-lookup", {})).http, 400);
  assert.equal((await post("/validate-phone", { phone: "1".repeat(20_000) })).http, 413);
  assert.equal((await post("/nope", {})).http, 404);
  assert.equal((await fetch(`${api}/health`)).status, 200);
});

test("save details: returns only what was sent, and clears an invalid value", async (t) => {
  const { post } = await setup(t);
  const save = async (body: unknown) => {
    const result = await post("/save-details", body);
    assert.equal(result.http, 200);
    return result.body;
  };
  assert.deepEqual(await save({ full_name: "  Dana   Levi " }), { status: "saved", full_name: "Dana Levi" });
  assert.deepEqual(await save({ full_name: "דנה בן-דוד", insurance_type: "Comprehensive" }), {
    status: "saved", full_name: "דנה בן-דוד", insurance_type: "comprehensive",
  });
  for (const unfilled of ["", "  ", "{{insurance_type}}", null]) {
    assert.deepEqual(await save({ full_name: "Dana Levi", insurance_type: unfilled }), { status: "saved", full_name: "Dana Levi" });
  }
  const partly = await save({ full_name: "Dana Levi", insurance_type: "travel" });
  assert.equal(partly.status, "invalid");
  assert.equal(partly.full_name, "Dana Levi");
  assert.equal(partly.insurance_type, "");
  assert.equal((await save({ full_name: "Dana" })).status, "invalid");
  assert.deepEqual(await save({}), { status: "nothing_received" });
  assert.equal((await post("/save-details", { full_name: "Dana Levi" }, "wrong")).http, 401);
  assert.equal((await post("/save-details", "[]")).http, 400);
});

test("save details: coverages", async (t) => {
  const { post } = await setup(t);
  const save = async (body: unknown) => (await post("/save-details", body)).body;
  assert.deepEqual(await save({ coverages: "Replacement vehicle, windshield, windshield" }), {
    status: "saved", coverages: "windshield, replacement_vehicle",
  });
  assert.equal((await save({ coverages: "extended third-party" })).coverages, "extended_third_party");
  assert.equal((await save({ coverages: "None" })).coverages, "none");
  for (const bad of ["theft", "windshield, theft", "none, windshield", ","]) {
    const result = await save({ coverages: bad });
    assert.equal(result.status, "invalid", bad);
    assert.equal(result.coverages, "", bad);
  }
  // Switching to mandatory clears coverages chosen earlier, comprehensive leaves them alone.
  assert.deepEqual(await save({ insurance_type: "mandatory", coverages: "windshield" }), {
    status: "saved", insurance_type: "mandatory", coverages: "",
  });
  assert.deepEqual(await save({ insurance_type: "comprehensive" }), { status: "saved", insurance_type: "comprehensive" });
});

type Post = Awaited<ReturnType<typeof setup>>["post"];
const CALLER = { phone: "054-1234567", license_plate: "12345678" };

/** A comprehensive call that dropped after the phone number, before the email. */
async function droppedCall(post: Post, conversation_id: string) {
  await post("/save-details", { conversation_id, insurance_type: "comprehensive" });
  await post("/vehicle-lookup", { conversation_id, license_plate: CALLER.license_plate });
  await post("/save-details", { conversation_id, full_name: "Dana Levi" });
  await post("/validate-phone", { conversation_id, phone: CALLER.phone });
}

test("submit: refuses until every detail was collected", async (t) => {
  const { post } = await setup(t, json(200, DOCUMENTED));
  const submit = async () => (await post("/submit-application", { conversation_id: "call-1" })).body;
  assert.deepEqual(await submit(), { status: "incomplete", missing: "insurance_type, full_name, phone or email" });
  await droppedCall(post, "call-1");
  assert.deepEqual(await submit(), { status: "incomplete", missing: "coverages" });
  await post("/save-details", { conversation_id: "call-1", coverages: "none" });
  assert.deepEqual(await submit(), { status: "submitted", follow_up: "email" });
  await post("/validate-email", { conversation_id: "call-1", email: "dana@example.com" });
  assert.deepEqual(await submit(), { status: "submitted", follow_up: "" });
  assert.equal((await post("/submit-application", {})).http, 400);
  assert.equal((await post("/submit-application", { conversation_id: "{{system__conversation_id}}" })).http, 400);
});

test("submit: a vehicle that was not verified is left for follow-up", async (t) => {
  const { post } = await setup(t, html(503));
  await droppedCall(post, "call-1");
  await post("/save-details", { conversation_id: "call-1", insurance_type: "mandatory" });
  assert.deepEqual((await post("/submit-application", { conversation_id: "call-1" })).body, {
    status: "submitted", follow_up: "vehicle check, email",
  });
});

test("resume: continues from the step where the call dropped", async (t) => {
  const { post, report } = await setup(t, json(200, DOCUMENTED));
  await droppedCall(post, "call-1");
  const resume = async (conversation_id: string, caller = CALLER) =>
    (await post("/resume-application", { conversation_id, ...caller })).body;
  assert.deepEqual(await resume("call-2"), {
    status: "resumed",
    next_step: "customer_details",
    details: {
      insurance_type: "comprehensive", license_plate: "12345678",
      vehicle_manufacturer: "Toyota", vehicle_model: "Corolla", vehicle_year: 2020, vehicle_color: "White",
      full_name: "Dana Levi", phone: "+972541234567", email: "", coverages: "",
    },
  });
  await post("/validate-email", { conversation_id: "call-2", email: "dana@example.com" });
  await post("/save-details", { conversation_id: "call-2", coverages: "windshield" });
  assert.equal((await post("/submit-application", { conversation_id: "call-2" })).body.status, "submitted");
  assert.deepEqual(await report(), {
    days: 7, applications: 1, confirmed: 1, confirmed_after_resume: 1,
    stopped_at: { insurance_type: 0, vehicle_details: 0, customer_details: 0, additional_coverage: 0, confirmation: 0 },
  });
  assert.deepEqual(await resume("call-3"), { status: "not_found" }, "a confirmed application is closed");
});

test("resume: both details must match, with a limit on guesses", async (t) => {
  const { post } = await setup(t, json(200, DOCUMENTED));
  await droppedCall(post, "call-1");
  const resume = async (caller: object) => (await post("/resume-application", { conversation_id: "call-2", ...CALLER, ...caller })).body;
  assert.equal((await resume({ phone: "054-123" })).status, "invalid_phone");
  assert.equal((await resume({ license_plate: "123" })).status, "invalid_plate");
  assert.deepEqual(await resume({ phone: "0541234568" }), { status: "not_found" });
  assert.deepEqual(await resume({ license_plate: "87654321" }), { status: "not_found" });
  assert.deepEqual(await resume({ license_plate: "1234567" }), { status: "not_found" });
  assert.deepEqual(await resume({}), { status: "too_many_attempts" }, "even with the right details");
});

test("resume: what the caller said in this call wins", async (t) => {
  const { post } = await setup(t, json(200, DOCUMENTED));
  await droppedCall(post, "call-1");
  await post("/save-details", { conversation_id: "call-1", coverages: "windshield" });
  await post("/save-details", { conversation_id: "call-2", insurance_type: "mandatory" });
  const { details } = (await post("/resume-application", { conversation_id: "call-2", ...CALLER })).body;
  assert.equal(details.insurance_type, "mandatory");
  assert.equal(details.coverages, "");
  assert.equal(details.full_name, "Dana Levi");
});

test("report: the step where calls stopped", async (t) => {
  const { api, post, report } = await setup(t, json(200, DOCUMENTED));
  await droppedCall(post, "call-1");
  await post("/save-details", { conversation_id: "call-2", insurance_type: "mandatory" });
  const result = await report();
  assert.equal(result.applications, 2);
  assert.equal(result.stopped_at.customer_details, 1);
  assert.equal(result.stopped_at.vehicle_details, 1);
  assert.equal((await fetch(`${api}/report`)).status, 401);
  assert.deepEqual(await report("?days=0"), { error: "days must be 1 to 90" });
});

test("storage down: the call goes on, but nothing is reported as submitted", async (t) => {
  const failing = async () => { throw new Error("storage is down"); };
  const hanging = () => new Promise<never>(() => {});
  for (const broken of [failing, hanging]) {
    const { post } = await setupWith(t, { get: broken, save: broken, findByCaller: broken, createdSince: broken });
    assert.deepEqual((await post("/validate-phone", { conversation_id: "call-1", phone: CALLER.phone })).body, { valid: true, value: "+972541234567" });
    assert.deepEqual((await post("/submit-application", { conversation_id: "call-1" })).body, { status: "service_unavailable" });
    assert.deepEqual((await post("/resume-application", { conversation_id: "call-1", ...CALLER })).body, { status: "service_unavailable" });
  }
});
