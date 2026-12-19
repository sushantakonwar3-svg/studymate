const form = document.getElementById("solve-form");
const textarea = document.getElementById("assignment");
const subject = document.getElementById("subject");
const level = document.getElementById("level");
const solveBtn = document.getElementById("solve-btn");
const clearBtn = document.getElementById("clear-btn");
const copyBtn = document.getElementById("copy-btn");
const charCount = document.getElementById("char-count");
const errorBox = document.getElementById("error-box");
const resultSection = document.getElementById("result-section");
const resultText = document.getElementById("result-text");

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const browseBtn = document.getElementById("browse-btn");
const removeFileBtn = document.getElementById("remove-file-btn");
const uploadIdle = document.getElementById("upload-idle");
const uploadBusy = document.getElementById("upload-busy");
const uploadBusyText = document.getElementById("upload-busy-text");
const uploadDone = document.getElementById("upload-done");
const uploadError = document.getElementById("upload-error");
const fileNameEl = document.getElementById("file-name");
const fileNoteEl = document.getElementById("file-note");
const fileDriveEl = document.getElementById("file-drive");

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_EXT = [".pdf", ".docx", ".txt", ".md"];

let uploading = false;
let uploadedFile = null;

textarea.addEventListener("input", () => {
  charCount.textContent = textarea.value.length;
});

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function hideError() {
  errorBox.hidden = true;
  errorBox.textContent = "";
}

function showUploadError(message) {
  uploadError.textContent = message;
  uploadError.hidden = false;
}

function hideUploadError() {
  uploadError.hidden = true;
  uploadError.textContent = "";
}

function setLoading(loading) {
  solveBtn.disabled = loading || uploading;
  solveBtn.classList.toggle("loading", loading);
  solveBtn.querySelector(".btn-label").textContent = loading ? "Thinking..." : "Solve assignment";
}

function setUploadView(view) {
  uploadIdle.hidden = view !== "idle";
  uploadBusy.hidden = view !== "busy";
  uploadDone.hidden = view !== "done";
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extOf(name) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot).toLowerCase();
}

async function uploadFile(file) {
  if (uploading) return;
  hideUploadError();
  hideError();

  const name = file.name || "file";
  const ext = extOf(name);

  if (!ALLOWED_EXT.includes(ext)) {
    showUploadError("Unsupported file type. Please upload a PDF, DOCX, TXT or MD file.");
    return;
  }
  if (file.size === 0) {
    showUploadError("The file is empty.");
    return;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    showUploadError("The file is too large. The limit is 15 MB.");
    return;
  }

  uploading = true;
  setLoading(false);
  setUploadView("busy");
  uploadBusyText.textContent = `Reading ${name}...`;

  try {
    const response = await fetch("/api/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Filename": encodeURIComponent(name),
      },
      body: file,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Upload failed. Please try again.");
    }

    uploadedFile = { id: data.id, name: data.filename, size: file.size };
    textarea.value = data.text;
    charCount.textContent = textarea.value.length;

    fileNameEl.textContent = data.filename;
    fileNoteEl.textContent = `${formatSize(file.size)} · ${data.chars.toLocaleString("en-US")} characters extracted${
      data.truncated ? " (shortened to fit)" : ""
    }`;

    const storage = data.storage || {};
    const days = storage.retentionDays || 25;
    if (storage.uploaded) {
      fileDriveEl.textContent = `Saved to Google Drive · deletes itself after ${days} days`;
      fileDriveEl.className = "file-drive ok";
    } else if (storage.error) {
      fileDriveEl.textContent = `${storage.error} Deletes itself after ${days} days.`;
      fileDriveEl.className = "file-drive warn";
    } else {
      fileDriveEl.textContent = `Saved on this server only · Google Drive is not connected yet · deletes after ${days} days`;
      fileDriveEl.className = "file-drive warn";
    }
    setUploadView("done");
  } catch (err) {
    uploadedFile = null;
    setUploadView(uploadIdle);
    showUploadError(err.message || "Upload failed. Please try again.");
  } finally {
    uploading = false;
    setLoading(false);
  }
}

function resetUpload() {
  uploadedFile = null;
  fileInput.value = "";
  hideUploadError();
  setUploadView("idle");
}

browseBtn.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) uploadFile(file);
});

removeFileBtn.addEventListener("click", () => {
  resetUpload();
  textarea.value = "";
  charCount.textContent = "0";
  textarea.focus();
});

["dragenter", "dragover"].forEach((type) => {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.add("dragging");
  });
});

["dragleave", "drop"].forEach((type) => {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragging");
  });
});

dropzone.addEventListener("drop", (event) => {
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) uploadFile(file);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  hideError();

  if (uploading) {
    showError("Please wait until the file finishes loading.");
    return;
  }

  const assignment = textarea.value.trim();
  if (!assignment) {
    showError("Please enter your assignment or upload a file first.");
    textarea.focus();
    return;
  }

  setLoading(true);
  resultSection.hidden = true;

  try {
    const response = await fetch("/api/solve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assignment,
        subject: subject.value,
        level: level.value,
        uploadId: uploadedFile ? uploadedFile.id : undefined,
      }),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || "Something went wrong. Please try again.");
    }

    resultText.textContent = data.answer || "";
    resultSection.hidden = false;
    resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(err.message || "Something went wrong. Please try again.");
  } finally {
    setLoading(false);
  }
});

clearBtn.addEventListener("click", () => {
  textarea.value = "";
  subject.value = "";
  level.value = "";
  charCount.textContent = "0";
  hideError();
  resetUpload();
  resultSection.hidden = true;
  resultText.textContent = "";
  textarea.focus();
});

copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(resultText.textContent);
    copyBtn.textContent = "Copied!";
    setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
  } catch {
    copyBtn.textContent = "Copy failed";
    setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
  }
});
