/**
 * Marathi Unicode → Saral Font Converter Engine (Clean & Standalone)
 * 100% Exact 1:1 match with Python converter engine.
 */

const DEFAULT_MAPPING = {
    // --- Vowels (स्वर) ---
    "अ": "A", "आ": "Aa", "इ": "[", "ई": "{",
    "उ": "]", "ऊ": "}", "ऋ": "1",
    "ए": "0", "ऐ": "0e",
    "ओ": "Ao", "औ": "AO",
    "ऍ": "Aš", "ऑ": "Aaš",
    "अं": "Š", "अः": "A:",

    // --- Vowel signs (मात्रा) ---
    "ा": "a", "ि": "i", "ी": "I", "ु": "u", "ू": "U",
    "ृ": "<", "े": "e", "ै": "E", "ो": "o", "ौ": "O",
    "ं": ".", "ः": ":", "ँ": "z", "ॅ": "š", "ॉ": "aš", "ां": ".a",

    // --- Consonants (व्यंजन) ---
    "क": "k", "ख": "q", "ग": "g", "घ": "6", "ङ": "=",
    "च": "c", "छ": "7", "ज": "j", "झ": "z", "ञ": "^",
    "ट": "3", "ठ": "#", "ड": "D", "ढ": "!", "ण": "`",
    "त": "t", "थ": "4", "द": "d", "ध": "2", "न": "n",
    "प": "p", "फ": "f", "ब": "b", "भ": "w", "म": "m",
    "य": "y", "र": "r", "ल": "l", "ळ": ";", "व": "v",
    "श": "x", "ष": "8", "स": "s", "ह": "h",

    // --- Special conjuncts (जोडाक्षरे) ---
    "क्ष": "9", "त्र": "5", "त्र्": "”", "ज्ञ": ")", "श्र": "&",

    // --- Halant ---
    "्": "\\",

    // --- Half-letters (अर्धाक्षर) ---
    "क्": "K", "ख्": "Q", "ग्": "G", "घ्": "^",
    "च्": "C", "छ्": "7\\", "ज्": "J", "झ्": "Z",
    "ट्": "3\\", "ठ्": "#\\", "ड्": "D\\", "ढ्": "!\\", "ण्": "~",
    "त्": "T", "थ्": "$", "द्": "d\\", "ध्": "@", "न्": "N",
    "प्": "P", "फ्": "F", "ब्": "B", "भ्": "W", "म्": "M",
    "य्": "Y", "र्": "R", "ल्": "L", "ळ्": ";\\", "व्": "V",
    "श्": "X", "ष्": "*", "स्": "S", "ह्": "H",
    "ऱ्": "–",
    "न्न": "¶",

    // --- Consonant + र conjuncts ---
    "प्र": "p/", "क्र": "k/", "ब्र": "b/", "ग्र": "g/", "फ्र": "f/",
    "म्र": "m/", "द्र": "d/", "ट्र": "¨",

    // --- Special combinations ---
    "द्य": "´",
    "रू": "+", "रु": "+",

    // --- Punctuation & Brackets ---
    "।": "|", "॥": "||", ".": "|",
    "(": "Ü", ")": "Ý",

    // --- Devanagari digits ---
    "०": "È", "१": "É", "२": "Ê", "३": "Ë", "४": "Ì",
    "५": "Í", "६": "Î", "७": "Ï", "८": "Ð", "९": "Ñ",

    // --- Western digits ---
    "0": "È", "1": "É", "2": "Ê", "3": "Ë", "4": "Ì",
    "5": "Í", "6": "Î", "7": "Ï", "8": "Ð", "9": "Ñ",
};

const BUILTIN_WORD_OVERRIDES = {
    ">>": "|",
    "रेकॉर्ड": "rekašDR",
    "इन्फॉर्मली": "[NfšamRlI",
    "अपॉईटमेंट": "Apša{3me.3",
    "फॅन्स": "fšNs",
    "प्लॅटफॉर्म": "Plš3fšamR"
};

const CONSONANTS = new Set([
    "क", "ख", "ग", "घ", "ङ", "च", "छ", "ज", "झ", "ञ",
    "ट", "ठ", "ड", "ढ", "ण", "त", "थ", "द", "ध", "न",
    "प", "फ", "ब", "भ", "म", "य", "र", "ल", "ळ", "व",
    "श", "ष", "स", "ह", "क्ष", "ज्ञ", "श्र"
]);

function isConsonant(char) {
    return CONSONANTS.has(char);
}

function tokenize(text) {
    const tokens = [];
    let current = "";
    let inSpace = text.length > 0 && text[0] === " ";

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "\n") {
            if (current) {
                tokens.push(current);
                current = "";
            }
            tokens.push("\n");
            inSpace = false;
        } else if ((ch === " ") === inSpace) {
            current += ch;
        } else {
            if (current) {
                tokens.push(current);
            }
            current = ch;
            inSpace = ch === " ";
        }
    }
    if (current) {
        tokens.push(current);
    }
    return tokens;
}

