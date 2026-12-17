"""
Local Dev Server for श्रीविद्याग्रंथप्रकाश — Gemini Transcribe 1 Prototype
Serves static files + mirrors:
  - POST /.netlify/functions/upload-init
  - POST /.netlify/functions/transcribe-start
  - GET  /.netlify/functions/transcribe-status

Usage:
  1. Real Gemini API test (Free Tier):
       $env:GEMINI_API_KEY="your_api_key_here"
       python local_dev_server.py
  2. Mock mode (UI workflow test without calling Gemini API):
       python local_dev_server.py --mock

Open http://127.0.0.1:8888 in your browser.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8888"))
MOCK_MODE = "--mock" in sys.argv
GEMINI_API_BASE = "https://generativelanguage.googleapis.com"
INTERACTIONS_URL = f"{GEMINI_API_BASE}/v1beta/interactions"
FILES_UPLOAD_URL = f"{GEMINI_API_BASE}/upload/v1beta/files"
MODEL_ID = "gemini-transcribe-1"

ALLOWED_MIME = {
    "audio/mp3": "audio/mp3",
    "audio/mpeg": "audio/mp3",
    "audio/wav": "audio/wav",
    "audio/wave": "audio/wav",
    "audio/x-wav": "audio/wav",
    "audio/m4a": "audio/m4a",
    "audio/x-m4a": "audio/m4a",
    "audio/mp4": "audio/m4a",
    "audio/aac": "audio/aac",
    "audio/ogg": "audio/ogg",
    "audio/flac": "audio/flac",
    "audio/webm": "audio/webm",
}

MOCK_JOBS = {}


def extract_transcript_text(data):
    if not isinstance(data, dict):
        return ""
    if isinstance(data.get("output_text"), str) and data["output_text"].strip():
        return data["output_text"].strip()
    parts = []
    for step in data.get("steps", []) or []:
        if step.get("type") == "user_input":
            continue
        for block in step.get("content", []) or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str) and block["text"]:
                parts.append(block["text"])
        for out in step.get("outputs", []) or []:
            if isinstance(out, dict) and isinstance(out.get("text"), str) and out["text"]:
                parts.append(out["text"])
    if not parts:
        for out in data.get("outputs", []) or []:
            if isinstance(out, dict) and isinstance(out.get("text"), str) and out["text"]:
                parts.append(out["text"])
    return "\n".join(parts).strip()


def normalize_mime(raw_mime, filename=""):
    cleaned = (raw_mime or "").split(";")[0].strip().lower()
    if cleaned in ALLOWED_MIME:
        return ALLOWED_MIME[cleaned]
    lower = (filename or "").lower()
    if lower.endswith(".wav"):
        return "audio/wav"
    if lower.endswith(".m4a") or lower.endswith(".mp4"):
        return "audio/m4a"
    if lower.endswith(".mp3"):
        return "audio/mp3"
    if lower.endswith(".aac"):
        return "audio/aac"
    return None


def http_json_request(url, method="GET", headers=None, body_bytes=None, timeout=55, retries=2):
    last_err = None
    for attempt in range(retries):
        req = urllib.request.Request(url, data=body_bytes, headers=headers or {}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return resp.status, dict(resp.headers), raw
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            return exc.code, dict(exc.headers), raw
        except Exception as exc:
            last_err = exc
            if attempt + 1 < retries:
                time.sleep(0.8)
    return 502, {}, json.dumps({"error": {"message": f"Upstream network error: {last_err}"}})


def delete_gemini_file_best_effort(api_key, file_name):
    if not file_name or not re.match(r"^files/[a-zA-Z0-9_-]+$", file_name):
        return
    try:
        http_json_request(
            f"{GEMINI_API_BASE}/v1beta/{file_name}",
            method="DELETE",
            headers={"x-goog-api-key": api_key},
            timeout=15,
            retries=1,
        )
    except Exception:
        pass


class PrototypeHandler(SimpleHTTPRequestHandler):
    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        # Mock direct upload target (only used in --mock mode)
        if MOCK_MODE and parsed.path == "/__mock_upload":
            content_len = int(self.headers.get("Content-Length", "0") or "0")
            remaining = content_len
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 1024 * 1024))
                if not chunk:
                    break
                remaining -= len(chunk)
            self.send_json({
                "file": {
                    "name": "files/mockfile001",
                    "uri": "https://generativelanguage.googleapis.com/v1beta/files/mockfile001",
                    "mimeType": "audio/wav"
                }
            }, 200)
            return

        if parsed.path == "/.netlify/functions/upload-init":
            self.handle_upload_init()
            return

        if parsed.path == "/.netlify/functions/transcribe-start":
            self.handle_transcribe_start()
            return

        self.send_json({"error": "Not found"}, 404)

    def handle_upload_init(self):
        content_len = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(content_len) if content_len > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8"))
        except Exception:
            self.send_json({"error": "Invalid JSON body."}, 400)
            return

        file_name = str(body.get("fileName") or "marathi_audio")[:200]
        file_size = int(body.get("fileSize") or 0)
        mime_type = normalize_mime(body.get("mimeType"), file_name)

        if not mime_type:
            self.send_json({"error": "Unsupported audio format. Please upload MP3, WAV, or M4A.", "code": "UNSUPPORTED_FORMAT"}, 400)
            return
        if file_size <= 0:
            self.send_json({"error": "Empty audio file.", "code": "EMPTY_AUDIO"}, 400)
            return

        if MOCK_MODE:
            self.send_json({"uploadUrl": f"http://127.0.0.1:{PORT}/__mock_upload", "mimeType": mime_type}, 200)
            return

        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            self.send_json({
                "error": "GEMINI_API_KEY is not configured on the server.",
                "code": "MISSING_API_KEY",
                "hint": "Set GEMINI_API_KEY in your environment (or Netlify Environment Variables) and restart."
            }, 500)
            return

        origin = self.headers.get("Origin") or f"http://127.0.0.1:{PORT}"
        status, resp_headers, raw = http_json_request(
            FILES_UPLOAD_URL,
            method="POST",
            headers={
                "x-goog-api-key": api_key,
                "Origin": origin,
                "X-Goog-Upload-Protocol": "resumable",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": str(file_size),
                "X-Goog-Upload-Header-Content-Type": mime_type,
                "Content-Type": "application/json",
            },
            body_bytes=json.dumps({"file": {"display_name": file_name}}).encode("utf-8"),
            timeout=30,
        )

        if status >= 400:
            try:
                err_data = json.loads(raw) if raw else {}
            except Exception:
                err_data = {}
            self.send_json({
                "error": err_data.get("error", {}).get("message") or raw or f"Upload init failed (HTTP {status})",
                "code": err_data.get("error", {}).get("status", f"HTTP_{status}")
            }, status)
            return

        upload_url = None
        for k, v in resp_headers.items():
            if k.lower() == "x-goog-upload-url":
                upload_url = v
                break
        if not upload_url:
            self.send_json({"error": "Google Files API did not return X-Goog-Upload-URL."}, 502)
            return

        self.send_json({"uploadUrl": upload_url, "mimeType": mime_type}, 200)

    def handle_transcribe_start(self):
        content_len = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(content_len) if content_len > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8"))
        except Exception:
            self.send_json({"error": "Expected JSON body with { fileUri, fileName, mimeType }."}, 400)
            return

        api_key = os.environ.get("GEMINI_API_KEY", "").strip()

        if body.get("action") == "cleanup" and body.get("fileName"):
            if api_key and not MOCK_MODE:
                delete_gemini_file_best_effort(api_key, str(body["fileName"]))
            self.send_json({"cleaned": True}, 200)
            return

        file_uri = str(body.get("fileUri") or "").strip()
        file_name = str(body.get("fileName") or "").strip()
        mime_type = str(body.get("mimeType") or "").strip().lower()

        if not file_uri.startswith("https://generativelanguage.googleapis.com/"):
            self.send_json({"error": "Invalid Gemini file URI.", "code": "INVALID_URI"}, 400)
            return

        if MOCK_MODE:
            job_id = f"mock_{int(time.time() * 1000)}_{len(MOCK_JOBS) + 1}"
            MOCK_JOBS[job_id] = {
                "created": time.time(),
                "text": "नमस्कार. श्रीविद्याग्रंथप्रकाश या प्रकल्पातील संपूर्ण मराठी ध्वनिमुद्रणाचे स्वयंचलित युनिकोड लिप्यंतरण यशस्वीरीत्या पूर्ण झाले आहे. (संपूर्ण ऑडिओ चाचणी)"
            }
            self.send_json({"status": "in_progress", "interactionId": job_id, "fileName": file_name, "model": MODEL_ID}, 202)
            return

        if not api_key:
            self.send_json({
                "error": "GEMINI_API_KEY is not configured on the server.",
                "code": "MISSING_API_KEY",
                "hint": "Set GEMINI_API_KEY in your environment (or Netlify Environment Variables) and restart."
            }, 500)
            return

        payload = {
            "model": MODEL_ID,
            "background": True,
            "input": [{"type": "audio", "uri": file_uri, "mime_type": mime_type}],
            "generation_config": {
                "transcription_config": {
                    "language_codes": ["mr-IN"],
                    "mode": {"type": "verbatim"}
                }
            }
        }

        status, resp_headers, raw = http_json_request(
            INTERACTIONS_URL,
            method="POST",
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            body_bytes=json.dumps(payload).encode("utf-8"),
        )

        if status == 400 and "background" in raw.lower():
            payload.pop("background", None)
            status, resp_headers, raw = http_json_request(
                INTERACTIONS_URL,
                method="POST",
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                body_bytes=json.dumps(payload).encode("utf-8"),
            )

        try:
            data = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            data = {}

        if status == 429:
            raw_retry = int(resp_headers.get("Retry-After", "20") or "20")
            err_msg = data.get("error", {}).get("message", "Rate limit exceeded")
            is_daily = raw_retry > 120 or bool(re.search(r"per day|daily|\d+h\d+m", err_msg, re.I))
            self.send_json({
                "error": err_msg,
                "code": "DAILY_LIMIT_REACHED" if is_daily else "RATE_LIMITED",
                "dailyLimit": is_daily,
                "retryAfter": raw_retry if is_daily else min(max(raw_retry, 5), 65)
            }, 429)
            return

        if status >= 400:
            self.send_json({
                "error": data.get("error", {}).get("message") or raw or f"HTTP {status}",
                "code": data.get("error", {}).get("status", f"HTTP_{status}")
            }, status)
            return

        state = (data.get("status") or "completed").lower()
        if state in ("completed", "incomplete"):
            if file_name:
                delete_gemini_file_best_effort(api_key, file_name)
            self.send_json({
                "status": "completed",
                "interactionId": data.get("id"),
                "text": extract_transcript_text(data),
                "model": MODEL_ID
            }, 200)
        elif state in ("failed", "cancelled"):
            errs = data.get("errors") or []
            first_err = errs[0] if isinstance(errs, list) and errs else {}
            self.send_json({
                "status": "failed",
                "code": first_err.get("code") or "TRANSCRIPTION_FAILED",
                "error": first_err.get("message") or data.get("error", {}).get("message") or f"Transcription {state}"
            }, 200)
        else:
            self.send_json({
                "status": "in_progress",
                "interactionId": data.get("id"),
                "fileName": file_name or None,
                "model": MODEL_ID
            }, 202)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/.netlify/functions/transcribe-status":
            qs = urllib.parse.parse_qs(parsed.query)
            job_id = (qs.get("id", [""])[0] or "").strip()
            file_name = (qs.get("file", [""])[0] or "").strip()
            if not job_id or not re.match(r"^[a-zA-Z0-9_.:-]+$", job_id):
                self.send_json({"error": "Invalid or missing interaction id."}, 400)
                return

            if MOCK_MODE and job_id in MOCK_JOBS:
                job = MOCK_JOBS[job_id]
                if time.time() - job["created"] < 0.8:
                    self.send_json({"status": "in_progress", "interactionId": job_id}, 200)
                else:
                    self.send_json({"status": "completed", "interactionId": job_id, "text": job["text"]}, 200)
                return

            api_key = os.environ.get("GEMINI_API_KEY", "").strip()
            if not api_key:
                self.send_json({"error": "GEMINI_API_KEY is not configured.", "code": "MISSING_API_KEY"}, 500)
                return

            status, resp_headers, raw = http_json_request(
                f"{INTERACTIONS_URL}/{urllib.parse.quote(job_id)}",
                method="GET",
                headers={"x-goog-api-key": api_key},
            )
            try:
                data = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                data = {}

            if status == 429:
                self.send_json({"status": "rate_limited", "retryAfter": 15}, 429)
                return
            if status >= 400:
                self.send_json({"status": "failed", "error": data.get("error", {}).get("message") or raw}, status)
                return

            state = (data.get("status") or "").lower()
            if state in ("completed", "incomplete"):
                if file_name:
                    delete_gemini_file_best_effort(api_key, file_name)
                self.send_json({"status": "completed", "interactionId": job_id, "text": extract_transcript_text(data)}, 200)
            elif state in ("failed", "cancelled"):
                errs = data.get("errors") or []
                first_err = errs[0] if isinstance(errs, list) and errs else {}
                err_msg = first_err.get("message") or data.get("error", {}).get("message") or f"Transcription {state}"
                err_code = first_err.get("code") or data.get("error", {}).get("status") or "TRANSCRIPTION_FAILED"
                is_transient = err_code in ("UNAVAILABLE", "INTERNAL", "RESOURCE_EXHAUSTED")
                if file_name and not is_transient:
                    delete_gemini_file_best_effort(api_key, file_name)
                self.send_json({
                    "status": "failed",
                    "interactionId": job_id,
                    "code": err_code,
                    "fileKept": bool(file_name and is_transient),
                    "error": err_msg
                }, 200)
            else:
                self.send_json({"status": "in_progress", "interactionId": job_id}, 200)
            return

        return super().do_GET()


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    mode_label = "MOCK MODE (No Gemini API calls)" if MOCK_MODE else (
        "LIVE GEMINI API (GEMINI_API_KEY detected)" if os.environ.get("GEMINI_API_KEY") else "LIVE MODE (WARNING: GEMINI_API_KEY not set)"
    )
    print(f"\n[*] Shri Vidya Grantha Prakash — Gemini Transcribe 1 Prototype (Full-Audio Single-Shot)")
    print(f"    Mode: {mode_label}")
    print(f"    URL : http://127.0.0.1:{PORT}\n")
    server = ThreadingHTTPServer(("127.0.0.1", PORT), PrototypeHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
