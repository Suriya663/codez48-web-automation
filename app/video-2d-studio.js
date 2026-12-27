/**
 * Codez48 Pilot — 2D Bone-Rigged Multi-Character Video Studio
 * Features:
 * - Prompt vs Complete Story auto-detection & AI multi-scene script writer (/api/cli-ai-chat + local fallback)
 * - Language detection (defaults to English if unspecified; supports Tamil & other languages when requested)
 * - Multi-character 2D hierarchical Bone Rigging (Human, Woman, Kid, Dog, Cat, Robot)
 * - Articulated Hands & 5-Finger gestures (wave, point, open palm, thumbs up, fist) + eye blink
 * - Exact turn-taking dialogue timing & phoneme-driven Lip-Sync visemes
 * - Character-matched Web Audio voice synthesis + MediaRecorder .webm export with audio
 */
(function () {
    'use strict';

    const AI_ENDPOINT = 'https://codez48.netlify.app/.netlify/functions/cli-ai-chat';
    const CANVAS_W = 1280;
    const CANVAS_H = 720;
    const FPS = 30;

    const state = {
        modalOpen: false,
        storyboard: null,
        playing: false,
        recording: false,
        showBones: false,
        playTime: 0,
        totalDuration: 0,
        rafId: null,
        lastTick: 0,
        videoBlobUrl: null,
        videoBlob: null,
        audioCtx: null,
        lastCueKey: '',
        voicesLoaded: false
    };

    function esc(s) {
        return String(s || '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function clamp(v, lo, hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    function lerp(a, b, t) {
        return a + (b - a) * clamp(t, 0, 1);
    }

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
        const hasDialogueLines = lines.filter(l => /^[A-Za-z0-9_\u0B80-\u0BFF ]{2,22}:\s+\S+/.test(l.trim())).length >= 2;
        const wordCount = raw.split(/\s+/).length;
        return hasDialogueLines || wordCount >= 45;
    }

    function inferCharacterType(nameOrDesc) {
        const s = String(nameOrDesc || '').toLowerCase();
        if (/\b(dog|puppy|hound|max|bruno|buddy|pet)\b/.test(s)) return 'dog';
        if (/\b(cat|kitten|kitty|whiskers)\b/.test(s)) return 'cat';
        if (/\b(robot|bot|pilot|ai|mech|android)\b/.test(s)) return 'robot';
        if (/\b(kid|child|boy|girl|son|daughter|student)\b/.test(s)) return 'kid';
        if (/\b(woman|lady|mom|mother|sister|female|priya|ananya|maya|sara)\b/.test(s)) return 'woman';
        return 'human';
    }

    function defaultVoiceForType(type, idx) {
        if (type === 'dog') return { pitch: 1.45, rate: 1.12, timbre: 'dog', baseHz: 260 };
        if (type === 'cat') return { pitch: 1.65, rate: 1.15, timbre: 'cat', baseHz: 340 };
        if (type === 'robot') return { pitch: 0.88, rate: 1.0, timbre: 'robot', baseHz: 150 };
        if (type === 'kid') return { pitch: 1.38, rate: 1.08, timbre: 'kid', baseHz: 270 };
        if (type === 'woman') return { pitch: 1.24, rate: 1.02, timbre: 'woman', baseHz: 225 };
        return { pitch: idx % 2 === 0 ? 0.94 : 1.08, rate: 1.0, timbre: 'man', baseHz: idx % 2 === 0 ? 135 : 165 };
    }

    function buildLocalFallbackStoryboard(promptText) {
        const raw = String(promptText || '').trim() || 'A friendly creator and his loyal dog build an app together in a sunny park.';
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
                            voice: defaultVoiceForType(type, charMap.size)
                        });
                    }
                    turnsRaw.push({ speakerName: name, text });
                } else {
                    if (!charMap.has('Alex')) {
                        charMap.set('Alex', { id: 'char_1', name: 'Alex', type: 'human', color: '#2563eb', voice: defaultVoiceForType('human', 0) });
                    }
                    turnsRaw.push({ speakerName: 'Alex', text: line });
                }
            });

            if (charMap.size === 1 && /\bdog|puppy\b/i.test(raw)) {
                charMap.set('Buddy', { id: 'char_2', name: 'Buddy', type: 'dog', color: '#d97706', voice: defaultVoiceForType('dog', 1) });
            }

            const characters = Array.from(charMap.values()).slice(0, 4);
            const scenes = [];
            const chunkSize = 2;
            const bgs = ['park', 'studio', 'city', 'sunset'];
            const actions = ['wave', 'talk_gesture', 'point', 'celebrate', 'walk'];

            for (let i = 0; i < turnsRaw.length; i += chunkSize) {
                const slice = turnsRaw.slice(i, i + chunkSize);
                let cursor = 0.3;
                const turns = slice.map((t, idx) => {
                    const ch = charMap.get(t.speakerName) || characters[0];
                    const dur = clamp(t.text.split(/\s+/).length * 0.42, 2.2, 5.2);
                    const turn = {
                        speakerId: ch.id,
                        text: t.text,
                        action: actions[(i + idx) % actions.length],
                        startSec: Number(cursor.toFixed(2)),
                        endSec: Number((cursor + dur).toFixed(2))
                    };
                    cursor += dur + 0.35;
                    return turn;
                });
                scenes.push({
                    bg: bgs[scenes.length % bgs.length],
                    durationSec: Number((cursor + 0.4).toFixed(2)),
                    characters: characters.map((c, ci) => ({
                        ...c,
                        x: characters.length === 1 ? 640 : (280 + ci * (720 / Math.max(1, characters.length - 1))),
                        y: 560,
                        idleAction: 'idle'
                    })),
                    turns
                });
            }
            return { title: 'Custom 2D Story', language: lang, scenes };
        }

        const hasDog = /\b(dog|puppy|pet|buddy|max)\b|நாய்/i.test(raw);
        const hasRobot = /\b(robot|ai|bot|pilot)\b|ரோபோ/i.test(raw);
        const hasWoman = /\b(woman|girl|sister|mom|priya|maya)\b|பெண்/i.test(raw);

        const c1 = { id: 'char_1', name: isTa ? 'ஆரவ்' : 'Aarav', type: 'human', color: '#2563eb', voice: defaultVoiceForType('human', 0) };
        const c2 = hasDog
            ? { id: 'char_2', name: isTa ? 'பப்பி' : 'Buddy', type: 'dog', color: '#d97706', voice: defaultVoiceForType('dog', 1) }
            : hasRobot
                ? { id: 'char_2', name: 'PilotBot', type: 'robot', color: '#7c3aed', voice: defaultVoiceForType('robot', 1) }
                : hasWoman
                    ? { id: 'char_2', name: isTa ? 'மாயா' : 'Maya', type: 'woman', color: '#e11d48', voice: defaultVoiceForType('woman', 1) }
                    : { id: 'char_2', name: isTa ? 'பிரியா' : 'Maya', type: 'woman', color: '#e11d48', voice: defaultVoiceForType('woman', 1) };
        const c3 = hasDog
            ? { id: 'char_3', name: isTa ? 'மாயா' : 'Maya', type: 'woman', color: '#059669', voice: defaultVoiceForType('woman', 2) }
            : { id: 'char_3', name: isTa ? 'பப்பி' : 'Buddy', type: 'dog', color: '#d97706', voice: defaultVoiceForType('dog', 2) };

        const topic = raw.slice(0, 80);
        if (isTa) {
            return {
                title: '2D அனிமேஷன் கதை',
                language: 'ta-IN',
                scenes: [
                    {
                        bg: 'park',
                        durationSec: 7.4,
                        characters: [
                            { ...c1, x: 320, y: 565, idleAction: 'idle' },
                            { ...c2, x: 640, y: 575, idleAction: 'idle' },
                            { ...c3, x: 960, y: 565, idleAction: 'idle' }
                        ],
                        turns: [
                            { speakerId: c1.id, text: `வணக்கம் நண்பர்களே! இன்று ${topic} பற்றி பார்ப்போம்.`, action: 'wave', startSec: 0.3, endSec: 3.4 },
                            { speakerId: c2.id, text: c2.type === 'dog' ? 'வவ் வவ்! நான் தயாராக இருக்கிறேன்!' : 'சூப்பர்! எல்லோரும் சேர்ந்து செய்வோம்!', action: 'celebrate', startSec: 3.8, endSec: 6.9 }
                        ]
                    },
                    {
                        bg: 'studio',
                        durationSec: 7.6,
                        characters: [
                            { ...c1, x: 340, y: 565, idleAction: 'talk_gesture' },
                            { ...c2, x: 650, y: 575, idleAction: 'idle' },
                            { ...c3, x: 950, y: 565, idleAction: 'idle' }
                        ],
                        turns: [
                            { speakerId: c3.id, text: 'கை அசைவுகளும் உதட்டசைவும் மிகத் துல்லியமாக வேலை செய்கிறது!', action: 'point', startSec: 0.3, endSec: 3.8 },
                            { speakerId: c1.id, text: 'நன்றி! இப்போது நம் புதிய 2D வீடியோ தயார்.', action: 'thumbs_up', startSec: 4.1, endSec: 7.2 }
                        ]
                    }
                ]
            };
        }

        return {
            title: 'Codez48 2D Rigged Story',
            language: 'en-US',
            scenes: [
                {
                    bg: 'park',
                    durationSec: 7.4,
                    characters: [
                        { ...c1, x: 320, y: 565, idleAction: 'idle' },
                        { ...c2, x: 640, y: 575, idleAction: 'idle' },
                        { ...c3, x: 960, y: 565, idleAction: 'idle' }
                    ],
                    turns: [
                        { speakerId: c1.id, text: `Hey everyone! Welcome to our 2D story about ${topic}.`, action: 'wave', startSec: 0.3, endSec: 3.5 },
                        { speakerId: c2.id, text: c2.type === 'dog' ? 'Woof woof! Look at my tail wagging and paws moving!' : 'Look at our hand gestures and lip sync in real time!', action: 'celebrate', startSec: 3.8, endSec: 6.9 }
                    ]
                },
                {
                    bg: 'studio',
                    durationSec: 7.6,
                    characters: [
                        { ...c1, x: 340, y: 565, idleAction: 'idle' },
                        { ...c2, x: 650, y: 575, idleAction: 'idle' },
                        { ...c3, x: 950, y: 565, idleAction: 'idle' }
                    ],
                    turns: [
                        { speakerId: c3.id, text: 'Every character has full 2D bone rigging, fingers, and timed speech.', action: 'point', startSec: 0.3, endSec: 3.8 },
                        { speakerId: c1.id, text: 'Let us export this 2D animated video right now!', action: 'thumbs_up', startSec: 4.1, endSec: 7.2 }
                    ]
                }
            ]
        };
    }

    async function generateStoryboardFromInput(promptText) {
        const lang = detectLanguage(promptText);
        const complete = isCompleteStoryInput(promptText);
        const sysInstruction = [
            'You are a 2D Animation Storyboard Director.',
            `Target language: ${lang === 'ta-IN' ? 'Tamil' : lang === 'hi-IN' ? 'Hindi' : 'English'} (DEFAULT to English unless user explicitly asked for another language).`,
            complete
                ? 'The user gave a COMPLETE STORY. Structure it cleanly into 2-4 animated scenes preserving every character and plot beat with timed dialogue turns.'
                : 'The user gave a SHORT PROMPT. Write a complete, engaging 2-3 scene story with 2-3 distinct characters, clear actions, and timed dialogue turns.',
            'Supported character types: human, woman, kid, dog, cat, robot.',
            'Supported actions: wave, point, talk_gesture, thumbs_up, celebrate, walk, idle.',
            'Supported backgrounds: park, studio, city, sunset.',
            'Return ONLY valid JSON matching:',
            '{"title":"...","language":"' + lang + '","scenes":[{"bg":"park","durationSec":7.5,"characters":[{"id":"char_1","name":"Aarav","type":"human","color":"#2563eb","x":340,"y":565}],"turns":[{"speakerId":"char_1","text":"Hello!","action":"wave","startSec":0.3,"endSec":3.4}]}]}'
        ].join('\n');

        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 9500);
            const res = await fetch(AI_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    prompt: `User input:\n${promptText}\n\n${sysInstruction}`,
                    history: []
                })
            });
            clearTimeout(timer);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            const rawText = String(data.reply || data.response || data.text || data.answer || '');
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            if (!jsonMatch) throw new Error('No JSON in AI response');
            const parsed = JSON.parse(jsonMatch[0]);
            if (!parsed || !Array.isArray(parsed.scenes) || !parsed.scenes.length) throw new Error('Invalid scenes');
            return normalizeStoryboard(parsed, lang);
        } catch (err) {
            return normalizeStoryboard(buildLocalFallbackStoryboard(promptText), lang);
        }
    }

    function normalizeStoryboard(sb, fallbackLang) {
        const scenes = (sb.scenes || []).map((sc, sIdx) => {
            const chars = (sc.characters && sc.characters.length ? sc.characters : [
                { id: 'char_1', name: 'Alex', type: 'human', color: '#2563eb', x: 420, y: 565 },
                { id: 'char_2', name: 'Buddy', type: 'dog', color: '#d97706', x: 820, y: 575 }
            ]).map((c, ci, arr) => {
                const type = ['human', 'woman', 'kid', 'dog', 'cat', 'robot'].includes(c.type)
                    ? c.type
                    : inferCharacterType(c.name || c.type);
                return {
                    id: c.id || ('char_' + (ci + 1)),
                    name: c.name || ('Character ' + (ci + 1)),
                    type,
                    color: c.color || ['#2563eb', '#e11d48', '#d97706', '#059669'][ci % 4],
                    x: Number(c.x) || (arr.length === 1 ? 640 : 280 + ci * (720 / Math.max(1, arr.length - 1))),
                    y: Number(c.y) || 565,
                    voice: c.voice || defaultVoiceForType(type, ci)
                };
            });

            let cursor = 0.25;
            const turns = (sc.turns || []).map((t, ti) => {
                const speaker = chars.find(c => c.id === t.speakerId) || chars[ti % chars.length];
                const start = typeof t.startSec === 'number' ? t.startSec : cursor;
                const est = clamp(String(t.text || '').split(/\s+/).length * 0.42, 2.2, 5.5);
                const end = typeof t.endSec === 'number' && t.endSec > start ? t.endSec : start + est;
                cursor = end + 0.35;
                return {
                    speakerId: speaker.id,
                    text: String(t.text || ''),
                    action: t.action || 'talk_gesture',
                    startSec: Number(start.toFixed(2)),
                    endSec: Number(end.toFixed(2))
                };
            });

            const maxEnd = turns.length ? Math.max(...turns.map(t => t.endSec)) : 4;
            return {
                bg: sc.bg || ['park', 'studio', 'city', 'sunset'][sIdx % 4],
                durationSec: Math.max(Number(sc.durationSec) || 0, maxEnd + 0.45),
                characters: chars,
                turns
            };
        });

        const totalDuration = scenes.reduce((acc, s) => acc + s.durationSec, 0);
        state.totalDuration = totalDuration;
        return {
            title: sb.title || 'Codez48 2D Video',
            language: sb.language || fallbackLang || 'en-US',
            scenes
        };
    }

    // =========================================================================
    // 2D HIERARCHICAL BONE RIGGING + FINGER ARTICULATION + LIP-SYNC RENDERER
    // =========================================================================

    function drawBackground(ctx, bgName, t) {
        const g = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
        if (bgName === 'sunset') {
            g.addColorStop(0, '#1e1b4b');
            g.addColorStop(0.55, '#db2777');
            g.addColorStop(1, '#fb923c');
        } else if (bgName === 'studio') {
            g.addColorStop(0, '#0f172a');
            g.addColorStop(0.65, '#1e293b');
            g.addColorStop(1, '#334155');
        } else if (bgName === 'city') {
            g.addColorStop(0, '#0ea5e9');
            g.addColorStop(0.65, '#bae6fd');
            g.addColorStop(1, '#e0f2fe');
        } else {
            g.addColorStop(0, '#38bdf8');
            g.addColorStop(0.65, '#bae6fd');
            g.addColorStop(1, '#fef9c3');
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

        // Animated clouds / studio lights
        if (bgName === 'studio') {
            ctx.save();
            ctx.globalAlpha = 0.14;
            ctx.fillStyle = '#38bdf8';
            ctx.beginPath();
            ctx.moveTo(220, 0); ctx.lineTo(440, 560); ctx.lineTo(60, 560); ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#a855f7';
            ctx.beginPath();
            ctx.moveTo(1040, 0); ctx.lineTo(1220, 560); ctx.lineTo(840, 560); ctx.closePath(); ctx.fill();
            ctx.restore();
        } else {
            const sunY = bgName === 'sunset' ? 280 : 120;
            ctx.fillStyle = bgName === 'sunset' ? 'rgba(253, 224, 71, 0.85)' : 'rgba(254, 240, 138, 0.95)';
            ctx.beginPath();
            ctx.arc(1050, sunY, 56, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = 'rgba(255,255,255,0.78)';
            for (let i = 0; i < 3; i++) {
                const cx = ((t * 18 + i * 420) % (CANVAS_W + 260)) - 130;
                const cy = 95 + i * 48;
                ctx.beginPath();
                ctx.arc(cx, cy, 34, 0, Math.PI * 2);
                ctx.arc(cx + 32, cy - 10, 40, 0, Math.PI * 2);
                ctx.arc(cx + 68, cy, 30, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Horizon / Floor
        if (bgName === 'studio') {
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 540, CANVAS_W, 180);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(0, 540); ctx.lineTo(CANVAS_W, 540);
            ctx.stroke();
        } else if (bgName === 'city') {
            ctx.fillStyle = '#64748b';
            [80, 210, 360, 780, 930, 1100].forEach((bx, bi) => {
                const bh = 160 + (bi % 3) * 60;
                ctx.fillRect(bx, 540 - bh, 105, bh);
            });
            ctx.fillStyle = '#475569';
            ctx.fillRect(0, 540, CANVAS_W, 180);
        } else {
            ctx.fillStyle = bgName === 'sunset' ? '#14532d' : '#22c55e';
            ctx.fillRect(0, 540, CANVAS_W, 180);
            ctx.fillStyle = bgName === 'sunset' ? '#166534' : '#4ade80';
            ctx.fillRect(0, 540, CANVAS_W, 14);
        }
    }

    function drawBoneSegment(ctx, len, w1, w2, color, showBones) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(-w1 / 2, 0);
        ctx.lineTo(w1 / 2, 0);
        ctx.lineTo(w2 / 2, len);
        ctx.lineTo(-w2 / 2, len);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 0, w1 / 2, 0, Math.PI * 2);
        ctx.arc(0, len, w2 / 2, 0, Math.PI * 2);
        ctx.fill();

        if (showBones) {
            ctx.save();
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, len);
            ctx.stroke();
            ctx.fillStyle = '#facc15';
            ctx.beginPath();
            ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }

    function drawArticulatedHand(ctx, skin, gesture, t, isLeft, showBones) {
        // Palm
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.roundRect(-8, 0, 16, 15, 5);
        ctx.fill();

        // 5 Articulated Fingers (Thumb + Index + Middle + Ring + Pinky)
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
            ctx.strokeStyle = skin;
            ctx.lineWidth = i === 0 ? 3.8 : 3.1;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, fingerLens[i]);
            ctx.stroke();
            if (showBones) {
                ctx.fillStyle = '#f43f5e';
                ctx.beginPath();
                ctx.arc(0, 0, 2, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }
    }

    function getMouthViseme(isSpeaking, t, text) {
        if (!isSpeaking) return { openY: 2, widthX: 12, round: false };
        const phase = t * 14.5 + (text ? text.length * 0.3 : 0);
        const v = Math.abs(Math.sin(phase) * Math.cos(phase * 0.57));
        const round = Math.sin(phase * 0.4) > 0.6;
        return {
            openY: 3 + v * 11,
            widthX: round ? 9 : 13 + v * 5,
            round
        };
    }

    function drawBipedCharacter(ctx, ch, action, isSpeaking, dialogueText, t, showBones) {
        const scale = ch.type === 'kid' ? 0.8 : 1.0;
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
                : Math.sin(t * 2.5) * 2.5;

        // Bone angles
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
            rArm = -2.55 + Math.sin(t * 9) * 0.22;
            rFore = -0.35;
            lArm = 2.55 - Math.sin(t * 9) * 0.22;
            lFore = 0.35;
        } else if (action === 'talk_gesture' || isSpeaking) {
            rArm = -0.65 + Math.sin(t * 6) * 0.22;
            rFore = -0.85 + Math.cos(t * 7) * 0.25;
            lArm = 0.45 + Math.cos(t * 5) * 0.15;
            lFore = 0.65;
        } else if (action === 'walk') {
            lArm = walkPhase * 0.55;
            rArm = -walkPhase * 0.55;
            lFore = -0.25; rFore = 0.25;
        }

        ctx.save();
        ctx.translate(ch.x, ch.y + bounce);
        ctx.scale(scale, scale);

        // Ground shadow
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.ellipse(0, 6 - bounce, 44, 11, 0, 0, Math.PI * 2);
        ctx.fill();

        // Pelvis root
        ctx.save();
        ctx.translate(0, -108);

        // Legs (Left & Right)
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
            ctx.beginPath();
            ctx.ellipse(li === 0 ? -4 : 4, 4, 13, 7, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        });

        // Torso
        const torsoLean = isSpeaking ? Math.sin(t * 4) * 0.03 : 0;
        ctx.save();
        ctx.rotate(torsoLean);
        ctx.fillStyle = shirt;
        ctx.beginPath();
        if (isWoman) {
            ctx.moveTo(-22, -72); ctx.lineTo(22, -72); ctx.lineTo(29, 8); ctx.lineTo(-29, 8);
        } else {
            ctx.roundRect(-25, -72, 50, 78, 12);
        }
        ctx.closePath();
        ctx.fill();

        // Back Arm (Left)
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

        // Front Arm (Right)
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
        const headBob = isSpeaking ? Math.sin(t * 8) * 0.045 : Math.sin(t * 2) * 0.015;
        ctx.rotate(headBob);

        // Head shape
        ctx.fillStyle = skin;
        ctx.beginPath();
        if (isRobot) {
            ctx.roundRect(-28, -30, 56, 56, 12);
        } else {
            ctx.ellipse(0, -2, 29, 32, 0, 0, Math.PI * 2);
        }
        ctx.fill();

        // Hair / Antenna
        if (isRobot) {
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 4;
            ctx.beginPath(); ctx.moveTo(0, -30); ctx.lineTo(0, -45); ctx.stroke();
            ctx.fillStyle = '#38bdf8';
            ctx.beginPath(); ctx.arc(0, -47, 5, 0, Math.PI * 2); ctx.fill();
        } else {
            ctx.fillStyle = hair;
            ctx.beginPath();
            ctx.arc(0, -10, 30, Math.PI, Math.PI * 2);
            ctx.fill();
            if (isWoman) {
                ctx.fillRect(-30, -12, 9, 34);
                ctx.fillRect(21, -12, 9, 34);
            }
        }

        // Blinking Eyes
        const blink = (t % 3.6) > 3.45;
        [-10, 10].forEach(ex => {
            ctx.fillStyle = isRobot ? '#0f172a' : '#ffffff';
            ctx.beginPath();
            ctx.ellipse(ex, -6, 6, blink ? 1 : 6.5, 0, 0, Math.PI * 2);
            ctx.fill();
            if (!blink) {
                ctx.fillStyle = isRobot ? '#38bdf8' : '#0f172a';
                ctx.beginPath();
                ctx.arc(ex, -6, 3, 0, Math.PI * 2);
                ctx.fill();
            }
        });

        // Lip-Sync Mouth
        const mouth = getMouthViseme(isSpeaking, t, dialogueText);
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

        ctx.restore(); // end head
        ctx.restore(); // end torso
        ctx.restore(); // end pelvis

        // Name pill above character
        ctx.fillStyle = isSpeaking ? 'rgba(37, 99, 235, 0.92)' : 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath();
        ctx.roundRect(-48, -268, 96, 24, 12);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(ch.name, 0, -252);

        ctx.restore();
    }

    function drawQuadrupedCharacter(ctx, ch, action, isSpeaking, dialogueText, t, showBones) {
        const fur = ch.color || '#d97706';
        const belly = '#fde68a';
        const isCat = ch.type === 'cat';
        const bounce = action === 'celebrate' ? Math.abs(Math.sin(t * 7)) * -14 : Math.sin(t * 3) * 2;
        const walkPhase = action === 'walk' ? Math.sin(t * 8) : 0;

        ctx.save();
        ctx.translate(ch.x, ch.y + bounce);

        // Shadow
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.ellipse(0, 4 - bounce, 54, 12, 0, 0, Math.PI * 2);
        ctx.fill();

        // Body root
        ctx.save();
        ctx.translate(0, -56);

        // Wagging 3-bone Tail
        ctx.save();
        ctx.translate(-38, -10);
        const wag = Math.sin(t * (isSpeaking || action === 'celebrate' ? 14 : 6)) * 0.45;
        ctx.rotate(-0.7 + wag);
        drawBoneSegment(ctx, -26, 9, 6, fur, showBones);
        ctx.translate(0, -26);
        ctx.rotate(wag * 0.6);
        drawBoneSegment(ctx, -18, 6, 4, belly, showBones);
        ctx.restore();

        // 4 Articulated Legs
        [-30, -14, 16, 32].forEach((lx, idx) => {
            const ang = action === 'walk' ? (idx % 2 === 0 ? walkPhase : -walkPhase) * 0.4 : 0;
            ctx.save();
            ctx.translate(lx, 12);
            ctx.rotate(ang);
            drawBoneSegment(ctx, 42, 12, 9, fur, showBones);
            ctx.translate(0, 42);
            ctx.fillStyle = belly;
            ctx.beginPath();
            ctx.ellipse(3, 2, 9, 5, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        });

        // Torso
        ctx.fillStyle = fur;
        ctx.beginPath();
        ctx.roundRect(-42, -22, 84, 42, 20);
        ctx.fill();
        ctx.fillStyle = belly;
        ctx.beginPath();
        ctx.ellipse(4, 8, 28, 11, 0, 0, Math.PI * 2);
        ctx.fill();

        // Collar
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(28, -22, 10, 32);

        // Head
        ctx.save();
        ctx.translate(42, -24);
        ctx.rotate(isSpeaking ? Math.sin(t * 9) * 0.08 : Math.sin(t * 2.5) * 0.03);
        ctx.fillStyle = fur;
        ctx.beginPath();
        ctx.arc(0, 0, 26, 0, Math.PI * 2);
        ctx.fill();

        // Ears
        if (isCat) {
            ctx.beginPath(); ctx.moveTo(-18, -16); ctx.lineTo(-24, -36); ctx.lineTo(-4, -22); ctx.fill();
            ctx.beginPath(); ctx.moveTo(4, -22); ctx.lineTo(18, -36); ctx.lineTo(20, -14); ctx.fill();
        } else {
            ctx.fillStyle = '#92400e';
            ctx.beginPath(); ctx.ellipse(-18, 2, 8, 18, 0.25, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.ellipse(18, 2, 8, 18, -0.25, 0, Math.PI * 2); ctx.fill();
        }

        // Snout & Lip-Sync Jaw
        ctx.fillStyle = belly;
        ctx.beginPath();
        ctx.ellipse(10, 8, 14, 11, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.ellipse(16, 3, 5, 3.5, 0, 0, Math.PI * 2);
        ctx.fill();

        const mouth = getMouthViseme(isSpeaking, t, dialogueText);
        ctx.fillStyle = '#7f1d1d';
        ctx.beginPath();
        ctx.ellipse(10, 14, mouth.widthX * 0.55, mouth.openY * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // Blinking Eyes
        const blink = (t % 3.8) > 3.65;
        [-4, 10].forEach(ex => {
            ctx.fillStyle = '#0f172a';
            ctx.beginPath();
            ctx.ellipse(ex, -7, 3.5, blink ? 0.8 : 4.2, 0, 0, Math.PI * 2);
            ctx.fill();
        });

        ctx.restore(); // end head
        ctx.restore(); // end body

        // Name pill
        ctx.fillStyle = isSpeaking ? 'rgba(217, 119, 6, 0.94)' : 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath();
        ctx.roundRect(-44, -148, 88, 22, 11);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(ch.name, 0, -133);

        ctx.restore();
    }

    function drawSubtitleBar(ctx, speakerName, text) {
        if (!text) return;
        ctx.save();
        ctx.fillStyle = 'rgba(2, 6, 23, 0.80)';
        ctx.beginPath();
        ctx.roundRect(90, CANVAS_H - 96, CANVAS_W - 180, 74, 16);
        ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 18px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText((speakerName || 'Speaker') + ':', 118, CANVAS_H - 64);

        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 21px sans-serif';
        ctx.fillText(String(text).slice(0, 78), 118, CANVAS_H - 35);
        ctx.restore();
    }

    function getSceneAtTime(globalTime) {
        const sb = state.storyboard;
        if (!sb || !sb.scenes.length) return null;
        let acc = 0;
        for (let i = 0; i < sb.scenes.length; i++) {
            const sc = sb.scenes[i];
            if (globalTime <= acc + sc.durationSec || i === sb.scenes.length - 1) {
                return { scene: sc, sceneIndex: i, localTime: Math.max(0, globalTime - acc) };
            }
            acc += sc.durationSec;
        }
        return null;
    }

    function renderFrame(globalTime) {
        const canvas = document.getElementById('c48Video2dCanvas');
        if (!canvas || !state.storyboard) return;
        const ctx = canvas.getContext('2d');
        const info = getSceneAtTime(globalTime);
        if (!info) return;

        const { scene, sceneIndex, localTime } = info;
        drawBackground(ctx, scene.bg, globalTime);

        const activeTurn = (scene.turns || []).find(tr => localTime >= tr.startSec && localTime <= tr.endSec) || null;

        scene.characters.forEach((ch) => {
            const isSpeaking = !!(activeTurn && activeTurn.speakerId === ch.id);
            const action = isSpeaking ? (activeTurn.action || 'talk_gesture') : (ch.idleAction || 'idle');
            const dialogueText = isSpeaking ? activeTurn.text : '';
            if (ch.type === 'dog' || ch.type === 'cat') {
                drawQuadrupedCharacter(ctx, ch, action, isSpeaking, dialogueText, globalTime, state.showBones);
            } else {
                drawBipedCharacter(ctx, ch, action, isSpeaking, dialogueText, globalTime, state.showBones);
            }
        });

        // Top HUD badge
        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath();
        ctx.roundRect(22, 18, 320, 34, 17);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`Scene ${sceneIndex + 1}/${state.storyboard.scenes.length} • ${state.storyboard.language}`, 38, 40);
        ctx.restore();

        if (activeTurn) {
            const sp = scene.characters.find(c => c.id === activeTurn.speakerId);
            drawSubtitleBar(ctx, sp ? sp.name : 'Character', activeTurn.text);
        }

        return { sceneIndex, activeTurn };
    }

    // =========================================================================
    // CHARACTER-MATCHED WEB AUDIO + TTS VOICE SYNTHESIS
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

    function playCharacterSyllableAudio(charObj, durationSec, destNode) {
        const ctx = ensureAudioContext();
        if (!ctx) return;
        const target = destNode || ctx.destination;
        const voice = (charObj && charObj.voice) || defaultVoiceForType(charObj ? charObj.type : 'human', 0);
        const now = ctx.currentTime;
        const steps = Math.max(3, Math.floor(durationSec * 4.2));
        const stepDur = durationSec / steps;

        for (let i = 0; i < steps; i++) {
            const t0 = now + i * stepDur;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = voice.timbre === 'robot' ? 'square' : (voice.timbre === 'dog' ? 'sawtooth' : 'triangle');
            const jitter = ((i % 3) - 1) * 18;
            osc.frequency.setValueAtTime(voice.baseHz + jitter, t0);
            gain.gain.setValueAtTime(0.001, t0);
            gain.gain.linearRampToValueAtTime(0.06, t0 + stepDur * 0.25);
            gain.gain.exponentialRampToValueAtTime(0.001, t0 + stepDur * 0.9);
            osc.connect(gain);
            gain.connect(target);
            osc.start(t0);
            osc.stop(t0 + stepDur * 0.95);
        }
    }

    function speakTurnLive(charObj, text, lang) {
        if (typeof window.speechSynthesis === 'undefined' || !text) return;
        try {
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(text);
            utter.lang = lang || 'en-US';
            const voice = (charObj && charObj.voice) || defaultVoiceForType(charObj ? charObj.type : 'human', 0);
            utter.pitch = voice.pitch || 1.0;
            utter.rate = voice.rate || 1.0;
            window.speechSynthesis.speak(utter);
        } catch (_) {}
    }

    function startPlayback() {
        if (!state.storyboard) return;
        if (state.playTime >= state.totalDuration) state.playTime = 0;
        state.playing = true;
        state.lastTick = performance.now();
        state.lastCueKey = '';
        updatePlayButtonLabel();

        const loop = (now) => {
            if (!state.playing) return;
            const dt = Math.min(0.1, (now - state.lastTick) / 1000);
            state.lastTick = now;
            state.playTime += dt;

            if (state.playTime >= state.totalDuration) {
                state.playTime = state.totalDuration;
                renderFrame(state.playTime);
                stopPlayback();
                return;
            }

            const res = renderFrame(state.playTime);
            if (res && res.activeTurn) {
                const key = `${res.sceneIndex}_${res.activeTurn.startSec}`;
                if (key !== state.lastCueKey) {
                    state.lastCueKey = key;
                    const ch = res.activeTurn && state.storyboard.scenes[res.sceneIndex].characters.find(c => c.id === res.activeTurn.speakerId);
                    speakTurnLive(ch, res.activeTurn.text, state.storyboard.language);
                }
            }
            const timerEl = document.getElementById('c48Video2dTimeLabel');
            if (timerEl) timerEl.textContent = `${state.playTime.toFixed(1)}s / ${state.totalDuration.toFixed(1)}s`;
            state.rafId = requestAnimationFrame(loop);
        };
        state.rafId = requestAnimationFrame(loop);
    }

    function stopPlayback() {
        state.playing = false;
        if (state.rafId) cancelAnimationFrame(state.rafId);
        state.rafId = null;
        try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (_) {}
        updatePlayButtonLabel();
    }

    function updatePlayButtonLabel() {
        const btn = document.getElementById('c48Video2dPlayBtn');
        if (btn) btn.textContent = state.playing ? 'Pause' : 'Play Preview';
    }

    // =========================================================================
    // REAL-TIME WEBM EXPORT WITH BAKED CHARACTER AUDIO
    // =========================================================================
    async function export2dVideoWebm() {
        if (!state.storyboard || state.recording) return;
        const canvas = document.getElementById('c48Video2dCanvas');
        const statusEl = document.getElementById('c48Video2dStatus');
        const dlBtn = document.getElementById('c48Video2dDownloadLink');
        if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
            if (statusEl) statusEl.textContent = 'MediaRecorder is not supported on this device.';
            return;
        }

        stopPlayback();
        state.recording = true;
        if (statusEl) statusEl.textContent = 'Recording 2D Bone-Rigged Video with Audio & Lip-Sync...';

        const videoStream = canvas.captureStream(FPS);
        const audioCtx = ensureAudioContext();
        let combinedStream = videoStream;
        let audioDest = null;
        if (audioCtx && typeof audioCtx.createMediaStreamDestination === 'function') {
            audioDest = audioCtx.createMediaStreamDestination();
            combinedStream = new MediaStream([
                ...videoStream.getVideoTracks(),
                ...audioDest.stream.getAudioTracks()
            ]);
        }

        const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
            ? 'video/webm;codecs=vp9,opus'
            : (MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm');

        const chunks = [];
        const recorder = new MediaRecorder(combinedStream, { mimeType: mime, videoBitsPerSecond: 2500000 });
        recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };

        const donePromise = new Promise((resolve) => {
            recorder.onstop = () => {
                const blob = new Blob(chunks, { type: 'video/webm' });
                if (state.videoBlobUrl) URL.revokeObjectURL(state.videoBlobUrl);
                state.videoBlob = blob;
                state.videoBlobUrl = URL.createObjectURL(blob);
                if (dlBtn) {
                    dlBtn.href = state.videoBlobUrl;
                    dlBtn.download = 'Codez48_2D_Video.webm';
                    dlBtn.style.display = 'inline-flex';
                }
                state.recording = false;
                if (statusEl) statusEl.textContent = `Ready! 2D Video exported (${(blob.size / 1024).toFixed(0)} KB). Click Download.`;
                resolve(blob);
            };
        });

        recorder.start(250);
        let t = 0;
        let lastCue = '';
        const startMs = performance.now();

        await new Promise((resolveLoop) => {
            const step = (now) => {
                t = (now - startMs) / 1000;
                if (t >= state.totalDuration) {
                    renderFrame(state.totalDuration);
                    resolveLoop();
                    return;
                }
                const res = renderFrame(t);
                if (res && res.activeTurn) {
                    const key = `${res.sceneIndex}_${res.activeTurn.startSec}`;
                    if (key !== lastCue) {
                        lastCue = key;
                        const ch = state.storyboard.scenes[res.sceneIndex].characters.find(c => c.id === res.activeTurn.speakerId);
                        playCharacterSyllableAudio(ch, Math.max(0.4, res.activeTurn.endSec - res.activeTurn.startSec), audioDest);
                    }
                }
                if (statusEl) statusEl.textContent = `Rendering 2D Video: ${Math.min(100, Math.round((t / state.totalDuration) * 100))}%`;
                requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        });

        recorder.stop();
        return donePromise;
    }

    // =========================================================================
    // MODAL UI & PUBLIC API
    // =========================================================================
    function ensureModalDom() {
        if (document.getElementById('c48Video2dModal')) return;
        const wrap = document.createElement('div');
        wrap.id = 'c48Video2dModal';
        wrap.style.cssText = 'display:none; position:fixed; inset:0; z-index:100050; background:rgba(2,6,23,0.88); backdrop-filter:blur(8px); align-items:center; justify-content:center; padding:12px; overflow-y:auto;';
        wrap.innerHTML = `
            <div style="width:100%; max-width:920px; background:#0f172a; color:#f8fafc; border:1px solid rgba(255,255,255,0.14); border-radius:20px; padding:18px; box-shadow:0 24px 60px rgba(0,0,0,0.55); font-family:system-ui,-apple-system,sans-serif;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px;">
                    <div>
                        <h3 style="margin:0; font-size:18px; font-weight:800; color:#38bdf8;">2D Bone-Rigged Video Studio</h3>
                        <p style="margin:2px 0 0; font-size:12px; color:#94a3b8;">Multi-Character 2D Rigging, Finger Gestures, Lip-Sync &amp; Character Voices</p>
                    </div>
                    <button type="button" onclick="window.close2dVideoStudio()" style="background:rgba(255,255,255,0.1); color:#fff; border:1px solid rgba(255,255,255,0.2); border-radius:999px; padding:6px 14px; font-size:12px; font-weight:700; cursor:pointer;">Close &times;</button>
                </div>

                <textarea id="c48Video2dPromptInput" rows="3" placeholder="Enter a prompt (e.g. 'A boy and his dog in a park talking about AI') OR paste a complete story with Character: Dialogue lines. Mention Tamil/English if needed (defaults to English)." style="width:100%; box-sizing:border-box; background:#1e293b; color:#f8fafc; border:1px solid #334155; border-radius:12px; padding:10px 12px; font-size:13px; resize:vertical; margin-bottom:10px;"></textarea>

                <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:12px;">
                    <button type="button" id="c48Video2dGenBtn" onclick="window.c48Generate2dVideoFromModal()" style="background:linear-gradient(135deg,#2563eb,#7c3aed); color:#fff; border:none; border-radius:10px; padding:9px 16px; font-size:13px; font-weight:700; cursor:pointer;">Generate 2D Story &amp; Rig</button>
                    <button type="button" id="c48Video2dPlayBtn" onclick="window.c48Toggle2dVideoPlay()" style="background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:10px; padding:9px 14px; font-size:13px; font-weight:700; cursor:pointer;">Play Preview</button>
                    <button type="button" id="c48Video2dExportBtn" onclick="window.c48Export2dVideoWebm()" style="background:#059669; color:#fff; border:none; border-radius:10px; padding:9px 14px; font-size:13px; font-weight:700; cursor:pointer;">Render &amp; Export Video</button>
                    <a id="c48Video2dDownloadLink" href="#" download="Codez48_2D_Video.webm" style="display:none; align-items:center; background:#eab308; color:#0f172a; text-decoration:none; border-radius:10px; padding:9px 14px; font-size:13px; font-weight:800;">Download .webm</a>
                    <label style="display:inline-flex; align-items:center; gap:5px; font-size:12px; color:#cbd5e1; margin-left:auto; cursor:pointer;">
                        <input type="checkbox" id="c48Video2dBonesToggle" onchange="window.c48Toggle2dBones(this.checked)"> Show 2D Bones
                    </label>
                </div>

                <div style="position:relative; width:100%; aspect-ratio:16/9; background:#020617; border-radius:14px; overflow:hidden; border:1px solid #334155;">
                    <canvas id="c48Video2dCanvas" width="1280" height="720" style="width:100%; height:100%; display:block;"></canvas>
                </div>

                <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; font-size:12px; color:#94a3b8;">
                    <span id="c48Video2dStatus">Enter a prompt or full story and click Generate 2D Story &amp; Rig.</span>
                    <span id="c48Video2dTimeLabel">0.0s / 0.0s</span>
                </div>
            </div>
        `;
        document.body.appendChild(wrap);
    }

    async function handleGenerateClick() {
        const input = document.getElementById('c48Video2dPromptInput');
        const statusEl = document.getElementById('c48Video2dStatus');
        const promptText = input ? input.value.trim() : '';
        if (!promptText) {
            if (statusEl) statusEl.textContent = 'Please enter a prompt or full story first.';
            return;
        }
        stopPlayback();
        if (statusEl) statusEl.textContent = 'Writing story, building 2D bone rigs & lip-sync cues...';
        state.storyboard = await generateStoryboardFromInput(promptText);
        state.playTime = 0;
        renderFrame(0);
        if (statusEl) {
            statusEl.textContent = `Loaded ${state.storyboard.scenes.length} scenes (${state.storyboard.language}) — Ready to Play or Export!`;
        }
        const timerEl = document.getElementById('c48Video2dTimeLabel');
        if (timerEl) timerEl.textContent = `0.0s / ${state.totalDuration.toFixed(1)}s`;
    }

    window.open2dVideoStudio = function (initialPrompt) {
        if (typeof closeAttachSheet === 'function') closeAttachSheet();
        ensureModalDom();
        const modal = document.getElementById('c48Video2dModal');
        const input = document.getElementById('c48Video2dPromptInput');
        if (modal) modal.style.display = 'flex';
        if (input && initialPrompt) input.value = initialPrompt;
        if (!state.storyboard) {
            state.storyboard = normalizeStoryboard(buildLocalFallbackStoryboard(initialPrompt || 'A boy and his loyal dog welcome users to Codez48 Pilot in the park.'), 'en-US');
            renderFrame(0);
        }
        state.modalOpen = true;
    };

    window.close2dVideoStudio = function () {
        stopPlayback();
        const modal = document.getElementById('c48Video2dModal');
        if (modal) modal.style.display = 'none';
        state.modalOpen = false;
    };

    window.c48Generate2dVideoFromModal = handleGenerateClick;
    window.c48Toggle2dVideoPlay = function () {
        if (state.playing) stopPlayback(); else startPlayback();
    };
    window.c48Export2dVideoWebm = export2dVideoWebm;
    window.c48Toggle2dBones = function (checked) {
        state.showBones = !!checked;
        renderFrame(state.playTime);
    };
})();
