import crypto from "node:crypto";

const SCOPE = "https://www.googleapis.com/auth/drive";
let cachedToken = null; // { token, expiresAt }

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function getConfig() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const folderId = (process.env.GOOGLE_DRIVE_FOLDER_ID || "").trim();
  if (!raw || !folderId) return null;

  let creds;
  try {
    creds = JSON.parse(raw);
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.");
  }
  if (!creds.client_email || !creds.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.");
  }
  return {
    clientEmail: creds.client_email,
    privateKey: String(creds.private_key).replace(/\\n/g, "\n"),
    folderId,
  };
}

export function isDriveConfigured() {
  try {
    return Boolean(getConfig());
  } catch {
    return false;
  }
}

async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.token;
  }

  const cfg = getConfig();
  if (!cfg) throw new Error("Google Drive is not configured.");

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: cfg.clientEmail,
      scope: SCOPE,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  const signature = signer.sign(cfg.privateKey).toString("base64url");
  const assertion = `${header}.${payload}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Google sign-in failed: ${data.error_description || data.error || res.status}`);
  }

  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return cachedToken.token;
}

export async function uploadToDrive({ buffer, filename, mimeType, expiresAt }) {
  const cfg = getConfig();
  const token = await getAccessToken();
  const boundary = `studymate_${crypto.randomBytes(12).toString("hex")}`;

  const metadata = {
    name: filename,
    parents: [cfg.folderId],
    appProperties: { app: "studymate", expiresAt },
  };

  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    ),
    buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const url =
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=" +
    encodeURIComponent("id,name,webViewLink,createdTime");

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Google Drive upload failed: ${message}`);
  }
  return { id: data.id, link: data.webViewLink || null };
}

// Deletes files in the app folder that are older than the cutoff time.
export async function deleteExpiredDriveFiles(cutoffIso) {
  const cfg = getConfig();
  const token = await getAccessToken();
  const q = `'${cfg.folderId}' in parents and trashed = false and createdTime < '${cutoffIso}'`;
  let deleted = 0;
  let pageToken = "";

  do {
    const params = new URLSearchParams({
      q,
      fields: "nextPageToken,files(id,name)",
      pageSize: "100",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);

    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data?.error?.message || `HTTP ${res.status}`;
      throw new Error(`Google Drive list failed: ${message}`);
    }

    for (const file of data.files || []) {
      const del = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?supportsAllDrives=true`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
      );
      if (del.ok || del.status === 404) deleted += 1;
    }
    pageToken = data.nextPageToken || "";
  } while (pageToken);

  return deleted;
}
