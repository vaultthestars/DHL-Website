import { GoogleAuth, type JWT } from "google-auth-library";

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

export const DEFAULT_FAMILY_TREE_SHEET_ID =
  "12EylE3fm83UhmpmZanB6BMtnrFAMHkZV5VMiJ5M398Y";

export function getFamilyTreeSheetId(): string {
  return (
    process.env.FAMILY_TREE_SHEET_ID?.trim() || DEFAULT_FAMILY_TREE_SHEET_ID
  );
}

/** Browser-build + Vercel runtime both expose this name. */
export function getSheetsApiKey(): string | null {
  const key =
    process.env.REACT_APP_GOOGLE_SHEETS_API_KEY?.trim() ||
    process.env.GOOGLE_SHEETS_API_KEY?.trim() ||
    "";
  return key || null;
}

export type SheetsAuthMode = "service_account" | "api_key" | "none";

export type SheetsCredentialsStatus =
  | { ok: true; mode: "service_account" | "api_key"; canWrite: boolean }
  | { ok: false; mode: "none"; reason: string };

/** Parse service-account JSON from env (raw JSON or base64). */
function loadServiceAccountCredentials(): Record<string, unknown> | null {
  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const decoded = rawJson.startsWith("{")
        ? rawJson
        : Buffer.from(rawJson, "base64").toString("utf8");
      return JSON.parse(decoded) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (email && key) {
    return {
      type: "service_account",
      client_email: email,
      private_key: key.replace(/\\n/g, "\n"),
    };
  }
  return null;
}

export function getSheetsAuthMode(): SheetsAuthMode {
  if (loadServiceAccountCredentials()) {
    return "service_account";
  }
  if (getSheetsApiKey()) {
    return "api_key";
  }
  return "none";
}

export function getSheetsCredentialsStatus(): SheetsCredentialsStatus {
  const mode = getSheetsAuthMode();
  if (mode === "service_account") {
    return { ok: true, mode, canWrite: true };
  }
  if (mode === "api_key") {
    return {
      ok: true,
      mode,
      canWrite: false,
    };
  }
  return {
    ok: false,
    mode: "none",
    reason:
      "Missing Google Sheets credentials. Set REACT_APP_GOOGLE_SHEETS_API_KEY (read, sheet must be shared “Anyone with the link can view”) or a service account JSON for read+write.",
  };
}

export function assertSheetsWriteAccess(): void {
  const status = getSheetsCredentialsStatus();
  if (!status.ok) {
    throw new Error(status.reason);
  }
  if (!status.canWrite) {
    throw new Error(
      "REACT_APP_GOOGLE_SHEETS_API_KEY can only read public sheets. To write People/Relations (or sync Forms back into People), add a Google service account (GOOGLE_SERVICE_ACCOUNT_JSON) and share the sheet with that email as Editor."
    );
  }
}

let authClientPromise: Promise<JWT> | null = null;

export async function getSheetsAuthClient(): Promise<JWT> {
  if (!authClientPromise) {
    authClientPromise = (async () => {
      const credentials = loadServiceAccountCredentials();
      if (!credentials) {
        throw new Error(
          "Service account required for this Sheets operation"
        );
      }
      const auth = new GoogleAuth({
        credentials,
        scopes: [SHEETS_SCOPE],
      });
      return (await auth.getClient()) as JWT;
    })();
  }
  return authClientPromise;
}

export async function sheetsAccessToken(): Promise<string> {
  const client = await getSheetsAuthClient();
  const token = await client.getAccessToken();
  if (!token.token) {
    throw new Error("Failed to obtain Google Sheets access token");
  }
  return token.token;
}
