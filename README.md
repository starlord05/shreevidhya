# श्रीविद्याग्रंथप्रकाश — Gemini Transcribe 1 Prototype

Separate prototype version upgrading **श्रीविद्याग्रंथप्रकाश** with automatic Marathi (`mr-IN`) speech-to-text transcription powered by **Google Gemini Transcribe 1 (`gemini-transcribe-1`)** while keeping the original stable version untouched in `netlify_publish/` and `updated_version/`.

---

## Three-Page Workflow

1. **Page 1 — Generate Text (New):**
   - Upload an audio recording (`MP3`, `WAV`, `M4A`).
   - Displays File Name, Duration, File Size, and segmentation plan.
   - Click **Generate Unicode Text** to transcribe spoken Marathi verbatim (no summarizing, translating, or rewriting) using `gemini-transcribe-1`.
   - Automatically loads the audio + generated Marathi Unicode text into Page 2 on completion.
   - Click **Continue Manually** anytime to skip automatic transcription (if an audio file was chosen, it is still loaded into Page 2's audio player).
2. **Page 2 — Review Text (Existing Page 1, Unchanged):**
   - Existing sticky audio player (`-10s`, `-5s`, Play/Pause, `+5s`, `+10s`, Speed), notebook Unicode editor, voice input, Copy, Paste, and **Convert to Saral** button.
3. **Page 3 — Convert & Export (Existing Page 2, Unchanged):**
   - Side-by-side Unicode & Saral editors, live auto-conversion, manual Saral editing, Self-Learning modal & Rules drawer, and exact A4 **DOCX** export.

---

## Verified Gemini Transcribe 1 (`gemini-transcribe-1`) Specs & Limits

- **Model:** `gemini-transcribe-1` via Gemini Interactions API (`v1beta/interactions`).
- **Marathi Support:** Supported (`language_codes: ["mr-IN"]`), verbatim mode (`mode: { type: "verbatim" }`).
- **Free Tier Limits (Google AI Studio):**
  - Cost: **Free** (input + output tokens)
  - Rate limits: **30 RPM**, **100,000 TPM**, **300 RPD**
  - Audio token rate: ~25 tokens/sec (1,500 tokens/min)
  - Privacy caveat: Google may use Free Tier submissions to improve its models (use a paid tier for confidential recordings).
- **Hybrid Auto Mode for Short & ~1-Hour Recordings (Netlify Free Tier + Gemini Free Tier):**
  - **Recordings `<= 10 minutes`:** Direct browser-to-Google upload via `/.netlify/functions/upload-init` (Origin-bound single-use `uploadUrl`, no API key exposed) → **1 single `gemini-transcribe-1` request** (zero splitting).
  - **Long recordings (`> 10 minutes`, e.g., 45–60 min):** Decodes cleanly into exact **4-minute 16 kHz mono WAV parts** starting at exact `00:00` (with a 0.4s clean silence lead-in so opening words are never clipped), uploads each part directly to Google Files API (bypassing Netlify's 6 MB limit), and processes with gentle **2-way concurrency** + zero-reupload retry on Google `UNAVAILABLE` demand spikes.
  - `/.netlify/functions/transcribe-start` starts each `gemini-transcribe-1` background job (`mr-IN`, `verbatim`) and `/.netlify/functions/transcribe-status` polls lightweight ~1 KB status until completion, deleting temporary Google files automatically on finish.

---

## Deploying to Netlify (Important!)

> **Important:** Because this prototype uses **Netlify Functions** (`netlify/functions/*`) to keep `GEMINI_API_KEY` secret on the server, **do NOT use Netlify Drag-and-Drop (`app.netlify.com/drop`)** — Drag-and-Drop deploys static files only and ignores `netlify/functions/`.

### Deploy Steps (Free Tier):
1. Push the `gemini_transcribe_prototype` folder to a GitHub/GitLab repository (or deploy with Netlify CLI: `npx netlify deploy --prod`).
2. In Netlify Dashboard -> **Site configuration -> Environment variables**, add:
   - Key: `GEMINI_API_KEY`
   - Value: Your Google AI Studio API key from [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey)
3. Trigger a deploy. No `npm install` or build step is required (the Netlify Functions use zero external dependencies on Node 18+).

---

## Local Testing on Windows (Without Node.js)

```powershell
# 1. Mock mode (test the entire 3-page workflow & UI without API quota):
python local_dev_server.py --mock

# 2. Live Gemini Transcribe 1 mode:
$env:GEMINI_API_KEY = "YOUR_GOOGLE_AI_STUDIO_KEY"
python local_dev_server.py
```

Then open **http://127.0.0.1:8888**.
