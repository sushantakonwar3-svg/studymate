const MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;

export function isGeminiConfigured() {
  return Boolean((process.env.GEMINI_API_KEY || "").trim());
}

function buildPrompt({ assignment, subject, level }) {
  const lines = [
    "You are StudyMate, a friendly tutor. Answer the student's assignment completely and correctly.",
    "Use simple words. Give a full answer with clear steps. Explain each step in enough detail so the student can follow it.",
    "Use plain text only. Do not use markdown symbols like #, *, or backticks. Use numbered lines for steps.",
    "Do not cut the answer short. Include all needed steps, examples, and a short final summary.",
    "If the question is not clear, say what you think it asks and then answer.",
  ];
  if (subject) lines.push(`Subject: ${subject}.`);
  if (level) lines.push(`Student level: ${level}.`);
  lines.push("", "Assignment:", assignment);
  return lines.join("\n");
}

export async function generateAnswer({ assignment, subject, level }) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set.");

  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: buildPrompt({ assignment, subject, level }) }] }],
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 8192,
      },
    }),
    signal: AbortSignal.timeout(90_000),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const detail = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(`Gemini request failed: ${detail}`);
    err.status = res.status;
    throw err;
  }

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const answer = parts
    .map((p) => p.text || "")
    .join("")
    .trim();

  if (!answer) {
    const reason = data?.candidates?.[0]?.finishReason;
    if (reason === "SAFETY" || reason === "PROHIBITED_CONTENT") {
      const err = new Error("The AI could not answer this request because of its safety rules.");
      err.status = 422;
      throw err;
    }
    const err = new Error("The AI returned an empty answer. Please try again.");
    err.status = 502;
    throw err;
  }

  return answer;
}
