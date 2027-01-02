import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { mysqlClient } from "./mysql-client";
import { authenticatedRequest } from "../../../mysql/api.mjs";
import { identity } from "../../../mysql/database.mjs";
import { serverClient } from "./client.server";

export const requireSupabaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const headers = getRequest()?.headers;
    if (!headers) throw Error("Unauthorized: No request headers available");
    const authorization = headers.get("authorization");
    if (!authorization) throw Error("Unauthorized: No authorization header provided");
    const token = authorization.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const user = await identity(token);
    if (!token || !user) throw Error("Unauthorized");
    return next({
      context: {
        supabase: mysqlClient({ token, local: authenticatedRequest }),
        serverDb: serverClient(token),
        sessionToken: token,
        userId: user.id,
        claims: { sub: user.id },
      },
    });
  },
);
