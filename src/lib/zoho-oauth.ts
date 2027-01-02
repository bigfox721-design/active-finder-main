export const zohoDomains = ["com", "in", "eu", "com.au", "jp", "ca", "sa", "com.cn"];

export async function readZohoToken(response: Response, domain: string) {
  const data = await response.json().catch(() => null);
  switch (data?.error) {
    case "invalid_client_secret":
      throw new Error(`Zoho rejected the Client Secret. Check the secret for this Client ID in the zoho.${domain} data center.`);
    case "invalid_client":
    case "invalid_client_id":
      throw new Error("Check the Zoho Client ID and data center in Edit Credentials.");
    case "invalid_code":
    case "invalid_grant":
    case "invalid_token":
      throw new Error("Zoho rejected the token. Generate a new refresh token for the same client and region.");
    case "invalid_scope":
      throw new Error("The Zoho token needs the required Books permissions.");
  }
  if (response.status === 429) throw new Error("Zoho rate limit reached. Try again later.");
  if (!response.ok || typeof data?.access_token !== "string" || !data.access_token.trim()) {
    throw new Error(`Zoho could not issue an access token (HTTP ${response.status}). Check the saved credentials.`);
  }
  return data as { access_token: string; expires_in: number; refresh_token?: string };
}
