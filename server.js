import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mammoth from "mammoth";
import pdfParse from "pdf-parse/lib/pdf-parse.js";
import { isDriveConfigured, uploadToDrive, deleteExpiredDriveFiles, isOAuthConfigured, getAuthUrl, exchangeCode } from "./lib/drive.js";
import { isGeminiConfigured, generateAnswer } from "./lib/gemini.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const UPLOAD_DIR = path.join(__dirname, "uploads");
const PORT = Number(process.env.PORT) || 3000;

const MAX_CHARS = 30_000;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const RETENTION_DAYS = Math.max(1, Number(process.env.RETENTION_DAYS) || 25);
const CLEANUP_INTERVAL_MS = 12 * 60 * 60 * 1000; // every 12 hours
const DAY_MS = 24 * 60 * 60 * 1000;

const ALLOWED_TYPES = {
  ".txt": "text",
  ".md": "text",
  ".pdf": "pdf",
  ".docx": "docx",
};

const UPLOAD_MIME = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("File too large"), { code: "TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function extractText(buffer, kind) {
  if (kind === "text") {
    return buffer.toString("utf8");
  }
  if (kind === "pdf") {
    const data = await pdfParse(buffer);
    return data.text || "";
  }
  if (kind === "docx") {
    const result = await mammoth.extractRawText({ buffer });
    return result.value || "";
  }
  return "";
}

function cleanText(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function handleUpload(req, res) {
  let filename = "";
  try {
    filename = decodeURIComponent(req.headers["x-filename"] || "");
  } catch {
    filename = "";
  }
  filename = path.basename(filename).trim();

  if (!filename) {
    return sendJson(res, 400, { error: "No file name was sent." });
  }

  const ext = path.extname(filename).toLowerCase();
  const kind = ALLOWED_TYPES[ext];
  if (!kind) {
    return sendJson(res, 415, {
      error: "Unsupported file type. Please upload a PDF, DOCX, TXT or MD file.",
    });
  }

  let buffer;
  try {
    buffer = await readBuffer(req, MAX_UPLOAD_BYTES);
  } catch (err) {
    if (err.code === "TOO_LARGE") {
      return sendJson(res, 413, { error: "The file is too large. The limit is 15 MB." });
    }
    return sendJson(res, 400, { error: "Could not read the file." });
  }

  if (!buffer.length) {
    return sendJson(res, 400, { error: "The file is empty." });
  }

  let text;
  try {
    text = cleanText(await extractText(buffer, kind));
  } catch {
    return sendJson(res, 422, {
      error: "Could not read text from this file. It may be damaged or password protected.",
    });
  }

  if (!text) {
    return sendJson(res, 422, {
      error:
        kind === "pdf"
          ? "This PDF has no readable text. Scanned PDFs (pictures of text) are not supported yet."
          : "No text was found in this file.",
    });
  }

  const id = crypto.randomUUID();
  await fsp.writeFile(path.join(UPLOAD_DIR, `${id}${ext}`), buffer);

  const expiresAt = new Date(Date.now() + RETENTION_DAYS * DAY_MS).toISOString();

  let storage = { uploaded: false, configured: false, expiresAt, retentionDays: RETENTION_DAYS };
  if (isDriveConfigured()) {
    storage.configured = true;
    try {
      const drive = await uploadToDrive({ buffer, filename, mimeType: UPLOAD_MIME[ext], expiresAt });
      storage = { uploaded: true, configured: true, fileId: drive.id, link: drive.link, expiresAt, retentionDays: RETENTION_DAYS };
    } catch (err) {
      console.error("[drive] upload failed:", err.message);
      storage.error = "Google Drive upload failed. The file is saved on this server only.";
    }
  }

  const truncated = text.length > MAX_CHARS;
  const output = truncated ? text.slice(0, MAX_CHARS) : text;

  return sendJson(res, 200, {
    id,
    filename,
    chars: output.length,
    truncated,
    text: output,
    storage,
  });
}

async function cleanupOldFiles() {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY_MS);

  let localDeleted = 0;
  try {
    for (const name of await fsp.readdir(UPLOAD_DIR)) {
      const filePath = path.join(UPLOAD_DIR, name);
      try {
        const stat = await fsp.stat(filePath);
        if (stat.isFile() && stat.mtimeMs < cutoff.getTime()) {
          await fsp.unlink(filePath);
          localDeleted += 1;
        }
      } catch {
        // Skip files that disappear or cannot be read.
      }
    }
  } catch (err) {
    console.error("[cleanup] local cleanup failed:", err.message);
  }

  let driveDeleted = 0;
  let driveError = null;
  if (isDriveConfigured()) {
    try {
      driveDeleted = await deleteExpiredDriveFiles(cutoff.toISOString());
    } catch (err) {
      driveError = err.message;
      console.error("[cleanup] drive cleanup failed:", err.message);
    }
  }

  if (localDeleted || driveDeleted || driveError) {
    console.log(
      `[cleanup] removed ${localDeleted} local file(s) and ${driveDeleted} Drive file(s) older than ${RETENTION_DAYS} day(s)`,
    );
  }
  return { localDeleted, driveDeleted, driveError };
}

