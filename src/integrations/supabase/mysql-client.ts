import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types";

type Session = { access_token: string; expires_at: number; user: { id: string; email: string } };
type Listener = (event: string, session: Session | null) => void;
const key = "bigfox-session";
export function mysqlClient(options: { token?: string; local?: typeof fetch } = {}) {
  const browser = typeof window !== "undefined" && !options.local;
  const base = browser ? location.origin : "http://localhost";
  const listeners = new Set<Listener>();
  const session = (): Session | null => {
    if (!browser) return null;
    try {
      const parsed = JSON.parse(sessionStorage.getItem(key) ?? "null");
      if (
        parsed &&
        typeof parsed.access_token === "string" &&
        /^[a-f0-9]{64}$/.test(parsed.access_token) &&
        Number.isFinite(parsed.expires_at) &&
        typeof parsed.user?.id === "string"
      )
        return parsed;
    } catch {
      // A malformed session cannot be used for authentication.
    }
    sessionStorage.removeItem(key);
    return null;
  };
  function change(event: string, value: Session | null) {
    if (!browser) return;
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    watchExpiry(value);
    for (const listener of listeners) listener(event, value);
  }
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function watchExpiry(current: Session | null) {
    clearTimeout(expiry);
    if (!current || !browser) return;
    expiry = setTimeout(() => {
      if (session()?.access_token === current.access_token) change("SIGNED_OUT", null);
    }, Math.max(0, current.expires_at * 1000 - Date.now()));
  }
  const send: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const token = options.token || session()?.access_token;
    if (token) headers.set("authorization", "Bearer " + token);
    const response = await (options.local ?? fetch)(input, { ...init, headers });
    if (response.status === 401 && browser && token && session()?.access_token === token)
      change("SIGNED_OUT", null);
    return response;
  };
  const db = new PostgrestClient(base + "/api/data", { fetch: send });
  async function call(action: string, body: unknown = {}) {
    try {
      const response = await send(base + "/api/" + action, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      return response.ok ? { data, error: null } : { data: null, error: new Error(data.message) };
    } catch {
      return { data: null, error: new Error("Database service unavailable") };
    }
  }
  const auth = {
    async signInWithPassword(input: unknown) {
      const result = await call("login", input);
      if (result.data) change("SIGNED_IN", result.data);
      return result;
    },
    async signOut() {
      const result = await call("logout");
      change("SIGNED_OUT", null);
      return result;
    },
    async getSession() {
      const current = session();
      if (current && current.expires_at <= Date.now() / 1000) {
        change("SIGNED_OUT", null);
        return { data: { session: null }, error: null };
      }
      return { data: { session: current }, error: null };
    },
    async getUser() {
      return call("user");
    },
    onAuthStateChange(listener: Listener) {
      listeners.add(listener);
      const initial = session();
      watchExpiry(initial);
      if (!initial) {
        queueMicrotask(() => {
          if (listeners.has(listener) && !session()) listener("INITIAL_SESSION", null);
        });
        return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
      }
      void call("user").then((result) => {
        if (!listeners.has(listener) || initial.access_token !== session()?.access_token) return;
        if (result.data?.user?.id !== initial.user.id) {
          change("SIGNED_OUT", null);
          return;
        }
        listener("INITIAL_SESSION", initial);
      });
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
    resetPasswordForEmail: (email: string) => call("reset", { email }),
    async updateUser(body: { password: string }) {
      const previous = session();
      const result = await call("password", { ...body, key: location.hash.slice(1) });
      if (!result.error && previous && previous.access_token === session()?.access_token)
        change("SIGNED_OUT", null);
      return result;
    },
    admin: {
      listUsers: (body: unknown) => call("accounts/list", body),
      getUserById: (id: string) => call("accounts/get", { id }),
      createUser: (body: unknown) => call("accounts/create", body),
    },
  };
  const storage = {
    from: (bucket: string) => ({
      getPublicUrl: (path: string) => ({
        data: {
          publicUrl: "/api/files/" + encodeURIComponent(bucket) + "/" + encodeURIComponent(path),
        },
      }),
      list: (dir: string, opts: unknown) => call("files/list", { bucket, dir, opts }),
      remove: (paths: string[]) => call("files/remove", { bucket, paths }),
      createSignedUrl: (path: string, seconds: number) =>
        call("files/sign", { bucket, path, seconds }),
      createSignedUploadUrl: (orderId: string, options: { fileName: string; sizeBytes: number; expectedDocumentId?: string | null }) =>
        call("files/incoming-ticket", { bucket, orderId, ...options }),
      async uploadToSignedUrl(path: string, token: string, file: Blob, opts: { contentType?: string } = {}) {
        const response = await send(base + "/api/files/incoming-upload", {
          method: "POST",
          headers: {
            "content-type": opts.contentType || file.type,
            "x-bucket": bucket,
            "x-path": path,
            "x-upload-token": token,
          },
          body: file,
        });
        const data = await response.json();
        return response.ok ? { data, error: null } : { data: null, error: new Error(data.message) };
      },
      async upload(path: string, file: Blob, opts: { contentType?: string } = {}) {
        const response = await send(base + "/api/files/upload", {
          method: "POST",
          headers: {
            "content-type": opts.contentType || file.type,
            "x-bucket": bucket,
            "x-path": encodeURIComponent(path),
          },
          body: file,
        });
        return response.ok
          ? { data: bucket === "qc-photos" ? await response.json() : { path }, error: null }
          : { data: null, error: new Error("File upload failed") };
      },
      async download(path: string) {
        const incoming = bucket === "incoming-production-orders";
        const response = await send(base + "/api/files/" + (incoming ? "incoming-read" : "read"), {
          method: "POST",
          body: JSON.stringify(incoming ? { bucket, key: path } : { bucket, path }),
        });
        return response.ok
          ? { data: await response.blob(), error: null }
          : { data: null, error: new Error("File unavailable") };
      },
    }),
  };
  const bucket = "incoming-production-orders";
  const incomingDocuments = {
    ticket: storage.from(bucket).createSignedUploadUrl,
    register: (input: { orderId: string; path: string; fileName: string }) =>
      call("files/incoming-register", { bucket, ...input }),
    sign: (orderId: string, documentId: string) =>
      call("files/incoming-sign", { bucket, orderId, documentId }),
    remove: (orderId: string, documentId: string) =>
      call("files/incoming-delete", { bucket, orderId, documentId }),
  };
  return {
    maintenance: (action: "status" | "prepare" | "execute" | "release", input: unknown = {}) =>
      call("maintenance/" + action, input),
    incomingDocuments,
    async salesOrderPdf(input: {orderId:string;file:File}) {
      const response=await send(base+"/api/files/sales-order-pdf",{
        method:"POST",headers:{"content-type":"application/pdf","x-order-id":input.orderId,
          "x-file-name":encodeURIComponent(input.file.name)},body:input.file,
      });
      const data=await response.json();
      if(!response.ok)throw new Error(data.message||"Sales order upload failed");
      return data as {document_id:string;is_primary:boolean};
    },
    async invoicePdf(input: {invoiceId:string;orderId:string;documentType:string;file:File}) {
      const response = await send(base + "/api/files/invoice-pdf", {
        method: "POST",
        headers: {
          "content-type": "application/pdf",
          "x-invoice-id": input.invoiceId,
          "x-order-id": input.orderId,
          "x-document-type": input.documentType,
          "x-file-name": encodeURIComponent(input.file.name),
        },
        body: input.file,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Invoice upload failed");
      return data as {document_id:string;version:number;document_type:string};
    },
    from: db.from.bind(db),
    rpc: db.rpc.bind(db),
    auth,
    storage,
    functions: {
      invoke: (name: string, opts: { body: unknown }) => call("functions/" + name, opts.body),
    },
  } as unknown as SupabaseClient<Database> & {
    incomingDocuments: typeof incomingDocuments;
    salesOrderPdf(input:{orderId:string;file:File}):Promise<{document_id:string;is_primary:boolean}>;
    invoicePdf(input: {invoiceId:string;orderId:string;documentType:string;file:File}): Promise<{document_id:string;version:number;document_type:string}>;
    maintenance: (action: "status" | "prepare" | "execute" | "release", input?: unknown) =>
      Promise<{ data: MaintenanceStatus; error: Error | null }>;
  };
}

export type MaintenanceStatus = {
  enabled: boolean;
  status?: "idle" | "running" | "completed" | "released" | "storage_pending" | "storage_failed";
  owned?: boolean;
  expired?: boolean;
  expiresAt?: string;
  operationId?: string;
  fencingToken?: string;
  backupVerified?: boolean;
  summary?: {
    counts: Record<string, number>;
    buckets: Record<string, { remove: number; protected: number; unreferenced: number }>;
    missing: number;
    files: number;
    retained: number;
  };
};
