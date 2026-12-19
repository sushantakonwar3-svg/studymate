import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOKEN_FILE = path.join(__dirname, "..", "uploads", ".drive-oauth.json");
const SCOPES = "https://www.googleapis.com/auth/drive";

let cached = null; // { refreshToken, folderId }
let accessTokenCache = null; // { token, expiresAt }

function readTokenFile() {
  try {
    return JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
  } catch {
    return null;
  }
}

function writeTokenFile(data) {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(data, null, 2));
}

function getOAuthConfig() {
  const clientId = (process.env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) return null;
  const redirectUri =
    (process.env.GOOGLE_OAUTH_REDIRECT_URI || "").trim() ||
    (process.env.PUBLIC_URL
      ? process.env.PUBLIC_URL.replace(/\/$/, "") + "/api/drive/callback"
      : `http://localhost:${process.env.PORT || 3000}/api/drive/callback`);
  return { clientId, clientSecret, redirectUri };
}

function loadCredentials() {
  if (cached) return cached;
  const file = readTokenFile() || {};
  const refreshToken = (process.env.GOOGLE_DRIVE_REFRESH_TOKEN || file.refreshToken || "").trim();
  const folderId = (process.env.GOOGLE_DRIVE_FOLDER_ID || file.folderId || "").trim();
  if (!refreshToken) return null;
  cached = { refreshToken, folderId };
  return cached;
}

export function isOAuthConfigured() {
  return Boolean(getOAuthConfig());
}

export function isDriveConfigured() {
  return Boolean(getOAuthConfig() && loadCredentials()?.refreshToken);
}

export function getAuthUrl() {
  const cfg = getOAuthConfig();
  if (!cfg) throw new Error("Google OAuth is not set up. Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET.");
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export async function exchangeCode(code) {
  const cfg = getOAuthConfig();
  if (!cfg) throw new Error("Google OAuth is not set up.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error_description || data.error || `HTTP ${res.status}`);
  }
  if (!data.refresh_token) {
    throw new Error("Google did not return a refresh token. Please try connecting again.");
  }
  const existing = readTokenFile() || {};
  const record = {
    refreshToken: data.refresh_token,
    folderId: existing.folderId || "",
    savedAt: new Date().toISOString(),
  };
  writeTokenFile(record);
  cached = { refreshToken: record.refreshToken, folderId: record.folderId };
  accessTokenCache = null;
  return record;
}

async function getAccessToken() {
  if (accessTokenCache && accessTokenCache.expiresAt > Date.now() + 60_000) {
    return accessTokenCache.token;
  }
  const creds = loadCredentials();
  if (!creds?.refreshToken) throw new Error("Google Drive is not connected.");
  const cfg = getOAuthConfig();
  if (!cfg) throw new Error("Google OAuth is not set up.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error_description || data.error || `HTTP ${res.status}`);
  }
  accessTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return accessTokenCache.token;
}

async function persistFolderId(folderId) {
  const file = readTokenFile() || {};
  file.folderId = folderId;
  writeTokenFile(file);
  if (cached) cached.folderId = folderId;
}

async function findOrCreateFolder() {
  const envId = (process.env.GOOGLE_DRIVE_FOLDER_ID || "").trim();
  if (envId) return envId;
  const creds = loadCredentials();
  if (creds?.folderId) return creds.folderId;

  const token = await getAccessToken();
  const q = encodeURIComponent(
    "name = 'StudyMate Uploads' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=1`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const searchData = await searchRes.json().catch(() => ({}));
  if (searchRes.ok && searchData.files?.length) {
    const id = searchData.files[0].id;
    await persistFolderId(id);
    return id;
  }

  const createRes = await fetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "StudyMate Uploads",
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    throw new Error(createData?.error?.message || `HTTP ${createRes.status}`);
  }
  await persistFolderId(createData.id);
  return createData.id;
}

export async function uploadToDrive({ buffer, filename, mimeType, expiresAt }) {
  const token = await getAccessToken();
  const folderId = await findOrCreateFolder();

  const boundary = `studymate_${crypto.randomBytes(12).toString("hex")}`;
  const metadata = {
    name: filename,
    parents: [folderId],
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
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=" +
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

export async function deleteExpiredDriveFiles(cutoffIso) {
  const token = await getAccessToken();
  const folderId = await findOrCreateFolder();
  const q = `'${folderId}' in parents and trashed = false and createdTime < '${cutoffIso}'`;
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