function startCleanupJob() {
  cleanupOldFiles().catch((err) => console.error("[cleanup] failed:", err.message));
  const timer = setInterval(() => {
    cleanupOldFiles().catch((err) => console.error("[cleanup] failed:", err.message));
  }, CLEANUP_INTERVAL_MS);
  timer.unref();
}

async function handleSolve(req, res) {
  let body;
  try {
    body = JSON.parse((await readBuffer(req, 1_000_000)).toString("utf8"));
  } catch {
    return sendJson(res, 400, { error: "Invalid request." });
  }

  const assignment = String(body.assignment ?? "").trim();
  if (!assignment) {
    return sendJson(res, 400, { error: "Please enter your assignment first." });
  }
  if (assignment.length > MAX_CHARS) {
    return sendJson(res, 400, {
      error: `The assignment is too long. Keep it under ${MAX_CHARS.toLocaleString("en-US")} characters.`,
    });
  }

  if (!isGeminiConfigured()) {
    return sendJson(res, 503, {
      error: "The AI is not connected yet. Please add GEMINI_API_KEY to the server settings.",
    });
  }

  const subject = String(body.subject ?? "").trim().slice(0, 80);
  const level = String(body.level ?? "").trim().slice(0, 80);

  try {
    const answer = await generateAnswer({ assignment, subject, level });
    return sendJson(res, 200, { answer });
  } catch (err) {
    console.error("[solve] answer failed:", err.message);
    if (err.status === 429) {
      return sendJson(res, 429, {
        error: "The AI is busy right now (rate limit). Please wait a moment and try again.",
      });
    }
    if (err.status === 400 || err.status === 401 || err.status === 403) {
      return sendJson(res, 500, {
        error: "The AI key is not valid. Please check GEMINI_API_KEY in the server settings.",
      });
    }
    if (err.status === 422) {
      return sendJson(res, 422, { error: err.message });
    }
    if (err.name === "TimeoutError") {
      return sendJson(res, 504, { error: "The AI took too long to answer. Please try again." });
    }
    return sendJson(res, 502, {
      error: "The AI could not answer right now. Please try again in a moment.",
    });
  }
}

function serveStatic(req, res, pathname) {
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(PUBLIC_DIR, safePath === "/" ? "index.html" : safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  fs.stat(filePath, (err, stat) => {
    if (err || stat.isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not found");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname === "/api/upload") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
    return handleUpload(req, res);
  }

  if (url.pathname === "/api/solve") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
    return handleSolve(req, res);
  }

  if (url.pathname === "/api/drive/status") {
    return sendJson(res, 200, {
      oauthConfigured: isOAuthConfigured(),
      connected: isDriveConfigured(),
    });
  }

  if (url.pathname === "/api/drive/auth") {
    if (!isOAuthConfigured()) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Google OAuth is not set up. Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET.");
    }
    res.writeHead(302, { Location: getAuthUrl() });
    return res.end();
  }

  if (url.pathname === "/api/drive/callback") {
    const code = url.searchParams.get("code");
    const err = url.searchParams.get("error");
    if (err) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(`<h1>Google Drive connection failed</h1><p>${err}</p>`);
    }
    if (!code) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<h1>Missing code</h1>");
    }
    try {
      const record = await exchangeCode(code);
      const folderId = record.folderId || "(will be created on first upload)";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Connected</title></head><body style="font-family:sans-serif;max-width:640px;margin:40px auto;padding:0 20px">
<h1>Google Drive connected</h1>
<p>Your Google Drive is now linked to StudyMate.</p>
<h2>Important: save this for your host (Render)</h2>
<p>Copy the refresh token below and save it as the environment variable <code>GOOGLE_DRIVE_REFRESH_TOKEN</code> in your host settings. Also save the folder id as <code>GOOGLE_DRIVE_FOLDER_ID</code>.</p>
<pre style="background:#f4f4f4;padding:12px;overflow:auto">GOOGLE_DRIVE_REFRESH_TOKEN=${record.refreshToken}
GOOGLE_DRIVE_FOLDER_ID=${folderId}</pre>
<p>On Render: Dashboard → your service → Environment → add these two variables, then redeploy.</p>
<p><a href="/">Back to StudyMate</a></p>
</body></html>`);
    } catch (e) {
      console.error("[drive] oauth callback failed:", e.message);
      res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<h1>Connection failed</h1><p>${e.message}</p>`);
    }
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end("Method not allowed");
  }

  serveStatic(req, res, url.pathname);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Assignment Solver is running on http://0.0.0.0:${PORT}`);
  console.log(
    `Google Drive: ${isDriveConfigured() ? "connected" : "not configured"} · Gemini: ${
      isGeminiConfigured() ? "connected" : "not configured"
    } · auto-cleanup after ${RETENTION_DAYS} day(s)`,
  );
  startCleanupJob();
});
