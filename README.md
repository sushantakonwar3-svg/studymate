# StudyMate — Assignment Helper

A small Node.js website. Paste an assignment or upload a file (PDF, DOCX, TXT, MD).
The server reads the text, saves the file to Google Drive (optional), and removes old files after 25 days.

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
| `GOOGLE_OAUTH_CLIENT_ID` | for Drive | OAuth client ID from Google Cloud Console. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | for Drive | OAuth client secret from Google Cloud Console. |
| `GOOGLE_OAUTH_REDIRECT_URI` | for Drive | Optional. Defaults to `http://localhost:PORT/api/drive/callback`. On Render set to `https://your-app.onrender.com/api/drive/callback`. |
| `GOOGLE_DRIVE_REFRESH_TOKEN` | for Drive | Long-lived token from the one-time Connect Google Drive step. |
| `GOOGLE_DRIVE_FOLDER_ID` | for Drive | Optional. Folder ID in your Drive. If empty, StudyMate creates a "StudyMate Uploads" folder. |
| `GEMINI_API_KEY` | for answers | API key from https://aistudio.google.com/apikey. The model is Gemini Flash (`gemini-3.5-flash-lite` by default; change with `GEMINI_MODEL`). |

## Deploy from GitHub (Render, free)

GitHub Pages only serves static files. It cannot run a Node server or keep secrets.
So the code lives on GitHub, and a host that runs Node starts it from this repo.

1. Make a free account at https://render.com and sign in with GitHub.
2. Click **New** → **Blueprint**, pick the `studymate` repo, and apply. Render reads `render.yaml`.
3. In the service settings, add the secrets `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GEMINI_API_KEY`.
   Set `GOOGLE_OAUTH_REDIRECT_URI` to `https://your-app.onrender.com/api/drive/callback`.
4. Deploy. Open the site, click "Connect Google Drive", sign in with your Google account once.
   The page shows a refresh token. Save it as `GOOGLE_DRIVE_REFRESH_TOKEN` in Render, then redeploy.
   `RETENTION_DAYS` comes from `render.yaml`.
5. Wait for the deploy. Render gives you a public `https://studymate-xxxx.onrender.com` link.
6. Every push to `main` deploys again.

Notes for the free plan:

- The service sleeps after about 15 minutes with no visits. The first visit then takes about a minute.
- The local disk is temporary. Google Drive is the long-term storage.
- The cleanup timer runs while the service is awake: at each start and every 12 hours.

## Upload flow

1. The browser sends the file to `POST /api/upload` with the file name in the `X-Filename` header.
2. The server checks the type and size (15 MB max), takes out the text, and saves a local copy in `uploads/`.
3. If Google Drive is set up, the server puts the file in the Drive folder with an expiry note (25 days).
4. The browser puts the text in the assignment box.
5. `POST /api/solve` receives the text, subject, level and upload ID, and sends it to Gemini Flash.
6. The answer comes back in the Answer card, and you can copy it.
