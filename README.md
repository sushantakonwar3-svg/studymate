# StudyMate — Assignment Helper

A small Node.js website. Paste an assignment or upload a file (PDF, DOCX, TXT, MD).
The server reads the text, saves the file on the server, and removes old files after 25 days.

## Run locally

```bash
npm install
npm start
```

Open http://localhost:3000.

## Environment variables

| Name | Required | What it does |
| --- | --- | --- |
| `PORT` | no | Server port. Default `3000`. The host sets this on its own. |
| `RETENTION_DAYS` | no | Files older than this many days are deleted. Default `25`. Set `20` for 20 days. |
| `GEMINI_API_KEY` | for answers | API key from https://aistudio.google.com/apikey. The model is Gemini Flash (`gemini-3.5-flash-lite` by default; change with `GEMINI_MODEL`). |

## Deploy from GitHub (Render, free)

GitHub Pages only serves static files. It cannot run a Node server or keep secrets.
So the code lives on GitHub, and a host that runs Node starts it from this repo.

1. Make a free account at https://render.com and sign in with GitHub.
2. Click **New** → **Blueprint**, pick the `studymate` repo, and apply. Render reads `render.yaml`.
3. In the service settings, add the secret `GEMINI_API_KEY`.
   `RETENTION_DAYS` comes from `render.yaml`.
4. Wait for the deploy. Render gives you a public `https://studymate-xxxx.onrender.com` link.
5. Every push to `main` deploys again.

Notes for the free plan:

- The service sleeps after about 15 minutes with no visits. The first visit then takes about a minute.
- The local disk is temporary. Files may be cleared when the service sleeps or redeploys.
- The cleanup timer runs while the service is awake: at each start and every 12 hours.

## Upload flow

1. The browser sends the file to `POST /api/upload` with the file name in the `X-Filename` header.
2. The server checks the type and size (15 MB max), takes out the text, and saves a local copy in `uploads/`.
3. The browser puts the text in the assignment box.
4. `POST /api/solve` receives the text, subject, level and upload ID, and sends it to Gemini Flash.
5. The answer comes back in the Answer card, and you can copy it.
