/**
 * Netlify Function v2: /.netlify/functions/transcribe-status
 *
 * Polls an asynchronous Gemini Transcribe 1 (`gemini-transcribe-1`) interaction
 * via `GET /v1beta/interactions/{id}` without exposing `GEMINI_API_KEY`.
 */

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com';

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

function extractTranscriptText(data) {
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

async function deleteGeminiFileBestEffort(apiKey, fileName) {
    if (!fileName || !/^files\/[a-zA-Z0-9_-]+$/.test(fileName)) return;
    try {
        await fetch(`${GEMINI_API_BASE}/v1beta/${fileName}`, {
            method: 'DELETE',
            headers: { 'x-goog-api-key': apiKey }
        });
    } catch (_) {
        // Non-fatal cleanup
    }
}

export default async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204 });
    }

    if (req.method !== 'GET') {
        return jsonResponse({ error: 'Method not allowed. Use GET.' }, 405);
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || !apiKey.trim()) {
        return jsonResponse({
            error: 'GEMINI_API_KEY is not configured on the server.',
            code: 'MISSING_API_KEY'
        }, 500);
    }

    const url = new URL(req.url);
    const id = (url.searchParams.get('id') || '').trim();
    const fileName = (url.searchParams.get('file') || '').trim();

    if (!id || !/^[a-zA-Z0-9_.:-]+$/.test(id)) {
        return jsonResponse({ error: 'Invalid or missing interaction id.', code: 'INVALID_ID' }, 400);
    }

    try {
        let res;
        let rawText = '';
        let lastNetErr = null;
        for (let tries = 0; tries < 2; tries++) {
            try {
                res = await fetch(`${GEMINI_API_BASE}/v1beta/interactions/${encodeURIComponent(id)}`, {
                    method: 'GET',
                    headers: {
                        'x-goog-api-key': apiKey.trim()
                    }
                });
                rawText = await res.text();
                lastNetErr = null;
                break;
            } catch (err) {
                lastNetErr = err;
            }
        }
        if (lastNetErr) throw lastNetErr;
        let data = {};
        try {
            data = rawText ? JSON.parse(rawText) : {};
        } catch (_) {
            data = {};
        }

        if (res.status === 429) {
            const retryAfter = parseInt(res.headers.get('retry-after') || '10', 10) || 10;
            return jsonResponse({
                status: 'rate_limited',
                retryAfter: Math.min(Math.max(retryAfter, 5), 60),
                error: data?.error?.message || 'Rate limit reached while checking status.'
            }, 429);
        }

        if (!res.ok) {
            return jsonResponse({
                status: 'failed',
                error: data?.error?.message || rawText || `Status check failed (HTTP ${res.status})`
            }, res.status >= 400 && res.status < 600 ? res.status : 502);
        }

        const status = (data.status || '').toLowerCase();

        if (status === 'completed' || status === 'incomplete') {
            const text = extractTranscriptText(data);
            if (fileName) {
                await deleteGeminiFileBestEffort(apiKey.trim(), fileName);
            }
            return jsonResponse({
                status: 'completed',
                interactionId: id,
                text
            }, 200);
        }

        if (status === 'failed' || status === 'cancelled') {
            const firstErr = Array.isArray(data.errors) && data.errors.length > 0 ? data.errors[0] : null;
            const errCode = firstErr?.code || data.error?.status || 'TRANSCRIPTION_FAILED';
            // Keep uploaded Gemini file alive on transient UNAVAILABLE/INTERNAL errors so
            // the client can retry instantly WITHOUT re-uploading the full audio file!
            const isTransient = errCode === 'UNAVAILABLE' || errCode === 'INTERNAL' || errCode === 'RESOURCE_EXHAUSTED';
            if (fileName && !isTransient) {
                await deleteGeminiFileBestEffort(apiKey.trim(), fileName);
            }
            return jsonResponse({
                status: 'failed',
                interactionId: id,
                code: errCode,
                fileKept: Boolean(fileName && isTransient),
                error: firstErr?.message || data.error?.message || `Gemini transcription ${status}.`
            }, 200);
        }

        return jsonResponse({
            status: 'in_progress',
            interactionId: id
        }, 200);

    } catch (err) {
        return jsonResponse({
            status: 'failed',
            error: 'Failed to poll transcription status: ' + (err?.message || 'Network error')
        }, 502);
    }
};