function convertWord(word, mapping) {
    const tokens = [];
    let i = 0;
    const keys = Object.keys(mapping);
    const maxKeyLen = keys.reduce((max, k) => Math.max(max, k.length), 1);

    // 1. Tokenize into logical Marathi components
    while (i < word.length) {
        let matched = false;
        for (let length = Math.min(maxKeyLen, word.length - i); length > 0; length--) {
            const segment = word.substring(i, i + length);
            if (mapping.hasOwnProperty(segment)) {
                let typ = "char";
                if (segment === "र्") typ = "reph";
                else if (segment === "ि") typ = "short_i";
                else if (["ा", "ी", "ु", "ू", "े", "ै", "ो", "ौ", "ं", "ः"].includes(segment)) typ = "matra";
                else if (segment.endsWith("्")) typ = "half_cons";
                else if (["क्ष", "त्र", "ज्ञ", "श्र", "द्य"].includes(segment)) typ = "conjunct";
                else if (isConsonant(segment[0])) typ = "cons";

                tokens.push({
                    u: segment,
                    s: mapping[segment],
                    type: typ
                });
                i += length;
                matched = true;
                break;
            }
        }
        if (!matched) {
            tokens.push({ u: word[i], s: word[i], type: "unknown" });
            i += 1;
        }
    }

    // 2. Reorder Rules for Saral Font
    // Rule 1: 'reph' moves AFTER the following consonant block and matra
    let newTokens = [];
    let skipNext = 0;

    for (let idx = 0; idx < tokens.length; idx++) {
        if (skipNext > 0) {
            skipNext -= 1;
            continue;
        }
        const t = tokens[idx];
        if (t.type === "reph") {
            const block = [];
            let j = idx + 1;
            // Gather half consonants
            while (j < tokens.length && tokens[j].type === "half_cons") {
                block.push(tokens[j]);
                j++;
            }
            // Gather main consonant or conjunct
            if (j < tokens.length && ["cons", "conjunct", "unknown"].includes(tokens[j].type)) {
                block.push(tokens[j]);
                j++;
            }
            // Gather following matra
            if (j < tokens.length && ["matra", "short_i"].includes(tokens[j].type)) {
                block.push(tokens[j]);
                j++;
            }

            newTokens.push(...block);
            newTokens.push(t);
            skipNext = j - (idx + 1);
        } else {
            newTokens.push(t);
        }
    }

    tokens.length = 0;
    tokens.push(...newTokens);

    // Rule 2: 'short_i' moves BEFORE preceding consonant block
    const finalTokens = [];
    i = 0;
    while (i < tokens.length) {
        if (tokens[i].type === "short_i") {
            let j = finalTokens.length - 1;
            if (j >= 0 && finalTokens[j].type === "reph") {
                j -= 1;
            }
            if (j >= 0 && ["cons", "conjunct", "unknown"].includes(finalTokens[j].type)) {
                j -= 1;
            }
            while (j >= 0 && finalTokens[j].type === "half_cons") {
                j -= 1;
            }
            finalTokens.splice(j + 1, 0, tokens[i]);
        } else {
            finalTokens.push(tokens[i]);
        }
        i++;
    }

    return finalTokens.map(t => t.s).join("");
}

/**
 * Main conversion function
 */
function convertToSaral(text, overrides = null) {
    if (!text || !text.trim()) {
        return { converted: "", words: [] };
    }

    // Merge overrides
    const mapping = Object.assign({}, DEFAULT_MAPPING);
    if (overrides && overrides.char_overrides) {
        Object.assign(mapping, overrides.char_overrides);
    }

    const wordOverrides = Object.assign({}, BUILTIN_WORD_OVERRIDES);
    if (overrides && overrides.word_overrides) {
        Object.assign(wordOverrides, overrides.word_overrides);
    }

    const tokens = tokenize(text);
    const wordDetails = [];
    const resultParts = [];

    for (const token of tokens) {
        if (token.trim() === "") {
            resultParts.push(token);
        } else if (wordOverrides.hasOwnProperty(token)) {
            const saral = wordOverrides[token];
            wordDetails.push({ unicode: token, saral: saral, source: "learned" });
            resultParts.push(saral);
        } else {
            const saral = convertWord(token, mapping);
            wordDetails.push({ unicode: token, saral: saral, source: "rules" });
            resultParts.push(saral);
        }
    }

    return {
        converted: resultParts.join(""),
        words: wordDetails
    };
}

// Attach globally to window
window.convertToSaral = convertToSaral;
window.DEFAULT_MAPPING = DEFAULT_MAPPING;
window.BUILTIN_WORD_OVERRIDES = BUILTIN_WORD_OVERRIDES;
