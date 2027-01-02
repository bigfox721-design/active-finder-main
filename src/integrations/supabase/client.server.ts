import { mysqlClient } from "./mysql-client";
import { internalRequest } from "../../../mysql/api.mjs";

// All server-side requests carry the user's bearer token. The local API
// rechecks the account, role and active branch before reading or writing.
export function serverClient(token: string) {
  return mysqlClient({ token, local: internalRequest });
}
