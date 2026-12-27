/**
 * Codez48 Pilot — Inline Chat 2D Bone-Rigged Multi-Character Video Studio
 * - Activates directly in the main Chat UI (no separate page/modal)
 * - Shows animated AI loading stages inside chat before auto-playing the 2D video
 * - Prompt vs Complete Story auto-detection & AI multi-scene script writer
 * - Defaults to English unless user specifies Tamil/another language
 * - Real Cloud TTS (/api/voice/tts) character-matched voices + waveform-driven Lip-Sync
 * - Multi-character 2D hierarchical Bone Rigging + 5-finger articulated hands + accurate poses
 * - Real-time .webm export with baked spoken audio
 */
(function () {
    'use strict';

    const AI_ENDPOINT = 'https://codez48.netlify.app/.netlify/functions/cli-ai-chat';
    const DEFAULT_CLOUD_VM = 'https://3000-agreb3tun5gf3syz2zlyp47ckq.instabox.tech';
    const CANVAS_W = 1280;
    const CANVAS_H = 720;
    const FPS = 30;

    const state = {
        selected: false,
        instances: {},
        audioCtx: null
    };

    function esc(s) {
        return String(s || '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function clamp(v, lo, hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    function easeInOut(t) {
        const x = clamp(t, 0, 1);
        return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    }

    // =========================================================================
    // CLOUD VM AUTH SIGNER (for /api/voice/tts when called from Web or App)
    // =========================================================================
    function sha256Bytes(bytes) {
        const K = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
            0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
            0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
            0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
            0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
            0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
            0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
        ];
        const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        const l = bytes.length;
        const bitLen = l * 8;
        const padLen = ((l + 9 + 63) >> 6) << 6;
        const buf = new Uint8Array(padLen);
        buf.set(bytes);
        buf[l] = 0x80;
        const dv = new DataView(buf.buffer);
        dv.setUint32(padLen - 4, bitLen >>> 0, false);
        dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false);
        const w = new Uint32Array(64);
        const rotr = (n, x) => (x >>> n) | (x << (32 - n));
        for (let off = 0; off < padLen; off += 64) {
            for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
            for (let i = 16; i < 64; i++) {
                const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
                const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }
            let [a, b, c, d, e, f, g, h] = H;
            for (let i = 0; i < 64; i++) {
                const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
                const ch = (e & f) ^ ((~e) & g);
                const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
                const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
                const maj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (S0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
            H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
        }
        const out = new Uint8Array(32);
        const outDv = new DataView(out.buffer);
        for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, H[i], false);
        return out;
    }

    function hmacSignSync(msgStr) {
        const enc = new TextEncoder();
        const mask = [0x5A, 0xA7, 0x3C, 0x91, 0xE4, 0x2B, 0x6F, 0x83];
        const kd = [25, 158, 30, 233, 128, 91, 77, 232, 70, 141, 200, 39, 92, 201, 238, 45, 196, 72, 174, 55, 216, 64, 35, 156, 21, 174, 88, 186, 209, 97, 159, 82, 207, 100, 192, 103, 90, 130];
        let keyBytes = new Uint8Array(kd.map((v, i) => (v ^ mask[i % mask.length] ^ ((i * 13) & 0xFF)) & 0xFF));
        if (keyBytes.length > 64) keyBytes = sha256Bytes(keyBytes);
        const kPad = new Uint8Array(64);
        kPad.set(keyBytes);
        const iKey = new Uint8Array(64);
        const oKey = new Uint8Array(64);
        for (let i = 0; i < 64; i++) { iKey[i] = kPad[i] ^ 0x36; oKey[i] = kPad[i] ^ 0x5c; }
        const mBytes = enc.encode(msgStr);
        const inner = new Uint8Array(64 + mBytes.length);
        inner.set(iKey); inner.set(mBytes, 64);
        const innerHash = sha256Bytes(inner);
        const outer = new Uint8Array(64 + 32);
        outer.set(oKey); outer.set(innerHash, 64);
        return Array.from(sha256Bytes(outer)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    async function getCloudAuthHeaders(method, endpointPath) {
        if (typeof window.getCloudApiAuthHeaders === 'function') {
            try { return await window.getCloudApiAuthHeaders(method, endpointPath); } catch (_) {}
        }
        const ts = String(Date.now());
        const nonce = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
        const sig = hmacSignSync(`${ts}:${nonce}:${method}:${endpointPath}`);
        return {
            'X-C48-Client': 'codez48-web',
            'X-C48-Timestamp': ts,
            'X-C48-Nonce': nonce,
            'X-C48-Sig': sig
        };
    }

    // =========================================================================
    // CHAT MODE SELECTION (INLINE IN CHAT, NO SEPARATE MODAL/PAGE)
    // =========================================================================
    function ensureModeBar() {
        if (document.getElementById('chat2dVideoModeBar')) return;
        const dock = document.querySelector('.bottom-input-dock');
        if (!dock) return;
        const bar = document.createElement('div');
        bar.id = 'chat2dVideoModeBar';
        bar.style.cssText = 'display:none; align-items:center; justify-content:space-between; gap:8px; padding:7px 14px; margin:0 12px 6px; border-radius:12px; background:linear-gradient(135deg,#eff6ff,#ede9fe); border:1px solid #c7d2fe; color:#1e3a8a; font-size:12px; font-weight:700;';
        bar.innerHTML = `
            <span>🎬 2D Video Mode — Describe a prompt or paste a full story</span>
            <button type="button" onclick="window.clearChat2dVideoMode()" style="background:#1e3a8a; color:#fff; border:none; border-radius:999px; padding:3px 9px; font-size:11px; font-weight:700; cursor:pointer;">&times;</button>
        `;
        dock.insertBefore(bar, dock.firstChild);
    }

    function selectChat2dVideoMode() {
        if (typeof closeAttachSheet === 'function') closeAttachSheet();
        if (typeof deactivateCreateImageMode === 'function') deactivateCreateImageMode();
        if (typeof clearChatAiModel === 'function') clearChatAiModel();
        if (typeof clearChatStoryMode === 'function') clearChatStoryMode();
        if (typeof clearChatSongMode === 'function') clearChatSongMode();

        ensureModeBar();
        state.selected = true;
        const bar = document.getElementById('chat2dVideoModeBar');
        const input = document.getElementById('promptInput');
        if (bar) bar.style.display = 'flex';
        if (input) {
            input.placeholder = 'Describe your 2D video story or characters (e.g. A boy and his dog in a park)...';
            input.focus();
        }
        if (typeof showToast === 'function') {
            showToast('2D Video Mode ready! Type your prompt or full story in chat.');
        }
    }

    function clearChat2dVideoMode() {
        state.selected = false;
        const bar = document.getElementById('chat2dVideoModeBar');
        const input = document.getElementById('promptInput');
        if (bar) bar.style.display = 'none';
        if (input && input.placeholder.includes('2D video')) {
            input.placeholder = 'Ask anything. Images work...';
        }
    }

    function hasSelected2dVideoMode() {
        return !!state.selected;
    }

    function is2dVideoRequest(text = '') {
        return /\b(2d\s*video|2d\s*animation|2d\s*cartoon|bone\s*rig)\b|2டி\s*வீடியோ/i.test(String(text || ''));
    }

    // =========================================================================
    // STORYBOARD + LANGUAGE + CHARACTER VOICE MAPPING
    // =========================================================================
    function detectLanguage(text) {
        const raw = String(text || '');
        if (/[\u0B80-\u0BFF]/.test(raw) || /\b(tamil|தமிழ்)\b/i.test(raw)) return 'ta-IN';
        if (/[\u0900-\u097F]/.test(raw) || /\bhindi\b/i.test(raw)) return 'hi-IN';
        if (/\bspanish\b/i.test(raw)) return 'es-ES';
        if (/\bfrench\b/i.test(raw)) return 'fr-FR';
        return 'en-US';
    }

    function isCompleteStoryInput(text) {
        const raw = String(text || '').trim();
        if (!raw) return false;
        const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
        const hasDialogue = lines.filter(l => /^[A-Za-z0-9_\u0B80-\u0BFF ]{2,22}:\s+\S+/.test(l.trim())).length >= 2;
        return hasDialogue || raw.split(/\s+/).length >= 45;
    }

    function inferCharacterType(nameOrDesc) {
        const s = String(nameOrDesc || '').toLowerCase();
        if (/\b(dog|puppy|hound|max|bruno|buddy|pet)\b|நாய்/.test(s)) return 'dog';
        if (/\b(cat|kitten|kitty|whiskers)\b|பூனை/.test(s)) return 'cat';
        if (/\b(robot|bot|pilot|ai|mech|android)\b|ரோபோ/.test(s)) return 'robot';
        if (/\b(kid|child|boy|girl|son|daughter|student)\b/.test(s)) return 'kid';
        if (/\b(woman|lady|mom|mother|sister|female|priya|ananya|maya|sara)\b|பெண்/.test(s)) return 'woman';
        return 'human';
    }

    function cloudVoiceForCharacter(type, idx) {
        if (type === 'dog') return { gender: 'male', role: 'child_boy', baseHz: 260, pitch: 1.38 };
        if (type === 'cat') return { gender: 'female', role: 'child_girl', baseHz: 340, pitch: 1.55 };
        if (type === 'robot') return { gender: 'male', role: 'elder_male', baseHz: 145, pitch: 0.85 };
        if (type === 'kid') return { gender: 'male', role: 'child_boy', baseHz: 265, pitch: 1.35 };
        if (type === 'woman') return { gender: 'female', role: 'woman', baseHz: 225, pitch: 1.2 };
        return { gender: 'male', role: idx % 2 === 0 ? 'hero' : 'man', baseHz: 138, pitch: 0.96 };
    }

    function buildLocalFallbackStoryboard(promptText) {
        const raw = String(promptText || '').trim() || 'A boy and his loyal dog build an AI app together in a sunny park.';
        const lang = detectLanguage(raw);
        const isTa = lang === 'ta-IN';
        const complete = isCompleteStoryInput(raw);

        if (complete) {
            const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            const charMap = new Map();
            const turnsRaw = [];
            lines.forEach((line) => {
                const m = line.match(/^([A-Za-z0-9_\u0B80-\u0BFF ]{2,22}):\s*(.+)$/);
                if (m) {
                    const name = m[1].trim();
                    const text = m[2].trim();
                    if (!charMap.has(name)) {
                        const type = inferCharacterType(name);
                        charMap.set(name, {
                            id: 'char_' + (charMap.size + 1),
                            name,
                            type,
                            color: ['#2563eb', '#e11d48', '#d97706', '#059669', '#7c3aed'][charMap.size % 5],
                            voice: cloudVoiceForCharacter(type, charMap.size)
                        });
                    }
                    turnsRaw.push({ speakerName: name, text });
                } else {
                    if (!charMap.has('Aarav')) {
                        charMap.set('Aarav', { id: 'char_1', name: 'Aarav', type: 'human', color: '#2563eb', voice: cloudVoiceForCharacter('human', 0) });
                    }
                    turnsRaw.push({ speakerName: 'Aarav', text: line });
                }
            });
            const characters = Array.from(charMap.values()).slice(0, 4);
            const scenes = [];
            const bgs = ['park', 'studio', 'city', 'sunset'];
            const actions = ['wave', 'talk_gesture', 'point', 'celebrate', 'walk'];
            for (let i = 0; i < turnsRaw.length; i += 2) {
                const slice = turnsRaw.slice(i, i + 2);
                let cursor = 0.35;
                const turns = slice.map((t, idx) => {
                    const ch = charMap.get(t.speakerName) || characters[0];
                    const dur = clamp(t.text.split(/\s+/).length * 0.45, 2.4, 5.5);
                    const tr = {
                        speakerId: ch.id,
                        text: t.text,
                        action: actions[(i + idx) % actions.length],
                        startSec: Number(cursor.toFixed(2)),
                        endSec: Number((cursor + dur).toFixed(2))
                    };
                    cursor += dur + 0.4;
                    return tr;
                });
                scenes.push({
                    bg: bgs[scenes.length % bgs.length],
                    durationSec: Number((cursor + 0.4).toFixed(2)),
                    characters: characters.map((c, ci) => ({
                        ...c,
                        x: characters.length === 1 ? 640 : (280 + ci * (720 / Math.max(1, characters.length - 1))),
                        y: 565
                    })),
                    turns
                });
            }
            return { title: 'Custom 2D Story', language: lang, scenes };
        }

        const hasDog = /\b(dog|puppy|pet|buddy|max)\b|நாய்/i.test(raw);
        const hasRobot = /\b(robot|ai|bot|pilot)\b|ரோபோ/i.test(raw);
        const hasCar = /\b(car|drive|driving|road|trip|ride|vehicle)\b|கார்|ஓட்டி/i.test(raw);
        const hasHouse = /\b(house|home|building|street|city|town|village)\b|வீடு|பில்டிங்/i.test(raw);
        const c1 = { id: 'char_1', name: isTa ? 'ஆரவ்' : 'Aarav', type: 'human', color: '#2563eb', voice: cloudVoiceForCharacter('human', 0) };
        const c2 = hasDog
            ? { id: 'char_2', name: isTa ? 'பப்பி' : 'Buddy', type: 'dog', color: '#d97706', voice: cloudVoiceForCharacter('dog', 1) }
            : hasRobot
                ? { id: 'char_2', name: 'PilotBot', type: 'robot', color: '#7c3aed', voice: cloudVoiceForCharacter('robot', 1) }
                : { id: 'char_2', name: isTa ? 'பப்பி' : 'Buddy', type: 'dog', color: '#d97706', voice: cloudVoiceForCharacter('dog', 1) };
        const c3 = { id: 'char_3', name: isTa ? 'மாயா' : 'Maya', type: 'woman', color: '#e11d48', voice: cloudVoiceForCharacter('woman', 2) };

        const topic = raw.slice(0, 75);
        const bg1 = hasCar || hasHouse ? 'neighborhood' : 'park';
        const bg2 = hasCar ? 'city' : 'studio';
        if (isTa) {
            return {
                title: 'Codez48 2D கதை',
                language: 'ta-IN',
                scenes: [
                    {
                        bg: bg1,
                        driving: hasCar,
                        durationSec: 8.0,
                        characters: [{ ...c1, x: hasCar ? 480 : 310, y: 565 }, { ...c2, x: hasCar ? 890 : 640, y: 575 }, { ...c3, x: 1020, y: 565 }],
                        turns: [
                            { speakerId: c1.id, text: `வணக்கம் நண்பர்களே! இன்று ${topic} பற்றி பார்ப்போம்.`, action: hasCar ? 'drive' : 'wave', startSec: 0.35, endSec: 3.8 },
                            { speakerId: c2.id, text: 'வவ் வவ்! பின்னாடி வீடுகளும் காரும் சூப்பராக உள்ளது!', action: 'celebrate', startSec: 4.1, endSec: 7.5 }
                        ]
                    },
                    {
                        bg: bg2,
                        driving: hasCar,
                        durationSec: 8.0,
                        characters: [{ ...c1, x: hasCar ? 520 : 320, y: 565 }, { ...c2, x: hasCar ? 920 : 645, y: 575 }, { ...c3, x: 1030, y: 565 }],
                        turns: [
                            { speakerId: c3.id, text: 'ஒவ்வொரு கதாபாத்திரத்திற்கும் தனித்தனி குரலும் உதட்டசைவும் மிகத் துல்லியமாக உள்ளது!', action: 'point', startSec: 0.35, endSec: 4.0 },
                            { speakerId: c1.id, text: 'சூப்பர்! இப்போது இந்த 2D வீடியோவை டவுன்லோட் செய்யலாம்.', action: hasCar ? 'drive' : 'thumbs_up', startSec: 4.3, endSec: 7.6 }
                        ]
                    }
                ]
            };
        }

        return {
            title: 'Codez48 2D Story',
            language: 'en-US',
            scenes: [
                {
                    bg: bg1,
                    driving: hasCar,
                    durationSec: 8.0,
                    characters: [{ ...c1, x: hasCar ? 480 : 310, y: 565 }, { ...c2, x: hasCar ? 890 : 640, y: 575 }, { ...c3, x: 1020, y: 565 }],
                    turns: [
                        { speakerId: c1.id, text: `Hey everyone! Welcome to our 2D story about ${topic}.`, action: hasCar ? 'drive' : 'wave', startSec: 0.35, endSec: 3.8 },
                        { speakerId: c2.id, text: 'Woof woof! Look at the houses, buildings, and animation!', action: 'celebrate', startSec: 4.1, endSec: 7.4 }
                    ]
                },
                {
                    bg: bg2,
                    driving: hasCar,
                    durationSec: 8.0,
                    characters: [{ ...c1, x: hasCar ? 520 : 320, y: 565 }, { ...c2, x: hasCar ? 920 : 645, y: 575 }, { ...c3, x: 1030, y: 565 }],
                    turns: [
                        { speakerId: c3.id, text: 'Every character has accurate 2D bone poses, finger gestures, and real voice lip sync!', action: 'point', startSec: 0.35, endSec: 4.0 },
                        { speakerId: c1.id, text: 'Awesome! You can watch or download this 2D video right now.', action: hasCar ? 'drive' : 'thumbs_up', startSec: 4.3, endSec: 7.6 }
                    ]
                }
            ]
        };
    }

    async function generateStoryboard(promptText) {
        const lang = detectLanguage(promptText);
        const complete = isCompleteStoryInput(promptText);
        const sysInstruction = [
            'You are a 2D Animation Director.',
            `Language: ${lang === 'ta-IN' ? 'Tamil' : lang === 'hi-IN' ? 'Hindi' : 'English'} (DEFAULT to English unless another language is requested).`,
            complete
                ? 'The user gave a COMPLETE STORY. Structure it into 2-4 scenes preserving characters and dialogue.'
                : 'The user gave a SHORT PROMPT. Write a complete 2-3 scene story with 2-3 distinct characters and timed dialogue turns.',
            'Character types: human, woman, kid, dog, cat, robot.',
            'Actions: wave, point, talk_gesture, thumbs_up, celebrate, walk, drive, idle.',
            'Backgrounds: neighborhood, city, park, studio, sunset.',
            'Return ONLY valid JSON: {"title":"...","language":"' + lang + '","scenes":[{"bg":"neighborhood","driving":false,"durationSec":7.5,"characters":[{"id":"char_1","name":"Aarav","type":"human","color":"#2563eb","x":340,"y":565}],"turns":[{"speakerId":"char_1","text":"Hello!","action":"wave","startSec":0.35,"endSec":3.4}]}]}'
        ].join('\n');

        try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 9000);
            const res = await fetch(AI_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: ctrl.signal,
                body: JSON.stringify({ prompt: `User input:\n${promptText}\n\n${sysInstruction}`, history: [] })
            });
            clearTimeout(timer);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            const raw = String(data.reply || data.response || data.text || data.answer || '');
            const m = raw.match(/\{[\s\S]*\}/);
            if (!m) throw new Error('No JSON');
            const parsed = JSON.parse(m[0]);
            if (!parsed || !Array.isArray(parsed.scenes) || !parsed.scenes.length) throw new Error('No scenes');
            return normalizeStoryboard(parsed, lang);
        } catch (_) {
            return normalizeStoryboard(buildLocalFallbackStoryboard(promptText), lang);
        }
    }

    function normalizeStoryboard(sb, fallbackLang) {
        const scenes = (sb.scenes || []).map((sc, sIdx) => {
            const chars = (sc.characters && sc.characters.length ? sc.characters : [
                { id: 'char_1', name: 'Aarav', type: 'human', color: '#2563eb', x: 420, y: 565 },
                { id: 'char_2', name: 'Buddy', type: 'dog', color: '#d97706', x: 820, y: 575 }
            ]).map((c, ci, arr) => {
                const type = ['human', 'woman', 'kid', 'dog', 'cat', 'robot'].includes(c.type)
                    ? c.type : inferCharacterType(c.name || c.type);
                return {
                    id: c.id || ('char_' + (ci + 1)),
                    name: c.name || ('Character ' + (ci + 1)),
                    type,
                    color: c.color || ['#2563eb', '#e11d48', '#d97706', '#059669'][ci % 4],
                    x: Number(c.x) || (arr.length === 1 ? 640 : 280 + ci * (720 / Math.max(1, arr.length - 1))),
                    y: Number(c.y) || 565,
                    voice: cloudVoiceForCharacter(type, ci)
                };
            });

            let cursor = 0.35;
            const turns = (sc.turns || []).map((t, ti) => {
                const speaker = chars.find(c => c.id === t.speakerId) || chars[ti % chars.length];
                const start = typeof t.startSec === 'number' ? t.startSec : cursor;
                const est = clamp(String(t.text || '').split(/\s+/).length * 0.44, 2.2, 5.5);
                const end = typeof t.endSec === 'number' && t.endSec > start ? t.endSec : start + est;
                cursor = end + 0.35;
                return {
                    speakerId: speaker.id,
                    text: String(t.text || ''),
                    action: t.action || 'talk_gesture',
                    startSec: Number(start.toFixed(2)),
                    endSec: Number(end.toFixed(2)),
                    audioBuffer: null,
                    envelope: null
                };
            });

            const maxEnd = turns.length ? Math.max(...turns.map(t => t.endSec)) : 4;
            const hasDriveTurn = !!sc.driving || turns.some(t => t.action === 'drive');
            return {
                bg: sc.bg || ['neighborhood', 'city', 'park', 'sunset'][sIdx % 4],
                driving: hasDriveTurn,
                durationSec: Math.max(Number(sc.durationSec) || 0, maxEnd + 0.45),
                characters: chars,
                turns
            };
        });
        return {
            title: sb.title || 'Codez48 2D Video',
            language: sb.language || fallbackLang || 'en-US',
            scenes,
            totalDuration: scenes.reduce((a, s) => a + s.durationSec, 0)
        };
    }

    // =========================================================================
    // CLOUD TTS (/api/voice/tts - VerbaIndic / Piper / Edge-TTS) + ENVELOPE
    // =========================================================================
    function ensureAudioContext() {
        if (!state.audioCtx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (AC) state.audioCtx = new AC();
        }
        if (state.audioCtx && state.audioCtx.state === 'suspended') {
            state.audioCtx.resume().catch(() => {});
        }
        return state.audioCtx;
    }

    function computeAmplitudeEnvelope(audioBuffer) {
        if (!audioBuffer) return null;
        const data = audioBuffer.getChannelData(0);
        const samplesPerFrame = Math.max(1, Math.floor(audioBuffer.sampleRate / FPS));
        const frames = Math.ceil(data.length / samplesPerFrame);
        const env = new Float32Array(frames);
        for (let f = 0; f < frames; f++) {
            let sum = 0;
            const start = f * samplesPerFrame;
            const end = Math.min(data.length, start + samplesPerFrame);
            for (let i = start; i < end; i++) sum += Math.abs(data[i]);
            env[f] = clamp((sum / Math.max(1, end - start)) * 4.5, 0, 1);
        }
        return env;
    }

    async function fetchTurnTtsAudio(text, charObj, lang) {
        const voice = (charObj && charObj.voice) || cloudVoiceForCharacter('human', 0);
        const payload = {
            text: String(text || '').trim(),
            voice: voice.gender || 'female',
            role: voice.role || '',
            lang: lang || 'en-US',
            preferEdge: true
        };
        try {
            let res = null;
            if (typeof window.wakeAndFetchCloudVm === 'function') {
                res = await window.wakeAndFetchCloudVm('/api/voice/tts', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    timeoutMs: 20000
                }, 1);
            } else {
                const base = (typeof CLOUD_VM_URL === 'string' && CLOUD_VM_URL) ? CLOUD_VM_URL : DEFAULT_CLOUD_VM;
                const authHeaders = await getCloudAuthHeaders('POST', '/api/voice/tts');
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 18000);
                res = await fetch(`${base.replace(/\/+$/, '')}/api/voice/tts`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...authHeaders },
                    signal: ctrl.signal,
                    body: JSON.stringify(payload)
                });
                clearTimeout(timer);
            }
            if (!res || !res.ok) return null;
            const data = await res.json();
            if (!data || !data.ok || !data.audioBase64) return null;
            const bin = atob(data.audioBase64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const audioCtx = ensureAudioContext();
            if (!audioCtx) return null;
            const audioBuffer = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
            return { audioBuffer, envelope: computeAmplitudeEnvelope(audioBuffer) };
        } catch (_) {
            return null;
        }
    }

    async function hydrateStoryboardVoices(sb, onProgress) {
        const allTurns = [];
        sb.scenes.forEach((sc, si) => sc.turns.forEach((tr, ti) => allTurns.push({ sc, tr, si, ti })));
        let done = 0;
        await Promise.all(allTurns.map(async ({ sc, tr }) => {
            const ch = sc.characters.find(c => c.id === tr.speakerId);
            const res = await fetchTurnTtsAudio(tr.text, ch, sb.language);
            if (res && res.audioBuffer) {
                tr.audioBuffer = res.audioBuffer;
                tr.envelope = res.envelope;
            }
            done++;
            if (onProgress) onProgress(done, allTurns.length);
        }));

        // Re-align turn startSec/endSec cleanly to real spoken audio durations
        sb.scenes.forEach((sc) => {
            let cursor = 0.35;
            sc.turns.forEach((tr) => {
                const dur = tr.audioBuffer ? Math.max(1.4, tr.audioBuffer.duration) : Math.max(2.0, tr.endSec - tr.startSec);
                tr.startSec = Number(cursor.toFixed(2));
                tr.endSec = Number((cursor + dur).toFixed(2));
                cursor = tr.endSec + 0.42;
            });
            sc.durationSec = Number((cursor + 0.35).toFixed(2));
        });
        sb.totalDuration = sb.scenes.reduce((a, s) => a + s.durationSec, 0);
        return sb;
    }

    function playTurnAudio(tr, charObj, destNode, lang) {
        const ctx = ensureAudioContext();
        if (tr.audioBuffer && ctx) {
            try {
                const src = ctx.createBufferSource();
                src.buffer = tr.audioBuffer;
                src.connect(destNode || ctx.destination);
                src.start();
                return src;
            } catch (_) {}
        }
        // Fallback speechSynthesis for live preview + subtle tone if offline
        if (!destNode && typeof window.speechSynthesis !== 'undefined' && tr.text) {
            try {
                window.speechSynthesis.cancel();
                const u = new SpeechSynthesisUtterance(tr.text);
                u.lang = lang || 'en-US';
                u.pitch = (charObj && charObj.voice && charObj.voice.pitch) || 1.0;
                window.speechSynthesis.speak(u);
            } catch (_) {}
        }
        return null;
    }

    // =========================================================================
    // REFINED 2D BONE RIGGING + 5-FINGER ARTICULATION + ACCURATE POSES
    // =========================================================================
    function draw2dHouse(ctx, x, y, w, h, wallColor, roofColor) {
        ctx.save();
        ctx.translate(x, y);
        ctx.fillStyle = wallColor; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2.5;
        ctx.fillRect(0, -h, w, h); ctx.strokeRect(0, -h, w, h);
        // Pitched roof + chimney
        ctx.fillStyle = '#991b1b';
        ctx.fillRect(w * 0.72, -h - 46, 20, 34);
        ctx.fillStyle = roofColor;
        ctx.beginPath(); ctx.moveTo(-14, -h); ctx.lineTo(w / 2, -h - 58); ctx.lineTo(w + 14, -h); ctx.closePath();
        ctx.fill(); ctx.stroke();
        // Door & lit windows
        ctx.fillStyle = '#78350f';
        ctx.fillRect(w * 0.42, -58, 30, 58); ctx.strokeRect(w * 0.42, -58, 30, 58);
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(16, -h + 24, 34, 30); ctx.strokeRect(16, -h + 24, 34, 30);
        ctx.fillRect(w - 50, -h + 24, 34, 30); ctx.strokeRect(w - 50, -h + 24, 34, 30);
        ctx.restore();
    }

    function draw2dTree(ctx, x, y, scale) {
        ctx.save();
        ctx.translate(x, y); ctx.scale(scale, scale);
        ctx.fillStyle = '#78350f'; ctx.fillRect(-8, -55, 16, 55);
        ctx.fillStyle = '#16a34a'; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, -78, 34, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(-22, -62, 24, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(22, -62, 24, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
    }

    function drawBackground(ctx, bgName, t, driving) {
        const g = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
        if (bgName === 'sunset') {
            g.addColorStop(0, '#1e1b4b'); g.addColorStop(0.55, '#db2777'); g.addColorStop(1, '#fb923c');
        } else if (bgName === 'studio') {
            g.addColorStop(0, '#0f172a'); g.addColorStop(0.65, '#1e293b'); g.addColorStop(1, '#334155');
        } else if (bgName === 'city') {
            g.addColorStop(0, '#0284c7'); g.addColorStop(0.65, '#bae6fd'); g.addColorStop(1, '#e0f2fe');
        } else {
            g.addColorStop(0, '#38bdf8'); g.addColorStop(0.65, '#bae6fd'); g.addColorStop(1, '#fef9c3');
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

        const scroll = driving ? (t * 170) : 0;

        if (bgName === 'studio') {
            ctx.save();
            ctx.globalAlpha = 0.14;
            ctx.fillStyle = '#38bdf8';
            ctx.beginPath(); ctx.moveTo(220, 0); ctx.lineTo(440, 560); ctx.lineTo(60, 560); ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#a855f7';
            ctx.beginPath(); ctx.moveTo(1040, 0); ctx.lineTo(1220, 560); ctx.lineTo(840, 560); ctx.closePath(); ctx.fill();
            ctx.restore();
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 540, CANVAS_W, 180);
            return;
        }

        // Sun + Clouds
        ctx.fillStyle = 'rgba(254, 240, 138, 0.95)';
        ctx.beginPath(); ctx.arc(1060, bgName === 'sunset' ? 270 : 115, 54, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.82)';
        for (let i = 0; i < 3; i++) {
            const cx = ((t * 16 + i * 430) % (CANVAS_W + 260)) - 130;
            const cy = 92 + i * 44;
            ctx.beginPath();
            ctx.arc(cx, cy, 32, 0, Math.PI * 2);
            ctx.arc(cx + 30, cy - 10, 38, 0, Math.PI * 2);
            ctx.arc(cx + 64, cy, 28, 0, Math.PI * 2);
            ctx.fill();
        }

        // Background Houses & Buildings (with parallax scroll when driving!)
        if (bgName === 'city') {
            const bldgs = [
                { w: 120, h: 250, c: '#475569' }, { w: 140, h: 310, c: '#334155' },
                { w: 110, h: 220, c: '#64748b' }, { w: 150, h: 280, c: '#1e293b' },
                { w: 125, h: 240, c: '#475569' }, { w: 135, h: 295, c: '#334155' }
            ];
            for (let i = 0; i < bldgs.length; i++) {
                const bx = (((i * 250 - scroll * 0.6) % 1500) + 1500) % 1500 - 150;
                const b = bldgs[i];
                ctx.fillStyle = b.c; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2;
                ctx.fillRect(bx, 510 - b.h, b.w, b.h); ctx.strokeRect(bx, 510 - b.h, b.w, b.h);
                ctx.fillStyle = '#fef08a';
                for (let wy = 510 - b.h + 20; wy < 470; wy += 36) {
                    for (let wx = bx + 18; wx < bx + b.w - 22; wx += 30) {
                        ctx.fillRect(wx, wy, 16, 20);
                    }
                }
            }
        } else {
            const houses = [
                { w: 170, h: 125, wall: '#fef3c7', roof: '#dc2626' },
                { w: 155, h: 115, wall: '#dbeafe', roof: '#2563eb' },
                { w: 185, h: 135, wall: '#fce7f3', roof: '#db2777' },
                { w: 165, h: 120, wall: '#dcfce7', roof: '#059669' }
            ];
            for (let i = 0; i < houses.length; i++) {
                const hx = (((i * 380 - scroll * 0.7) % 1520) + 1520) % 1520 - 190;
                const hs = houses[i];
                draw2dHouse(ctx, hx, 510, hs.w, hs.h, hs.wall, hs.roof);
                draw2dTree(ctx, hx + hs.w + 48, 510, 0.95);
            }
        }

        // Sidewalk + Road
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(0, 510, CANVAS_W, 38);
        ctx.fillStyle = '#334155';
        ctx.fillRect(0, 548, CANVAS_W, 172);
        // Moving dashed road lines
        ctx.fillStyle = '#facc15';
        for (let i = 0; i < 10; i++) {
            const lx = (((i * 180 - scroll * 1.4) % 1800) + 1800) % 1800 - 120;
            ctx.fillRect(lx, 622, 92, 10);
        }
    }

    function draw2dCarAndDriver(ctx, ch, isSpeaking, activeTurn, localTime, t, showBones) {
        const bounce = Math.sin(t * 14) * 2.2;
        const carColor = ch.color || '#2563eb';
        const skin = ch.skin || '#f3c6a5';

        ctx.save();
        ctx.translate(ch.x, ch.y + bounce);

        // Ground shadow
        ctx.fillStyle = 'rgba(0,0,0,0.32)';
        ctx.beginPath(); ctx.ellipse(0, 32 - bounce, 145, 16, 0, 0, Math.PI * 2); ctx.fill();

        // Driver (2D Bone-Rigged upper body inside open car window)
        ctx.save();
        ctx.translate(-12, -52);
        // Torso
        ctx.fillStyle = '#1e293b'; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(-22, -40, 44, 48, 10); ctx.fill(); ctx.stroke();
        // Head
        ctx.save();
        ctx.translate(0, -64);
        ctx.rotate(isSpeaking ? Math.sin(t * 8) * 0.045 : Math.sin(t * 2.5) * 0.02);
        ctx.fillStyle = skin;
        ctx.beginPath(); ctx.ellipse(0, 0, 26, 28, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath(); ctx.arc(0, -8, 27, Math.PI, Math.PI * 2); ctx.fill();
        // Eyes + Lip-Sync
        const blink = (t % 3.5) > 3.35;
        [-8, 9].forEach(ex => {
            ctx.fillStyle = '#fff';
            ctx.beginPath(); ctx.ellipse(ex, -4, 5, blink ? 1 : 5.5, 0, 0, Math.PI * 2); ctx.fill();
            if (!blink) { ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.arc(ex + 1.5, -4, 2.5, 0, Math.PI * 2); ctx.fill(); }
        });
        const mouth = getMouthViseme(isSpeaking, activeTurn, localTime, t);
        ctx.fillStyle = '#7f1d1d';
        ctx.beginPath(); ctx.ellipse(2, 11, mouth.widthX * 0.55, mouth.openY * 0.5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        // Steering Arm + Hand
        ctx.save();
        ctx.translate(18, -28);
        ctx.rotate(-0.75 + Math.sin(t * 4) * 0.08);
        drawBoneSegment(ctx, 32, 12, 10, '#1e293b', showBones);
        ctx.translate(0, 32);
        drawArticulatedHand(ctx, skin, 'talk_gesture', t, false, showBones);
        ctx.restore();
        ctx.restore();

        // Car Cabin + Roof + Windshield
        ctx.fillStyle = carColor; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-125, -40); ctx.lineTo(-82, -96); ctx.lineTo(48, -96); ctx.lineTo(96, -40);
        ctx.closePath();
        ctx.fill(); ctx.stroke();

        // Open side window cutout
        ctx.fillStyle = 'rgba(186, 230, 253, 0.45)';
        ctx.beginPath();
        ctx.moveTo(-70, -88); ctx.lineTo(38, -88); ctx.lineTo(76, -42); ctx.lineTo(-98, -42);
        ctx.closePath();
        ctx.fill(); ctx.stroke();

        // Car Main Body
        ctx.fillStyle = carColor;
        ctx.beginPath();
        ctx.roundRect(-145, -42, 290, 56, 18);
        ctx.fill(); ctx.stroke();

        // Headlight + Tail light
        ctx.fillStyle = '#fef08a';
        ctx.beginPath(); ctx.roundRect(128, -28, 16, 18, 5); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.roundRect(-144, -28, 12, 18, 4); ctx.fill(); ctx.stroke();

        // Rotating 2D Wheels
        [-84, 84].forEach(wx => {
            ctx.save();
            ctx.translate(wx, 14);
            ctx.rotate(t * 9);
            ctx.fillStyle = '#0f172a';
            ctx.beginPath(); ctx.arc(0, 0, 28, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#cbd5e1';
            ctx.beginPath(); ctx.arc(0, 0, 14, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#475569'; ctx.lineWidth = 3;
            ctx.beginPath(); ctx.moveTo(-12, 0); ctx.lineTo(12, 0); ctx.moveTo(0, -12); ctx.lineTo(0, 12); ctx.stroke();
            ctx.restore();
        });

        ctx.fillStyle = isSpeaking ? 'rgba(37, 99, 235, 0.94)' : 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath(); ctx.roundRect(-48, -172, 96, 22, 11); ctx.fill();
        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(ch.name, 0, -157);
        ctx.restore();
    }

    function drawBoneSegment(ctx, len, w1, w2, color, showBones) {
        ctx.fillStyle = color;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-w1 / 2, 0);
        ctx.lineTo(w1 / 2, 0);
        ctx.lineTo(w2 / 2, len);
        ctx.lineTo(-w2 / 2, len);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, w1 / 2, 0, Math.PI * 2);
        ctx.arc(0, len, w2 / 2, 0, Math.PI * 2);
        ctx.fill();

        if (showBones) {
            ctx.save();
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = 2.5;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, len); ctx.stroke();
            ctx.fillStyle = '#facc15';
            ctx.beginPath(); ctx.arc(0, 0, 4.5, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
        }
    }

    function drawArticulatedHand(ctx, skin, gesture, t, isLeft, showBones) {
        ctx.fillStyle = skin;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(-8, 0, 16, 15, 5);
        ctx.fill();
        ctx.stroke();

        const waveSpread = Math.sin(t * 9) * 0.14;
        let fingerAngles = [-0.45, -0.15, 0, 0.15, 0.3];
        let fingerLens = [10, 14, 15, 14, 11];

        if (gesture === 'point') {
            fingerAngles = [-0.6, 0, 0.65, 0.7, 0.75];
            fingerLens = [8, 17, 6, 6, 6];
        } else if (gesture === 'thumbs_up') {
            fingerAngles = [-0.95, 0.7, 0.75, 0.75, 0.75];
            fingerLens = [13, 6, 6, 6, 6];
        } else if (gesture === 'wave' || gesture === 'celebrate') {
            fingerAngles = [-0.55 + waveSpread, -0.22 + waveSpread * 0.6, 0, 0.22 - waveSpread * 0.6, 0.45 - waveSpread];
        } else if (gesture === 'talk_gesture') {
            const talkOpen = Math.sin(t * 10) * 0.18;
            fingerAngles = [-0.5, -0.18 - talkOpen, 0, 0.18 + talkOpen, 0.36 + talkOpen];
        }

        const dir = isLeft ? -1 : 1;
        for (let i = 0; i < 5; i++) {
            ctx.save();
            const fx = (i === 0 ? -7 * dir : (-5 + (i - 1) * 3.4));
            const fy = (i === 0 ? 5 : 13);
            ctx.translate(fx, fy);
            ctx.rotate(fingerAngles[i] * dir);
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = i === 0 ? 5 : 4.2;
            ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, fingerLens[i]); ctx.stroke();
            ctx.strokeStyle = skin;
            ctx.lineWidth = i === 0 ? 3.2 : 2.6;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, fingerLens[i]); ctx.stroke();
            if (showBones) {
                ctx.fillStyle = '#f43f5e';
                ctx.beginPath(); ctx.arc(0, 0, 2, 0, Math.PI * 2); ctx.fill();
            }
            ctx.restore();
        }
    }

    function getMouthViseme(isSpeaking, activeTurn, localTime, t) {
        if (!isSpeaking) return { openY: 2.2, widthX: 12 };
        if (activeTurn && activeTurn.envelope && activeTurn.envelope.length) {
            const elapsed = Math.max(0, localTime - activeTurn.startSec);
            const idx = clamp(Math.floor(elapsed * FPS), 0, activeTurn.envelope.length - 1);
            const amp = activeTurn.envelope[idx];
            return { openY: 2.5 + amp * 13, widthX: 11 + amp * 7 };
        }
        const phase = t * 14.5;
        const v = Math.abs(Math.sin(phase) * Math.cos(phase * 0.57));
        return { openY: 3 + v * 11, widthX: 12 + v * 5 };
    }

    function drawBipedCharacter(ctx, ch, action, isSpeaking, activeTurn, localTime, t, showBones, lookDir) {
        const scale = ch.type === 'kid' ? 0.82 : 1.02;
        const isWoman = ch.type === 'woman';
        const isRobot = ch.type === 'robot';
        const skin = isRobot ? '#cbd5e1' : (ch.skin || '#f3c6a5');
        const shirt = ch.color || '#2563eb';
        const pants = isRobot ? '#475569' : '#1e293b';
        const hair = isWoman ? '#1e1b4b' : '#0f172a';

        const walkPhase = action === 'walk' ? Math.sin(t * 7) : 0;
        const bounce = action === 'celebrate'
            ? Math.abs(Math.sin(t * 6)) * -18
            : action === 'walk'
                ? Math.abs(Math.sin(t * 7)) * -6
                : Math.sin(t * 2.4) * 2.2;

        let lArm = 0.18, lFore = -0.18, rArm = -0.18, rFore = 0.18;
        if (action === 'wave') {
            rArm = -2.45 + Math.sin(t * 8) * 0.25;
            rFore = -0.55 + Math.sin(t * 8 + 0.5) * 0.35;
            lArm = 0.24; lFore = -0.25;
        } else if (action === 'point') {
            rArm = -1.35 + Math.sin(t * 3) * 0.06;
            rFore = -0.15;
            lArm = 0.22; lFore = -0.35;
        } else if (action === 'thumbs_up') {
            rArm = -1.1; rFore = -1.15;
            lArm = 0.2; lFore = -0.25;
        } else if (action === 'celebrate') {
            rArm = -2.55 + Math.sin(t * 9) * 0.22; rFore = -0.35;
            lArm = 2.55 - Math.sin(t * 9) * 0.22; lFore = 0.35;
        } else if (action === 'talk_gesture' || isSpeaking) {
            rArm = -0.65 + Math.sin(t * 6) * 0.22;
            rFore = -0.85 + Math.cos(t * 7) * 0.25;
            lArm = 0.45 + Math.cos(t * 5) * 0.15;
            lFore = 0.65;
        } else if (action === 'walk') {
            lArm = walkPhase * 0.55; rArm = -walkPhase * 0.55;
        }

        ctx.save();
        ctx.translate(ch.x, ch.y + bounce);
        ctx.scale(scale, scale);

        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath(); ctx.ellipse(0, 6 - bounce, 46, 11, 0, 0, Math.PI * 2); ctx.fill();

        ctx.save();
        ctx.translate(0, -108);

        [-15, 15].forEach((hx, li) => {
            const hipAngle = action === 'walk' ? (li === 0 ? -walkPhase * 0.48 : walkPhase * 0.48) : 0.04 * (li === 0 ? 1 : -1);
            const kneeAngle = action === 'walk' ? Math.max(0, (li === 0 ? walkPhase : -walkPhase) * 0.5) : 0;
            ctx.save();
            ctx.translate(hx, 6);
            ctx.rotate(hipAngle);
            drawBoneSegment(ctx, 48, 17, 14, pants, showBones);
            ctx.translate(0, 48);
            ctx.rotate(kneeAngle);
            drawBoneSegment(ctx, 48, 13, 10, pants, showBones);
            ctx.translate(0, 48);
            ctx.fillStyle = '#0f172a';
            ctx.beginPath(); ctx.ellipse(li === 0 ? -4 : 4, 4, 14, 7.5, 0, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
        });

        const torsoLean = isSpeaking ? Math.sin(t * 4) * 0.035 : easeInOut(0.5 + lookDir * 0.1) * 0.03 - 0.015;
        ctx.save();
        ctx.rotate(torsoLean);
        ctx.fillStyle = shirt;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        if (isWoman) {
            ctx.moveTo(-22, -72); ctx.lineTo(22, -72); ctx.lineTo(30, 8); ctx.lineTo(-30, 8);
        } else {
            ctx.roundRect(-25, -72, 50, 78, 12);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Collar detail
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath(); ctx.moveTo(-11, -72); ctx.lineTo(0, -61); ctx.lineTo(11, -72); ctx.closePath(); ctx.fill();

        // Left Arm
        ctx.save();
        ctx.translate(-27, -64);
        ctx.rotate(lArm);
        drawBoneSegment(ctx, 38, 13, 11, shirt, showBones);
        ctx.translate(0, 38);
        ctx.rotate(lFore);
        drawBoneSegment(ctx, 34, 10, 8, skin, showBones);
        ctx.translate(0, 34);
        drawArticulatedHand(ctx, skin, action, t, true, showBones);
        ctx.restore();

        // Right Arm
        ctx.save();
        ctx.translate(27, -64);
        ctx.rotate(rArm);
        drawBoneSegment(ctx, 38, 13, 11, shirt, showBones);
        ctx.translate(0, 38);
        ctx.rotate(rFore);
        drawBoneSegment(ctx, 34, 10, 8, skin, showBones);
        ctx.translate(0, 34);
        drawArticulatedHand(ctx, skin, action, t, false, showBones);
        ctx.restore();

        // Neck + Head
        ctx.save();
        ctx.translate(0, -74);
        drawBoneSegment(ctx, -14, 14, 14, skin, showBones);
        ctx.translate(0, -40);
        ctx.rotate((isSpeaking ? Math.sin(t * 8) * 0.045 : Math.sin(t * 2) * 0.015) + lookDir * 0.04);

        ctx.fillStyle = skin;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        if (isRobot) ctx.roundRect(-28, -30, 56, 56, 12);
        else ctx.ellipse(0, -2, 29, 32, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (isRobot) {
            ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 4;
            ctx.beginPath(); ctx.moveTo(0, -30); ctx.lineTo(0, -45); ctx.stroke();
            ctx.fillStyle = '#38bdf8'; ctx.beginPath(); ctx.arc(0, -47, 5, 0, Math.PI * 2); ctx.fill();
        } else {
            ctx.fillStyle = hair;
            ctx.beginPath(); ctx.arc(0, -10, 30.5, Math.PI, Math.PI * 2); ctx.fill();
            if (isWoman) { ctx.fillRect(-30, -12, 9, 36); ctx.fillRect(21, -12, 9, 36); }
        }

        // Eyebrows & Blinking Eyes
        const blink = (t % 3.6) > 3.45;
        const eyeShift = lookDir * 1.8;
        [-10, 10].forEach(ex => {
            ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(ex - 5, -15 - (isSpeaking ? 1.5 : 0));
            ctx.lineTo(ex + 5, -15 - (isSpeaking ? 1.5 : 0));
            ctx.stroke();

            ctx.fillStyle = isRobot ? '#0f172a' : '#ffffff';
            ctx.beginPath(); ctx.ellipse(ex, -6, 6, blink ? 1 : 6.5, 0, 0, Math.PI * 2); ctx.fill();
            if (!blink) {
                ctx.fillStyle = isRobot ? '#38bdf8' : '#0f172a';
                ctx.beginPath(); ctx.arc(ex + eyeShift, -6, 3, 0, Math.PI * 2); ctx.fill();
            }
        });

        // Cheek blush
        if (!isRobot) {
            ctx.fillStyle = 'rgba(244, 63, 94, 0.22)';
            ctx.beginPath(); ctx.ellipse(-17, 5, 5, 3, 0, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.ellipse(17, 5, 5, 3, 0, 0, Math.PI * 2); ctx.fill();
        }

        // Lip-Sync Mouth
        const mouth = getMouthViseme(isSpeaking, activeTurn, localTime, t);
        ctx.fillStyle = '#7f1d1d';
        ctx.beginPath();
        ctx.ellipse(0, 12, mouth.widthX * 0.65, mouth.openY * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
        if (mouth.openY > 5) {
            ctx.fillStyle = '#f43f5e';
            ctx.beginPath();
            ctx.ellipse(0, 14, mouth.widthX * 0.35, mouth.openY * 0.25, 0, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.restore();
        ctx.restore();
        ctx.restore();

        ctx.fillStyle = isSpeaking ? 'rgba(37, 99, 235, 0.94)' : 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath(); ctx.roundRect(-48, -268, 96, 24, 12); ctx.fill();
        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(ch.name, 0, -252);
        ctx.restore();
    }

    function drawQuadrupedCharacter(ctx, ch, action, isSpeaking, activeTurn, localTime, t, showBones) {
        const fur = ch.color || '#d97706';
        const belly = '#fde68a';
        const isCat = ch.type === 'cat';
        const bounce = action === 'celebrate' ? Math.abs(Math.sin(t * 7)) * -14 : Math.sin(t * 3) * 2;
        const walkPhase = action === 'walk' ? Math.sin(t * 8) : 0;

        ctx.save();
        ctx.translate(ch.x, ch.y + bounce);

        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath(); ctx.ellipse(0, 4 - bounce, 54, 12, 0, 0, Math.PI * 2); ctx.fill();

        ctx.save();
        ctx.translate(0, -56);

        // Tail
        ctx.save();
        ctx.translate(-38, -10);
        const wag = Math.sin(t * (isSpeaking || action === 'celebrate' ? 14 : 6)) * 0.45;
        ctx.rotate(-0.7 + wag);
        drawBoneSegment(ctx, -26, 9, 6, fur, showBones);
        ctx.translate(0, -26);
        ctx.rotate(wag * 0.6);
        drawBoneSegment(ctx, -18, 6, 4, belly, showBones);
        ctx.restore();

        // 4 Legs
        [-30, -14, 16, 32].forEach((lx, idx) => {
            const ang = action === 'walk' ? (idx % 2 === 0 ? walkPhase : -walkPhase) * 0.4 : 0;
            ctx.save();
            ctx.translate(lx, 12);
            ctx.rotate(ang);
            drawBoneSegment(ctx, 42, 12, 9, fur, showBones);
            ctx.translate(0, 42);
            ctx.fillStyle = belly;
            ctx.beginPath(); ctx.ellipse(3, 2, 9, 5, 0, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
        });

        ctx.fillStyle = fur;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(-42, -22, 84, 42, 20); ctx.fill(); ctx.stroke();
        ctx.fillStyle = belly;
        ctx.beginPath(); ctx.ellipse(4, 8, 28, 11, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ef4444'; ctx.fillRect(28, -22, 10, 32);

        // Head
        ctx.save();
        ctx.translate(42, -24);
        ctx.rotate(isSpeaking ? Math.sin(t * 9) * 0.08 : Math.sin(t * 2.5) * 0.03);
        ctx.fillStyle = fur; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, 26, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

        if (isCat) {
            ctx.beginPath(); ctx.moveTo(-18, -16); ctx.lineTo(-24, -36); ctx.lineTo(-4, -22); ctx.fill();
            ctx.beginPath(); ctx.moveTo(4, -22); ctx.lineTo(18, -36); ctx.lineTo(20, -14); ctx.fill();
        } else {
            ctx.fillStyle = '#92400e';
            ctx.beginPath(); ctx.ellipse(-18, 2, 8, 18, 0.25, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.ellipse(18, 2, 8, 18, -0.25, 0, Math.PI * 2); ctx.fill();
        }

        ctx.fillStyle = belly;
        ctx.beginPath(); ctx.ellipse(10, 8, 14, 11, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath(); ctx.ellipse(16, 3, 5, 3.5, 0, 0, Math.PI * 2); ctx.fill();

        const mouth = getMouthViseme(isSpeaking, activeTurn, localTime, t);
        ctx.fillStyle = '#7f1d1d';
        ctx.beginPath(); ctx.ellipse(10, 14, mouth.widthX * 0.55, mouth.openY * 0.5, 0, 0, Math.PI * 2); ctx.fill();

        const blink = (t % 3.8) > 3.65;
        [-4, 10].forEach(ex => {
            ctx.fillStyle = '#0f172a';
            ctx.beginPath(); ctx.ellipse(ex, -7, 3.5, blink ? 0.8 : 4.2, 0, 0, Math.PI * 2); ctx.fill();
        });

        ctx.restore();
        ctx.restore();

        ctx.fillStyle = isSpeaking ? 'rgba(217, 119, 6, 0.94)' : 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath(); ctx.roundRect(-44, -148, 88, 22, 11); ctx.fill();
        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(ch.name, 0, -133);
        ctx.restore();
    }

    function drawSubtitleBar(ctx, speakerName, text) {
        if (!text) return;
        ctx.save();
        ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
        ctx.beginPath(); ctx.roundRect(90, CANVAS_H - 96, CANVAS_W - 180, 74, 16); ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)'; ctx.lineWidth = 1.5; ctx.stroke();

        ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 18px sans-serif'; ctx.textAlign = 'left';
        ctx.fillText((speakerName || 'Speaker') + ':', 118, CANVAS_H - 64);
        ctx.fillStyle = '#f8fafc'; ctx.font = '600 20px sans-serif';
        ctx.fillText(String(text).slice(0, 78), 118, CANVAS_H - 35);
        ctx.restore();
    }

    function renderInstFrame(inst, globalTime) {
        const canvas = document.getElementById(`c48V2dCanvas_${inst.id}`);
        if (!canvas || !inst.storyboard) return null;
        const ctx = canvas.getContext('2d');
        const scenes = inst.storyboard.scenes;
        let acc = 0, scene = scenes[0], sceneIndex = 0, localTime = 0;
        for (let i = 0; i < scenes.length; i++) {
            if (globalTime <= acc + scenes[i].durationSec || i === scenes.length - 1) {
                scene = scenes[i]; sceneIndex = i; localTime = Math.max(0, globalTime - acc); break;
            }
            acc += scenes[i].durationSec;
        }

        drawBackground(ctx, scene.bg, globalTime, !!scene.driving);
        const activeTurn = (scene.turns || []).find(tr => localTime >= tr.startSec && localTime <= tr.endSec) || null;
        const speakerChar = activeTurn ? scene.characters.find(c => c.id === activeTurn.speakerId) : null;

        scene.characters.forEach((ch, ci) => {
            const isSpeaking = !!(activeTurn && activeTurn.speakerId === ch.id);
            const action = isSpeaking ? (activeTurn.action || 'talk_gesture') : (scene.driving && ci === 0 ? 'drive' : 'idle');
            const lookDir = speakerChar && !isSpeaking ? Math.sign(speakerChar.x - ch.x) : 0;
            if (action === 'drive' && ch.type !== 'dog' && ch.type !== 'cat') {
                draw2dCarAndDriver(ctx, ch, isSpeaking, activeTurn, localTime, globalTime, inst.showBones);
            } else if (ch.type === 'dog' || ch.type === 'cat') {
                drawQuadrupedCharacter(ctx, ch, action, isSpeaking, activeTurn, localTime, globalTime, inst.showBones);
            } else {
                drawBipedCharacter(ctx, ch, action, isSpeaking, activeTurn, localTime, globalTime, inst.showBones, lookDir);
            }
        });

        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath(); ctx.roundRect(22, 18, 320, 34, 17); ctx.fill();
        ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'left';
        ctx.fillText(`Scene ${sceneIndex + 1}/${scenes.length} • ${inst.storyboard.language}`, 38, 40);
        ctx.restore();

        if (activeTurn) {
            drawSubtitleBar(ctx, speakerChar ? speakerChar.name : 'Character', activeTurn.text);
        }
        return { sceneIndex, activeTurn };
    }

    // =========================================================================
    // INLINE CHAT CARD RENDERING + LOADING ANIMATION + AUTOPLAY + EXPORT
    // =========================================================================
    function startInstPlay(id) {
        const inst = state.instances[id];
        if (!inst || !inst.storyboard) return;
        if (inst.playTime >= inst.storyboard.totalDuration) inst.playTime = 0;
        inst.playing = true;
        inst.lastTick = performance.now();
        inst.lastCueKey = '';
        const btn = document.getElementById(`c48V2dPlay_${id}`);
        if (btn) btn.textContent = 'Pause';

        const loop = (now) => {
            if (!inst.playing) return;
            const dt = Math.min(0.1, (now - inst.lastTick) / 1000);
            inst.lastTick = now;
            inst.playTime += dt;
            if (inst.playTime >= inst.storyboard.totalDuration) {
                inst.playTime = inst.storyboard.totalDuration;
                renderInstFrame(inst, inst.playTime);
                stopInstPlay(id);
                return;
            }
            const res = renderInstFrame(inst, inst.playTime);
            if (res && res.activeTurn) {
                const key = `${res.sceneIndex}_${res.activeTurn.startSec}`;
                if (key !== inst.lastCueKey) {
                    inst.lastCueKey = key;
                    const ch = inst.storyboard.scenes[res.sceneIndex].characters.find(c => c.id === res.activeTurn.speakerId);
                    playTurnAudio(res.activeTurn, ch, null, inst.storyboard.language);
                }
            }
            const tm = document.getElementById(`c48V2dTime_${id}`);
            if (tm) tm.textContent = `${inst.playTime.toFixed(1)}s / ${inst.storyboard.totalDuration.toFixed(1)}s`;
            inst.rafId = requestAnimationFrame(loop);
        };
        inst.rafId = requestAnimationFrame(loop);
    }

    function stopInstPlay(id) {
        const inst = state.instances[id];
        if (!inst) return;
        inst.playing = false;
        if (inst.rafId) cancelAnimationFrame(inst.rafId);
        inst.rafId = null;
        try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (_) {}
        const btn = document.getElementById(`c48V2dPlay_${id}`);
        if (btn) btn.textContent = 'Play';
    }

    async function exportInstWebm(id) {
        const inst = state.instances[id];
        const canvas = document.getElementById(`c48V2dCanvas_${id}`);
        const statusEl = document.getElementById(`c48V2dStatus_${id}`);
        const dlBtn = document.getElementById(`c48V2dDl_${id}`);
        if (!inst || !canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') return;

        stopInstPlay(id);
        if (statusEl) statusEl.textContent = 'Exporting 2D Video with Character Voices...';
        const videoStream = canvas.captureStream(FPS);
        const audioCtx = ensureAudioContext();
        let combined = videoStream;
        let audioDest = null;
        if (audioCtx && typeof audioCtx.createMediaStreamDestination === 'function') {
            audioDest = audioCtx.createMediaStreamDestination();
            combined = new MediaStream([...videoStream.getVideoTracks(), ...audioDest.stream.getAudioTracks()]);
        }
        const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus') ? 'video/webm;codecs=vp9,opus' : 'video/webm';
        const chunks = [];
        const rec = new MediaRecorder(combined, { mimeType: mime, videoBitsPerSecond: 2500000 });
        rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };

        const donePromise = new Promise((resolve) => {
            rec.onstop = () => {
                const blob = new Blob(chunks, { type: 'video/webm' });
                const url = URL.createObjectURL(blob);
                if (dlBtn) { dlBtn.href = url; dlBtn.download = 'Codez48_2D_Video.webm'; dlBtn.style.display = 'inline-flex'; }
                if (statusEl) statusEl.textContent = `Export ready (${(blob.size / 1024).toFixed(0)} KB) — Click Download`;
                resolve(blob);
            };
        });

        rec.start(250);
        let lastCue = '';
        const startMs = performance.now();
        await new Promise((resolveLoop) => {
            const step = (now) => {
                const t = (now - startMs) / 1000;
                if (t >= inst.storyboard.totalDuration) {
                    renderInstFrame(inst, inst.storyboard.totalDuration);
                    resolveLoop();
                    return;
                }
                const res = renderInstFrame(inst, t);
                if (res && res.activeTurn) {
                    const key = `${res.sceneIndex}_${res.activeTurn.startSec}`;
                    if (key !== lastCue) {
                        lastCue = key;
                        const ch = inst.storyboard.scenes[res.sceneIndex].characters.find(c => c.id === res.activeTurn.speakerId);
                        playTurnAudio(res.activeTurn, ch, audioDest, inst.storyboard.language);
                    }
                }
                if (statusEl) statusEl.textContent = `Exporting: ${Math.min(100, Math.round((t / inst.storyboard.totalDuration) * 100))}%`;
                requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        });
        rec.stop();
        return donePromise;
    }

    async function execute2dVideoChatRequest(promptText, activeChat, sessionChatId) {
        clearChat2dVideoMode();
        const id = 'v2d_' + Date.now();
        const msgStream = document.getElementById('chatMessages');
        const cardWrap = document.createElement('div');
        cardWrap.className = 'chat-msg-row ai-msg';
        cardWrap.innerHTML = `
            <div class="chat-bubble ai-bubble" style="max-width:680px; width:100%; background:#0f172a; color:#f8fafc; border:1px solid rgba(56,189,248,0.28); border-radius:16px; padding:14px;">
                <div id="c48V2dLoader_${id}" style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding:28px 14px; text-align:center;">
                    <div style="width:46px; height:46px; border:4px solid rgba(56,189,248,0.22); border-top-color:#38bdf8; border-radius:50%; animation:c48Spin2d 0.9s linear infinite; margin-bottom:12px;"></div>
                    <div id="c48V2dLoadTitle_${id}" style="font-size:14px; font-weight:800; color:#38bdf8;">Writing 2D Story &amp; Character Script...</div>
                    <div id="c48V2dLoadSub_${id}" style="font-size:12px; color:#94a3b8; margin-top:4px;">Preparing 2D bone rigs, hand poses &amp; lip-sync</div>
                </div>
                <div id="c48V2dPlayer_${id}" style="display:none;">
                    <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
                        <span id="c48V2dTitle_${id}" style="font-size:14px; font-weight:800; color:#38bdf8;">2D Rigged Video</span>
                        <span id="c48V2dTime_${id}" style="font-size:11.5px; color:#94a3b8;">0.0s / 0.0s</span>
                    </div>
                    <div style="position:relative; width:100%; aspect-ratio:16/9; background:#020617; border-radius:12px; overflow:hidden; border:1px solid #334155;">
                        <canvas id="c48V2dCanvas_${id}" width="1280" height="720" style="width:100%; height:100%; display:block;"></canvas>
                    </div>
                    <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-top:10px;">
                        <button type="button" id="c48V2dPlay_${id}" onclick="window.c48Toggle2dInst('${id}')" style="background:#2563eb; color:#fff; border:none; border-radius:8px; padding:7px 14px; font-size:12px; font-weight:700; cursor:pointer;">Play</button>
                        <button type="button" id="c48V2dExp_${id}" onclick="window.c48Export2dInst('${id}')" style="background:#059669; color:#fff; border:none; border-radius:8px; padding:7px 14px; font-size:12px; font-weight:700; cursor:pointer;">Export .webm</button>
                        <a id="c48V2dDl_${id}" href="#" download="Codez48_2D_Video.webm" style="display:none; align-items:center; background:#eab308; color:#0f172a; text-decoration:none; border-radius:8px; padding:7px 14px; font-size:12px; font-weight:800;">Download .webm</a>
                        <label style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; color:#cbd5e1; margin-left:auto; cursor:pointer;">
                            <input type="checkbox" onchange="window.c48Toggle2dBonesInst('${id}', this.checked)"> Show Bones
                        </label>
                    </div>
                    <div id="c48V2dStatus_${id}" style="font-size:11.5px; color:#94a3b8; margin-top:6px;">Ready</div>
                </div>
            </div>
        `;
        if (!document.getElementById('c48Spin2dStyle')) {
            const st = document.createElement('style');
            st.id = 'c48Spin2dStyle';
            st.textContent = '@keyframes c48Spin2d { to { transform: rotate(360deg); } }';
            document.head.appendChild(st);
        }
        if (msgStream) {
            msgStream.appendChild(cardWrap);
            msgStream.scrollTop = msgStream.scrollHeight;
        }

        const setLoadText = (title, sub) => {
            const tEl = document.getElementById(`c48V2dLoadTitle_${id}`);
            const sEl = document.getElementById(`c48V2dLoadSub_${id}`);
            if (tEl) tEl.textContent = title;
            if (sEl) sEl.textContent = sub;
        };

        const sb = await generateStoryboard(promptText);
        setLoadText('Generating Character Voices (VerbaIndic Cloud TTS)...', 'Syncing spoken audio & lip-sync visemes');
        await hydrateStoryboardVoices(sb, (done, total) => {
            setLoadText(`Synthesizing Character Voices (${done}/${total})...`, 'Building lip-sync waveform & pose timing');
        });

        const inst = { id, storyboard: sb, playing: false, showBones: false, playTime: 0, rafId: null, lastTick: 0, lastCueKey: '' };
        state.instances[id] = inst;

        const loader = document.getElementById(`c48V2dLoader_${id}`);
        const player = document.getElementById(`c48V2dPlayer_${id}`);
        const titleEl = document.getElementById(`c48V2dTitle_${id}`);
        if (loader) loader.style.display = 'none';
        if (player) player.style.display = 'block';
        if (titleEl) titleEl.textContent = `${sb.title} (${sb.language})`;

        renderInstFrame(inst, 0);
        startInstPlay(id);

        if (activeChat && Array.isArray(activeChat.messages)) {
            activeChat.messages.push({ role: 'ai', text: `Generated 2D Bone-Rigged Video: ${sb.title}`, timestamp: Date.now() });
        }
        return id;
    }

    // Public API
    window.selectChat2dVideoMode = selectChat2dVideoMode;
    window.clearChat2dVideoMode = clearChat2dVideoMode;
    window.hasSelected2dVideoMode = hasSelected2dVideoMode;
    window.is2dVideoRequest = is2dVideoRequest;
    window.execute2dVideoChatRequest = execute2dVideoChatRequest;
    window.open2dVideoStudio = selectChat2dVideoMode;
    window.c48Toggle2dInst = (id) => {
        const inst = state.instances[id];
        if (!inst) return;
        if (inst.playing) stopInstPlay(id); else startInstPlay(id);
    };
    window.c48Export2dInst = exportInstWebm;
    window.c48Toggle2dBonesInst = (id, checked) => {
        const inst = state.instances[id];
        if (!inst) return;
        inst.showBones = !!checked;
        renderInstFrame(inst, inst.playTime);
    };
})();
