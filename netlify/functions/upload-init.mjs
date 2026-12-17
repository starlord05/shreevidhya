/**
 * Netlify Function v2: /.netlify/functions/upload-init
 *
 * Initiates an Origin-bound Google Gemini Files API resumable upload session
 * using `process.env.GEMINI_API_KEY` (kept strictly server-side).
 *
 * Returns a temporary, single-use `uploadUrl` (contains NO API key) so the
 * browser can upload the entire full-length audio recording (1 hour+, up to 2 GB)
 * directly to Google without hitting Netlify's 6 MB request payload limit and
 * without splitting/splicing the audio.
 */

const FILES_UPLOAD_URL = 'https://generativelanguage.googleapis.com/upload/v1beta/files';

const ALLOWED_MIME_MAP = {
    'audio/mp3': 'audio/mp3',
    'audio/mpeg': 'audio/mp3',
    'audio/wav': 'audio/wav',
    'audio/wave': 'audio/wav',
    'audio/x-wav': 'audio/wav',
    'audio/m4a': 'audio/m4a',
    'audio/x-m4a': 'audio/m4a',
    'audio/mp4': 'audio/m4a',
    'audio/aac': 'audio/aac',
    'audio/ogg': 'audio/ogg',
    'audio/flac': 'audio/flac',
    'audio/webm': 'audio/webm'
};

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

function normalizeMimeType(rawMime, filename = '') {
    const cleaned = (rawMime || '').split(';')[0].trim().toLowerCase();
    if (ALLOWED_MIME_MAP[cleaned]) return ALLOWED_MIME_MAP[cleaned];
    const lower = (filename || '').toLowerCase();
    if (lower.endsWith('.wav')) return 'audio/wav';
    if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/m4a';
    if (lower.endsWith('.mp3')) return 'audio/mp3';
    if (lower.endsWith('.aac')) return 'audio/aac';
    return null;
}

export default async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204 });
    }

    if (req.method !== 'POST') {
        return jsonResponse({ error: 'Method not allowed. Use POST.' }, 405);
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || !apiKey.trim()) {
        return jsonResponse({
            error: 'GEMINI_API_KEY is not configured on the server.',
            code: 'MISSING_API_KEY',
            hint: 'Add GEMINI_API_KEY in Netlify Dashboard -> Site configuration -> Environment variables and redeploy.'
        }, 500);
    }

    let body;
    try {
        body = await req.json();
    } catch (_) {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }

    const fileName = String(body?.fileName || 'marathi_audio').slice(0, 200);
    const fileSize = Number(body?.fileSize || 0);
    const mimeType = normalizeMimeType(body?.mimeType, fileName);

    if (!mimeType) {
        return jsonResponse({
            error: `Unsupported audio format (${body?.mimeType || 'unknown'}). Please upload MP3, WAV, or M4A.`,
            code: 'UNSUPPORTED_FORMAT'
        }, 400);
    }

    if (!Number.isFinite(fileSize) || fileSize <= 0) {
        return jsonResponse({ error: 'Invalid or empty audio file size.', code: 'EMPTY_AUDIO' }, 400);
    }

    // Google Files API max file size is 2 GB
    if (fileSize > 2 * 1024 * 1024 * 1024) {
        return jsonResponse({ error: 'Audio file exceeds the 2 GB Gemini Files API limit.', code: 'FILE_TOO_LARGE' }, 413);
    }

    // Forward the caller's Origin so Google binds CORS permissions for the browser's direct upload POST
    const origin = req.headers.get('origin') || new URL(req.url).origin;

    try {
        const startRes = await fetch(FILES_UPLOAD_URL, {
            method: 'POST',
            headers: {
                'x-goog-api-key': apiKey.trim(),
                'Origin': origin,
                'X-Goog-Upload-Protocol': 'resumable',
                'X-Goog-Upload-Command': 'start',
                'X-Goog-Upload-Header-Content-Length': String(Math.floor(fileSize)),
                'X-Goog-Upload-Header-Content-Type': mimeType,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                file: { display_name: fileName }
            })
        });

        if (!startRes.ok) {
            const raw = await startRes.text();
            let parsed = {};
            try { parsed = JSON.parse(raw); } catch (_) { }
            return jsonResponse({
                error: parsed?.error?.message || raw || `Upload init failed (HTTP ${startRes.status})`,
                code: parsed?.error?.status || `HTTP_${startRes.status}`
            }, startRes.status >= 400 && startRes.status < 600 ? startRes.status : 502);
        }

        const uploadUrl = startRes.headers.get('x-goog-upload-url');
        if (!uploadUrl) {
            return jsonResponse({
                error: 'Google Files API did not return a resumable upload URL.',
                code: 'MISSING_UPLOAD_URL'
            }, 502);
        }

        return jsonResponse({
            uploadUrl,
            mimeType
        }, 200);
    } catch (err) {
        return jsonResponse({
            error: 'Could not initialize upload session: ' + (err?.message || 'Network error'),
            code: 'NETWORK_ERROR'
        }, 502);
    }
};
