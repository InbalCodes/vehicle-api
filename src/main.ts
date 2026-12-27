import { createApi } from "./server.ts";
import { firestoreStore, memoryStore } from "./store.ts";

const apiKey = process.env.API_KEY;
if (!apiKey) throw new Error("API_KEY is required");

const port = Number(process.env.PORT ?? 8080);

createApi({
  apiKey,
  vehicleService: {
    baseUrl:
      process.env.VEHICLE_SERVICE_URL ?? "https://insurance-webhook-945894769129.us-central1.run.app",
    timeoutMs: 3500,
    retryDelayMs: 300,
  },
  store: process.env.STORE === "memory" ? memoryStore() : firestoreStore(),
  storeTimeoutMs: 2500,
}).listen(port, () => console.log(`Listening on port ${port}`));
