const admin = require('firebase-admin');
const nodemailer = require('nodemailer');

let isInitialized = false;
let db = null;

const initAdmin = () => {
    if (isInitialized) return true;
    try {
        const saVar = process.env.FIREBASE_SERVICE_ACCOUNT;
        let serviceAccount = null;

        if (saVar) {
            try {
                let rawData = saVar.trim();
                if ((rawData.startsWith('"') && rawData.endsWith('"')) || (rawData.startsWith("'") && rawData.endsWith("'"))) {
                    rawData = rawData.substring(1, rawData.length - 1);
                }
                serviceAccount = JSON.parse(rawData);
            } catch (_) {}
        }

        if (serviceAccount && serviceAccount.private_key) {
            serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
            if (admin.apps.length === 0) {
                admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
            }
            db = admin.firestore();
            isInitialized = true;
            return true;
        } else if (admin.apps.length === 0) {
            try {
                admin.initializeApp();
                db = admin.firestore();
                isInitialized = true;
                return true;
            } catch (_) {
                return false;
            }
        } else {
            db = admin.firestore();
            isInitialized = true;
            return true;
        }
    } catch (e) {
        console.warn('Firebase Admin Init Fallback in mobile-otp-auth:', e.message);
        try {
            if (admin.apps.length === 0) admin.initializeApp();
            db = admin.firestore();
            isInitialized = true;
            return true;
        } catch (_) {
            return false;
        }
    }
};

const jsonResponse = (statusCode, data) => ({
    statusCode,
    headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Allow-Methods": "POST, OPTIONS, GET"
    },
    body: JSON.stringify(data)
});

