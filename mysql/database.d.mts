export interface Identity {
  id: string;
  role: "manager" | "user" | "quality" | "purchase" | "accounts";
  email: string;
  branch_id: string | null;
  selected_branch_id: string | null;
}
export function identity(token?: string): Promise<Identity | null>;
