import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as access from "../src/lib/account-access.ts";

const require = createRequire(import.meta.url);
const roles = ["manager", "user", "purchase", "quality", "accounts"];
const source = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

// Evaluate real TSX components with only their providers, page bodies and navigation stubbed.
function component(file, bindings) {
  const { outputText } = ts.transpileModule(source(file), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  const localRequire = (name) => {
    if (Object.hasOwn(bindings, name)) return bindings[name];
    if (name.startsWith("@/pages/"))
      return { default: () => React.createElement("p", null, "private-content") };
    if (name === "react/jsx-runtime") return require(name);
    throw Error("Unexpected component dependency " + name);
  };
  new Function("exports", "require", outputText)(exports, localRequire);
  return exports;
}

function screen(role, options = {}) {
  const redirects = [];
  const state = {
    role: { id: "self", role, branch_id: role === "manager" ? null : "A" },
    loading: false,
    ...options.profile,
  };
  const bindings = {
    react: { ...React, useEffect: (fn) => fn() },
    "@/lib/router-shim": { useNavigate: () => (path) => redirects.push(path) },
    "@/integrations/supabase/client": { supabase: {} },
    "@/hooks/useAuth": {
      useAuth: () => ({ user: { id: "self" }, loading: false, ...options.auth }),
    },
    "@/hooks/useRole": { useRole: () => state },
    "@/hooks/useBranch": {
      useBranch: () => ({ authoritativeLoading: false, branchId: "A", ...options.branch }),
    },
    "@/lib/account-access": access,
    "lucide-react": { Loader2: () => null },
    "@tanstack/react-router": { createFileRoute: (path) => (config) => ({ ...config, path }) },
  };
  const guard = component("src/components/ProtectedRoute.tsx", bindings);
  bindings["@/components/ProtectedRoute"] = guard;
  return {
    redirects,
    render(route) {
      const { Route } = component("src/routes/" + route + ".tsx", bindings);
      return renderToStaticMarkup(React.createElement(Route.component));
    },
    shared(roles) {
      return renderToStaticMarkup(
        React.createElement(guard.ProtectedRoute, { roles }, "private-content"),
      );
    },
  };
}

for (const role of roles) {
  test(role + " redirects to its own dashboard and cannot render any other dashboard", () => {
    const router = screen(role);
    router.render("index");
    assert.deepEqual(router.redirects, ["/" + role + "-dashboard"]);
    for (const target of roles) {
      const page = screen(role);
      assert.equal(page.render(target + "-dashboard").includes("private-content"), role === target);
      assert.deepEqual(page.redirects, role === target ? [] : ["/" + role + "-dashboard"]);
    }
    assert.equal(
      router.shared(["manager", "quality"]).includes("private-content"),
      ["manager", "quality"].includes(role),
    );
  });
}
test("Bill of Materials redirects Accounts and remains available to managers", () => {
  const accounts = screen("accounts");
  assert.equal(accounts.render("bom").includes("private-content"), false);
  assert.deepEqual(accounts.redirects, ["/accounts-dashboard"]);
  assert.ok(screen("manager").render("bom").includes("private-content"));
});

test("no protected child mounts during login, role lookup, branch change, or profile failure", () => {
  for (const options of [
    { auth: { loading: true } },
    { auth: { user: null } },
    { profile: { role: null, loading: true } },
    { profile: { role: null } },
    { profile: { error: Error("Unavailable") } },
    { profile: { role: { id: "another", role: "user", branch_id: "A" } } },
    { branch: { authoritativeLoading: true } },
    { branch: { error: "Invalid selection" } },
    { branch: { branchId: null } },
    { branch: { branchId: "B" } },
  ]) {
    const router = screen("user", options);
    assert.doesNotMatch(router.render("user-dashboard"), /private-content/);
    assert.doesNotMatch(router.shared(undefined), /private-content/);
  }
});

test("fixed branches ignore stored preferences and reject switches; managers switch via RPC", async () => {
  for (const role of roles) {
    const calls = [];
    const db = {
      rpc: async (name, args) => {
        calls.push([name, args]);
        return { error: null };
      },
      auth: { getSession: async () => ({ data: { session: { user: { id: "self" } } } }) },
    };
    const cached = [];
    const cache = {
      cancelQueries: async () => {},
      setQueryData: (key, id) => cached.push(id),
      invalidateQueries: async () => {},
    };
    const branches = [{ id: "A" }, { id: "B" }];
    const bindings = {
      react: { ...React, useRef: () => ({ current: false }) },
      "@tanstack/react-query": {
        useQueryClient: () => cache,
        useQuery: ({ queryKey }) => ({
          data: queryKey[0] === "branches" ? branches : "B",
          isLoading: false,
        }),
      },
      "./useRole": { useRole: () => ({ role: { role, branch_id: "A" }, loading: false }) },
      "./useAuth": { useAuth: () => ({ user: { id: "self" } }) },
      "@/integrations/supabase/client": { supabase: db },
      sonner: { toast: { error: () => assert.fail("unexpected switch failure") } },
    };
    const { BranchProvider } = component("src/hooks/useBranch.tsx", bindings);
    const value = BranchProvider({ children: null }).props.value;
    assert.equal(value.branchId, role === "manager" ? "B" : "A");
    await value.setBranchId("unknown");
    await value.setBranchId(role === "manager" ? "A" : "B");
    assert.deepEqual(
      calls,
      role === "manager" ? [["set_selected_branch", { p_branch_id: "A" }]] : [],
    );
    assert.deepEqual(cached, role === "manager" ? ["A"] : []);
  }
});

test("migration contract covers branch reads, both update images, transfers and manager protection without executing SQL", () => {
  const sql = source("supabase/migrations/20261228000001_account_branch_authorization.sql");
  assert.match(sql, /u\.id = auth\.uid\(\)[\s\S]*u\.branch_id = p_branch/);
  assert.match(sql, /a\.attname='branch_id'/);
  assert.match(sql, /AS RESTRICTIVE FOR UPDATE TO authenticated USING \(%s\) WITH CHECK \(%s\)/);
  for (const op of ["SELECT", "INSERT", "DELETE"])
    assert.ok(sql.includes("AS RESTRICTIVE FOR " + op + " TO authenticated"));
  assert.match(
    sql,
    /erp_branch_allowed\(source_branch_id\) OR public.erp_branch_allowed\(dest_branch_id\)/,
  );
  assert.equal(sql.match(/role<>'manager'/g).length, 2);
  assert.doesNotMatch(sql, /\b(?:DELETE FROM|UPDATE|INSERT INTO) auth\.users/i);
});