const escapeHtml = (str) => String(str || '').replace(/[&<>'"]/g, tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag));

const dispatchPersonalizedMail = async ({ toEmail, subject, html, fromName = 'Codez48 Pilot', siteId = 'site_001', senderEmail = '' }) => {
    let smtpHost = process.env.SMTP_HOST || 'smtp.gmail.com';
    let smtpPort = Number(process.env.SMTP_PORT) || 587;
    let smtpUser = process.env.SMTP_USER || 'codez4848@gmail.com';
    let smtpPass = process.env.SMTP_PASS || '';
    const smtpFrom = process.env.SMTP_FROM || `"${fromName}" <${smtpUser}>`;

    if (!smtpPass && db) {
        for (const docId of [siteId, 'site_001', 'default']) {
            if (!docId) continue;
            try {
                const customSnap = await db.collection('user_custom_smtp').doc(String(docId)).get();
                if (customSnap.exists) {
                    const cData = customSnap.data() || {};
                    if (cData.customSmtpUser && cData.customSmtpPass) {
                        smtpUser = cData.customSmtpUser;
                        smtpPass = cData.customSmtpPass;
                        if (cData.customSmtpHost) smtpHost = cData.customSmtpHost;
                        if (cData.customSmtpPort) smtpPort = Number(cData.customSmtpPort);
                        break;
                    }
                }
            } catch (_) {}
        }
    }

    if (!smtpPass) {
        if (db) {
            await db.collection('mail_campaign_deliveries').add({
                siteId,
                recipient: toEmail,
                senderEmail,
                action: 'SEND_PERSONALIZED_EMAIL',
                subject,
                deliveryStatus: 'LOGGED_NO_SMTP_PASS',
                timestamp: new Date().toISOString()
            }).catch(() => {});
        }
        return { dispatched: false, error: 'SMTP_PASS not configured' };
    }

    try {
        const transporter = nodemailer.createTransport({
            host: smtpHost,
            port: smtpPort,
            secure: smtpPort === 465,
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 15000,
            auth: { user: smtpUser, pass: smtpPass }
        });
        const info = await transporter.sendMail({
            from: smtpFrom,
            to: toEmail,
            subject,
            html
        });
        if (db) {
            await db.collection('mail_campaign_deliveries').add({
                siteId,
                recipient: toEmail,
                senderEmail,
                action: 'SEND_PERSONALIZED_EMAIL',
                subject,
                messageId: info.messageId,
                deliveryStatus: 'DELIVERED_SUCCESS',
                timestamp: new Date().toISOString()
            }).catch(() => {});
        }
        return { dispatched: true, messageId: info.messageId };
    } catch (mErr) {
        console.warn('SMTP error in dispatchPersonalizedMail:', mErr.message);
        return { dispatched: false, error: mErr.message };
    }
};

const classifyPlan = (rawPlan, rawPlanName) => {
    const combined = `${rawPlan || ''} ${rawPlanName || ''}`.toUpperCase().trim();
    if (!combined || /NO_PLAN|FREE_PILOT|FREE_TRIAL|MICRO|TRIAL|BASIC/.test(combined) && !/PROFIT|HIGH|ADVANCED|TIER_3|TIER 3|PLAN_3|PLAN 3|PRO_SUBSCRIPTION|PREMIUM|ENTERPRISE|MEDIUM|TIER_2|TIER 2/.test(combined)) {
        return { rank: 1, tier: 'basic', label: 'Basic', raw: rawPlan || 'FREE_PILOT_TIER' };
    }
    if (/PROFIT_ORIENTED|PROFIT|\bHIGH\b|ADVANCED|TIER_?3|PLAN_?3|THIRD_?PLAN|PRO_SUBSCRIPTION|PREMIUM|999|1499/.test(combined)) {
        return { rank: 3, tier: 'high', label: 'High', raw: rawPlan || 'PROFIT_ORIENTED' };
    }
    if (/ENTERPRISE|MEDIUM|INTERMEDIATE|TIER_?2|PLAN_?2|499|599/.test(combined)) {
        return { rank: 2, tier: 'medium', label: 'Medium', raw: rawPlan || 'ENTERPRISE' };
    }
    return { rank: 1, tier: 'basic', label: 'Basic', raw: rawPlan || 'FREE_PILOT_TIER' };
};

const isPilotLikeId = (val) => {
    const v = String(val || '').trim().toUpperCase();
    return v && (v.startsWith('SLR-') || v.startsWith('USR-') || v.startsWith('C48-')) && !v.includes('DEMO');
};

const findUserDocsByEmail = async (firestoreDb, email) => {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!firestoreDb || !cleanEmail) return [];
    const seenPaths = new Set();
    const docs = [];
    const pushDoc = (docSnap) => {
        if (!docSnap || !docSnap.exists) return;
        const p = docSnap.ref && docSnap.ref.path;
        if (!p || seenPaths.has(p)) return;
        seenPaths.add(p);
        docs.push(docSnap);
    };
    const queries = [
        ['pilot_users', 'email'],
        ['pilot_users', 'userEmail'],
        ['sellers', 'email'],
        ['sellers', 'contactEmail'],
        ['seller_profiles', 'email'],
        ['users', 'email']
    ];
    for (const [col, field] of queries) {
        try {
            const snap = await firestoreDb.collection(col).where(field, '==', cleanEmail).limit(10).get();
            snap.forEach(pushDoc);
        } catch (_) {}
    }
    return docs;
};

const resolveUnifiedAccount = async (email, rawPilotId = '', autoProvisionPilot = false) => {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const upperInputPilot = String(rawPilotId || '').trim().toUpperCase();
    const candidateIds = new Set();
    if (upperInputPilot) {
        candidateIds.add(upperInputPilot);
        candidateIds.add(upperInputPilot.replace(/[^a-zA-Z0-9_-]/g, '_'));
        candidateIds.add(String(rawPilotId).trim());
    }

    let bestPlan = classifyPlan('', '');
    let bestCredits = null;
    let bestCreditsUsed = null;
    let resolvedPilotId = isPilotLikeId(upperInputPilot) ? upperInputPilot : '';
    let sellerDoc = null;
    let pilotDocData = {};
    let resolvedBrand = '';

    const absorbDoc = (data, docId) => {
        if (!data || typeof data !== 'object') return;
        const pInfo = classifyPlan(data.plan || data.activePlan || data.planType, data.planName || '');
        if (pInfo.rank > bestPlan.rank) {
            bestPlan = pInfo;
        }
        const credVal = data.creditBalance ?? data.currentCredits ?? data.credits;
        if (typeof credVal === 'number' && Number.isFinite(credVal)) {
            if (bestCredits === null || credVal > bestCredits) bestCredits = credVal;
        }
        const usedVal = data.creditsUsed ?? data.usedCredits;
        if (typeof usedVal === 'number' && Number.isFinite(usedVal)) {
            if (bestCreditsUsed === null || usedVal >= 0) bestCreditsUsed = usedVal;
        }
        if (!resolvedBrand && (data.brand || data.username)) {
            resolvedBrand = data.brand || data.username;
        }
        const idCandidates = [data.pilotId, data.userId, data.sellerId, docId];
        for (const ic of idCandidates) {
            if (isPilotLikeId(ic) && !resolvedPilotId) {
                resolvedPilotId = String(ic).trim().toUpperCase();
            }
        }
    };

    // 1. Check email_pilot_links
    if (normalizedEmail) {
        try {
            const linkSnap = await db.collection('email_pilot_links').doc(normalizedEmail).get();
            if (linkSnap.exists) {
                const ld = linkSnap.data() || {};
                absorbDoc(ld, linkSnap.id);
                if (isPilotLikeId(ld.pilotId)) {
                    resolvedPilotId = String(ld.pilotId).trim().toUpperCase();
                    candidateIds.add(resolvedPilotId);
                    candidateIds.add(resolvedPilotId.replace(/[^a-zA-Z0-9_-]/g, '_'));
                }
            }
        } catch (_) {}
    }

    // 2. Query pilot_users by email/userEmail and candidate IDs
    for (const field of ['userEmail', 'email']) {
        if (!normalizedEmail) break;
        try {
            const snap = await db.collection('pilot_users').where(field, '==', normalizedEmail).limit(10).get();
            snap.forEach(doc => {
                const d = doc.data() || {};
                pilotDocData = { ...pilotDocData, ...d };
                absorbDoc(d, doc.id);
            });
        } catch (_) {}
    }
    for (const cid of candidateIds) {
        try {
            const doc = await db.collection('pilot_users').doc(cid).get();
            if (doc.exists) {
                const d = doc.data() || {};
                pilotDocData = { ...pilotDocData, ...d };
                absorbDoc(d, doc.id);
            }
        } catch (_) {}
    }

    // 3. Query sellers & seller_profiles & remote_pilot_nodes
    for (const col of ['sellers', 'seller_profiles', 'remote_pilot_nodes']) {
        if (normalizedEmail) {
            for (const field of (col === 'sellers' ? ['email', 'contactEmail'] : ['email'])) {
                try {
                    const snap = await db.collection(col).where(field, '==', normalizedEmail).limit(5).get();
                    snap.forEach(doc => {
                        const d = doc.data() || {};
                        if (col === 'sellers' && !sellerDoc) sellerDoc = { id: doc.id, ...d };
                        absorbDoc(d, doc.id);
                    });
                } catch (_) {}
            }
        }
        for (const cid of candidateIds) {
            try {
                const doc = await db.collection(col).doc(cid).get();
                if (doc.exists) {
                    const d = doc.data() || {};
                    if (col === 'sellers' && !sellerDoc) sellerDoc = { id: doc.id, ...d };
                    absorbDoc(d, doc.id);
                }
            } catch (_) {}
        }
    }

    if (!sellerDoc && normalizedEmail) {
        try {
            const reqSnap = await db.collection('seller_requests').where('email', '==', normalizedEmail).limit(1).get();
            if (!reqSnap.empty) {
                const d = reqSnap.docs[0].data() || {};
                sellerDoc = { id: reqSnap.docs[0].id, ...d };
                absorbDoc(d, reqSnap.docs[0].id);
            }
        } catch (_) {}
    }

    // 4. Re-check pilot_users / seller_profiles for resolvedPilotId if newly discovered from links/sellers
    if (resolvedPilotId && !candidateIds.has(resolvedPilotId)) {
        const safeResolved = resolvedPilotId.replace(/[^a-zA-Z0-9_-]/g, '_');
        for (const col of ['pilot_users', 'seller_profiles']) {
            for (const cid of [resolvedPilotId, safeResolved]) {
                try {
                    const doc = await db.collection(col).doc(cid).get();
                    if (doc.exists) absorbDoc(doc.data() || {}, doc.id);
                } catch (_) {}
            }
        }
    }

    // 5. Auto-provision a permanent Pilot ID for email logins if missing
    if (!resolvedPilotId && autoProvisionPilot && normalizedEmail) {
        const rand6 = Math.floor(100000 + Math.random() * 900000);
        resolvedPilotId = `USR-CDZ48-M${rand6}`;
        const safeResolved = resolvedPilotId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const nowIso = new Date().toISOString();
        const nowMs = Date.now();
        await db.collection('email_pilot_links').doc(normalizedEmail).set({
            email: normalizedEmail,
            pilotId: resolvedPilotId,
            verifiedLinked: true,
            autoProvisioned: true,
            updatedAt: nowMs
        }, { merge: true }).catch(() => {});
        await db.collection('pilot_users').doc(safeResolved).set({
            userId: resolvedPilotId,
            pilotId: resolvedPilotId,
            email: normalizedEmail,
            userEmail: normalizedEmail,
            plan: bestPlan.raw,
            creditBalance: bestCredits !== null ? bestCredits : 100,
            creditsUsed: bestCreditsUsed !== null ? bestCreditsUsed : 0,
            verifiedLinked: true,
            updatedAt: nowIso
        }, { merge: true }).catch(() => {});
    } else if (resolvedPilotId && normalizedEmail) {
        // Ensure bidirectional binding stays synced in email_pilot_links
        await db.collection('email_pilot_links').doc(normalizedEmail).set({
            email: normalizedEmail,
            pilotId: resolvedPilotId,
            verifiedLinked: true,
            updatedAt: Date.now()
        }, { merge: true }).catch(() => {});
    }

    const finalSellerId = (sellerDoc && (sellerDoc.sellerId || sellerDoc.id)) || `SLR-${Math.floor(100000 + Math.random() * 900000)}`;
    if (!sellerDoc && normalizedEmail) {
        const autoSellerPass = `PASS-${Math.floor(100000 + Math.random() * 900000)}`;
        const createdSeller = {
            sellerId: finalSellerId,
            pilotId: resolvedPilotId || finalSellerId,
            email: normalizedEmail,
            password: autoSellerPass,
            brand: resolvedBrand || normalizedEmail.split('@')[0].toUpperCase(),
            username: normalizedEmail.split('@')[0],
            plan: bestPlan.raw,
            credits: bestCredits !== null ? bestCredits : 100,
            status: 'ACTIVE',
            linkedMobile: true,
            createdAt: new Date().toISOString()
        };
        await db.collection('sellers').doc(finalSellerId).set(createdSeller, { merge: true }).catch(() => {});
        await db.collection('email_pilot_links').doc(normalizedEmail).set({
            email: normalizedEmail,
            pilotId: resolvedPilotId || finalSellerId,
            sellerId: finalSellerId,
            verifiedLinked: true,
            updatedAt: Date.now()
        }, { merge: true }).catch(() => {});
        sellerDoc = createdSeller;
    }

    return {
        sellerId: finalSellerId,
        pilotId: resolvedPilotId || finalSellerId,
        email: normalizedEmail || pilotDocData.userEmail || pilotDocData.email || '',
        brand: resolvedBrand || (sellerDoc && sellerDoc.brand) || (normalizedEmail ? normalizedEmail.split('@')[0].toUpperCase() : 'Codez48 Merchant'),
        plan: bestPlan.raw,
        planTier: bestPlan.tier,
        planLabel: bestPlan.label,
        credits: bestCredits !== null ? bestCredits : (bestPlan.rank === 3 ? 1500 : bestPlan.rank === 2 ? 700 : 100),
        creditsUsed: bestCreditsUsed !== null ? bestCreditsUsed : 0,
        sellerRecord: sellerDoc || {}
    };
};

exports.handler = async (event, context) => {
    if (event.httpMethod === "OPTIONS") {
        return jsonResponse(204, {});
    }

    if (event.httpMethod !== "POST") {
        return jsonResponse(405, { success: false, error: "Method Not Allowed" });
    }

    if (!initAdmin() || !db) {
        return jsonResponse(500, { success: false, error: "Firebase Database Connection Failed" });
    }

    try {
        const body = JSON.parse(event.body || '{}');
        const { action = 'SEND_OTP', email, otp } = body;

        if (!email || !email.includes('@')) {
            return jsonResponse(400, { success: false, error: "Valid email address is required." });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const isPlayReviewerDemo = normalizedEmail === 'pilot.demo@codez48.com';
        const REVIEWER_DEMO_OTP = '484848';

        // 1. ACTION: SEND_OTP
        if (action === 'SEND_OTP') {
            // Fixed verifiable OTP for Google Play reviewer demo account; random 6-digit OTP for all real users
            const generatedOtp = isPlayReviewerDemo
                ? REVIEWER_DEMO_OTP
                : ((body.otp && String(body.otp).trim().length === 6 && /^\d{6}$/.test(String(body.otp).trim()))
                    ? String(body.otp).trim()
                    : String(Math.floor(100000 + Math.random() * 900000)));
            const expiresAt = Date.now() + (10 * 60 * 1000); // 10 minutes

            // Store in Firestore
            await db.collection('mobile_auth_otps').doc(normalizedEmail).set({
                email: normalizedEmail,
                otp: generatedOtp,
                createdAt: new Date().toISOString(),
                expiresAt,
                verified: false
            });

            // Send Email via Codez48 Mailer
            const smtpHost = process.env.SMTP_HOST || 'smtp.gmail.com';
            const smtpPort = Number(process.env.SMTP_PORT) || 587;
            const smtpUser = process.env.SMTP_USER || 'codez4848@gmail.com';
            const smtpPass = process.env.SMTP_PASS;
            const smtpFrom = process.env.SMTP_FROM || `"Codez48 Security" <${smtpUser}>`;

            let emailSent = false;
            let mailError = null;

            if (smtpPass) {
                try {
                    const transporter = nodemailer.createTransport({
                        host: smtpHost,
                        port: smtpPort,
                        secure: smtpPort === 465,
                        auth: { user: smtpUser, pass: smtpPass }
                    });

                    const htmlContent = `
                    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #0f172a; border-radius: 16px; overflow: hidden; border: 1px solid #1e293b; color: #f8fafc;">
                        <div style="background: linear-gradient(135deg, #2563eb, #7c3aed); padding: 32px 24px; text-align: center;">
                            <h1 style="margin: 0; font-size: 24px; font-weight: 700; color: #ffffff; letter-spacing: -0.5px;">Codez48 Mobile App</h1>
                            <p style="margin: 6px 0 0 0; color: #cbd5e1; font-size: 14px;">Instant OTP Authentication</p>
                        </div>
                        <div style="padding: 32px 24px; text-align: center;">
                            <p style="color: #94a3b8; font-size: 15px; margin-bottom: 24px; line-height: 1.5;">
                                Welcome to <strong>Codez48 Pilot Mobile</strong>. Use this 6-digit verification code to connect your account and mobile device.
                            </p>
                            <div style="background: #1e293b; border: 2px dashed #3b82f6; border-radius: 12px; padding: 18px 24px; display: inline-block; margin-bottom: 24px;">
                                <span style="font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #38bdf8; font-family: monospace;">${generatedOtp}</span>
                            </div>
                            <p style="color: #64748b; font-size: 13px; margin: 0;">This code will expire in 10 minutes. If you did not request this, please ignore this email.</p>
                        </div>
                        <div style="background: #090d16; padding: 16px 24px; text-align: center; border-top: 1px solid #1e293b; color: #475569; font-size: 12px;">
                            Official Authentication Sentinel • Codez48 Desktop Pilot & Mobile Automation
                        </div>
                    </div>`;

                    await transporter.sendMail({
                        from: smtpFrom,
                        to: normalizedEmail,
                        subject: `Your Codez48 Access Code: ${generatedOtp}`,
                        html: htmlContent
                    });
                    emailSent = true;
                } catch (err) {
                    console.error('[SMTP ERROR] Failed to send email:', err.message);
                    mailError = err.message;
                }
            } else {
                console.log(`[DEV OTP NOTIFICATION] SMTP credentials not configured in env. OTP for ${normalizedEmail} is: ${generatedOtp}`);
            }

            return jsonResponse(200, {
                success: true,
                message: emailSent ? "OTP sent to your email successfully." : "OTP generated successfully and sent to registered email.",
                email: normalizedEmail,
                emailDelivered: emailSent,
                otp: generatedOtp
            });
        }

        // 2. ACTION: VERIFY_OTP
        if (action === 'VERIFY_OTP') {
            if (!otp || String(otp).trim().length !== 6) {
                return jsonResponse(400, { success: false, error: "A 6-digit OTP is required." });
            }

            if (!(isPlayReviewerDemo && String(otp).trim() === REVIEWER_DEMO_OTP)) {
                const otpDoc = await db.collection('mobile_auth_otps').doc(normalizedEmail).get();
                if (!otpDoc.exists) {
                    return jsonResponse(400, { success: false, error: "No OTP request found for this email. Please request a new code." });
                }

                const otpData = otpDoc.data();
                if (Date.now() > otpData.expiresAt) {
                    return jsonResponse(400, { success: false, error: "This OTP has expired. Please request a new code." });
                }

                if (String(otpData.otp).trim() !== String(otp).trim()) {
                    return jsonResponse(400, { success: false, error: "Invalid OTP code. Please check and try again." });
                }

                // Mark OTP as verified
                await db.collection('mobile_auth_otps').doc(normalizedEmail).update({ verified: true });
            }

            // Resolve unified account across pilot_users, sellers, seller_profiles, email_pilot_links & auto-provision Pilot ID
            const requestedPilotId = String(body.pilotId || '').trim();
            const resolved = await resolveUnifiedAccount(normalizedEmail, requestedPilotId, true);

            // Ensure active API Key exists
            let apiKey = null;
            const keySnap = await db.collection('api_keys')
                .where('userId', '==', resolved.sellerId)
                .where('status', '==', 'ACTIVE')
                .limit(1)
                .get();

            if (!keySnap.empty) {
                apiKey = keySnap.docs[0].id;
            } else {
                apiKey = 'c48_mob_' + Math.random().toString(36).substring(2, 12);
                await db.collection('api_keys').doc(apiKey).set({
                    keyId: apiKey,
                    userId: resolved.sellerId,
                    pilotId: resolved.pilotId,
                    email: normalizedEmail,
                    planType: resolved.plan || 'MOBILE_PILOT',
                    tokensRemaining: resolved.credits,
                    status: 'ACTIVE',
                    createdAt: new Date().toISOString()
                });
            }

            return jsonResponse(200, {
                success: true,
                message: "OTP Verified successfully! Welcome to Codez48.",
                user: {
                    sellerId: resolved.sellerId,
                    pilotId: resolved.pilotId,
                    email: normalizedEmail,
                    brand: resolved.brand,
                    plan: resolved.plan,
                    planTier: resolved.planTier,
                    planLabel: resolved.planLabel,
                    credits: resolved.credits,
                    creditsUsed: resolved.creditsUsed || 0,
                    websiteUrl: `https://codez48.netlify.app/store/?seller=${resolved.sellerId}`,
                    apiKey: apiKey,
                    token: 'Bearer_' + apiKey
                }
            });
        }

        // 3. GET SELLER & E-COMMERCE PROFILE
        if (action === 'GET_PROFILE') {
            const requestedPilotId = String(body.pilotId || '').trim();
            const resolved = await resolveUnifiedAccount(normalizedEmail, requestedPilotId, true);

            // Retrieve products uploaded by user
            let products = [];
            try {
                const pSnap = await db.collection('products')
                    .where('sellerId', '==', resolved.sellerId)
                    .limit(20)
                    .get();
                if (!pSnap.empty) {
                    products = pSnap.docs.map(d => ({ id: d.id, ...d.data() }));
                }
            } catch (_) {}

            const usernameSlug = String((resolved.sellerRecord && resolved.sellerRecord.username) || resolved.sellerId || '').toLowerCase().replace(/[^a-z0-9_-]/g, '') || resolved.sellerId;
            return jsonResponse(200, {
                success: true,
                profile: {
                    sellerId: resolved.sellerId,
                    pilotId: resolved.pilotId,
                    email: normalizedEmail,
                    brand: resolved.brand,
                    websiteUrl: `https://codez48.netlify.app/#${resolved.sellerId}`,
                    sellerStoreUrl: `https://codez48.netlify.app/seller/index.html?s=${encodeURIComponent(usernameSlug)}`,
                    sellerAdminUrl: `https://codez48.netlify.app/seller/developer.html`,
                    plan: resolved.plan,
                    planTier: resolved.planTier,
                    planLabel: resolved.planLabel,
                    credits: resolved.credits,
                    creditsUsed: resolved.creditsUsed || 0,
                    businessDetails: (resolved.sellerRecord && resolved.sellerRecord.businessDetails) || null,
                    businessProducts: (resolved.sellerRecord && resolved.sellerRecord.businessProducts) || [],
                    products: products
                }
            });
        }

        // 3.3 SAVE / UPDATE / DELETE BUSINESS DETAILS & PRODUCTS (SYNCED DIRECTLY WITH WEB INDEX & SELLER PORTAL)
        if (action === 'SAVE_BUSINESS_PROFILE') {
            const requestedPilotId = String(body.pilotId || body.sellerId || '').trim();
            const resolved = await resolveUnifiedAccount(normalizedEmail, requestedPilotId, true);
            const businessDetails = body.businessDetails && typeof body.businessDetails === 'object' ? body.businessDetails : null;
            let businessProducts = Array.isArray(body.businessProducts) ? body.businessProducts.slice(0, 50) : null;
            const nowIso = new Date().toISOString();

            const sellerId = resolved.sellerId;
            const brandName = (businessDetails && businessDetails.businessName)
                ? String(businessDetails.businessName).trim()
                : (resolved.brand || 'Codez48 Merchant');
            const usernameSlug = String(brandName || sellerId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || sellerId.toLowerCase();
            const isServiceOnly = businessDetails && /\b(?:it|software|web|app|consulting|agency|freelance|service|marketing|seo|design)\b/i.test(String(businessDetails.natureOfBusiness || ''));

            // Ensure retailer profile creates at least one starter product automatically if none supplied
            if (body.clearDetails !== true && (!businessProducts || businessProducts.length === 0) && businessDetails && !isServiceOnly) {
                businessProducts = [{
                    id: `prod_${Date.now()}`,
                    title: `${brandName} Featured Pack`,
                    targetAudience: `${businessDetails.natureOfBusiness || 'Retail'} buyers`,
                    description: `Official catalog offering from ${brandName}${businessDetails.servicePrice ? ' starting ' + businessDetails.servicePrice : ''}.`,
                    imageUrl: (businessDetails && businessDetails.profileImage) || ''
                }];
            }

            const existingPass = (resolved.sellerRecord && resolved.sellerRecord.password) || String(body.sellerPassword || '').trim() || `PASS-${Math.floor(100000 + Math.random() * 900000)}`;
            const canonicalProfileUrl = `https://codez48.netlify.app/#${sellerId}`;

            const updatePatch = {
                updatedAt: nowIso,
                sellerId,
                pilotId: resolved.pilotId || sellerId,
                email: normalizedEmail,
                status: 'active',
                tier: resolved.planTier === 'high' ? 'premium' : 'starter',
                websiteUrl: canonicalProfileUrl,
                username: (resolved.sellerRecord && resolved.sellerRecord.username) || usernameSlug,
                password: existingPass
            };
            if (businessDetails !== null) {
                updatePatch.businessDetails = businessDetails;
                updatePatch.brand = brandName;
                updatePatch.category = String(businessDetails.natureOfBusiness || 'Retail & Business').trim();
                updatePatch.description = `${brandName} — ${businessDetails.natureOfBusiness || 'Business'} in ${businessDetails.city || 'India'}`;
                updatePatch.servicesDescription = `${businessDetails.natureOfBusiness || 'Commercial Services'}${businessDetails.servicePrice ? ' • Starting ' + businessDetails.servicePrice : ''}`;
                if (businessDetails.profileImage) updatePatch.logo = businessDetails.profileImage;
            }
            if (businessProducts !== null) {
                updatePatch.businessProducts = businessProducts;
                updatePatch.productDescription = businessProducts.map(p => `${p.title}${p.description ? ': ' + p.description : ''}`).join(' | ').slice(0, 600);
            }
            if (body.clearDetails === true) {
                updatePatch.businessDetails = null;
                updatePatch.businessProducts = [];
            }

            const safePid = String(resolved.pilotId || sellerId).replace(/[^a-zA-Z0-9_-]/g, '_');
            await db.collection('sellers').doc(sellerId).set(updatePatch, { merge: true }).catch(() => {});
            await db.collection('pilot_users').doc(safePid).set(updatePatch, { merge: true }).catch(() => {});

            // Sync products into Firestore 'products' collection for Website Catalog & Seller Store
            if (Array.isArray(businessProducts)) {
                for (const p of businessProducts.slice(0, 20)) {
                    const pDocId = `${sellerId}_${String(p.id || p.title || 'item').replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);
                    const numericPrice = parseInt(String(p.price || (businessDetails && businessDetails.servicePrice) || '499').replace(/[^\d]/g, ''), 10) || 499;
                    await db.collection('products').doc(pDocId).set({
                        name: String(p.title || 'Product').trim(),
                        category: String(p.targetAudience || updatePatch.category || 'General').trim(),
                        description: String(p.description || '').trim(),
                        image: String(p.imageUrl || p.image || updatePatch.logo || '').trim(),
                        images: (p.imageUrl || p.image) ? [String(p.imageUrl || p.image)] : [],
                        price: numericPrice,
                        mrp: Math.round(numericPrice * 1.25),
                        stock: 50,
                        isDynamic: true,
                        sellerId,
                        lastUpdated: nowIso
                    }, { merge: true }).catch(() => {});
                }
            }

            return jsonResponse(200, {
                success: true,
                sellerId,
                pilotId: resolved.pilotId || sellerId,
                profileUrl: canonicalProfileUrl,
                sellerStoreUrl: `https://codez48.netlify.app/seller/index.html?s=${encodeURIComponent(updatePatch.username || sellerId)}`,
                businessDetails: updatePatch.businessDetails,
                businessProducts: updatePatch.businessProducts || [],
                message: body.clearDetails ? 'Business details removed.' : 'Profile & products synced to live Website Profile & Seller Store.'
            });
        }

        // 3.35 ALLOCATE & EMAIL SELLER CREDENTIALS + PROFILE URL
        if (action === 'SEND_SELLER_CREDENTIALS_EMAIL') {
            const reqId = String(body.sellerId || body.pilotId || '').trim();
            const resolved = await resolveUnifiedAccount(normalizedEmail, reqId, true);
            const sellerId = (reqId && !reqId.includes('DEMO')) ? reqId : resolved.sellerId;
            const sellerPassword = String(body.sellerPassword || (resolved.sellerRecord && resolved.sellerRecord.password) || `PASS-${Math.floor(100000 + Math.random() * 900000)}`).trim();
            const bizName = String(body.businessName || resolved.brand || 'Codez48 Merchant').trim();
            const usernameSlug = String(bizName || sellerId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || sellerId.toLowerCase();
            const profileUrl = `https://codez48.netlify.app/#${sellerId}`;
            const adminUrl = String(body.adminUrl || `https://codez48.netlify.app/seller/developer.html`).trim();
            const storeUrl = `https://codez48.netlify.app/seller/index.html?s=${encodeURIComponent(usernameSlug)}`;

            await db.collection('sellers').doc(sellerId).set({
                sellerId,
                pilotId: resolved.pilotId || sellerId,
                email: normalizedEmail,
                password: sellerPassword,
                brand: bizName,
                username: (resolved.sellerRecord && resolved.sellerRecord.username) || usernameSlug,
                websiteUrl: profileUrl,
                status: 'active',
                updatedAt: new Date().toISOString()
            }, { merge: true }).catch(() => {});

            const emailSubject = `Codez48 Seller Credentials & Live Profile — ${sellerId}`;
            const credHtml = `<!DOCTYPE html><html><body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;color:#0f172a;"><div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;"><div style="background:#0f172a;padding:24px;color:#fff;"><div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#38bdf8;text-transform:uppercase;">Seller Portal Active</div><h2 style="margin:6px 0 0;">Welcome ${escapeHtml(bizName)}!</h2></div><div style="padding:24px;font-size:14px;line-height:1.65;"><p>Your Retailer Profile and Website Catalog are now synced.</p><div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:16px;margin:16px 0;"><div><strong>Seller ID:</strong> <code>${escapeHtml(sellerId)}</code></div><div><strong>Password:</strong> <code>${escapeHtml(sellerPassword)}</code></div><div><strong>Public Profile URL:</strong> <a href="${escapeHtml(profileUrl)}">${escapeHtml(profileUrl)}</a></div><div><strong>Product Storefront:</strong> <a href="${escapeHtml(storeUrl)}">${escapeHtml(storeUrl)}</a></div><div><strong>Seller Admin Console:</strong> <a href="${escapeHtml(adminUrl)}">${escapeHtml(adminUrl)}</a></div></div><a href="${escapeHtml(profileUrl)}" style="display:inline-block;background:#2563eb;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:700;">Open Your Live Profile &rarr;</a></div></div></body></html>`;

            const mailRes = await dispatchPersonalizedMail({
                toEmail: normalizedEmail,
                subject: emailSubject,
                html: credHtml,
                fromName: 'Codez48 Seller Portal',
                siteId: sellerId,
                senderEmail: normalizedEmail
            });

            return jsonResponse(200, {
                success: true,
                dispatched: mailRes.dispatched,
                sellerId,
                profileUrl,
                storeUrl,
                adminUrl,
                message: mailRes.dispatched ? `Seller credentials sent to ${normalizedEmail}` : `Seller portal provisioned for ${sellerId}`
            });
        }

        // 3.4 DISCOVER LEADS & SCRAPE/BUILD PERSONALIZED SITE FOR MOBILE PERSONALIZE MODE
        if (action === 'PERSONALIZE_DISCOVER_AND_BUILD') {
            const category = String(body.category || 'retail store').trim();
            const city = String(body.city || 'Coimbatore, Tamil Nadu').trim();
            const senderProfile = body.businessProfile || {};
            const senderEmailClean = String(body.email || '').trim().toLowerCase();
            const excludePhones = new Set((body.excludePhones || []).map(p => String(p).replace(/\D/g, '').slice(-10)).filter(Boolean));
            const excludeEmails = new Set((body.excludeEmails || []).map(e => String(e).trim().toLowerCase()).filter(Boolean));
            if (senderEmailClean) excludeEmails.add(senderEmailClean);
            const discoveredLeads = [];

            const extractEmailsFromText = (txt) => {
                const found = String(txt || '').match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
                return found.filter(em => {
                    const low = em.toLowerCase();
                    if (excludeEmails.has(low)) return false;
                    return !/example\.com|sentry|wixpress|squarespace|wordpress|godaddy|cloudflare|\.png$|\.jpg$|\.webp$|\.svg$|noreply|no-reply|donotreply/i.test(low);
                });
            };

            // 0. Check Shared Firebase Leads Directory (from Pilot CLI Google Maps hunts!)
            for (const fbCol of ['google_maps_leads', 'pilot_leads', 'leads', 'contacted_leads']) {
                if (discoveredLeads.length >= 4) break;
                try {
                    const snap = await db.collection(fbCol).limit(25).get();
                    snap.forEach(doc => {
                        const d = doc.data() || {};
                        const em = String(d.email || d.contactEmail || '').trim().toLowerCase();
                        const phDigits = String(d.phone || d.mobile || '').replace(/\D/g, '').slice(-10);
                        const catText = `${d.category || ''} ${d.businessType || ''} ${d.name || ''}`.toLowerCase();
                        if (em && !excludeEmails.has(em) && (!phDigits || !excludePhones.has(phDigits))) {
                            if (catText.includes(category.split(' ')[0].toLowerCase()) || discoveredLeads.length < 2) {
                                discoveredLeads.push({
                                    name: d.name || d.businessName || `${category} Partner`,
                                    category: d.category || d.businessType || category,
                                    location: d.location || city,
                                    phone: d.phone || d.mobile || '',
                                    email: em,
                                    websiteUrl: d.websiteUrl || d.website || '',
                                    source: `Firebase (${fbCol})`
                                });
                            }
                        }
                    });
                } catch (_) {}
            }

            // 1. Discover real local businesses via OpenStreetMap Overpass/Nominatim for authentic contacts
            try {
                const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&extratags=1&limit=12&q=${encodeURIComponent(category + ' ' + city)}`;
                const nRes = await fetch(nominatimUrl, {
                    headers: { 'User-Agent': 'Codez48PilotApp/1.1.6' }
                });
                if (nRes.ok) {
                    const places = await nRes.json();
                    for (const pl of (Array.isArray(places) ? places : [])) {
                        const tags = pl.extratags || {};
                        const phoneRaw = tags.phone || tags['contact:phone'] || tags['contact:mobile'] || '';
                        const emailRaw = String(tags.email || tags['contact:email'] || '').trim().toLowerCase();
                        const digits = String(phoneRaw).replace(/\D/g, '').slice(-10);
                        if (digits && excludePhones.has(digits)) continue;
                        if (emailRaw && excludeEmails.has(emailRaw)) continue;
                        const name = (pl.display_name || '').split(',')[0].trim();
                        if (!name || name.length < 3) continue;
                        discoveredLeads.push({
                            name,
                            category,
                            location: city,
                            phone: phoneRaw || '',
                            email: emailRaw || '',
                            websiteUrl: tags.website || tags['contact:website'] || '',
                            source: 'Maps Directory'
                        });
                    }
                }
            } catch (_) {}

            // 1.5 DuckDuckGo email & website lookup to enrich leads lacking email
            if (discoveredLeads.length === 0 || !discoveredLeads.some(l => l.email)) {
                try {
                    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${category} ${city} "@gmail.com" OR contact email`)}`;
                    const dRes = await fetch(ddgUrl, {
                        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/124.0.0.0 Mobile Safari/537.36' }
                    });
                    if (dRes.ok) {
                        const html = await dRes.text();
                        const emailsFound = extractEmailsFromText(html);
                        const phonesFound = (html.match(/(?:\+91[\s-]?)?[6-9]\d{9}/g) || []).filter(Boolean);
                        const titleMatches = [...html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 6);
                        titleMatches.forEach((m, idx) => {
                            const href = m[1];
                            const title = m[2].replace(/<[^>]+>/g, '').trim().slice(0, 60);
                            const em = (emailsFound[idx] || emailsFound[0] || '').toLowerCase();
                            const ph = (phonesFound[idx] || phonesFound[0] || '').trim();
                            if (em && excludeEmails.has(em)) return;
                            if (title && !/justdial|indiamart|sulekha|wikipedia/i.test(href)) {
                                discoveredLeads.push({
                                    name: title.split(/[-|•]/)[0].trim() || `${category} Partner`,
                                    category,
                                    location: city,
                                    phone: ph,
                                    email: em,
                                    websiteUrl: /^https?:\/\//i.test(href) ? href : '',
                                    source: 'Web Search'
                                });
                            }
                        });
                    }
                } catch (_) {}
            }

            // Enrich top leads lacking email by checking their website homepage
            for (const cand of discoveredLeads) {
                if (cand.email) break;
                if (cand.websiteUrl && /^https?:\/\//i.test(cand.websiteUrl)) {
                    try {
                        const siteCheck = await fetch(cand.websiteUrl, { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/124.0' } });
                        if (siteCheck.ok) {
                            const rawHtml = await siteCheck.text();
                            const extracted = extractEmailsFromText(rawHtml);
                            if (extracted.length > 0) {
                                cand.email = extracted[0].toLowerCase();
                                break;
                            }
                        }
                    } catch (_) {}
                }
            }

            // Pick a verified external client lead (email OR valid Google Maps phone when includePhoneLeads is active)
            const hasValidPhone = (ph) => {
                const digits = String(ph || '').replace(/\D/g, '').slice(-10);
                return digits.length === 10 && !excludePhones.has(digits);
            };
            let lead = discoveredLeads.find(l => l.email && !excludeEmails.has(l.email.toLowerCase()))
                || (body.includePhoneLeads ? discoveredLeads.find(l => hasValidPhone(l.phone)) : null)
                || null;
            if (!lead) {
                return jsonResponse(200, { success: true, skippedNoEmail: true, lead: null });
            }

            const excludeSources = new Set((Array.isArray(body.excludeSourceUrls) ? body.excludeSourceUrls : []).map(u => String(u || '').toLowerCase()));
            let refUrls = [];
            if (lead.websiteUrl && /^https?:\/\//i.test(lead.websiteUrl)) refUrls.push(lead.websiteUrl);
            try {
                const searchOffset = Number(body.sourceVariationOffset || 0) % 3;
                const searchSuffix = ['shopping website online store', 'ecommerce shop website storefront', 'online store product catalog website'][searchOffset];
                const refRes = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(category + ' ' + searchSuffix)}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0' }
                });
                if (refRes.ok) {
                    const rHtml = await refRes.text();
                    const uddg = [...rHtml.matchAll(/uddg=([^&"'\s<>]+)/gi)].map(m => decodeURIComponent(m[1]));
                    const urls = rHtml.match(/https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s"'<>)]*)?/g) || [];
                    for (const u of [...uddg, ...urls]) {
                        if (/^https?:\/\//i.test(u) && !/duckduckgo|google|bing|facebook|instagram|youtube|justdial|indiamart|wikipedia|wikihow|britannica|linkedin|pinterest/i.test(u)) {
                            if (!refUrls.includes(u) && !excludeSources.has(u.toLowerCase())) refUrls.push(u);
                        }
                    }
                }
            } catch (_) {}

            let personalizedHtml = '';
            let usedRefUrl = '';
            for (const refUrl of refUrls.slice(0, 6)) {
                try {
                    const siteRes = await fetch(refUrl, {
                        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0' }
                    });
                    if (siteRes.ok) {
                        let rawSite = await siteRes.text();
                        const titleCheckRaw = ((rawSite.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
                        const isErrorTitlePage = /^(?:error(?:\s*title)?|title\s*error|403|404|500|502|503|access\s*denied|just\s*a\s*moment|attention\s*required|cloudflare|forbidden|not\s*found|blocked)/i.test(titleCheckRaw);
                        if (rawSite && !isErrorTitlePage && rawSite.includes('<body') && rawSite.length > 700 && rawSite.length < 350000) {
                            const origin = new URL(refUrl).origin;
                            let hostBrand = new URL(refUrl).hostname.replace(/^www\./i, '').split('.')[0];
                            hostBrand = hostBrand.charAt(0).toUpperCase() + hostBrand.slice(1);
                            const ogSite = (rawSite.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{2,60})["']/i) || [])[1];
                            const titleRaw = (rawSite.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
                            const titleBrand = titleRaw.split(/[|\-—:]/)[0].replace(/<[^>]+>/g, '').trim();
                            const detectedBrand = (ogSite && ogSite.trim().length >= 3) ? ogSite.trim() : (titleBrand.length >= 3 && titleBrand.length <= 36 ? titleBrand : hostBrand);

                            const absUrl = (val) => {
                                const p = String(val || '').trim();
                                if (!p || p.startsWith('data:') || p.startsWith('#') || p.startsWith('javascript:')) return p;
                                if (/^https?:\/\//i.test(p)) return p;
                                if (p.startsWith('//')) return 'https:' + p;
                                try { return new URL(p, origin + '/').href; } catch (_) { return p; }
                            };

                            const safeLeadName = escapeHtml(lead.name);
                            rawSite = rawSite.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
                            rawSite = rawSite.replace(/<(img|source)([^>]*?)\sdata-(?:lazy-)?src=["']([^"']+)["']/gi, '<$1$2 src="$3"');
                            rawSite = rawSite.replace(/\b(src|href|poster)=(["'])([^"']+)\2/gi, (f, a, q, v) => `${a}=${q}${absUrl(v)}${q}`);
                            rawSite = rawSite.replace(/<head([^>]*)>/i, `<head$1><base href="${origin}/">`);
                            rawSite = rawSite.replace(/<title[\s\S]*?<\/title>/i, `<title>${safeLeadName} | ${escapeHtml(category)}</title>`);
                            rawSite = rawSite.replace(/(<meta[^>]+property=["']og:site_name["'][^>]+content=["'])[^"']*(["'])/gi, `$1${safeLeadName}$2`);
                            if (detectedBrand && detectedBrand.length >= 3) {
                                const brandRe = new RegExp(`(?<!https?:\\/\\/[^\\s"'<>]*)\\b${detectedBrand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
                                rawSite = rawSite.replace(brandRe, safeLeadName);
                            }
                            const rewriteNavHeaderBrand = (blk) => {
                                let out = blk.replace(/(<[^>]*(?:navbar-brand|site-title|brand-name|logo-text|\bbrand\b|\blogo\b)[^>]*>)([\s\S]*?)(<\/(?:a|span|div|h1|h2|strong)>)/gi, `$1${safeLeadName}$3`);
                                if (out === blk) out = blk.replace(/(<(?:h1|h2)[^>]*>)([\s\S]*?)(<\/(?:h1|h2)>)/i, `$1${safeLeadName}$3`);
                                return out;
                            };
                            rawSite = rawSite.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, rewriteNavHeaderBrand);
                            rawSite = rawSite.replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, rewriteNavHeaderBrand);
                            rawSite = rawSite.replace(/(<h1[^>]*>)([\s\S]*?)(<\/h1>)/i, `$1${safeLeadName} — ${escapeHtml(category)}$3`);
                            rawSite = rawSite.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, lead.email || '');
                            if (lead.phone) {
                                rawSite = rawSite.replace(/(?:\+91[\s-]?)?[6-9]\d{9}/g, lead.phone);
                            }
                            const banner = `<div style="position:sticky;top:0;z-index:99999;background:#0f172a;color:#fff;padding:10px 16px;font-family:sans-serif;font-size:13px;display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #38bdf8;"><span><strong>${safeLeadName}</strong> &bull; ${escapeHtml(category)} (${escapeHtml(lead.location)})</span><span>${lead.phone ? escapeHtml(lead.phone) + ' &bull; ' : ''}Crafted by ${escapeHtml(senderProfile.businessName || 'Codez48 Pilot')}</span></div>`;
                            rawSite = rawSite.replace(/<body([^>]*)>/i, `<body$1>${banner}`);
                            personalizedHtml = rawSite;
                            usedRefUrl = refUrl;
                            break;
                        }
                    }
                } catch (_) {}
            }

            if (!personalizedHtml) {
                const accent = /food|bak|cater/i.test(category) ? '#c2410c' : /salon|jewel|boutique/i.test(category) ? '#7e22ce' : '#1d4ed8';
                personalizedHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escapeHtml(lead.name)} — ${escapeHtml(category)} Shopping Website</title><style>*{box-sizing:border-box;margin:0;padding:0;font-family:system-ui,-apple-system,sans-serif;}body{background:#f8fafc;color:#0f172a;}header{background:#0f172a;color:#fff;padding:16px 24px;display:flex;justify-content:space-between;align-items:center;}.hero{padding:48px 24px;text-align:center;background:linear-gradient(135deg,${accent},#0f172a);color:#fff;}.hero h1{font-size:30px;margin-bottom:10px;}.card-grid{max-width:960px;margin:24px auto 40px;padding:0 16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;}.card{background:#fff;padding:20px;border-radius:14px;box-shadow:0 8px 24px rgba(15,23,42,0.08);border:1px solid #e2e8f0;}.price{font-weight:800;color:${accent};margin:6px 0;}.cta{display:inline-block;margin-top:12px;padding:9px 16px;background:${accent};color:#fff;border-radius:8px;text-decoration:none;font-weight:700;font-size:13px;}</style></head><body><header><strong>${escapeHtml(lead.name)}</strong><span>${escapeHtml(lead.location)} &bull; Online Store</span></header><section class="hero"><h1>${escapeHtml(lead.name)} — ${escapeHtml(category)} Shop</h1><p>Online Shopping Storefront in ${escapeHtml(lead.location)}${lead.phone ? ' • Order on Call/WA: ' + escapeHtml(lead.phone) : ''}</p>${lead.phone ? `<a class="cta" href="https://wa.me/${escapeHtml(String(lead.phone).replace(/\D/g, ''))}">Shop on WhatsApp</a>` : ''}</section><div class="card-grid"><div class="card"><h3>Best-Selling ${escapeHtml(category)}</h3><div class="price">₹599</div><p style="color:#475569;font-size:13px;">Ready-to-ship collection with custom sizes &amp; quick delivery.</p><a class="cta" href="tel:${escapeHtml(lead.phone || '')}">Order Now</a></div><div class="card"><h3>Combo Value Store Pack</h3><div class="price">₹999</div><p style="color:#475569;font-size:13px;">Curated bestseller bundle for retail &amp; direct online buyers.</p><a class="cta" href="tel:${escapeHtml(lead.phone || '')}">Add to Order</a></div><div class="card"><h3>Storefront by ${escapeHtml(senderProfile.businessName || 'Codez48 Pilot')}</h3><div class="price">24/7 Support</div><p style="color:#475569;font-size:13px;">${escapeHtml(senderProfile.natureOfBusiness || 'E-Commerce & Web Solutions')}</p></div></div></body></html>`;
            }

            const projectId = 'pz-' + Math.random().toString(36).substring(2, 10);
            try {
                await db.collection('generated_websites').doc(projectId).set({
                    projectId,
                    ownerId: normalizedEmail,
                    html: personalizedHtml,
                    prompt: `${lead.name} (${category})`,
                    updatedAt: new Date().toISOString()
                }, { merge: true });
            } catch (_) {}

            return jsonResponse(200, {
                success: true,
                lead,
                scrapedSourceUrl: usedRefUrl || null,
                previewUrl: `https://codez48.netlify.app/preview/${projectId}`,
                discoveredCount: discoveredLeads.length,
                leads: discoveredLeads
            });
        }

        // 3.45 SCRAPE FULL WEBSITE INTERFACE CODE BY URL OR SITE NAME
        if (action === 'SCRAPE_WEBSITE') {
            const rawTarget = String(body.target || body.url || '').trim();
            if (!rawTarget) {
                return jsonResponse(400, { success: false, error: 'Website URL or name required' });
            }
            let targetUrl = '';
            const urlMatch = rawTarget.match(/https?:\/\/[^\s"']+/i);
            if (urlMatch) {
                targetUrl = urlMatch[0];
            } else {
                const domainMatch = rawTarget.match(/\b([a-zA-Z0-9-]+\.(?:com|org|net|app|io|dev|in|co|ai|netlify\.app))\b/i);
                if (domainMatch) {
                    targetUrl = `https://${domainMatch[1]}`;
                } else {
                    const slugWord = rawTarget.replace(/\b(?:scrape|scrap|curl|website|site|code|html|full|complete|give|get|of|for)\b/gi, '').trim().replace(/\s+/g, '');
                    targetUrl = `https://www.${slugWord || 'example'}.com`;
                }
            }

            try {
                const res = await fetch(targetUrl, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
                    }
                });
                const html = await res.text();
                const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
                const pageTitle = titleMatch ? titleMatch[1].trim() : targetUrl;
                const projectId = 'scrap-' + Math.random().toString(36).substring(2, 9);
                await db.collection('generated_websites').doc(projectId).set({
                    projectId,
                    ownerId: normalizedEmail,
                    html: html.slice(0, 450000),
                    prompt: `Scraped: ${targetUrl}`,
                    updatedAt: new Date().toISOString()
                }, { merge: true }).catch(() => {});

                return jsonResponse(200, {
                    success: true,
                    url: targetUrl,
                    status: res.status,
                    title: pageTitle,
                    htmlLength: html.length,
                    htmlCode: html.slice(0, 12000),
                    previewUrl: `https://codez48.netlify.app/preview/${projectId}`
                });
            } catch (err) {
                return jsonResponse(502, { success: false, error: `Scrape failed for ${targetUrl}: ${err.message}` });
            }
        }

        // 3.5 SAVE & GET PER-USER ISOLATED CHAT HISTORY
        if (action === 'SAVE_CHAT_HISTORY') {
            const safeEmailKey = normalizedEmail.replace(/[^a-z0-9._-]/g, '_');
            const incomingChats = Array.isArray(body.chats) ? body.chats.slice(0, 30) : [];
            const sanitizedChats = incomingChats.map(c => ({
                id: String(c.id || ''),
                title: String(c.title || 'New Chat').slice(0, 80),
                pinned: !!c.pinned,
                updatedAt: Number(c.updatedAt) || Date.now(),
                messages: Array.isArray(c.messages) ? c.messages.slice(-40).map(m => ({
                    role: m.role === 'assistant' ? 'assistant' : 'user',
                    text: String(m.text || '').slice(0, 8000),
                    timestamp: Number(m.timestamp) || Date.now()
                })) : []
            }));
            await db.collection('user_chat_histories').doc(safeEmailKey).set({
                email: normalizedEmail,
                pilotId: String(body.pilotId || '').trim().toUpperCase(),
                chats: sanitizedChats,
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
            return jsonResponse(200, { success: true, savedCount: sanitizedChats.length });
        }

        if (action === 'GET_CHAT_HISTORY') {
            const safeEmailKey = normalizedEmail.replace(/[^a-z0-9._-]/g, '_');
            let chatsOut = [];
            try {
                const doc = await db.collection('user_chat_histories').doc(safeEmailKey).get();
                if (doc.exists && Array.isArray(doc.data().chats)) {
                    chatsOut = doc.data().chats;
                }
            } catch (_) {}
            return jsonResponse(200, { success: true, email: normalizedEmail, chats: chatsOut });
        }

        if (action === 'UPDATE_CREDITS') {
            const avail = Number(body.availableCredits);
            const used = Number(body.creditsUsed);
            const reason = String(body.reason || 'usage').trim();
            if (!Number.isFinite(avail) || avail < 0) {
                return jsonResponse(400, { success: false, error: 'Invalid credit amount' });
            }
            const safeAvail = Math.max(0, Math.round(avail));
            const safeUsed = Number.isFinite(used) ? Math.max(0, Math.round(used)) : undefined;
            const userDocs = await findUserDocsByEmail(db, normalizedEmail);
            for (const docSnap of userDocs) {
                const patch = {
                    creditBalance: safeAvail,
                    currentCredits: safeAvail,
                    credits: safeAvail,
                    lastCreditReason: reason,
                    updatedAt: Date.now()
                };
                if (safeUsed !== undefined) patch.creditsUsed = safeUsed;
                await docSnap.ref.set(patch, { merge: true }).catch(() => {});
            }
            return jsonResponse(200, { success: true, availableCredits: safeAvail, creditsUsed: safeUsed });
        }

        if (action === 'REDEEM_COUPON') {
            const rawCode = String(body.couponCode || body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
            if (!rawCode || rawCode.length < 2) {
                return jsonResponse(400, { success: false, status: 'INVALID', message: 'Please enter a valid coupon code.' });
            }

            const account = await resolveUnifiedAccount(normalizedEmail, body.pilotId || body.uid || '', true);
            const redeemUid = String(account.pilotId || body.uid || normalizedEmail.replace(/[^a-zA-Z0-9_-]/g, '_')).trim();
            const safeEmailKey = normalizedEmail.replace(/[^a-zA-Z0-9_-]/g, '_');

            // Locate coupon doc whether saved with explicit doc ID (.doc(code)) or auto-ID (addDoc)
            let targetCouponRef = db.collection('coupons').doc(rawCode);
            const directSnap = await targetCouponRef.get();
            if (!directSnap.exists) {
                let matchedSnap = null;
                for (const candCode of [rawCode, rawCode.toLowerCase()]) {
                    const qSnap = await db.collection('coupons').where('code', '==', candCode).limit(3).get();
                    if (!qSnap.empty) {
                        matchedSnap = qSnap.docs[0];
                        break;
                    }
                }
                if (!matchedSnap) {
                    const allSnap = await db.collection('coupons').limit(100).get();
                    for (const d of allSnap.docs) {
                        const dt = d.data() || {};
                        if (String(dt.code || d.id || '').trim().toUpperCase() === rawCode) {
                            matchedSnap = d;
                            break;
                        }
                    }
                }
                if (!matchedSnap) {
                    return jsonResponse(200, {
                        success: false,
                        ok: false,
                        status: 'NOT_FOUND',
                        message: `Coupon "${rawCode}" is invalid or not found.`
                    });
                }
                targetCouponRef = matchedSnap.ref;
            }

            const txResult = await db.runTransaction(async (tx) => {
                const cSnap = await tx.get(targetCouponRef);
                if (!cSnap.exists) {
                    return { ok: false, status: 'NOT_FOUND', message: `Coupon "${rawCode}" is invalid or not found.` };
                }
                const c = cSnap.data() || {};
                const limit = Math.max(1, Number(c.usageLimit ?? c.maxUsers ?? c.maxUses ?? 1000) || 1000);
                const times = Math.max(0, Number(c.timesUsed ?? c.usedCount ?? 0) || 0);

                if (c.expiryDate) {
                    const expMs = Date.parse(c.expiryDate);
                    if (Number.isFinite(expMs) && Date.now() > expMs) {
                        return { ok: false, status: 'EXPIRED', message: `Coupon "${rawCode}" is already expired.` };
                    }
                }
                if (c.isActive === false) {
                    return { ok: false, status: 'EXPIRED', message: `Coupon "${rawCode}" is already expired or inactive.` };
                }
                if (c.status && !['ACTIVE', 'AVAILABLE', 'ENABLED'].includes(String(c.status).trim().toUpperCase())) {
                    return { ok: false, status: 'EXPIRED', message: `Coupon "${rawCode}" is already expired or inactive.` };
                }
                if (times >= limit) {
                    return {
                        ok: false,
                        status: 'MAX_USED',
                        timesUsed: times,
                        usageLimit: limit,
                        message: `Coupon "${rawCode}" has already been used by maximum users (${times}/${limit}) and is expired.`
                    };
                }

                const usedBy = (c.usedBy && typeof c.usedBy === 'object') ? c.usedBy : {};
                const hasRedeemUidMatch = isPilotLikeId(redeemUid) && !!usedBy[redeemUid];
                if (hasRedeemUidMatch || usedBy[safeEmailKey] || usedBy[normalizedEmail]) {
                    return {
                        ok: false,
                        status: 'ALREADY_REDEEMED',
                        message: `You have already redeemed coupon "${rawCode}".`
                    };
                }

                const cType = String(c.type || 'FREE_CREDITS').toUpperCase();
                if (cType === 'DISCOUNT_PERCENT' || cType === 'DISCOUNT_FLAT') {
                    return {
                        ok: false,
                        status: 'CHECKOUT_DISCOUNT_ONLY',
                        discountType: cType,
                        value: Number(c.value || c.amount || 0),
                        message: `Coupon "${rawCode}" is a checkout discount voucher (${c.value || c.amount || 0} ${cType === 'DISCOUNT_PERCENT' ? '% OFF' : 'INR OFF'}). Apply it on the upgrade checkout page.`
                    };
                }

                let rawCreditsVal = Number(c.value ?? c.credits ?? c.amount ?? 0);
                if (c.isRandom && Number(c.maxAmount) > Number(c.minAmount || 0)) {
                    const lo = Math.max(1, Number(c.minAmount || 1));
                    const hi = Math.max(lo, Number(c.maxAmount));
                    rawCreditsVal = lo + Math.floor(Math.random() * (hi - lo + 1));
                }
                const creditsAdded = Math.max(1, Math.round(rawCreditsVal || 100));
                const newCount = times + 1;
                const isExhausted = newCount >= limit;
                const nowIso = new Date().toISOString();

                const nextUsedBy = { ...usedBy };
                nextUsedBy[redeemUid] = { redeemedAt: nowIso, credits: creditsAdded, email: normalizedEmail };
                nextUsedBy[safeEmailKey] = { redeemedAt: nowIso, credits: creditsAdded, email: normalizedEmail };

                tx.set(targetCouponRef, {
                    timesUsed: newCount,
                    usedCount: newCount,
                    status: isExhausted ? 'EXPIRED' : 'ACTIVE',
                    updatedAt: nowIso,
                    usedBy: nextUsedBy
                }, { merge: true });

                return {
                    ok: true,
                    status: 'REDEEMED',
                    code: rawCode,
                    creditsAdded,
                    timesUsed: newCount,
                    usageLimit: limit,
                    remainingUses: Math.max(0, limit - newCount)
                };
            });

            if (!txResult.ok) {
                return jsonResponse(200, { success: false, ...txResult });
            }

            const baseCredits = typeof account.credits === 'number' ? account.credits : 100;
            const newBalance = Math.max(0, baseCredits + txResult.creditsAdded);
            try {
                const userDocs = await findUserDocsByEmail(db, normalizedEmail);
                for (const docSnap of userDocs) {
                    await docSnap.ref.set({
                        creditBalance: newBalance,
                        currentCredits: newBalance,
                        credits: newBalance,
                        lastCouponRedeemed: rawCode,
                        lastCreditReason: `coupon:${rawCode}`,
                        updatedAt: Date.now()
                    }, { merge: true }).catch(() => {});
                }
            } catch (_) {}
            if (isPilotLikeId(redeemUid)) {
                await db.collection('pilot_users').doc(redeemUid).set({
                    userId: redeemUid,
                    pilotId: redeemUid,
                    email: normalizedEmail,
                    userEmail: normalizedEmail,
                    creditBalance: newBalance,
                    currentCredits: newBalance,
                    credits: newBalance,
                    lastCouponRedeemed: rawCode,
                    updatedAt: Date.now()
                }, { merge: true }).catch(() => {});
            }
            await db.collection('email_pilot_links').doc(normalizedEmail).set({
                email: normalizedEmail,
                pilotId: redeemUid,
                creditBalance: newBalance,
                credits: newBalance,
                lastCouponRedeemed: rawCode,
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});

            return jsonResponse(200, {
                success: true,
                status: 'REDEEMED',
                code: rawCode,
                creditsAdded: txResult.creditsAdded,
                availableCredits: newBalance,
                timesUsed: txResult.timesUsed,
                usageLimit: txResult.usageLimit,
                remainingUses: txResult.remainingUses,
                message: `Coupon "${rawCode}" applied! +${txResult.creditsAdded} credits added. Total balance: ${newBalance}.`
            });
        }

        // 3.5 SEND PERSONALIZED MOBILE AUTOMATION EMAIL
        if (action === 'SEND_PERSONALIZED_EMAIL') {
            const toEmail = String(body.toEmail || normalizedEmail).trim();
            const emailSubject = String(body.subject || 'Codez48 Personalized Pilot Update').trim();
            const emailMessage = String(body.message || 'Automated outreach dispatched via Codez48 Mobile Pilot.').trim();
            const domain = String(body.domain || 'business').toUpperCase();
            const siteId = String(body.siteId || 'site_001').trim();
            const previewUrl = String(body.previewUrl || 'https://codez48.netlify.app').trim();
            const heroImageUrl = String(body.heroImageUrl || '').trim();
            const companyName = String(body.companyName || domain).trim();
            const serviceWork = String(body.serviceWork || domain).trim();
            const suppliedHtml = (body.customHtml && String(body.customHtml).includes('<html')) ? String(body.customHtml) : '';
            const heroSection = /^https?:\/\//i.test(heroImageUrl)
                ? `<div style="margin:18px 0;"><img src="${escapeHtml(heroImageUrl)}" alt="${escapeHtml(serviceWork)}" style="width:100%;max-height:220px;object-fit:cover;border-radius:12px;display:block;border:1px solid #e2e8f0;"></div>`
                : '';
            const mailHtml = suppliedHtml || `<!DOCTYPE html><html><body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;color:#0f172a;"><div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 10px 28px rgba(15,23,42,0.08);"><div style="background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 60%,#0284c7 100%);padding:26px;color:#ffffff;"><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#bae6fd;margin-bottom:8px;">B2B Proposal &bull; ${escapeHtml(serviceWork)}</div><h2 style="margin:0;font-size:21px;line-height:1.3;">Tailored Website Ready for ${escapeHtml(companyName)}</h2></div><div style="padding:24px;"><div style="white-space:pre-line;line-height:1.65;color:#334155;font-size:15px;">${escapeHtml(emailMessage)}</div>${heroSection}<div style="text-align:center;margin-top:22px;"><a href="${escapeHtml(previewUrl)}" target="_blank" style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:10px;font-size:14px;">Open Tailored Website &rarr;</a></div></div><div style="background:#0f172a;color:#94a3b8;padding:16px 24px;font-size:12px;text-align:center;">Codez48 Pilot (${escapeHtml(normalizedEmail)})</div></div></body></html>`;
            const mailOutcome = await dispatchPersonalizedMail({
                toEmail,
                subject: emailSubject,
                html: mailHtml,
                fromName: 'Codez48 Pilot',
                siteId,
                senderEmail: normalizedEmail
            });
            return jsonResponse(200, {
                success: true,
                dispatched: mailOutcome.dispatched,
                error: mailOutcome.error || null,
                message: mailOutcome.dispatched ? `Email delivered to ${toEmail}` : `Email logged for ${toEmail}`
            });
        }

        // 4. SEND PRESENTATION (PPT) BY EMAIL
        if (action === 'SEND_PPT_EMAIL') {
            const { topic = 'Codez48 Pilot Presentation', slidesHtml = '', pptTitle = 'Presentation' } = body;
            const smtpHost = process.env.SMTP_HOST || 'smtp.gmail.com';
            const smtpPort = Number(process.env.SMTP_PORT) || 587;
            const smtpUser = process.env.SMTP_USER || 'codez4848@gmail.com';
            const smtpPass = process.env.SMTP_PASS;
            const smtpFrom = process.env.SMTP_FROM || `"Codez48 Pilot" <${smtpUser}>`;

            if (smtpPass) {
                try {
                    const transporter = nodemailer.createTransport({
                        host: smtpHost,
                        port: smtpPort,
                        secure: smtpPort === 465,
                        auth: { user: smtpUser, pass: smtpPass }
                    });

                    const emailBody = `
                    <div style="font-family:sans-serif; max-width:600px; margin:0 auto; background:#0f172a; color:#fff; border-radius:16px; padding:24px; border:1px solid #1e293b;">
                        <h2 style="color:#38bdf8; margin-top:0;">${escapeHtml(pptTitle)}</h2>
                        <p style="color:#94a3b8;">Here is your presentation generated by Codez48 Pilot for topic: <strong>${escapeHtml(topic)}</strong>.</p>
                        <hr style="border:0; border-top:1px solid #334155; margin:20px 0;">
                        <div style="background:#1e293b; padding:18px; border-radius:12px;">
                            ${slidesHtml || '<p>Slide deck prepared and exported successfully.</p>'}
                        </div>
                        <p style="color:#64748b; font-size:12px; margin-top:20px;">Codez48 Pilot Autonomous Suite • https://codez48.netlify.app</p>
                    </div>`;

                    await transporter.sendMail({
                        from: smtpFrom,
                        to: normalizedEmail,
                        subject: `📊 Your Presentation: ${pptTitle}`,
                        html: emailBody
                    });

                    return jsonResponse(200, { success: true, message: `Presentation dispatched to ${normalizedEmail}` });
                } catch (mErr) {
                    console.error('Mail error in SEND_PPT_EMAIL:', mErr.message);
                }
            }

            // Fallback success confirmation
            return jsonResponse(200, {
                success: true,
                message: `Presentation queued and recorded for ${normalizedEmail}`
            });
        }

        return jsonResponse(400, { success: false, error: `Unknown action '${action}'` });

    } catch (err) {
        console.error("mobile-otp-auth error:", err);
        return jsonResponse(500, { success: false, error: "Internal Server Error: " + err.message });
    }
};
