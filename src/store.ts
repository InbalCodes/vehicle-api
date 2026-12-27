import { Firestore } from "@google-cloud/firestore";
import type { Application, Details } from "./applications.ts";

/** The status code Firestore gives when the document does not exist. */
const NOT_FOUND = 5;

export interface Store {
  get(id: string): Promise<Application | undefined>;
  /** Creates the application or updates only the given fields. */
  save(id: string, details: Details): Promise<void>;
  findByCaller(phone: string, plate: string): Promise<Application[]>;
  createdSince(since: string): Promise<Application[]>;
}

export function firestoreStore(): Store {
  // REST instead of gRPC: a shorter cold start, and the caller hears a cold start as silence.
  const db = new Firestore({ preferRest: true, ignoreUndefinedProperties: true });
  const applications = db.collection("applications");
  const read = (snapshot: FirebaseFirestore.QuerySnapshot) => snapshot.docs.map((doc) => doc.data() as Application);
  return {
    async get(id) {
      return (await applications.doc(id).get()).data() as Application | undefined;
    },
    // Only the given fields are written, so two tools saving at the same time do not erase each other.
    async save(id, details) {
      const now = new Date().toISOString();
      try {
        await applications.doc(id).update({ ...details, updated_at: now });
      } catch (error) {
        if ((error as { code?: unknown }).code !== NOT_FOUND) throw error;
        await applications.doc(id).set({ conversation_id: id, created_at: now, ...details, updated_at: now }, { merge: true });
      }
    },
    async findByCaller(phone, plate) {
      return read(await applications.where("phone", "==", phone).where("license_plate", "==", plate).get());
    },
    async createdSince(since) {
      return read(await applications.where("created_at", ">=", since).get());
    },
  };
}

/** For the tests and for running locally. */
export function memoryStore(): Store {
  const applications = new Map<string, Application>();
  return {
    async get(id) {
      return applications.get(id);
    },
    async save(id, details) {
      const now = new Date().toISOString();
      const existing = applications.get(id) ?? { conversation_id: id, created_at: now, updated_at: now };
      applications.set(id, { ...existing, ...details, updated_at: now });
    },
    async findByCaller(phone, plate) {
      return [...applications.values()].filter((found) => found.phone === phone && found.license_plate === plate);
    },
    async createdSince(since) {
      return [...applications.values()].filter((found) => found.created_at >= since);
    },
  };
}
