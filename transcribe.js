/**
 * Independent Gemini Transcribe 1 (`gemini-transcribe-1`) Module — Page 1 (Generate Text)
 *
 * Hybrid Auto Architecture (Secure Static Netlify + Gemini Free Tier):
 *  - Recordings <= 10 minutes:
 *      Single-shot direct upload via `upload-init` -> 1 `gemini-transcribe-1` job.
 *  - Long recordings (> 10 minutes, e.g. 45–60 min):
 *      Cleanly decodes to exact 4-minute 16 kHz mono WAV segments starting from exact
 *      sample 0 (with 0.4s leading silence pad so opening words are never clipped),
 *      uploads each segment directly to Google Files API (bypassing Netlify's 6 MB limit),
 *      and transcribes with gentle 2-way concurrency + zero-reupload retry on Google
 *      `UNAVAILABLE` high-demand spikes.
 *
 * Completely decoupled from Page 2 (audio player, notebook editor, voice input) and
 * Page 3 (Saral converter, Self-Learning, DOCX exporter).
 */

(function () {
    'use strict';

    const UPLOAD_INIT_ENDPOINT = '/.netlify/functions/upload-init';
    const START_ENDPOINT = '/.netlify/functions/transcribe-start';
    const STATUS_ENDPOINT = '/.netlify/functions/transcribe-status';

    const SINGLE_SHOT_MAX_SECONDS = 10 * 60; // <= 10 min -> 1 single full-audio request
    const WAV_SEGMENT_SECONDS = 240;         // 4 min (~7.3 MB direct-to-Google WAV, ~6,000 audio tokens)
    const LEADING_SILENCE_SECONDS = 0.4;     // 400ms clean lead-in prevents VAD clipping of first word
    const TARGET_SAMPLE_RATE = 16000;
    const MAX_CONCURRENCY = 2;               // Gentle 2-way parallelism avoids burst UNAVAILABLE spikes
    const POLL_INTERVAL_MS = 2500;
    const MAX_POLL_MS = 6 * 60 * 1000;       // 6 min max per job
    const MAX_RETRIES_PER_SEGMENT = 6;
    const MAX_POLL_NET_RETRIES = 4;

    // Daily Quota & Token Estimation Constants (Free Tier: 300 RPD, resets midnight PT; ~25 audio tokens/sec)
    const DAILY_REQUEST_LIMIT = 300;
    const AUDIO_TOKENS_PER_SEC = 25;
    const QUOTA_STORAGE_KEY = 'shrividya_daily_quota_v1';

    document.addEventListener('DOMContentLoaded', () => {
        // ===== Page 1 DOM Elements =====
        const dropzone = document.getElementById('genDropzone');
        const fileInput = document.getElementById('genAudioInput');
        const browseBtn = document.getElementById('genBrowseBtn');
        const changeFileBtn = document.getElementById('genChangeFileBtn');

        const fileCard = document.getElementById('genFileCard');
        const fileNameEl = document.getElementById('genFileName');
        const fileDurationEl = document.getElementById('genFileDuration');
        const fileSizeEl = document.getElementById('genFileSize');
        const filePlanEl = document.getElementById('genFilePlan');

        // Quota, Reset Timer & Pre-Start Estimate Elements
        const quotaRemainingEl = document.getElementById('genQuotaRemaining');
        const resetTimerEl = document.getElementById('genResetTimer');
        const quotaFillEl = document.getElementById('genQuotaFill');
        const estTokensEl = document.getElementById('genEstTokens');
        const estRequestsEl = document.getElementById('genEstRequests');
        const estTimeEl = document.getElementById('genEstTime');
        const quotaWarningEl = document.getElementById('genQuotaWarning');
        const quotaWarningTextEl = document.getElementById('genQuotaWarningText');

        const generateBtn = document.getElementById('generateTextBtn');
        const generateBtnIcon = document.getElementById('generateBtnIcon');
        const generateBtnLabel = document.getElementById('generateBtnLabel');
        const continueManualBtn = document.getElementById('continueManualBtn');

        const progressCard = document.getElementById('genProgressCard');
        const progressBar = document.getElementById('genProgressBar');
        const progressPct = document.getElementById('genProgressPct');
        const statusText = document.getElementById('genStatusText');
        const chunkInfo = document.getElementById('genChunkInfo');
        const previewChars = document.getElementById('genPreviewChars');
        const cancelBtn = document.getElementById('cancelTranscribeBtn');

        const errorBox = document.getElementById('genErrorBox');
        const errorTitle = document.getElementById('genErrorTitle');
        const errorMessage = document.getElementById('genErrorMessage');
        const retryBtn = document.getElementById('retryTranscribeBtn');
        const usePartialBtn = document.getElementById('usePartialTextBtn');
        const errorManualBtn = document.getElementById('errorManualBtn');

        if (!dropzone || !fileInput || !generateBtn) {
            return;
        }

        // ===== State =====
        let selectedFile = null;
        let selectedFormat = null;
        let selectedDuration = 0;
        let currentEstimate = null; // { tokens, requests, estSeconds }
        let isTranscribing = false;
        let abortController = null;
        let activeXhrs = new Set();

        let preparedSegments = null; // [{ index, filename, mimeType, getBlob, uploadedFile }]
        let completedTranscripts = [];
        let completedCount = 0;
        let activeWorkers = 0;
        let globalPauseUntil = 0;
        let elapsedTimer = null;
        let startTimestamp = 0;

        window.TranscribeModule = {
            isRunning: () => isTranscribing,
            getSelectedFile: () => selectedFile
        };

        // ===== Daily Limit Counter, Reset Timer & Pre-Start Estimator =====

        function getPacificDateKey(nowDate = new Date()) {
            try {
                const parts = new Intl.DateTimeFormat('en-CA', {
                    timeZone: 'America/Los_Angeles',
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit'
                }).formatToParts(nowDate);
                const y = parts.find(p => p.type === 'year')?.value;
                const m = parts.find(p => p.type === 'month')?.value;
                const d = parts.find(p => p.type === 'day')?.value;
                if (y && m && d) return `${y}-${m}-${d}`;
            } catch (_) { }
            return nowDate.toISOString().slice(0, 10);
        }

        function getNextPacificMidnightMs(nowDate = new Date()) {
            try {
                const fmt = new Intl.DateTimeFormat('en-US', {
                    timeZone: 'America/Los_Angeles',
                    hour12: false,
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                });
                const parts = fmt.formatToParts(nowDate);
                let h = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
                const m = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
                const s = parseInt(parts.find(p => p.type === 'second')?.value || '0', 10);
                if (h === 24) h = 0;
                const secsSinceMidnight = h * 3600 + m * 60 + s;
                const secsLeft = Math.max(1, 86400 - secsSinceMidnight);
                return nowDate.getTime() + secsLeft * 1000;
            } catch (_) {
                return nowDate.getTime() + 12 * 3600 * 1000;
            }
        }

        function loadQuotaState() {
            const todayPT = getPacificDateKey();
            const now = Date.now();
            try {
                const raw = localStorage.getItem(QUOTA_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    const expiredByTimer = parsed.resetAtMs && now >= parsed.resetAtMs;
                    const newDay = parsed.ptDate !== todayPT && !parsed.resetAtMs;
                    if (!expiredByTimer && !newDay) {
                        return {
                            ptDate: parsed.ptDate || todayPT,
                            used: Math.max(0, Math.min(DAILY_REQUEST_LIMIT, Number(parsed.used) || 0)),
                            resetAtMs: parsed.resetAtMs || null
                        };
                    }
                }
            } catch (_) { }
            return { ptDate: todayPT, used: 0, resetAtMs: null };
        }

        function saveQuotaState(state) {
            try {
                localStorage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(state));
            } catch (_) { }
            renderQuotaUI();
        }

        function recordRequestUsed(count = 1) {
            const state = loadQuotaState();
            state.used = Math.min(DAILY_REQUEST_LIMIT, state.used + count);
            saveQuotaState(state);
        }

        function markDailyLimitExhausted(retryAfterSecs) {
            const state = loadQuotaState();
            state.used = DAILY_REQUEST_LIMIT;
            if (retryAfterSecs && retryAfterSecs > 60) {
                state.resetAtMs = Date.now() + retryAfterSecs * 1000;
            } else {
                state.resetAtMs = getNextPacificMidnightMs();
            }
            saveQuotaState(state);
        }

        function formatCountdown(msLeft) {
            const total = Math.max(0, Math.floor(msLeft / 1000));
            const h = Math.floor(total / 3600);
            const m = Math.floor((total % 3600) / 60);
            const s = total % 60;
            return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
        }

        function formatTokenCount(tokens) {
            if (!tokens || tokens <= 0) return '--';
            if (tokens >= 1000) {
                return `~${(tokens / 1000).toFixed(1)}k`;
            }
            return `~${tokens.toLocaleString()}`;
        }

        function formatEstTime(secs) {
            if (!secs || secs <= 0) return '--';
            if (secs < 60) return `~${Math.max(10, Math.round(secs))} sec`;
            const minLow = Math.max(1, Math.floor(secs / 60));
            const minHigh = Math.max(minLow + 1, Math.ceil((secs * 1.4) / 60));
            return `~${minLow}–${minHigh} min`;
        }

        function computeAudioEstimate(durationSecs, fileSizeBytes) {
            let dur = durationSecs;
            if (!dur || dur <= 0) {
                // Rough fallback from file size (~64 kbps speech MP3 = 8 KB/s)
                dur = Math.max(10, fileSizeBytes / 8000);
            }
            const audioTokens = Math.round(dur * AUDIO_TOKENS_PER_SEC);
            const requests = dur <= SINGLE_SHOT_MAX_SECONDS ? 1 : Math.max(2, Math.ceil(dur / WAV_SEGMENT_SECONDS));
            // Empirically ~14s per wave of 2 segments (or ~15s single-shot)
            const waves = Math.ceil(requests / MAX_CONCURRENCY);
            const estSeconds = requests === 1 ? Math.max(12, Math.round(dur * 0.12)) : waves * 22;
            return { tokens: audioTokens, requests, estSeconds };
        }

        function renderEstimateWarning() {
            if (!quotaWarningEl || !quotaWarningTextEl) return;
            const state = loadQuotaState();
            const remaining = Math.max(0, DAILY_REQUEST_LIMIT - state.used);
            const resetMs = state.resetAtMs || getNextPacificMidnightMs();

            if (!currentEstimate) {
                quotaWarningEl.classList.add('hidden');
                return;
            }

            if (remaining === 0) {
                quotaWarningTextEl.textContent = `Daily limit reached (0 left). Resets in ${formatCountdown(resetMs - Date.now())}.`;
                quotaWarningEl.classList.remove('hidden');
            } else if (currentEstimate.requests > remaining) {
                quotaWarningTextEl.textContent = `This audio needs ~${currentEstimate.requests} requests, but only ${remaining} remain today. It may pause partway until reset.`;
                quotaWarningEl.classList.remove('hidden');
            } else {
                quotaWarningEl.classList.add('hidden');
            }
        }

        function renderQuotaUI() {
            const state = loadQuotaState();
            const remaining = Math.max(0, DAILY_REQUEST_LIMIT - state.used);
            const usedPct = Math.min(100, Math.round((state.used / DAILY_REQUEST_LIMIT) * 100));
            const resetMs = state.resetAtMs || getNextPacificMidnightMs();

            if (quotaRemainingEl) {
                quotaRemainingEl.textContent = `${remaining} / ${DAILY_REQUEST_LIMIT} left`;
                quotaRemainingEl.classList.remove('text-slate-100', 'text-amber-400', 'text-rose-400');
                if (remaining === 0) {
                    quotaRemainingEl.classList.add('text-rose-400');
                } else if (remaining <= 30) {
                    quotaRemainingEl.classList.add('text-amber-400');
                } else {
                    quotaRemainingEl.classList.add('text-slate-100');
                }
            }

            if (resetTimerEl) {
                resetTimerEl.textContent = formatCountdown(resetMs - Date.now());
            }

            if (quotaFillEl) {
                quotaFillEl.style.width = `${usedPct}%`;
            }

            renderEstimateWarning();
        }

        // Tick countdown timer every second
        renderQuotaUI();
        setInterval(renderQuotaUI, 1000);

        // ===== Helpers =====
        function formatBytes(bytes) {
            if (!bytes || bytes <= 0) return '0 B';
            const units = ['B', 'KB', 'MB', 'GB'];
            const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
            return `${(bytes / Math.pow(1024, idx)).toFixed(idx >= 2 ? 2 : 1)} ${units[idx]}`;
        }

        function formatDuration(secs) {
            if (!secs || isNaN(secs) || !isFinite(secs)) return '--:--';
            const total = Math.round(secs);
            const h = Math.floor(total / 3600);
            const m = Math.floor((total % 3600) / 60);
            const s = total % 60;
            if (h > 0) {
                return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            }
            return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        }

        function detectAudioFormat(file) {
            const name = (file.name || '').toLowerCase();
            const type = (file.type || '').toLowerCase();
            if (name.endsWith('.mp3') || type === 'audio/mpeg' || type === 'audio/mp3') {
                return { ext: 'mp3', mime: 'audio/mp3' };
            }
            if (name.endsWith('.wav') || type === 'audio/wav' || type === 'audio/wave' || type === 'audio/x-wav') {
                return { ext: 'wav', mime: 'audio/wav' };
            }
            if (name.endsWith('.m4a') || name.endsWith('.mp4') || type === 'audio/mp4' || type === 'audio/x-m4a' || type === 'audio/m4a' || type === 'audio/aac') {
                return { ext: 'm4a', mime: 'audio/m4a' };
            }
            return null;
        }

        function readAudioDuration(file) {
            return new Promise((resolve) => {
                const tempAudio = document.createElement('audio');
                const url = URL.createObjectURL(file);
                const cleanup = () => {
                    tempAudio.removeAttribute('src');
                    URL.revokeObjectURL(url);
                };
                tempAudio.preload = 'metadata';
                tempAudio.onloadedmetadata = () => {
                    const dur = isFinite(tempAudio.duration) ? tempAudio.duration : 0;
                    cleanup();
                    resolve(dur);
                };
                tempAudio.onerror = () => {
                    cleanup();
                    resolve(0);
                };
                tempAudio.src = url;
            });
        }

        function notifyToast(msg, type = 'success') {
            if (window.AppBridge && typeof window.AppBridge.showToast === 'function') {
                window.AppBridge.showToast(msg, type);
            }
        }

        function totalGeneratedChars() {
            return completedTranscripts.filter(Boolean).join('\n\n').trim().length;
        }

        function setProgress(pct, status, badgeLabel, detailLabel) {
            const clamped = Math.max(0, Math.min(100, Math.round(pct)));
            progressBar.style.width = `${clamped}%`;
            progressPct.textContent = `${clamped}%`;
            if (status !== undefined) statusText.textContent = status;
            if (badgeLabel !== undefined) chunkInfo.textContent = badgeLabel;
            if (detailLabel !== undefined) {
                previewChars.textContent = detailLabel;
            } else {
                const chars = totalGeneratedChars();
                previewChars.textContent = chars > 0 ? `${chars.toLocaleString()} chars` : '';
            }
        }

        function toFriendlyError(err) {
            const raw = (err && err.message) ? String(err.message) : '';
            if (raw) console.error('[Transcription]', raw);
            const lower = raw.toLowerCase();
            if (err?.code === 'DAILY_LIMIT_REACHED' || lower.includes('daily_limit') || lower.includes('per day')) {
                return 'Daily usage limit has been reached for today. Please try again tomorrow, review the text generated so far, or continue manually.';
            }
            if (lower.includes('high demand') || lower.includes('unavailable')) {
                return 'The transcription service is temporarily busy. Please try again in a moment, or continue manually.';
            }
            if (lower.includes('rate limit') || lower.includes('429') || lower.includes('quota')) {
                return 'Usage limit reached temporarily. Please wait a minute and try again, or continue manually.';
            }
            if (lower.includes('empty text') || lower.includes('no playable')) {
                return 'No spoken Marathi text was detected in this recording. Please check the audio file or continue manually.';
            }
            if (lower.includes('network') || lower.includes('connection') || lower.includes('reach')) {
                return 'Connection interrupted. Please check your internet connection and try again, or continue manually.';
            }
            return 'Automatic transcription could not be completed right now. Please try again or continue manually.';
        }

        function showError(title, msg, canUsePartial = false) {
            errorTitle.textContent = title || 'Transcription Failed';
            errorMessage.textContent = msg || 'An unexpected error occurred.';
            errorBox.classList.remove('hidden');
            if (usePartialBtn) {
                if (canUsePartial && completedTranscripts.some(t => t && t.trim())) {
                    usePartialBtn.classList.remove('hidden');
                } else {
                    usePartialBtn.classList.add('hidden');
                }
            }
        }

        function hideError() {
            errorBox.classList.add('hidden');
        }

        function setBusyState(busy) {
            isTranscribing = busy;
            generateBtn.disabled = busy || !selectedFile;
            if (changeFileBtn) changeFileBtn.disabled = busy;
            if (browseBtn) browseBtn.disabled = busy;

            if (busy) {
                generateBtnIcon.textContent = 'progress_activity';
                generateBtnIcon.classList.add('animate-spin');
                generateBtnLabel.textContent = 'Generating Marathi Text...';
                progressCard.classList.remove('hidden');
                startTimestamp = Date.now();
                clearInterval(elapsedTimer);
                elapsedTimer = setInterval(() => {
                    if (!isTranscribing) return;
                    const secs = Math.floor((Date.now() - startTimestamp) / 1000);
                    const el = document.getElementById('genElapsedTime');
                    if (el) el.textContent = `Elapsed: ${formatDuration(secs)}`;
                }, 1000);
            } else {
                generateBtnIcon.textContent = 'auto_awesome';
                generateBtnIcon.classList.remove('animate-spin');
                generateBtnLabel.textContent = 'Generate Unicode Text';
                clearInterval(elapsedTimer);
            }
        }

        function sleep(ms, signal) {
            return new Promise((resolve, reject) => {
                if (signal && signal.aborted) {
                    reject(new DOMException('Cancelled', 'AbortError'));
                    return;
                }
                const timer = setTimeout(resolve, ms);
                if (signal) {
                    signal.addEventListener('abort', () => {
                        clearTimeout(timer);
                        reject(new DOMException('Cancelled', 'AbortError'));
                    }, { once: true });
                }
            });
        }

        function cleanupRemoteFileBestEffort(fileName) {
            if (!fileName) return;
            fetch(START_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'cleanup', fileName })
            }).catch(() => {});
        }

        function cleanupAllCachedUploads() {
            if (!Array.isArray(preparedSegments)) return;
            for (const seg of preparedSegments) {
                if (seg.uploadedFile && seg.uploadedFile.name) {
                    cleanupRemoteFileBestEffort(seg.uploadedFile.name);
                    seg.uploadedFile = null;
                }
            }
        }

        // ===== File Selection =====
        async function handleSelectedFile(file) {
            if (!file) return;
            const fmt = detectAudioFormat(file);
            if (!fmt) {
                showError('Unsupported Audio Format', 'Please upload an MP3, WAV, or M4A audio file.');
                notifyToast('Unsupported file format. Use MP3, WAV, or M4A.', 'error');
                return;
            }

            cleanupAllCachedUploads();
            hideError();
            progressCard.classList.add('hidden');
            selectedFile = file;
            selectedFormat = fmt;
            preparedSegments = null;
            completedTranscripts = [];
            completedCount = 0;

            fileNameEl.textContent = file.name;
            fileSizeEl.textContent = formatBytes(file.size);
            fileDurationEl.textContent = 'Reading...';
            filePlanEl.textContent = 'Checking audio...';
            if (estTokensEl) estTokensEl.textContent = '...';
            if (estRequestsEl) estRequestsEl.textContent = '...';
            if (estTimeEl) estTimeEl.textContent = '...';
            currentEstimate = null;

            dropzone.classList.add('hidden');
            fileCard.classList.remove('hidden');
            generateBtn.disabled = false;

            const dur = await readAudioDuration(file);
            selectedDuration = dur;
            fileDurationEl.textContent = dur > 0 ? formatDuration(dur) : 'Unknown';
            filePlanEl.textContent = 'Ready to generate Marathi text';

            // Calculate & display pre-start estimate (tokens, requests, time)
            currentEstimate = computeAudioEstimate(dur, file.size);
            if (estTokensEl) estTokensEl.textContent = formatTokenCount(currentEstimate.tokens);
            if (estRequestsEl) estRequestsEl.textContent = `${currentEstimate.requests}`;
            if (estTimeEl) estTimeEl.textContent = formatEstTime(currentEstimate.estSeconds);
            renderEstimateWarning();

            notifyToast(`Audio ready: ${file.name}`, 'success');
        }

        // Dropzone & Browse Events
        browseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!isTranscribing) fileInput.click();
        });

        dropzone.addEventListener('click', () => {
            if (!isTranscribing) fileInput.click();
        });

        dropzone.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !isTranscribing) {
                e.preventDefault();
                fileInput.click();
            }
        });

        changeFileBtn.addEventListener('click', () => {
            if (!isTranscribing) {
                fileInput.value = '';
                fileInput.click();
            }
        });

        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                handleSelectedFile(e.target.files[0]);
            }
        });

        ['dragenter', 'dragover'].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isTranscribing) dropzone.classList.add('gen-dropzone-active');
            });
        });

        ['dragleave', 'drop'].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.remove('gen-dropzone-active');
            });
        });

        dropzone.addEventListener('drop', (e) => {
            if (isTranscribing) return;
            const file = e.dataTransfer?.files?.[0];
            if (file) handleSelectedFile(file);
        });

        // ===== Clean WAV Encoding & Hybrid Segment Preparation =====

        /**
         * Encodes Float32 mono samples into a standard 16-bit PCM WAV Blob,
         * prepending 0.4s of clean digital silence so opening words at 00:00
         * are never clipped by acoustic VAD ramp-up.
         */
        function encodeCleanMonoWav(floatSamples, sampleRate) {
            const padSamples = Math.floor(sampleRate * LEADING_SILENCE_SECONDS);
            const totalSamples = padSamples + floatSamples.length;
            const buffer = new ArrayBuffer(44 + totalSamples * 2);
            const view = new DataView(buffer);

            const writeStr = (offset, str) => {
                for (let i = 0; i < str.length; i++) {
                    view.setUint8(offset + i, str.charCodeAt(i));
                }
            };

            writeStr(0, 'RIFF');
            view.setUint32(4, 36 + totalSamples * 2, true);
            writeStr(8, 'WAVE');
            writeStr(12, 'fmt ');
            view.setUint32(16, 16, true);
            view.setUint16(20, 1, true);  // PCM
            view.setUint16(22, 1, true);  // Mono
            view.setUint32(24, sampleRate, true);
            view.setUint32(28, sampleRate * 2, true);
            view.setUint16(32, 2, true);
            view.setUint16(34, 16, true);
            writeStr(36, 'data');
            view.setUint32(40, totalSamples * 2, true);

            // Pad leading silence (zeros are already initialized in ArrayBuffer)
            let offset = 44 + padSamples * 2;
            for (let i = 0; i < floatSamples.length; i++) {
                const s = Math.max(-1, Math.min(1, floatSamples[i]));
                view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
                offset += 2;
            }
            return new Blob([buffer], { type: 'audio/wav' });
        }

        /**
         * Low-RAM streaming slicer for large uncompressed PCM WAV files (> 10 min).
         */
        async function tryBuildStreamingWavSegments(file) {
            const headerSlice = await file.slice(0, Math.min(file.size, 65536)).arrayBuffer();
            const view = new DataView(headerSlice);
            if (headerSlice.byteLength < 44) return null;

            const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
            const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
            if (riff !== 'RIFF' || wave !== 'WAVE') return null;

            let offset = 12;
            let audioFormat = 0, numChannels = 0, sampleRate = 0, bitsPerSample = 0;
            let dataOffset = -1, dataSize = 0;

            while (offset + 8 <= headerSlice.byteLength) {
                const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
                const size = view.getUint32(offset + 4, true);
                if (id === 'fmt ' && offset + 24 <= headerSlice.byteLength) {
                    audioFormat = view.getUint16(offset + 8, true);
                    numChannels = view.getUint16(offset + 10, true);
                    sampleRate = view.getUint32(offset + 12, true);
                    bitsPerSample = view.getUint16(offset + 22, true);
                } else if (id === 'data') {
                    dataOffset = offset + 8;
                    dataSize = Math.min(size, file.size - dataOffset);
                    break;
                }
                offset += 8 + size + (size % 2);
            }

            if (audioFormat !== 1 || (bitsPerSample !== 16 && bitsPerSample !== 8) || dataOffset < 0 || !sampleRate || !numChannels) {
                return null;
            }

            const bytesPerFrame = numChannels * (bitsPerSample / 8);
            const bytesPerChunk = Math.floor(sampleRate * WAV_SEGMENT_SECONDS) * bytesPerFrame;
            const segments = [];
            let cursor = 0;

            while (cursor < dataSize) {
                const sliceLen = Math.min(bytesPerChunk, dataSize - cursor);
                const alignedLen = Math.floor(sliceLen / bytesPerFrame) * bytesPerFrame;
                if (alignedLen <= 0) break;

                const startByte = dataOffset + cursor;
                const endByte = startByte + alignedLen;
                const idx = segments.length;

                segments.push({
                    index: idx,
                    mimeType: 'audio/wav',
                    filename: `part_${idx + 1}.wav`,
                    uploadedFile: null,
                    getBlob: async () => {
                        const raw = await file.slice(startByte, endByte).arrayBuffer();
                        const dv = new DataView(raw);
                        const totalFrames = Math.floor(raw.byteLength / bytesPerFrame);
                        const ratio = sampleRate / TARGET_SAMPLE_RATE;
                        const outFrames = Math.max(1, Math.floor(totalFrames / ratio));
                        const mono = new Float32Array(outFrames);

                        for (let i = 0; i < outFrames; i++) {
                            const srcFrame = Math.min(totalFrames - 1, Math.floor(i * ratio));
                            let sum = 0;
                            for (let ch = 0; ch < numChannels; ch++) {
                                const pos = srcFrame * bytesPerFrame + ch * (bitsPerSample / 8);
                                sum += bitsPerSample === 16 ? dv.getInt16(pos, true) / 32768 : (dv.getUint8(pos) - 128) / 128;
                            }
                            mono[i] = sum / numChannels;
                        }
                        return encodeCleanMonoWav(mono, TARGET_SAMPLE_RATE);
                    }
                });
                cursor += alignedLen;
            }
            return segments;
        }

        /**
         * Decodes MP3/M4A cleanly via Web Audio API at 16 kHz mono starting at exact
         * sample 0 (00:00.000) and slices into clean 4-minute WAV segments with valid headers.
         */
        async function buildDecodedWavSegments(file) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) {
                throw new Error('Browser does not support Web Audio decoding.');
            }

            const ctx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
            try {
                const rawBuf = await file.arrayBuffer();
                const audioBuffer = await ctx.decodeAudioData(rawBuf);
                const actualRate = audioBuffer.sampleRate;
                const numChannels = audioBuffer.numberOfChannels;
                const totalLength = audioBuffer.length;

                const mono = new Float32Array(totalLength);
                for (let ch = 0; ch < numChannels; ch++) {
                    const chData = audioBuffer.getChannelData(ch);
                    for (let i = 0; i < totalLength; i++) {
                        mono[i] += chData[i] / numChannels;
                    }
                }

                let samples16k = mono;
                if (actualRate !== TARGET_SAMPLE_RATE) {
                    const ratio = actualRate / TARGET_SAMPLE_RATE;
                    const outLen = Math.floor(totalLength / ratio);
                    samples16k = new Float32Array(outLen);
                    for (let i = 0; i < outLen; i++) {
                        samples16k[i] = mono[Math.min(totalLength - 1, Math.floor(i * ratio))];
                    }
                }

                const samplesPerSeg = TARGET_SAMPLE_RATE * WAV_SEGMENT_SECONDS;
                const segments = [];
                for (let start = 0; start < samples16k.length; start += samplesPerSeg) {
                    const end = Math.min(samples16k.length, start + samplesPerSeg);
                    const wavBlob = encodeCleanMonoWav(samples16k.subarray(start, end), TARGET_SAMPLE_RATE);
                    const idx = segments.length;
                    segments.push({
                        index: idx,
                        mimeType: 'audio/wav',
                        filename: `part_${idx + 1}.wav`,
                        uploadedFile: null,
                        getBlob: async () => wavBlob
                    });
                }
                return segments;
            } finally {
                if (ctx.state !== 'closed') {
                    await ctx.close().catch(() => {});
                }
            }
        }

        async function prepareSegments(file, fmt, duration) {
            // Mode A: <= 10 minutes -> 1-shot full untouched original audio file!
            if (duration > 0 && duration <= SINGLE_SHOT_MAX_SECONDS) {
                return [{
                    index: 0,
                    mimeType: fmt.mime,
                    filename: file.name,
                    uploadedFile: null,
                    getBlob: async () => file
                }];
            }

            // Mode B: > 10 minutes -> Clean 4-minute 16 kHz mono WAV segments (exact 00:00 start)
            setProgress(4, 'Preparing your audio...', 'Preparing audio', '');

            if (fmt.ext === 'wav') {
                const wavSegs = await tryBuildStreamingWavSegments(file);
                if (wavSegs && wavSegs.length > 0) return wavSegs;
            }

            try {
                return await buildDecodedWavSegments(file);
            } catch (decodeErr) {
                // Ultra-low-RAM fallback: send full file in 1 shot if device cannot decode in memory
                console.warn('Web Audio decode fallback to full file:', decodeErr);
                return [{
                    index: 0,
                    mimeType: fmt.mime,
                    filename: file.name,
                    uploadedFile: null,
                    getBlob: async () => file
                }];
            }
        }

        // ===== Direct Browser -> Google Upload Helper =====
        function uploadBlobDirectToGoogle(blob, filename, mimeType, signal, onUploadProgress) {
            return new Promise(async (resolve, reject) => {
                try {
                    if (signal.aborted) {
                        reject(new DOMException('Cancelled', 'AbortError'));
                        return;
                    }

                    const initRes = await fetch(UPLOAD_INIT_ENDPOINT, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            fileName: filename,
                            fileSize: blob.size,
                            mimeType
                        }),
                        signal
                    });

                    const initData = await initRes.json().catch(() => ({}));
                    if (!initRes.ok || !initData.uploadUrl) {
                        const detail = initData.hint ? `${initData.error} ${initData.hint}` : (initData.error || `Upload init failed (HTTP ${initRes.status})`);
                        const err = new Error(detail);
                        err.fatal = initRes.status === 400 || initRes.status === 401 || initRes.status === 403 || initData.code === 'MISSING_API_KEY';
                        reject(err);
                        return;
                    }

                    const xhr = new XMLHttpRequest();
                    activeXhrs.add(xhr);

                    const cleanupXhr = () => {
                        activeXhrs.delete(xhr);
                        signal.removeEventListener('abort', onAbort);
                    };

                    const onAbort = () => {
                        try { xhr.abort(); } catch (_) {}
                    };
                    signal.addEventListener('abort', onAbort, { once: true });

                    xhr.open('POST', initData.uploadUrl, true);
                    xhr.setRequestHeader('X-Goog-Upload-Offset', '0');
                    xhr.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');

                    xhr.upload.onprogress = (ev) => {
                        if (onUploadProgress && ev.lengthComputable && ev.total > 0) {
                            onUploadProgress(ev.loaded / ev.total, ev.loaded, ev.total);
                        }
                    };

                    xhr.onload = () => {
                        cleanupXhr();
                        if (xhr.status >= 200 && xhr.status < 300) {
                            try {
                                const parsed = JSON.parse(xhr.responseText || '{}');
                                const f = parsed.file || {};
                                if (!f.uri) {
                                    reject(new Error('Google Files API did not return a file URI.'));
                                    return;
                                }
                                resolve({
                                    uri: f.uri,
                                    name: f.name || '',
                                    mimeType: initData.mimeType || mimeType
                                });
                            } catch (_) {
                                reject(new Error('Failed to parse Google Files API response.'));
                            }
                        } else {
                            reject(new Error(`Direct upload to Google failed (HTTP ${xhr.status}).`));
                        }
                    };

                    xhr.onerror = () => {
                        cleanupXhr();
                        reject(new Error('Network error uploading audio to Google Files API.'));
                    };

                    xhr.onabort = () => {
                        cleanupXhr();
                        reject(new DOMException('Cancelled', 'AbortError'));
                    };

                    xhr.send(blob);
                } catch (err) {
                    reject(err);
                }
            });
        }

        // ===== Segment Transcribe + Zero-Reupload Retry =====
        function updateOverallProgress(total, statusLine) {
            if (total === 1) {
                setProgress(
                    Math.max(10, completedCount ? 100 : 55),
                    statusLine,
                    completedCount ? 'Complete ✓' : 'Generating text...'
                );
                return;
            }
            const pct = (completedCount / total) * 100;
            const visualPct = completedCount < total ? Math.min(96, Math.max(6, pct + (activeWorkers / total) * 35)) : 100;
            setProgress(
                visualPct,
                statusLine,
                completedCount < total ? 'Generating text...' : 'Complete ✓'
            );
        }

        async function waitForGlobalCooldown(signal) {
            const remaining = globalPauseUntil - Date.now();
            if (remaining > 0) {
                await sleep(remaining, signal);
            }
        }

        async function processSegment(seg, segNum, total, signal) {
            const blob = await seg.getBlob();

            for (let attempt = 1; attempt <= MAX_RETRIES_PER_SEGMENT; attempt++) {
                if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
                await waitForGlobalCooldown(signal);

                // Upload directly to Google once; reuse seg.uploadedFile on transient UNAVAILABLE retries!
                if (!seg.uploadedFile) {
                    try {
                        seg.uploadedFile = await uploadBlobDirectToGoogle(
                            blob,
                            seg.filename,
                            seg.mimeType,
                            signal,
                            (frac) => {
                                if (total === 1) {
                                    setProgress(5 + frac * 45, 'Uploading audio...', 'Uploading audio...', '');
                                }
                            }
                        );
                    } catch (upErr) {
                        if (upErr.name === 'AbortError' || upErr.fatal) throw upErr;
                        if (attempt < MAX_RETRIES_PER_SEGMENT) {
                            updateOverallProgress(total, 'Reconnecting... Please wait.');
                            await sleep(2500 * attempt, signal);
                            continue;
                        }
                        throw upErr;
                    }
                }

                updateOverallProgress(total, 'Generating Marathi text... Please wait.');

                let startRes;
                try {
                    recordRequestUsed(1);
                    startRes = await fetch(START_ENDPOINT, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            fileUri: seg.uploadedFile.uri,
                            fileName: seg.uploadedFile.name,
                            mimeType: seg.uploadedFile.mimeType
                        }),
                        signal
                    });
                } catch (netErr) {
                    if (netErr.name === 'AbortError') throw netErr;
                    if (attempt < MAX_RETRIES_PER_SEGMENT) {
                        await sleep(2500 * attempt, signal);
                        continue;
                    }
                    throw new Error('Could not reach transcription server (/.netlify/functions/transcribe-start).');
                }

                const startData = await startRes.json().catch(() => ({}));

                if (startRes.status === 429) {
                    const isDaily = Boolean(startData.dailyLimit) || startData.code === 'DAILY_LIMIT_REACHED' || Number(startData.retryAfter || 0) > 120;
                    if (isDaily) {
                        markDailyLimitExhausted(Number(startData.retryAfter || 0));
                        const err = new Error(startData.error || 'daily_limit');
                        err.code = 'DAILY_LIMIT_REACHED';
                        err.fatal = true;
                        throw err;
                    }
                    const waitSec = Math.min(65, Math.max(5, Number(startData.retryAfter) || 18));
                    globalPauseUntil = Math.max(globalPauseUntil, Date.now() + waitSec * 1000);
                    if (attempt < MAX_RETRIES_PER_SEGMENT) {
                        updateOverallProgress(total, 'Service is busy — continuing automatically...');
                        await sleep(waitSec * 1000, signal);
                        continue;
                    }
                    throw new Error('rate limit');
                }

                if (!startRes.ok) {
                    if ((startRes.status === 404 || startRes.status === 403) && attempt < MAX_RETRIES_PER_SEGMENT) {
                        seg.uploadedFile = null; // Re-upload if cached file expired
                        continue;
                    }
                    const detail = startData.hint ? `${startData.error} ${startData.hint}` : (startData.error || `Server returned HTTP ${startRes.status}`);
                    const err = new Error(detail);
                    err.fatal = startRes.status === 400 || startRes.status === 401 || startRes.status === 403 || startData.code === 'MISSING_API_KEY';
                    if (!err.fatal && attempt < MAX_RETRIES_PER_SEGMENT) {
                        await sleep(2500 * attempt, signal);
                        continue;
                    }
                    throw err;
                }

                if (startData.status === 'completed') {
                    seg.uploadedFile = null;
                    return (startData.text || '').trim();
                }

                if (startData.status === 'in_progress' && startData.interactionId) {
                    const pollStart = Date.now();
                    let pollNetErrors = 0;
                    let retryFail = null;

                    while (Date.now() - pollStart < MAX_POLL_MS) {
                        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
                        await sleep(POLL_INTERVAL_MS, signal);

                        const query = new URLSearchParams({ id: startData.interactionId });
                        if (seg.uploadedFile && seg.uploadedFile.name) {
                            query.set('file', seg.uploadedFile.name);
                        }

                        let pollRes;
                        try {
                            pollRes = await fetch(`${STATUS_ENDPOINT}?${query.toString()}`, { method: 'GET', signal });
                            pollNetErrors = 0;
                        } catch (pollNetErr) {
                            if (pollNetErr.name === 'AbortError') throw pollNetErr;
                            pollNetErrors++;
                            if (pollNetErrors <= MAX_POLL_NET_RETRIES) {
                                await sleep(1500 * pollNetErrors, signal);
                                continue;
                            }
                            retryFail = { message: 'Connection dropped while polling status.', isHighDemand: false };
                            break;
                        }

                        const pollData = await pollRes.json().catch(() => ({}));

                        if (pollRes.status === 429) {
                            const waitSec = pollData.retryAfter || 12;
                            globalPauseUntil = Math.max(globalPauseUntil, Date.now() + waitSec * 1000);
                            await sleep(waitSec * 1000, signal);
                            continue;
                        }

                        if (pollRes.status >= 500 && pollNetErrors < MAX_POLL_NET_RETRIES) {
                            pollNetErrors++;
                            await sleep(2000 * pollNetErrors, signal);
                            continue;
                        }

                        if (pollData.status === 'completed') {
                            seg.uploadedFile = null; // Deleted server-side
                            return (pollData.text || '').trim();
                        }

                        if (pollData.status === 'failed' || !pollRes.ok) {
                            const msg = pollData.error || `Gemini returned failed status on part ${segNum}.`;
                            const isHighDemand = (pollData.code === 'UNAVAILABLE') || /high demand|unavailable|try again/i.test(msg);
                            if (!pollData.fileKept) {
                                seg.uploadedFile = null;
                            }
                            retryFail = { message: msg, isHighDemand };
                            break;
                        }
                    }

                    if (retryFail) {
                        if (attempt < MAX_RETRIES_PER_SEGMENT) {
                            const backoffMs = Math.min(12000, attempt * 2500) + Math.floor(Math.random() * 1000);
                            updateOverallProgress(
                                total,
                                retryFail.isHighDemand
                                    ? 'Service is busy — continuing automatically...'
                                    : 'Retrying automatically... Please wait.'
                            );
                            await sleep(backoffMs, signal);
                            continue;
                        }
                        throw new Error(retryFail.message);
                    }

                    if (attempt < MAX_RETRIES_PER_SEGMENT) {
                        await sleep(3000, signal);
                        continue;
                    }
                    throw new Error(`Part ${segNum}/${total} timed out while waiting for Gemini Transcribe 1.`);
                }

                if (startData.status === 'failed') {
                    if (attempt < MAX_RETRIES_PER_SEGMENT) {
                        await sleep(2500 * attempt, signal);
                        continue;
                    }
                    throw new Error(startData.error || `Transcription failed on part ${segNum}.`);
                }
            }

            throw new Error(`Part ${segNum} failed after ${MAX_RETRIES_PER_SEGMENT} attempts.`);
        }

        async function runTranscription(isResume = false) {
            if (!selectedFile || !selectedFormat || isTranscribing) return;

            // Pre-start quota check before uploading/processing
            const quotaState = loadQuotaState();
            const remaining = Math.max(0, DAILY_REQUEST_LIMIT - quotaState.used);
            if (remaining === 0) {
                const resetMs = quotaState.resetAtMs || getNextPacificMidnightMs();
                showError(
                    'Daily Limit Reached',
                    `Daily usage limit has been reached for today. Resets in ${formatCountdown(resetMs - Date.now())}. You can still continue manually.`,
                    completedTranscripts.some(t => t && t.trim())
                );
                notifyToast('Daily limit reached — resets tomorrow', 'error');
                return;
            }

            if (!isResume && currentEstimate && currentEstimate.requests > remaining) {
                const proceed = window.confirm(
                    `This audio needs approximately ${currentEstimate.requests} requests (${formatTokenCount(currentEstimate.tokens)} tokens), but only ${remaining} requests remain in today's daily limit.\n\nDo you still want to start?`
                );
                if (!proceed) return;
            }

            hideError();
            setBusyState(true);
            abortController = new AbortController();
            const signal = abortController.signal;
            globalPauseUntil = 0;

            try {
                if (!preparedSegments || !isResume) {
                    cleanupAllCachedUploads();
                    completedTranscripts = [];
                    completedCount = 0;
                    setProgress(3, 'Preparing your audio...', 'Preparing audio...', '');
                    preparedSegments = await prepareSegments(selectedFile, selectedFormat, selectedDuration);
                }

                const total = preparedSegments.length;
                if (total === 0) {
                    throw new Error('No playable audio data was found in this file.');
                }

                const pendingIndices = [];
                for (let i = 0; i < total; i++) {
                    if (completedTranscripts[i] === undefined) {
                        pendingIndices.push(i);
                    }
                }

                const workerCount = Math.min(MAX_CONCURRENCY, pendingIndices.length);
                let cursor = 0;
                let firstError = null;
                activeWorkers = 0;

                const worker = async (workerId) => {
                    if (workerId > 0) {
                        await sleep(workerId * 600, signal);
                    }
                    while (!firstError && !signal.aborted) {
                        const pos = cursor++;
                        if (pos >= pendingIndices.length) break;
                        const idx = pendingIndices[pos];

                        activeWorkers++;
                        try {
                            const text = await processSegment(preparedSegments[idx], idx + 1, total, signal);
                            completedTranscripts[idx] = text;
                            completedCount++;
                            updateOverallProgress(
                                total,
                                completedCount < total
                                    ? 'Generating Marathi text... Please wait.'
                                    : 'Text ready! Opening Review editor...'
                            );
                        } catch (err) {
                            if (!firstError) {
                                firstError = err;
                                if (err && err.name !== 'AbortError') {
                                    abortController.abort();
                                }
                            }
                            break;
                        } finally {
                            activeWorkers = Math.max(0, activeWorkers - 1);
                        }
                    }
                };

                await Promise.all(Array.from({ length: workerCount }, (_, w) => worker(w)));

                if (firstError) {
                    throw firstError;
                }

                const finalTranscript = completedTranscripts
                    .map(t => (t || '').trim())
                    .filter(Boolean)
                    .join('\n\n');

                if (!finalTranscript) {
                    throw new Error('Gemini Transcribe 1 returned empty text. Please verify the audio contains clear Marathi speech.');
                }

                setProgress(100, 'Text ready! Opening Review editor...', 'Complete ✓');
                setBusyState(false);

                if (window.AppBridge) {
                    window.AppBridge.loadAudioFile(selectedFile, { silent: true });
                    window.AppBridge.setUnicodeText(finalTranscript);
                    window.AppBridge.goToPage(2);
                }
                notifyToast('Marathi text generated ✓', 'success');

            } catch (err) {
                setBusyState(false);
                const hasPartial = completedTranscripts.some(t => t && t.trim());
                if (err && err.name === 'AbortError') {
                    showError(
                        'Generation Stopped',
                        hasPartial
                            ? 'Stopped before completion. You can try again to finish, review the text generated so far, or continue manually.'
                            : 'Generation was cancelled. You can try again or continue manually.',
                        hasPartial
                    );
                    notifyToast('Cancelled', 'error');
                    return;
                }

                showError(
                    'Unable to Generate Text',
                    toFriendlyError(err),
                    hasPartial
                );
                notifyToast('Please try again or continue manually', 'error');
            }
        }

        // ===== Button Wiring =====
        generateBtn.addEventListener('click', () => runTranscription(false));
        retryBtn.addEventListener('click', () => runTranscription(true));

        cancelBtn.addEventListener('click', () => {
            activeXhrs.forEach(xhr => { try { xhr.abort(); } catch (_) {} });
            activeXhrs.clear();
            if (abortController) abortController.abort();
        });

        if (usePartialBtn) {
            usePartialBtn.addEventListener('click', () => {
                const partial = completedTranscripts.map(t => (t || '').trim()).filter(Boolean).join('\n\n');
                if (window.AppBridge) {
                    if (selectedFile) window.AppBridge.loadAudioFile(selectedFile, { silent: true });
                    if (partial) window.AppBridge.setUnicodeText(partial);
                    window.AppBridge.goToPage(2);
                }
                notifyToast('Loaded partial transcription into Page 2', 'success');
            });
        }

        function continueManually() {
            if (isTranscribing) {
                activeXhrs.forEach(xhr => { try { xhr.abort(); } catch (_) {} });
                activeXhrs.clear();
                if (abortController) abortController.abort();
            }
            cleanupAllCachedUploads();
            if (window.AppBridge) {
                if (selectedFile) window.AppBridge.loadAudioFile(selectedFile, { silent: true });
                window.AppBridge.goToPage(2);
            }
        }

        continueManualBtn.addEventListener('click', continueManually);
        if (errorManualBtn) {
            errorManualBtn.addEventListener('click', continueManually);
        }
    });
})();
