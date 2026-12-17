/**
 * Netlify Function v2: /.netlify/functions/transcribe-start
 *
 * Starts a single full-audio Marathi (`mr-IN`) verbatim transcription job on
 * Google Gemini Transcribe 1 (`gemini-transcribe-1`) via `v1beta/interactions`.
 *
 * Accepts lightweight JSON `{ fileUri, fileName, mimeType }` referencing the
 * full audio file uploaded directly to Google Files API via `upload-init`.
 * Never exposes `GEMINI_API_KEY` to the frontend.
 */

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com';
const INTERACTIONS_URL = `${GEMINI_API_BASE}/v1beta/interactions`;
const MODEL_ID = 'gemini-transcribe-1';

const ALLOWED_MIME = new Set([
    'audio/mp3', 'audio/mpeg', 'audio/wav', 'audio/m4a',
    'audio/aac', 'audio/ogg', 'audio/flac', 'audio/webm'
]);

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

export function extractTranscriptText(data) {
    if (!data || typeof data !== 'object') return '';

    if (typeof data.output_text === 'string' && data.output_text.trim()) {
        return data.output_text.trim();
    }

    const parts = [];
    if (Array.isArray(data.steps)) {
        for (const step of data.steps) {
            if (step?.type === 'user_input') continue;
            if (Array.isArray(step?.content)) {
                for (const block of step.content) {
                    if (typeof block?.text === 'string' && block.text) {
                        parts.push(block.text);
                    }
                }
            }
            if (Array.isArray(step?.outputs)) {
                for (const out of step.outputs) {
                    if (typeof out?.text === 'string' && out.text) {
                        parts.push(out.text);
                    }
                }
            }
        }
    }

    if (parts.length === 0 && Array.isArray(data.outputs)) {
        for (const out of data.outputs) {
            if (typeof out?.text === 'string' && out.text) {
                parts.push(out.text);
            }
        }
    }

    return parts.join('\n').trim();
}

function parseGeminiError(data, fallbackText, statusCode) {
    const firstErr = Array.isArray(data?.errors) && data.errors.length > 0 ? data.errors[0] : null;
    const message = firstErr?.message || data?.error?.message || data?.message || fallbackText || `Gemini API returned HTTP ${statusCode}`;
    const code = firstErr?.code || data?.error?.status || `HTTP_${statusCode}`;
    return { message, code };
}

async function deleteGeminiFileBestEffort(apiKey, fileName) {
    if (!fileName || !/^files\/[a-zA-Z0-9_-]+$/.test(fileName)) return;
    try {
        await fetch(`${GEMINI_API_BASE}/v1beta/${fileName}`, {
            method: 'DELETE',
            headers: { 'x-goog-api-key': apiKey }
        });
    } catch (_) { }
}

async function callInteractionsAPI(apiKey, payload) {
    const res = await fetch(INTERACTIONS_URL, {
        method: 'POST',
        headers: {
            'x-goog-api-key': apiKey,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    const rawText = await res.text();
    let data = {};
    try {
        data = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
        data = {};
    }
    return { ok: res.ok, status: res.status, headers: res.headers, data, rawText };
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
        return jsonResponse({ error: 'Expected JSON body with { fileUri, fileName, mimeType }.' }, 400);
    }

    // Optional file cleanup action when user cancels
    if (body?.action === 'cleanup' && body?.fileName) {
        await deleteGeminiFileBestEffort(apiKey.trim(), String(body.fileName));
        return jsonResponse({ cleaned: true }, 200);
    }

    const fileUri = String(body?.fileUri || '').trim();
    const fileName = String(body?.fileName || '').trim();
    const mimeType = String(body?.mimeType || '').trim().toLowerCase();

    if (!fileUri.startsWith('https://generativelanguage.googleapis.com/')) {
        return jsonResponse({ error: 'Invalid Gemini file URI.', code: 'INVALID_URI' }, 400);
    }

    if (!ALLOWED_MIME.has(mimeType)) {
        return jsonResponse({ error: `Unsupported audio MIME type: ${mimeType}`, code: 'UNSUPPORTED_FORMAT' }, 400);
    }

    const payload = {
        model: MODEL_ID,
        background: true,
        input: [
            {
                type: 'audio',
                uri: fileUri,
                mime_type: mimeType
            }
        ],
        generation_config: {
            transcription_config: {
                language_codes: ['mr-IN'],
                mode: {
                    type: 'verbatim'
                }
            }
        }
    };

    try {
        let result = await callInteractionsAPI(apiKey.trim(), payload);

        if (!result.ok && result.status === 400 && (result.rawText || '').toLowerCase().includes('background')) {
            delete payload.background;
            result = await callInteractionsAPI(apiKey.trim(), payload);
        }

        if (result.status === 429) {
            const rawRetry = parseInt(result.headers.get('retry-after') || '20', 10) || 20;
            const parsed = parseGeminiError(result.data, result.rawText, 429);
            const isDaily = rawRetry > 120 || /per day|daily|\d+h\d+m/i.test(parsed.message);
            return jsonResponse({
                error: parsed.message,
                code: isDaily ? 'DAILY_LIMIT_REACHED' : 'RATE_LIMITED',
                dailyLimit: isDaily,
                retryAfter: isDaily ? rawRetry : Math.min(Math.max(rawRetry, 5), 65)
            }, 429);
        }

        if (!result.ok) {
            const parsed = parseGeminiError(result.data, result.rawText, result.status);
            return jsonResponse({
                error: parsed.message,
                code: parsed.code,
                httpStatus: result.status
            }, result.status >= 400 && result.status < 600 ? result.status : 502);
        }

        const interaction = result.data || {};
        const status = (interaction.status || 'completed').toLowerCase();

        if (status === 'completed' || status === 'incomplete') {
            const text = extractTranscriptText(interaction);
            if (fileName) await deleteGeminiFileBestEffort(apiKey.trim(), fileName);
            return jsonResponse({
                status: 'completed',
                interactionId: interaction.id || null,
                text,
                model: MODEL_ID
            }, 200);
        }

        if (status === 'failed' || status === 'cancelled') {
            const parsed = parseGeminiError(interaction, '', 502);
            return jsonResponse({
                status: 'failed',
                code: parsed.code,
                error: parsed.message
            }, 200);
        }

        return jsonResponse({
            status: 'in_progress',
            interactionId: interaction.id,
            fileName: fileName || null,
            model: MODEL_ID
        }, 202);
    } catch (err) {
        return jsonResponse({
            error: 'Transcription request failed: ' + (err?.message || 'Unexpected server error'),
            code: 'NETWORK_OR_SERVER_ERROR'
        }, 502);
    }
};
