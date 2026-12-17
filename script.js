/**
 * Marathi Audio Transcription + Unicode → Saral Converter
 * Production Web Application Logic with Dual Theme & Live Auto-Convert
 */

document.addEventListener('DOMContentLoaded', () => {
    // ===== DOM Elements =====
    const pageGenerate = document.getElementById('pageGenerate');
    const pageWriting = document.getElementById('pageWriting');
    const pageReview = document.getElementById('pageReview');
    const stepTab1 = document.getElementById('stepTab1');
    const stepTab2 = document.getElementById('stepTab2');
    const stepTab3 = document.getElementById('stepTab3');
    const toReviewBtn = document.getElementById('toReviewBtn');
    const backToWritingBtn = document.getElementById('backToWritingBtn');

    // Theme Elements
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    const themeIcon = document.getElementById('themeIcon');
    const themeLabel = document.getElementById('themeLabel');

    // Page 1 Elements
    const inputText = document.getElementById('inputText');
    const inputCount = document.getElementById('inputCount');
    const pasteBtn = document.getElementById('pasteBtn');
    const copyInputBtn = document.getElementById('copyInputBtn');
    const copyInputBtnText = document.getElementById('copyInputBtnText');
    const voiceInputBtn = document.getElementById('voiceInputBtn');
    const voiceMicIcon = document.getElementById('voiceMicIcon');
    const voiceBtnLabel = document.getElementById('voiceBtnLabel');
    const voiceStatus = document.getElementById('voiceStatus');

    // Audio Elements
    const loadAudioBtn = document.getElementById('loadAudioBtn');
    const audioFileInput = document.getElementById('audioFileInput');
    const audioElement = document.getElementById('audioElement');
    const playPauseBtn = document.getElementById('playPauseBtn');
    const playPauseIcon = document.getElementById('playPauseIcon');
    const playBtnText = document.getElementById('playBtnText');
    const skipBack10Btn = document.getElementById('skipBack10Btn');
    const skipBack5Btn = document.getElementById('skipBack5Btn');
    const skipForward5Btn = document.getElementById('skipForward5Btn');
    const skipForward10Btn = document.getElementById('skipForward10Btn');
    const playbackSpeedSelect = document.getElementById('playbackSpeedSelect');
    const audioTimeline = document.getElementById('audioTimeline');
    const audioTitleText = document.getElementById('audioTitleText');
    const audioTime = document.getElementById('audioTime');

    // Page 2 Elements
    const reviewUnicode = document.getElementById('reviewUnicode');
    const reviewUnicodeCount = document.getElementById('reviewUnicodeCount');
    const reviewSaral = document.getElementById('reviewSaral');
    const reviewSaralCount = document.getElementById('reviewSaralCount');
    const copyUnicodeBtn = document.getElementById('copyUnicodeBtn');
    const copySaralBtn = document.getElementById('copySaralBtn');
    const openSelfLearningBtn = document.getElementById('openSelfLearningBtn');
    const downloadDocxBtn = document.getElementById('downloadDocxBtn');
    const downloadDocxBtnText = document.getElementById('downloadDocxBtnText');

    // Rules & Corrections Elements
    const toggleRulesBtn = document.getElementById('toggleRulesBtn');
    const closeRulesBtn = document.getElementById('closeRulesBtn');
    const rulesDrawer = document.getElementById('rulesDrawer');
    const learnedCount = document.getElementById('learnedCount');
    const rulesCount = document.getElementById('rulesCount');
    const correctionsList = document.getElementById('correctionsList');
    const clearAllBtn = document.getElementById('clearAllBtn');
    const charUnicode = document.getElementById('charUnicode');
    const charCode = document.getElementById('charCode');
    const charRuleSave = document.getElementById('charRuleSave');

    // Word Correction Modal
    const correctionModal = document.getElementById('correctionModal');
    const modalClose = document.getElementById('modalClose');
    const corrUnicode = document.getElementById('corrUnicode');
    const corrWrong = document.getElementById('corrWrong');
    const corrWrongDisplay = document.getElementById('corrWrongDisplay');
    const corrCorrect = document.getElementById('corrCorrect');
    const corrPreview = document.getElementById('corrPreview');
    const corrCancel = document.getElementById('corrCancel');
    const corrSave = document.getElementById('corrSave');

    // ===== UI THEME ENGINE (Midnight Professional & Warm Sepia) =====
    function applyTheme(theme) {
        const activeTheme = (theme === 'sepia') ? 'sepia' : 'midnight';
        document.documentElement.setAttribute('data-theme', activeTheme);
        localStorage.setItem('saral_app_theme', activeTheme);

        if (themeIcon) {
            themeIcon.textContent = (activeTheme === 'sepia') ? 'light_mode' : 'dark_mode';
        }
        if (themeLabel) {
            themeLabel.textContent = (activeTheme === 'sepia') ? 'Warm Sepia' : 'Midnight';
        }
    }

    if (themeToggleBtn) {
        themeToggleBtn.addEventListener('click', () => {
            const currentTheme = document.documentElement.getAttribute('data-theme') || 'midnight';
            const nextTheme = (currentTheme === 'midnight') ? 'sepia' : 'midnight';
            applyTheme(nextTheme);
            showToast(`Theme: ${nextTheme === 'sepia' ? 'Warm Sepia (Editorial)' : 'Midnight (Dark)'} ✓`, 'success');
        });
    }

    // Load initial theme
    const savedTheme = localStorage.getItem('saral_app_theme') || 'midnight';
    applyTheme(savedTheme);

    // ===== Client-Side Learning & Override Storage =====
    function getStoredData() {
        try {
            const raw = localStorage.getItem('saral_learned_data');
            if (raw) return JSON.parse(raw);
        } catch (e) { }
        return {
            word_overrides: {},
            char_overrides: {},
            history: []
        };
    }

    function saveStoredData(data) {
        localStorage.setItem('saral_learned_data', JSON.stringify(data));
        updateStats();
        loadCorrectionsUI();
    }

    function addWordCorrection(unicodeWord, wrongSaral, correctSaral) {
        const data = getStoredData();
        
        // If correctSaral has Devanagari characters, convert it
        if (/[\u0900-\u097F]/.test(correctSaral)) {
            const res = convertToSaral(correctSaral, data);
            correctSaral = res.converted;
        }

        data.word_overrides[unicodeWord] = correctSaral;
        const entry = {
            id: Date.now(),
            type: 'word',
            unicode: unicodeWord,
            wrong: wrongSaral,
            correct: correctSaral,
            timestamp: new Date().toISOString()
        };
        data.history.push(entry);
        saveStoredData(data);
        return entry;
    }

    function addCharCorrection(unicodeChars, correctCode) {
        const data = getStoredData();
        data.char_overrides[unicodeChars] = correctCode;
        const entry = {
            id: Date.now(),
            type: 'char',
            unicode: unicodeChars,
            correct: correctCode,
            timestamp: new Date().toISOString()
        };
        data.history.push(entry);
        saveStoredData(data);
        return entry;
    }

    function deleteCorrection(id) {
        const data = getStoredData();
        const item = data.history.find(h => h.id === id);
        if (item) {
            if (item.type === 'word') {
                delete data.word_overrides[item.unicode];
            } else if (item.type === 'char') {
                delete data.char_overrides[item.unicode];
            }
            data.history = data.history.filter(h => h.id !== id);
            saveStoredData(data);
        }
    }

    function clearAllCorrections() {
        const data = {
            word_overrides: {},
            char_overrides: {},
            history: []
        };
        saveStoredData(data);
    }

    function updateStats() {
        const data = getStoredData();
        const wordsLearned = Object.keys(data.word_overrides).length;
        const rulesLearned = Object.keys(data.char_overrides).length;
        if (learnedCount) learnedCount.textContent = wordsLearned;
        if (rulesCount) rulesCount.textContent = rulesLearned;
    }

    function loadCorrectionsUI() {
        if (!correctionsList) return;
        const data = getStoredData();
        if (!data.history.length) {
            correctionsList.innerHTML = '<p class="text-[11px] text-slate-500 italic">No corrections yet.</p>';
            return;
        }

        correctionsList.innerHTML = '';
        [...data.history].reverse().forEach(entry => {
            const item = document.createElement('div');
            item.className = 'flex justify-between items-center bg-dark-inner border border-dark-border px-3 py-2 rounded-xl text-xs';
            const typeLabel = entry.type === 'word' ? 'WORD' : 'RULE';
            const typeColor = entry.type === 'word' ? 'text-indigo-400' : 'text-sky-400';

            item.innerHTML = `
                <div class="flex items-center gap-2">
                    <span class="font-bold ${typeColor}">[${typeLabel}]</span>
                    <span class="text-slate-300 font-medium">${escapeHtml(entry.unicode)} → <span class="text-white">${escapeHtml(entry.correct)}</span></span>
                </div>
                <button class="text-slate-500 hover:text-rose-400 p-1" data-id="${entry.id}" title="Delete">✕</button>
            `;

            item.querySelector('button').addEventListener('click', () => {
                deleteCorrection(entry.id);
                showToast('Correction deleted', 'success');
            });
            correctionsList.appendChild(item);
        });
    }

    // ===== AUDIO PLAYER CONTROLS (10s Back | 5s Back | Play/Pause | 5s Forward | 10s Forward) =====
    let currentAudioObjectUrl = null;

    function loadAudioIntoPlayer(file, options = {}) {
        if (!file) return;
        if (currentAudioObjectUrl) {
            try { URL.revokeObjectURL(currentAudioObjectUrl); } catch (_) { }
        }
        currentAudioObjectUrl = URL.createObjectURL(file);
        audioElement.src = currentAudioObjectUrl;
        audioTitleText.textContent = file.name;
        audioTitleText.classList.remove('text-slate-400');
        audioTitleText.classList.add('text-slate-200');
        audioTimeline.value = 0;
        audioTimeline.style.setProperty('--played-pct', '0%');
        audioTime.textContent = '00:00 / 00:00';
        audioElement.load();
        if (!options.silent) {
            showToast('Audio loaded: ' + file.name, 'success');
        }
    }

    audioElement.addEventListener('loadedmetadata', updateAudioProgress);

    loadAudioBtn.addEventListener('click', () => audioFileInput.click());

    audioFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        loadAudioIntoPlayer(file);
    });

    playPauseBtn.addEventListener('click', () => {
        if (!audioElement.src) {
            showToast('Please load an audio file first', 'error');
            return;
        }

        if (audioElement.paused) {
            audioElement.play().then(() => {
                playPauseIcon.textContent = 'pause';
                playBtnText.textContent = 'PAUSE';
            }).catch(err => {
                showToast('Playback error: ' + err.message, 'error');
            });
        } else {
            audioElement.pause();
            playPauseIcon.textContent = 'play_arrow';
            playBtnText.textContent = 'PLAY';
        }
    });

    audioElement.addEventListener('play', () => {
        playPauseIcon.textContent = 'pause';
        playBtnText.textContent = 'PAUSE';
    });

    audioElement.addEventListener('pause', () => {
        playPauseIcon.textContent = 'play_arrow';
        playBtnText.textContent = 'PLAY';
    });

    // Seek Backward 10 Seconds
    if (skipBack10Btn) {
        skipBack10Btn.addEventListener('click', () => {
            if (audioElement.src) {
                audioElement.currentTime = Math.max(0, audioElement.currentTime - 10);
                updateAudioProgress();
            }
        });
    }

    // Seek Backward 5 Seconds
    if (skipBack5Btn) {
        skipBack5Btn.addEventListener('click', () => {
            if (audioElement.src) {
                audioElement.currentTime = Math.max(0, audioElement.currentTime - 5);
                updateAudioProgress();
            }
        });
    }

    // Seek Forward 5 Seconds
    if (skipForward5Btn) {
        skipForward5Btn.addEventListener('click', () => {
            if (audioElement.src && audioElement.duration) {
                audioElement.currentTime = Math.min(audioElement.duration, audioElement.currentTime + 5);
                updateAudioProgress();
            }
        });
    }

    // Seek Forward 10 Seconds
    if (skipForward10Btn) {
        skipForward10Btn.addEventListener('click', () => {
            if (audioElement.src && audioElement.duration) {
                audioElement.currentTime = Math.min(audioElement.duration, audioElement.currentTime + 10);
                updateAudioProgress();
            }
        });
    }

    // Playback Speed Selector
    playbackSpeedSelect.addEventListener('change', () => {
        audioElement.playbackRate = parseFloat(playbackSpeedSelect.value);
    });

    // Progress bar updates with played/remaining styling
    audioElement.addEventListener('timeupdate', updateAudioProgress);

    function updateAudioProgress() {
        if (audioElement.duration && !isNaN(audioElement.duration)) {
            const pct = (audioElement.currentTime / audioElement.duration) * 100;
            audioTimeline.value = pct;
            audioTimeline.style.setProperty('--played-pct', `${pct}%`);
            audioTime.textContent = `${formatTime(audioElement.currentTime)} / ${formatTime(audioElement.duration)}`;
        }
    }

    // Seeking on timeline
    audioTimeline.addEventListener('input', () => {
        if (audioElement.duration && !isNaN(audioElement.duration)) {
            const pct = audioTimeline.value;
            audioTimeline.style.setProperty('--played-pct', `${pct}%`);
            audioElement.currentTime = (pct / 100) * audioElement.duration;
            audioTime.textContent = `${formatTime(audioElement.currentTime)} / ${formatTime(audioElement.duration)}`;
        }
    });

    function formatTime(secs) {
        if (isNaN(secs)) return "00:00";
        const m = Math.floor(secs / 60);
        const s = Math.floor(secs % 60);
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    // ===== PAGE 1 ACTIONS (Copy, Paste, Convert) =====
    
    // Page 1 Copy Button
    copyInputBtn.addEventListener('click', () => {
        const text = inputText.value;
        if (!text.trim()) {
            showToast('Writing canvas is empty', 'error');
            return;
        }
        navigator.clipboard.writeText(text).then(() => {
            copyInputBtnText.textContent = 'Copied ✓';
            showToast('Unicode text copied ✓', 'success');
            setTimeout(() => { copyInputBtnText.textContent = 'Copy'; }, 2000);
        }).catch(() => {
            copyFallback(text, () => {
                copyInputBtnText.textContent = 'Copied ✓';
                showToast('Unicode text copied ✓', 'success');
                setTimeout(() => { copyInputBtnText.textContent = 'Copy'; }, 2000);
            });
        });
    });

    // Paste Handler
    pasteBtn.addEventListener('click', async () => {
        try {
            const text = await navigator.clipboard.readText();
            if (text) {
                const start = inputText.selectionStart || inputText.value.length;
                const end = inputText.selectionEnd || inputText.value.length;
                const current = inputText.value;
                inputText.value = current.substring(0, start) + text + current.substring(end);
                updateCounters();
                showToast('Pasted from clipboard', 'success');
            } else {
                showToast('Clipboard is empty', 'error');
            }
        } catch (err) {
            showToast('Clipboard access denied. Please use Ctrl+V.', 'error');
        }
    });

    // ===== 3-PAGE NAVIGATION CONTROLLER =====
    function updateStepIndicator(activeStep) {
        [
            { el: stepTab1, num: 1 },
            { el: stepTab2, num: 2 },
            { el: stepTab3, num: 3 }
        ].forEach(({ el, num }) => {
            if (!el) return;
            if (num === activeStep) {
                el.classList.add('step-pill-active');
                el.setAttribute('aria-current', 'step');
            } else {
                el.classList.remove('step-pill-active');
                el.removeAttribute('aria-current');
            }
        });
    }

    function navigateToPage(pageNum, options = {}) {
        if (pageNum === 3) {
            const text = inputText.value.trim();
            if (!text && !options.allowEmpty) {
                showToast('Please write or dictate Marathi text first', 'error');
                return false;
            }
            reviewUnicode.value = inputText.value;
            const overrides = getStoredData();
            const result = convertToSaral(inputText.value, overrides);
            reviewSaral.value = result.converted;
            updateCounters();

            if (pageGenerate) pageGenerate.classList.add('hidden');
            pageWriting.classList.add('hidden');
            pageReview.classList.remove('hidden');
            updateStepIndicator(3);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return true;
        }

        if (pageNum === 2) {
            if (pageReview && !pageReview.classList.contains('hidden')) {
                inputText.value = reviewUnicode.value;
                updateCounters();
            }
            if (pageGenerate) pageGenerate.classList.add('hidden');
            pageReview.classList.add('hidden');
            pageWriting.classList.remove('hidden');
            updateStepIndicator(2);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return true;
        }

        // Page 1 (Generate Text)
        if (pageGenerate) {
            if (pageReview && !pageReview.classList.contains('hidden')) {
                inputText.value = reviewUnicode.value;
                updateCounters();
            }
            pageWriting.classList.add('hidden');
            pageReview.classList.add('hidden');
            pageGenerate.classList.remove('hidden');
            updateStepIndicator(1);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return true;
        }
        return false;
    }

    if (stepTab1) stepTab1.addEventListener('click', () => navigateToPage(1));
    if (stepTab2) stepTab2.addEventListener('click', () => navigateToPage(2));
    if (stepTab3) stepTab3.addEventListener('click', () => {
        if (navigateToPage(3)) {
            showToast('Converted to Saral ✓', 'success');
        }
    });

    // Public Bridge for independent Page 1 transcription module (transcribe.js)
    window.AppBridge = {
        loadAudioFile: (file, options) => loadAudioIntoPlayer(file, options),
        setUnicodeText: (text) => {
            inputText.value = text || '';
            updateCounters();
        },
        goToPage: (pageNum) => navigateToPage(pageNum),
        showToast: (msg, type) => showToast(msg, type)
    };

    // Convert to Saral Button (Page 2 -> Page 3)
    toReviewBtn.addEventListener('click', () => {
        if (navigateToPage(3)) {
            showToast('Converted to Saral ✓', 'success');
        }
    });

    // Back to Transcription (Page 3 -> Page 2)
    backToWritingBtn.addEventListener('click', () => {
        navigateToPage(2);
    });

    // ===== PAGE 2 LIVE AUTO-CONVERSION ON UNICODE EDIT =====
    let autoSyncDebounce = null;
    reviewUnicode.addEventListener('input', () => {
        updateCounters();
        clearTimeout(autoSyncDebounce);
        autoSyncDebounce = setTimeout(() => {
            const overrides = getStoredData();
            const result = convertToSaral(reviewUnicode.value, overrides);
            reviewSaral.value = result.converted;
            updateCounters();
        }, 160);
    });

    // Manual edits directly in Saral textarea are preserved
    reviewSaral.addEventListener('input', updateCounters);

    // Page 2 Copy Buttons
    copyUnicodeBtn.addEventListener('click', () => {
        const text = reviewUnicode.value;
        if (!text.trim()) {
            showToast('Nothing to copy', 'error');
            return;
        }
        navigator.clipboard.writeText(text).then(() => {
            showToast('Unicode copied ✓', 'success');
        }).catch(() => {
            copyFallback(text, () => showToast('Unicode copied ✓', 'success'));
        });
    });

    copySaralBtn.addEventListener('click', () => {
        const text = reviewSaral.value;
        if (!text.trim()) {
            showToast('Nothing to copy', 'error');
            return;
        }
        navigator.clipboard.writeText(text).then(() => {
            showToast('Saral text copied ✓', 'success');
        }).catch(() => {
            copyFallback(text, () => showToast('Saral text copied ✓', 'success'));
        });
    });

    function copyFallback(text, onSuccess) {
        const temp = document.createElement('textarea');
        temp.value = text;
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
        if (onSuccess) onSuccess();
    }

    // ===== DOCX EXPORT (A4, Portrait, 1.3cm/1.1cm Margins, 9.5pt, 17pt Spacing, Special 1st & Last Lines) =====
    downloadDocxBtn.addEventListener('click', async () => {
        const text = reviewSaral.value;
        if (!text.trim()) {
            showToast('Saral text is empty', 'error');
            return;
        }

        downloadDocxBtn.disabled = true;
        downloadDocxBtnText.textContent = 'Preparing DOCX...';

        try {
            if (window.docx) {
                const { Document, Paragraph, TextRun, AlignmentType, convertInchesToTwip, Packer } = window.docx;

                // 1. First Line: Center aligned `˜&I˜` + 1 blank line
                const docChildren = [
                    new Paragraph({
                        alignment: AlignmentType.CENTER,
                        spacing: { after: 200 },
                        children: [
                            new TextRun({
                                text: "˜&I˜",
                                font: "Kaustubh-Saral",
                                size: 19 // 9.5pt
                            })
                        ]
                    }),
                    new Paragraph({
                        text: "",
                        spacing: { after: 200 }
                    })
                ];

                // 2. Body Paragraphs: Justified, 9.5pt Kaustubh-Saral, 17pt space after (340 twips), 1.15 line spacing (276)
                const lines = text.split('\n');
                lines.forEach(line => {
                    docChildren.push(new Paragraph({
                        alignment: AlignmentType.JUSTIFIED,
                        spacing: {
                            after: 340, // 17pt
                            line: 276   // 1.15 line spacing
                        },
                        children: [
                            new TextRun({
                                text: line,
                                font: "Kaustubh-Saral",
                                size: 19 // 9.5pt
                            })
                        ]
                    }));
                });

                // 3. Final Line: Center aligned `˜ jy gu+dev ˜` (must NOT be justified)
                docChildren.push(new Paragraph({
                    alignment: AlignmentType.CENTER,
                    spacing: {
                        before: 340,
                        after: 0
                    },
                    children: [
                        new TextRun({
                            text: "˜ jy gu+dev ˜",
                            font: "Kaustubh-Saral",
                            size: 19 // 9.5pt
                        })
                    ]
                }));

                // Page setup: A4 Portrait, Margins: Top 1.3cm, Bottom 1.3cm, Left 1.1cm, Right 1.1cm, Gutter 0cm
                const doc = new Document({
                    sections: [{
                        properties: {
                            page: {
                                size: {
                                    width: convertInchesToTwip(8.27), // A4 Width 210mm
                                    height: convertInchesToTwip(11.69) // A4 Height 297mm
                                },
                                margin: {
                                    top: convertInchesToTwip(0.5118), // 1.3cm = 737 twips
                                    bottom: convertInchesToTwip(0.5118), // 1.3cm
                                    left: convertInchesToTwip(0.4331), // 1.1cm = 624 twips
                                    right: convertInchesToTwip(0.4331) // 1.1cm
                                }
                            }
                        },
                        children: docChildren
                    }]
                });

                const blob = await Packer.toBlob(doc);
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `Saral_Document_${new Date().toISOString().slice(0, 10)}.docx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);

                showToast('Downloaded ✓', 'success');
            } else {
                const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `Saral_Document_${new Date().toISOString().slice(0, 10)}.txt`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                showToast('Downloaded text output ✓', 'success');
            }
        } catch (err) {
            showToast('DOCX Generation Error: ' + err.message, 'error');
        } finally {
            downloadDocxBtn.disabled = false;
            downloadDocxBtnText.textContent = 'DOCX';
        }
    });

    // ===== VOICE INPUT (Marathi mr-IN with Mobile Lifecycle Reliability) =====
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;
    let isVoiceActive = false;

    if (SpeechRecognition) {
        recognition = new SpeechRecognition();
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.lang = 'mr-IN';

        recognition.onstart = () => {
            voiceStatus.classList.remove('hidden');
            voiceStatus.classList.add('flex');
            voiceInputBtn.classList.add('voice-active');
            voiceBtnLabel.textContent = 'Listening...';
        };

        recognition.onend = () => {
            // Auto-reconnect if user did not explicitly stop (handles mobile browser auto-close)
            if (isVoiceActive) {
                try {
                    recognition.start();
                } catch (e) {
                    isVoiceActive = false;
                    resetVoiceUI();
                }
            } else {
                resetVoiceUI();
            }
        };

        function resetVoiceUI() {
            voiceStatus.classList.add('hidden');
            voiceStatus.classList.remove('flex');
            voiceInputBtn.classList.remove('voice-active');
            voiceBtnLabel.textContent = 'Voice';
        }

        recognition.onresult = (event) => {
            for (let i = event.resultIndex; i < event.results.length; ++i) {
                if (event.results[i].isFinal) {
                    const transcript = event.results[i][0].transcript.trim();
                    if (transcript) {
                        const start = inputText.selectionStart || inputText.value.length;
                        const end = inputText.selectionEnd || inputText.value.length;
                        const current = inputText.value;
                        const prefix = (start > 0 && current[start - 1] !== ' ' && current[start - 1] !== '\n') ? ' ' : '';
                        const inserted = prefix + transcript + ' ';
                        inputText.value = current.substring(0, start) + inserted + current.substring(end);
                        inputText.selectionStart = inputText.selectionEnd = start + inserted.length;
                        updateCounters();
                    }
                }
            }
        };

        recognition.onerror = (event) => {
            if (event.error !== 'no-speech') {
                showToast('Voice error: ' + event.error, 'error');
            }
        };

        voiceInputBtn.addEventListener('click', () => {
            if (isVoiceActive) {
                isVoiceActive = false;
                recognition.stop();
                resetVoiceUI();
            } else {
                try {
                    isVoiceActive = true;
                    recognition.start();
                } catch (e) {
                    recognition.stop();
                    setTimeout(() => {
                        isVoiceActive = true;
                        recognition.start();
                    }, 100);
                }
            }
        });
    } else {
        voiceInputBtn.addEventListener('click', () => {
            showToast('Voice input is not supported in this browser. Please use Chrome or Edge.', 'error');
        });
    }

    // ===== SELF-LEARNING & WORD CORRECTION MODAL LOGIC =====
    if (openSelfLearningBtn) {
        openSelfLearningBtn.addEventListener('click', () => {
            // Check if user has selected a word in reviewUnicode
            let selected = '';
            if (reviewUnicode.selectionStart !== reviewUnicode.selectionEnd) {
                selected = reviewUnicode.value.substring(reviewUnicode.selectionStart, reviewUnicode.selectionEnd).trim();
            } else if (window.getSelection) {
                selected = window.getSelection().toString().trim();
            }
            openWordCorrectionModal(selected);
        });
    }

    function openWordCorrectionModal(unicodeWord) {
        const uWord = (unicodeWord || '').trim();
        corrUnicode.value = uWord;

        if (uWord) {
            const overrides = getStoredData();
            const res = convertToSaral(uWord, overrides);
            corrWrong.value = res.converted;
            corrWrongDisplay.textContent = res.converted;
            corrCorrect.value = uWord;
            updateModalPreview(uWord);
            setTimeout(() => corrCorrect.focus(), 120);
        } else {
            corrWrong.value = '';
            corrWrongDisplay.textContent = '';
            corrCorrect.value = '';
            corrPreview.textContent = '';
            setTimeout(() => corrUnicode.focus(), 120);
        }

        correctionModal.classList.remove('hidden');
    }

    // Dynamic update when typing in Unicode input
    corrUnicode.addEventListener('input', () => {
        const val = corrUnicode.value.trim();
        if (!val) {
            corrWrong.value = '';
            corrWrongDisplay.textContent = '';
            return;
        }
        const overrides = getStoredData();
        const res = convertToSaral(val, overrides);
        corrWrong.value = res.converted;
        corrWrongDisplay.textContent = res.converted;

        if (!corrCorrect.value || corrCorrect.value === corrUnicode.value.slice(0, -1)) {
            corrCorrect.value = val;
            updateModalPreview(val);
        }
    });

    corrCorrect.addEventListener('input', () => {
        updateModalPreview(corrCorrect.value);
    });

    function updateModalPreview(val) {
        if (!val.trim()) {
            corrPreview.textContent = '';
            return;
        }
        const overrides = getStoredData();
        const res = convertToSaral(val, overrides);
        corrPreview.textContent = res.converted;
    }

    function closeModal() {
        correctionModal.classList.add('hidden');
    }

    modalClose.addEventListener('click', closeModal);
    corrCancel.addEventListener('click', closeModal);

    corrSave.addEventListener('click', () => {
        const unicodeWord = corrUnicode.value.trim();
        const wrongSaral = corrWrong.value;
        const correctInput = corrCorrect.value.trim();

        if (!unicodeWord) {
            showToast('Please enter the Marathi Unicode word', 'error');
            return;
        }

        if (!correctInput) {
            showToast('Please enter the correct word', 'error');
            return;
        }

        addWordCorrection(unicodeWord, wrongSaral, correctInput);
        closeModal();
        showToast(`Learned: "${unicodeWord}" ✓`, 'success');
        
        // Re-convert on current Unicode
        const overrides = getStoredData();
        const res = convertToSaral(reviewUnicode.value, overrides);
        reviewSaral.value = res.converted;
        updateCounters();
    });

    // ===== RULES DRAWER HANDLERS =====
    toggleRulesBtn.addEventListener('click', () => {
        rulesDrawer.classList.toggle('hidden');
    });

    closeRulesBtn.addEventListener('click', () => {
        rulesDrawer.classList.add('hidden');
    });

    charRuleSave.addEventListener('click', () => {
        const u = charUnicode.value.trim();
        const c = charCode.value.trim();
        if (!u || !c) {
            showToast('Enter both Unicode and Saral mapping', 'error');
            return;
        }

        addCharCorrection(u, c);
        charUnicode.value = '';
        charCode.value = '';
        showToast(`Rule added: ${u} → ${c}`, 'success');
    });

    clearAllBtn.addEventListener('click', () => {
        if (confirm('Clear all learned vocabulary and custom rules?')) {
            clearAllCorrections();
            showToast('All corrections cleared', 'success');
        }
    });

    // ===== COUNTERS & UTILITIES =====
    inputText.addEventListener('input', updateCounters);

    function updateCounters() {
        const inLen = inputText.value.length;
        const revInLen = reviewUnicode.value.length;
        const revSarLen = reviewSaral.value.length;

        if (inputCount) inputCount.textContent = `${inLen} chars`;
        if (reviewUnicodeCount) reviewUnicodeCount.textContent = `${revInLen} chars`;
        if (reviewSaralCount) reviewSaralCount.textContent = `${revSarLen} chars`;
    }

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function showToast(message, type = 'success') {
        let container = document.querySelector('.toast-container');
        if (!container) {
            container = document.createElement('div');
            container.className = 'toast-container';
            document.body.appendChild(container);
        }

        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        toast.innerHTML = `<span class="material-symbols-outlined text-[16px]">${type === 'error' ? 'error' : 'check_circle'}</span><span>${message}</span>`;
        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(10px)';
            setTimeout(() => {
                if (toast.parentNode) toast.remove();
            }, 300);
        }, 2800);
    }

    // ===== ACCIDENTAL EXIT & MOBILE BACK BUTTON PROTECTION =====
    function hasActiveWork() {
        const inVal = (inputText && inputText.value) ? inputText.value.trim() : '';
        const revVal = (reviewUnicode && reviewUnicode.value) ? reviewUnicode.value.trim() : '';
        const isTranscribingNow = !!(window.TranscribeModule && window.TranscribeModule.isRunning());
        return inVal.length > 0 || revVal.length > 0 || isTranscribingNow;
    }

    // Native browser tab close / refresh protection
    window.addEventListener('beforeunload', (e) => {
        if (hasActiveWork()) {
            e.preventDefault();
            e.returnValue = 'Your work may be lost if you leave this page. Are you sure you want to leave?';
            return e.returnValue;
        }
    });

    // Mobile swipe-back / browser back button navigation protection
    if (window.history && window.history.pushState) {
        window.history.pushState({ page: 'app' }, '');

        window.addEventListener('popstate', () => {
            // If on Page 3 (Convert & Export), back button gracefully returns to Page 2 (Review Text)
            if (pageReview && !pageReview.classList.contains('hidden')) {
                navigateToPage(2);
                window.history.pushState({ page: 'app' }, '');
                return;
            }

            // If on Page 2 (Review Text) with NO active work, back button returns to Page 1 (Generate Text)
            if (pageWriting && !pageWriting.classList.contains('hidden') && pageGenerate && !hasActiveWork()) {
                navigateToPage(1);
                window.history.pushState({ page: 'app' }, '');
                return;
            }

            // If user has meaningful unsaved transcription work (or active transcription)
            if (hasActiveWork()) {
                const leave = window.confirm('Your work may be lost if you leave this page. Are you sure you want to leave?');
                if (leave) {
                    window.history.back();
                } else {
                    window.history.pushState({ page: 'app' }, '');
                }
            } else {
                window.history.back();
            }
        });
    }

    // Initial Load
    updateStepIndicator(pageGenerate ? 1 : 2);
    updateStats();
    loadCorrectionsUI();
    updateCounters();
});
