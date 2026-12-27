# vehicle-api

The API behind a car insurance onboarding voice agent on the Encore platform. It looks up vehicles, validates what the caller says, saves the application as the call goes, and lets a caller whose call dropped continue from where they stopped.

Node.js 24 running TypeScript directly, no web framework, Firestore for storage, deployed on Cloud Run.

## Endpoints

Every endpoint except `/health` needs the `x-api-key` header.

| Endpoint | Body | Answer |
|---|---|---|
| `GET /health` | | `{ ok: true }` |
| `POST /vehicle-lookup` | `license_plate` | `status`: `found`, `not_found`, `invalid_plate`, `service_unavailable`, and `vehicle` |
| `POST /validate-phone` | `phone` | `valid`, `value` in +972 format |
| `POST /validate-email` | `email` | `valid`, `value` |
| `POST /save-details` | any of `insurance_type`, `full_name`, `coverages` | `status`: `saved`, `invalid`, `nothing_received`, and the saved fields |
| `POST /submit-application` | `conversation_id` | `status`: `submitted` with `follow_up`, `incomplete` with `missing`, `service_unavailable` |
| `POST /resume-application` | `conversation_id`, `phone`, `license_plate` | `status`: `resumed` with `next_step` and `details`, `not_found`, `invalid_phone`, `invalid_plate`, `too_many_attempts`, `service_unavailable` |
| `GET /report?days=7` | | confirmed applications, how many were confirmed after a dropped call, and the step where the others stopped |

The first four POST endpoints also accept `conversation_id`. With it, the detail is saved to the application of that call. Without it, they only validate.

## Where things are

| File | What it does |
|---|---|
| `src/server.ts` | Routes, API key, error handling |
| `src/vehicle-client.ts` | Calls the vehicle service: timeout, one retry, and reading its answers |
| `src/validation.ts` | The rules for each detail |
| `src/details.ts` | Which fields are returned to the agent |
| `src/applications.ts` | Submit, resume and the report |
| `src/store.ts` | Firestore, and an in-memory store for tests |

## Decisions

- **Business outcomes return HTTP 200 with a `status`.** The agent has to read the result and talk about it. 4xx means the tool is set up wrong.
- **"Not found" and "service unavailable" are different answers.** In the first the agent asks for the plate again. In the second the plate is probably fine, so the call goes on and the vehicle is verified later.
- **Two attempts of up to 3.5 seconds each.** Every extra second is silence on the line.
- **An invalid value comes back empty.** The platform keeps the old value of a variable when a field is missing and clears it when the field is empty, so a rejected correction does not leave the old value behind.
- **The model decides when to submit, the code decides whether it can be accepted.** `/submit-application` refuses an application with missing details.
- **A storage failure does not stop the call.** Saving during the call is best effort and logged. Submitting is not: if it cannot be recorded, the agent is told so.
- **Resuming needs both the phone and the plate,** with three attempts per call, and the answer never says which one was wrong. Applications can be resumed for seven days.

## Known limits

- Only the success response of the vehicle service is documented. How `interpret()` in `src/vehicle-client.ts` reads "not found" and "invalid plate" is an assumption, because the service was down while this was built.
- A license plate is visible to anyone, so phone and plate are light verification. A real product should add a code by SMS.
- The attempt limit is per call. A caller can call again and get three more.
- Saved applications are not deleted automatically. Real customer data would need a retention period.

## Run and test

```sh
npm ci
npm test
npm run typecheck
API_KEY=local STORE=memory npm start
```

```sh
curl -X POST localhost:8080/validate-phone -H "x-api-key: local" -d '{"phone": "054-123-4567"}'
```

| Variable | |
|---|---|
| `API_KEY` | Required |
| `STORE` | `memory` to run without Firestore |
| `VEHICLE_SERVICE_URL` | Another vehicle service, for example a fake one |
| `PORT` | 8080 by default |

## Deploy

```sh
gcloud run deploy vehicle-api --source . --region us-central1
```

The API key comes from Secret Manager, and the service account needs `roles/datastore.user`.
