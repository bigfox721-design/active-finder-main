// In-memory stand-in for the service-role Supabase client. It implements only
// the query shapes used by src/lib/incoming-po.functions.ts and records calls
// so tests can assert what the handlers did. This is NOT a PostgreSQL/RLS
// emulator; unique indexes, triggers and policies are not modelled.

import { randomUUID } from "node:crypto";

function project(row, columns) {
  if (!columns) return { ...row };
  const selected = String(columns)
    .split(",")
    .map((column) => column.trim())
    .filter(Boolean);
  const output = {};
  for (const column of selected) {
    if (column in row) output[column] = row[column];
  }
  return output;
}

function sortRows(rows, orders) {
  const sorted = [...rows];
  // The first declared order must be the primary sort, so apply in reverse.
  for (const [column, options] of [...orders].reverse()) {
    sorted.sort((left, right) => {
      const a = left[column];
      const b = right[column];
      if (a === b) return 0;
      if (a === null || a === undefined) return 1;
      if (b === null || b === undefined) return -1;
      const comparison = a > b ? 1 : -1;
      return options?.ascending === false ? -comparison : comparison;
    });
  }
  return sorted;
}

export function createFakeAdmin(options = {}) {
  const state = {
    orders: new Map((options.orders ?? []).map((order) => [order.id, { ...order }])),
    documents: new Map((options.documents ?? []).map((document) => [document.id, { ...document }])),
    customers: new Map((options.customers ?? []).map((customer) => [customer.id, { ...customer }])),
    storage: new Map(Object.entries(options.storage ?? {})),
    failures: { ...(options.failures ?? {}) },
    insertCalls: [],
    updateCalls: [],
    deleteCalls: [],
    removeCalls: [],
    signedUrlCalls: [],
    signedUploadCalls: [],
    tableCalls: [],
  };

  function failure(name) {
    return state.failures[name] ?? null;
  }

  function rowsFor(table) {
    if (table === "incoming_production_orders") return [...state.orders.values()];
    if (table === "incoming_production_order_documents") return [...state.documents.values()];
    if (table === "customers") return [...state.customers.values()];
    return [];
  }

  function removeRows(table, rows) {
    for (const row of rows) {
      if (table === "incoming_production_orders") state.orders.delete(row.id);
      if (table === "incoming_production_order_documents") state.documents.delete(row.id);
    }
  }

  function builder(table) {
    const operation = {
      table,
      mode: "select",
      columns: null,
      payload: null,
      filters: [],
      orders: [],
      limit: null,
    };

    const api = {
      select(columns) {
        operation.columns = columns;
        return api;
      },
      insert(payload) {
        operation.mode = "insert";
        operation.payload = payload;
        return api;
      },
      update(payload) {
        operation.mode = "update";
        operation.payload = payload;
        return api;
      },
      delete() {
        operation.mode = "delete";
        return api;
      },
      eq(column, value) {
        operation.filters.push(["eq", column, value]);
        return api;
      },
      in(column, values) {
        operation.filters.push(["in", column, values]);
        return api;
      },
      order(column, orderOptions = {}) {
        operation.orders.push([column, orderOptions]);
        return api;
      },
      limit(count) {
        operation.limit = count;
        return api;
      },
      maybeSingle() {
        return execute(true);
      },
      single() {
        return execute(false);
      },
      then(onFulfilled, onRejected) {
        return execute(null).then(onFulfilled, onRejected);
      },
    };

    function matches(row) {
      return operation.filters.every(([kind, column, value]) => {
        if (kind === "eq") return row[column] === value;
        if (kind === "in") return Array.isArray(value) && value.includes(row[column]);
        return true;
      });
    }

    async function execute(singleResult) {
      state.tableCalls.push({
        table,
        mode: operation.mode,
        columns: operation.columns,
        filters: operation.filters.map(([kind, column, value]) => [kind, column, value]),
      });

      let data = null;
      let error = null;

      try {
        if (operation.mode === "select") {
          const failureName =
            table === "incoming_production_orders" ? "selectOrders" : "selectDocuments";
          if (failure(failureName)) throw new Error(failure(failureName));

          let rows = rowsFor(table).filter(matches);
          rows = sortRows(rows, operation.orders);
          if (operation.limit) rows = rows.slice(0, operation.limit);
          const projected = rows.map((row) => project(row, operation.columns));
          data = singleResult !== null ? (projected[0] ?? null) : projected;
        } else if (operation.mode === "insert") {
          if (failure("insert")) throw new Error(failure("insert"));
          const payloads = Array.isArray(operation.payload)
            ? operation.payload
            : [operation.payload];
          const inserted = payloads.map((payload) => {
            const row = {
              id: payload.id ?? randomUUID(),
              created_at: payload.created_at ?? new Date().toISOString(),
              ...payload,
            };
            if (table === "incoming_production_order_documents") {
              state.documents.set(row.id, row);
            }
            if (table === "customers") {
              state.customers.set(row.id, row);
            }
            state.insertCalls.push({ table, payload: { ...payload }, row: { ...row } });
            return row;
          });
          data = singleResult !== null ? (inserted[0] ?? null) : inserted;
          data = Array.isArray(data)
            ? data.map((row) => project(row, operation.columns))
            : data && project(data, operation.columns);
        } else if (operation.mode === "update") {
          if (failure("update")) throw new Error(failure("update"));
          const updated = rowsFor(table)
            .filter(matches)
            .map((row) => {
              Object.assign(row, operation.payload);
              state.updateCalls.push({
                table,
                filters: operation.filters.map(([kind, column, value]) => [kind, column, value]),
                payload: { ...operation.payload },
              });
              return row;
            });
          const projected = updated.map((row) => project(row, operation.columns));
          data = singleResult !== null ? (projected[0] ?? null) : projected;
        } else if (operation.mode === "delete") {
          if (failure("delete")) throw new Error(failure("delete"));
          const deleted = rowsFor(table).filter(matches);
          removeRows(table, deleted);
          state.deleteCalls.push({
            table,
            filters: operation.filters.map(([kind, column, value]) => [kind, column, value]),
            rows: deleted.map((row) => ({ ...row })),
          });
          data = deleted.map((row) => project(row, operation.columns ?? "id"));
        }
      } catch (caught) {
        error = { message: caught instanceof Error ? caught.message : String(caught) };
        data = null;
      }

      return { data, error };
    }

    return api;
  }

  return {
    state,
    from(table) {
      return builder(table);
    },
    storage: {
      from() {
        return {
          async download(path) {
            if (failure("download")) {
              return { data: null, error: { message: failure("download") } };
            }
            const bytes = state.storage.get(path);
            if (bytes === undefined) {
              return { data: null, error: { message: "Object not found" } };
            }
            return { data: new Blob([bytes], { type: "application/pdf" }), error: null };
          },
          async createSignedUploadUrl(path) {
            state.signedUploadCalls.push(path);
            if (failure("createSignedUploadUrl")) {
              return { data: null, error: { message: failure("createSignedUploadUrl") } };
            }
            return { data: { token: `token:${path}` }, error: null };
          },
          async createSignedUrl(path, expiresInSeconds) {
            state.signedUrlCalls.push({ path, expiresInSeconds });
            if (failure("createSignedUrl")) {
              return { data: null, error: { message: failure("createSignedUrl") } };
            }
            return {
              data: {
                signedUrl: `https://example.test/signed?path=${encodeURIComponent(path)}`,
              },
              error: null,
            };
          },
          async remove(paths) {
            state.removeCalls.push([...paths]);
            if (failure("remove")) {
              return { data: null, error: { message: failure("remove") } };
            }
            for (const path of paths) state.storage.delete(path);
            return { data: paths.map((path) => ({ name: path })), error: null };
          },
        };
      },
    },
  };
}
