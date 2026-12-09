// TauriTavern compatibility for SceneBook.
//
// TauriTavern runs SillyTavern without its Node server, so the SceneBook server
// plugin (/api/plugins/autopic2/*) cannot run there. Inside TauriTavern only,
// this module answers those requests from the page, following the plugin's rules:
//   - NovelAI is called directly (it allows cross-origin requests),
//   - pictures are saved through /api/images/upload into user/images/autopic2,
//   - job records, reference records and vibe encodings live in TauriTavern's
//     extension store (kept in the data folder and included in its backups),
//   - Vertex analysis goes through TauriTavern's own chat-completion backend,
//     so Vertex keys never leave the app.
// The plugin's safety rules are kept: the job is recorded before the paid request,
// nothing is retried automatically, one generation at a time, 60 s cooldown after 429.
// Outside TauriTavern this module does nothing.

import { MODELS, REFERENCE_BUCKETS, referenceCaption, buildPayload, normalizeScene, validateConfig, normalizeEdit, applyEdit } from '../plugin/core.mjs';

const PREFIX = '/api/plugins/autopic2/';
const SERVER_VERSION = '0.5.3';
const NAMESPACE = 'scenebook';
const IMAGE_FOLDER = 'autopic2';
const TIMEOUT_MS = 180000;
const LOCAL_KEYS = ['scenebook_tauri_novelai_key', 'autopic_tauri_novelai_key'];
const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

let baseFetch = null;
let active = null;          // { id } or { referenceId } while a generation/deletion runs
let cooldownUntil = 0;

class ApiError extends Error {
    constructor(status, message, code = 'REQUEST_FAILED') { super(message); this.status = status; this.code = code; }
}

export function isTauriTavern() {
    return Boolean(globalThis.__TAURITAVERN_HOST__);
}

// ── fetch layer ──────────────────────────────────────────────────────────────

function installSceneBookTauriCompat() {
    if (!isTauriTavern() || baseFetch) return;
    baseFetch = window.fetch.bind(window);
    window.fetch = async function sceneBookTauriLayer(input, init = {}) {
        const url = sameOriginUrl(input);
        if (url && url.pathname.startsWith(PREFIX)) {
            const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
            return handle(url.pathname.slice(PREFIX.length), method, parseBody(init), init?.signal);
        }
        return baseFetch(input, init);
    };
}

function sameOriginUrl(input) {
    try {
        const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
        return url.origin === window.location.origin ? url : null;
    } catch {
        return null;
    }
}

function parseBody(init) {
    try { return typeof init?.body === 'string' ? JSON.parse(init.body) : undefined; } catch { return undefined; }
}

function json(value, status = 200) {
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

async function handle(route, method, body, signal) {
    try {
        if (method === 'GET' && route === 'health') return json(await health());
        if (method === 'GET' && route === 'jobs') return json({ jobs: await listJobs() });
        if (method === 'GET' && route === 'references') return json({ references: await listReferences() });
        if (method === 'GET' && route === 'account') return json(await account());
        if (method === 'POST' && route === 'vertex') return json(await vertex(body, signal));
        if (method === 'POST' && route === 'review') return json(await review(body?.id, body?.review));
        if (method === 'POST' && route === 'references') return json(await saveReference(body));
        if (method === 'POST' && route === 'references/variant') return json(await saveReferenceVariant(body));
        if (method === 'POST' && route === 'references/delete') return json(await deleteReference(body?.id));
        if (method === 'POST' && route === 'generate') return json(await generate(body, signal));
        throw new ApiError(404, `TauriTavern에서 지원하지 않는 씬북 경로입니다: ${method} ${route}`, 'NOT_FOUND');
    } catch (e) {
        if (e?.name === 'AbortError') throw e;
        const known = e instanceof ApiError;
        if (!known) console.error('[SceneBook TauriTavern]', e);
        return json({ error: known ? e.message : '요청 처리에 실패했습니다. TauriTavern 저장소와 연결을 확인하세요.', code: e?.code ?? 'SERVER_ERROR' }, known ? e.status : 500);
    }
}

// ── storage ──────────────────────────────────────────────────────────────────

async function store() {
    await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
    const api = window.__TAURITAVERN__?.api?.extension?.store;
    if (!api) throw new ApiError(500, 'TauriTavern 확장 저장소를 찾을 수 없습니다. TauriTavern을 최신 버전으로 업데이트하세요.', 'USER_DIRECTORIES');
    return api;
}

async function getRecord(table, key) {
    const result = await (await store()).tryGetJson({ namespace: NAMESPACE, table, key });
    return result.found ? result.value : null;
}

async function putRecord(table, key, value) {
    await (await store()).setJson({ namespace: NAMESPACE, table, key, value });
}

async function allRecords(table) {
    const s = await store();
    const keys = await s.listKeys({ namespace: NAMESPACE, table }).catch(() => []);
    const values = await Promise.all(keys.map(key => s.tryGetJson({ namespace: NAMESPACE, table, key }).then(r => (r.found ? r.value : null)).catch(() => null)));
    return values.filter(Boolean);
}

const imagePath = id => `user/images/${IMAGE_FOLDER}/${id}.png`;
const imageUrl = id => `/${imagePath(id)}`;

async function uploadImage(id, base64) {
    const response = await baseFetch('/api/images/upload', {
        method: 'POST',
        headers: requestHeaders(),
        body: JSON.stringify({ image: base64, format: 'png', ch_name: IMAGE_FOLDER, filename: id }),
    });
    if (!response.ok) throw new Error(`이미지 저장 실패 (${response.status})`);
    const data = await response.json();
    if (data?.path && `/${String(data.path).replace(/^\/+/, '')}` !== imageUrl(id)) throw new Error('이미지 저장 경로가 예상과 다릅니다.');
}

async function readImage(url) {
    const response = await baseFetch(url, { cache: 'no-store' }).catch(() => null);
    if (!response?.ok) return null;
    return new Uint8Array(await response.arrayBuffer());
}

function requestHeaders() {
    const headers = globalThis.SillyTavern?.getContext?.()?.getRequestHeaders?.();
    return headers || { 'Content-Type': 'application/json' };
}

// ── bytes ────────────────────────────────────────────────────────────────────

function u32(bytes, offset) {
    return ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];
}

function ascii(bytes, start, end) {
    return String.fromCharCode(...bytes.subarray(start, end));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const hasPngSignature = bytes => bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);

/** Same check as the plugin: IHDR first, at least one IDAT, IEND exactly at the end. */
function completePng(bytes) {
    if (!bytes || bytes.length < 45 || bytes.length > 32 * 1024 * 1024 || !hasPngSignature(bytes)) return false;
    let offset = 8, header = false, data = false;
    while (offset + 12 <= bytes.length) {
        const length = u32(bytes, offset), kind = ascii(bytes, offset + 4, offset + 8);
        if (offset + 12 + length > bytes.length) return false;
        if (!header) { if (kind !== 'IHDR' || length !== 13 || !u32(bytes, offset + 8) || !u32(bytes, offset + 12)) return false; header = true; }
        if (kind === 'IDAT') data = true;
        if (kind === 'IEND') return length === 0 && data && offset + 12 === bytes.length;
        offset += length + 12;
    }
    return false;
}

function base64ToBytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Same as the plugin: sha256 of plain JSON.stringify. */
const fingerprintOf = value => sha256Hex(JSON.stringify(value));

function validatePng(data, { bucket = false } = {}) {
    if (typeof data !== 'string' || data.length > 9000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('PNG 이미지 형식을 확인하세요.');
    const bytes = base64ToBytes(data);
    if (bytes.length < 24 || !hasPngSignature(bytes)) throw new Error('PNG 파일이 아닙니다.');
    const width = u32(bytes, 16), height = u32(bytes, 20);
    if (width < 1 || height < 1 || width * height > 2200000) throw new Error('레퍼런스 이미지는 220만 픽셀 이하여야 합니다.');
    if (bucket && !REFERENCE_BUCKETS.some(([w, h]) => w === width && h === height)) throw new Error('V5용 참조 이미지 크기가 올바르지 않습니다. 확장을 새로고침한 뒤 다시 등록하세요.');
    return { bytes, width, height };
}

// ── NovelAI key ──────────────────────────────────────────────────────────────

const MISSING_KEY = 'NovelAI 키를 읽을 수 없습니다. TauriTavern 설정에서 "Allow Keys Exposure"를 켜고 앱을 재시작하세요.';

async function readNovelKey() {
    try {
        const response = await baseFetch('/api/secrets/find', { method: 'POST', headers: requestHeaders(), body: JSON.stringify({ key: 'api_key_novel' }) });
        if (response.ok) {
            const data = await response.json();
            if (data?.value) return String(data.value);
        }
    } catch { /* fall back to a key entered for AutoPic on this device */ }
    for (const name of LOCAL_KEYS) {
        try { const value = localStorage.getItem(name); if (value) return value; } catch { /* storage unavailable */ }
    }
    return '';
}

async function novelKeySaved() {
    try {
        const response = await baseFetch('/api/secrets/read', { method: 'POST', headers: requestHeaders(), body: '{}' });
        const state = response.ok ? await response.json() : {};
        const entry = state?.api_key_novel;
        if (Array.isArray(entry) ? entry.length > 0 : !!entry) return true;
    } catch { /* fall through */ }
    return !!(await readNovelKey());
}

// ── routes ───────────────────────────────────────────────────────────────────

async function health() {
    await store();
    return { version: SERVER_VERSION, models: MODELS, hasKey: await novelKeySaved() };
}

async function listJobs() {
    const records = await allRecords('jobs');
    for (const r of records) {
        if (r.status === 'running' && active?.id !== r.id) r.status = 'uncertain';
        if (r.status === 'uncertain') {
            const image = await readImage(imageUrl(r.id));
            if (image && completePng(image)) {
                r.status = 'done'; r.url = imageUrl(r.id);
                await putRecord('jobs', r.id, r);
            }
        }
    }
    return records.sort((a, b) => b.created - a.created).slice(0, 100);
}

async function review(id, value) {
    if (!ID_PATTERN.test(String(id)) || !value || typeof value.summary !== 'string' || value.summary.length > 4000 || !Array.isArray(value.issues) || value.issues.length > 20 || value.issues.some(x => typeof x !== 'string' || x.length > 1000)) {
        throw new ApiError(400, '검수 결과 형식을 확인하세요.');
    }
    const record = await getRecord('jobs', id);
    if (!record) throw new ApiError(404, '작업 기록을 찾을 수 없습니다.');
    if (record.status !== 'done') throw new ApiError(409, '완성된 이미지만 검수할 수 있습니다.');
    record.review = { summary: value.summary, issues: value.issues, created: Date.now() };
    await putRecord('jobs', id, record);
    return record;
}

async function account() {
    const key = await readNovelKey();
    if (!key) throw new ApiError(401, MISSING_KEY);
    const response = await baseFetch('https://image.novelai.net/user/subscription', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new ApiError(502, 'NovelAI 계정 상태를 조회할 수 없습니다.');
    const data = await response.json();
    return { active: data.active, tier: data.tier, trainingStepsLeft: data.trainingStepsLeft, usage: data.usage };
}

// References

async function listReferences() {
    return (await allRecords('references')).filter(r => ID_PATTERN.test(String(r?.id)));
}

async function saveReference(input) {
    let image, v5;
    try {
        image = validatePng(input?.image);
        v5 = input?.bucket === undefined ? null : validatePng(input.bucket, { bucket: true });
    } catch (e) { throw new ApiError(400, e.message, 'INVALID_REFERENCE'); }
    const id = crypto.randomUUID();
    const label = String(input?.label ?? '레퍼런스').slice(0, 100);
    const record = { id, label, width: image.width, height: image.height, url: imageUrl(id), ...(v5 ? { v5: { width: v5.width, height: v5.height } } : {}) };
    await uploadImage(id, input.image);
    if (v5) await (await store()).setBlob({ namespace: NAMESPACE, table: 'refv5', key: `${id}.png`, data: v5.bytes });
    await putRecord('references', id, record);
    return record;
}

async function saveReferenceVariant(input) {
    const id = input?.id;
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new ApiError(400, '잘못된 참조 이미지 ID입니다.', 'INVALID_REFERENCE');
    let v5;
    try { v5 = validatePng(input?.bucket, { bucket: true }); } catch (e) { throw new ApiError(400, e.message, 'INVALID_REFERENCE'); }
    const record = await getRecord('references', id);
    if (!record) throw new ApiError(400, '삭제되었거나 없는 참조 이미지입니다.', 'INVALID_REFERENCE');
    if (record.id !== id) throw new ApiError(400, '참조 이미지 등록 정보를 확인하세요.', 'INVALID_REFERENCE');
    await (await store()).setBlob({ namespace: NAMESPACE, table: 'refv5', key: `${id}.png`, data: v5.bytes });
    record.v5 = { width: v5.width, height: v5.height };
    await putRecord('references', id, record);
    return record;
}

async function deleteReference(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new ApiError(400, '잘못된 참조 이미지 ID입니다.', 'INVALID_REFERENCE');
    if (active) throw new ApiError(409, '이미지 생성 중에는 참조를 삭제할 수 없습니다. 완료 후 다시 시도하세요.', 'BUSY');
    active = { referenceId: id };
    try {
        const record = await getRecord('references', id);
        if (!record) return { id, deleted: false };
        // Only an uploaded reference record authorizes deleting a PNG; generated pictures share the folder.
        if (record.id !== id || record.url !== imageUrl(id)) throw new Error('참조 이미지 등록 정보를 확인하세요.');
        const response = await baseFetch('/api/images/delete', { method: 'POST', headers: requestHeaders(), body: JSON.stringify({ path: imagePath(id) }) });
        if (!response.ok && response.status !== 404) throw new Error(`이미지 삭제 실패 (${response.status})`);
        const s = await store();
        await s.deleteBlob({ namespace: NAMESPACE, table: 'refv5', key: `${id}.png` }).catch(() => {});
        await s.deleteJson({ namespace: NAMESPACE, table: 'references', key: id });
        return { id, deleted: true };
    } catch (e) {
        if (e instanceof ApiError) throw e;
        throw new ApiError(500, '참조 이미지를 삭제하지 못했습니다. 잠시 후 다시 시도하세요.', 'REFERENCE_DELETE_FAILED');
    } finally {
        active = null;
    }
}

const refuse = (message, code) => Object.assign(new Error(message), { code });

async function applyReferences(payload, config, key, signal) {
    const support = MODELS[config.model].references;
    const s = await store();
    // Resolve every input before any paid encoding request.
    const inputs = await Promise.all((config.references ?? []).map(async ref => {
        if (!ID_PATTERN.test(ref.id)) throw new Error('잘못된 레퍼런스 ID입니다.');
        const metadata = await getRecord('references', ref.id);
        if (!metadata) throw refuse('삭제되었거나 없는 참조 이미지입니다. 참조 설정을 확인하세요.', 'REFERENCE_NOT_FOUND');
        const v5 = ref.kind === 'precise' && support.bucket;
        if (v5 && !metadata.v5) throw refuse('V5용으로 준비되지 않은 참조 이미지입니다. 씬북의 참조 탭을 한 번 열면 자동으로 준비합니다.', 'REFERENCE_NOT_READY');
        if (ref.kind === 'precise' && !v5 && ![[1024, 1536], [1536, 1024], [1472, 1472]].some(([w, h]) => w === metadata.width && h === metadata.height)) {
            throw refuse('Precise Reference를 허용된 캔버스 크기로 다시 등록하세요.', 'REFERENCE_INVALID');
        }
        let bytes;
        if (v5) {
            const blob = await s.getBlob({ namespace: NAMESPACE, table: 'refv5', key: `${ref.id}.png` }).catch(() => null);
            bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : null;
        } else {
            bytes = await readImage(imageUrl(ref.id));
        }
        if (!bytes) throw refuse('삭제되었거나 없는 참조 이미지입니다. 참조 설정을 확인하세요.', 'REFERENCE_NOT_FOUND');
        return { ref, image: bytesToBase64(bytes) };
    }));
    const p = payload.parameters;
    for (const { ref, image } of inputs) {
        if (ref.kind === 'precise') {
            const caption = { base_caption: referenceCaption(ref, config.model), char_captions: [] };
            (p.director_reference_images ??= []).push(image);
            (p.director_reference_descriptions ??= []).push(support.bucket ? { caption, legacy_uc: false } : { caption, use_coords: false, use_order: false, legacy_uc: false });
            (p.director_reference_strength_values ??= []).push(ref.strength);
            (p.director_reference_secondary_strength_values ??= []).push(support.fidelity ? 1 - ref.fidelity : 0);
            (p.director_reference_information_extracted ??= []).push(1);
        } else {
            const digest = await sha256Hex(`${config.model}:${ref.id}:${ref.information}`);
            let encoded = await getRecord('vibes', digest);
            if (typeof encoded !== 'string' || !encoded) {
                const result = await baseFetch('https://image.novelai.net/ai/encode-vibe', {
                    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
                    body: JSON.stringify({ image, model: config.model, informationExtracted: ref.information }), signal,
                });
                if (!result.ok) throw new Error(`Vibe 인코딩 실패 (${result.status}). 레퍼런스를 누락한 채 생성하지 않았습니다.`);
                const data = new Uint8Array(await result.arrayBuffer());
                if (data.byteLength > 16000000) throw new Error('Vibe 응답이 너무 큽니다.');
                encoded = bytesToBase64(data);
                await putRecord('vibes', digest, encoded);
            }
            (p.reference_image_multiple ??= []).push(encoded);
            (p.reference_information_extracted_multiple ??= []).push(ref.information);
            (p.reference_strength_multiple ??= []).push(ref.strength);
        }
    }
}

// Generation

async function extractPngFromZip(buffer) {
    const zip = new Uint8Array(buffer);
    if (hasPngSignature(zip)) return zip;
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let eocd = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
        if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    const count = view.getUint16(eocd + 10, true);
    let ptr = view.getUint32(eocd + 16, true);
    for (let n = 0; n < count; n++) {
        if (view.getUint32(ptr, true) !== 0x02014b50) return null;
        const method = view.getUint16(ptr + 10, true);
        let size = view.getUint32(ptr + 20, true);
        const nameLen = view.getUint16(ptr + 28, true), extraLen = view.getUint16(ptr + 30, true), commentLen = view.getUint16(ptr + 32, true);
        const local = view.getUint32(ptr + 42, true);
        const name = new TextDecoder().decode(zip.subarray(ptr + 46, ptr + 46 + nameLen));
        if (size === 0xffffffff) size = zip64Size(view, ptr + 46 + nameLen, extraLen, view.getUint32(ptr + 24, true) === 0xffffffff);
        ptr += 46 + nameLen + extraLen + commentLen;
        if (!name.toLowerCase().endsWith('.png')) continue;
        if (view.getUint32(local, true) !== 0x04034b50) return null;
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = zip.subarray(start, size === null ? zip.length : start + size);
        if (method === 0) return data;
        if (method === 8) {
            const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return new Uint8Array(await new Response(stream).arrayBuffer());
        }
        throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    return null;
}

function zip64Size(view, start, length, hasUncompressed) {
    for (let p = start; p + 4 <= start + length;) {
        const id = view.getUint16(p, true), len = view.getUint16(p + 2, true);
        if (id === 0x0001) return Number(view.getBigUint64(p + 4 + (hasUncompressed ? 8 : 0), true));
        p += 4 + len;
    }
    return null;
}

const NAI_MESSAGES = {
    400: 'NovelAI가 생성 설정을 거부했습니다.',
    401: 'NovelAI 키를 확인하세요.',
    402: 'Anlas 또는 생성 한도가 부족합니다.',
    403: '계정의 모델 사용 권한을 확인하세요.',
    429: 'NovelAI 요청 한도입니다. 최소 60초 후 다시 시도하세요.',
};

async function generate(input, outerSignal) {
    const key = await readNovelKey();
    if (!key) throw new ApiError(401, MISSING_KEY, 'NO_KEY');
    if (!ID_PATTERN.test(String(input?.id))) throw new ApiError(400, '올바른 작업 ID가 필요합니다.');
    let config, scene, edit;
    try {
        config = validateConfig(input.config);
        scene = normalizeScene(input.scene, config.model);
        edit = normalizeEdit(input.edit);
        if (edit && config.references.length) throw new Error('참조 이미지를 켠 채로는 그림을 손볼 수 없습니다. 참조 없이 다시 시도하세요.');
        buildPayload(scene, config, 0);
    } catch (e) { throw new ApiError(400, e.message, 'INVALID_INPUT'); }

    // Acquire before any await so two tabs/clicks cannot overlap.
    if (active) throw new ApiError(409, '다른 이미지가 생성 중입니다. 완료 후 다시 시도하세요.', 'BUSY');
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    active = { id: input.id, controller };
    let record;
    try {
        const fingerprint = await fingerprintOf({ config, scene, ...(edit ? { edit: { ...edit, mask: edit.mask ? await fingerprintOf(edit.mask) : '' } } : {}) });
        const previous = await getRecord('jobs', input.id);
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new ApiError(409, '같은 작업 ID로 다른 요청을 보낼 수 없습니다.', 'ID_CONFLICT');
            if (previous.status === 'done') return previous;
            throw new ApiError(409, '이미 접수된 작업입니다. 복구함을 확인하세요. 새 생성은 새 작업으로 시작해야 합니다.', 'ALREADY_SUBMITTED');
        }
        if (cooldownUntil > Date.now()) throw new ApiError(429, 'NovelAI 요청 제한 대기 중입니다. 잠시 후 다시 시도하세요.', 'COOLDOWN');

        let source = '';
        if (edit) {
            const bytes = await readImage(imageUrl(edit.source));
            if (!bytes || !completePng(bytes)) throw new ApiError(400, '손볼 그림 파일을 찾을 수 없습니다.', 'EDIT_SOURCE');
            if (u32(bytes, 16) !== config.width || u32(bytes, 20) !== config.height) throw new ApiError(400, '손볼 그림의 크기가 설정과 맞지 않습니다.', 'EDIT_SIZE');
            if (edit.mask) {
                const mask = base64ToBytes(edit.mask);
                if (!completePng(mask) || u32(mask, 16) !== config.width || u32(mask, 20) !== config.height) throw new ApiError(400, '인페인트 마스크가 그림과 맞지 않습니다.', 'EDIT_MASK');
            }
            source = bytesToBase64(bytes);
        }

        const seed = config.seed === -1 ? crypto.getRandomValues(new Uint32Array(1))[0] : config.seed;
        const payload = buildPayload(scene, config, seed);
        if (edit) applyEdit(payload, edit, source, seed);
        record = { id: input.id, fingerprint, status: 'running', created: Date.now(), scene, config, seed, ...(edit ? { edit: { mode: edit.mode, source: edit.source, strength: edit.strength, noise: edit.noise } } : {}) };
        // Persist intent BEFORE the paid request. A reload never silently replays it.
        await putRecord('jobs', input.id, record);

        outerSignal?.addEventListener?.('abort', forwardAbort, { once: true });
        const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            if (config.references.length) {
                try { await applyReferences(payload, config, key, controller.signal); }
                catch (error) {
                    if (['REFERENCE_NOT_FOUND', 'REFERENCE_NOT_READY', 'REFERENCE_INVALID'].includes(error.code)) throw new ApiError(400, error.message, error.code);
                    throw error;
                }
            }
            const response = await baseFetch('https://image.novelai.net/ai/generate-image', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
                body: JSON.stringify(payload), signal: controller.signal,
            });
            if (!response.ok) {
                if (response.status === 429) cooldownUntil = Date.now() + 60000;
                throw new ApiError(response.status >= 500 ? 502 : response.status, NAI_MESSAGES[response.status] ?? 'NovelAI 생성에 실패했습니다. 복구함을 확인하세요.', `NAI_${response.status}`);
            }
            const archive = await response.arrayBuffer();
            if (archive.byteLength > 32 * 1024 * 1024) throw new Error('이미지 응답 크기가 너무 큽니다.');
            const png = await extractPngFromZip(archive);
            if (!png || !completePng(png)) throw new Error('유효한 PNG가 반환되지 않았습니다.');
            await uploadImage(input.id, bytesToBase64(png));
            record = { ...record, status: 'done', url: imageUrl(input.id), finished: Date.now() };
            await putRecord('jobs', input.id, record);
            return record;
        } finally {
            clearTimeout(timeout);
            outerSignal?.removeEventListener?.('abort', forwardAbort);
        }
    } catch (error) {
        if (record) {
            // A lost connection/timeout can still have consumed credits. Never auto-retry.
            const uncertain = !(error instanceof ApiError) || error.status >= 500;
            record = { ...record, status: uncertain ? 'uncertain' : 'failed', error: error instanceof ApiError ? error.message : '결과를 확인할 수 없습니다. 자동 재시도하지 않았습니다.', finished: Date.now() };
            await putRecord('jobs', input.id, record).catch(() => {});
        }
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, '생성 결과를 확인할 수 없습니다. 복구함에서 확인하세요. 중복 결제를 막기 위해 자동 재시도하지 않습니다.', 'UNCERTAIN');
    } finally {
        active = null;
    }
}

// Vertex analysis through TauriTavern's chat-completion backend

const identifier = (value, name) => {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(value)) throw new ApiError(400, `${name} 설정을 확인하세요.`, 'VERTEX_REQUEST');
    return value;
};

async function vertex(input, outerSignal) {
    const model = identifier(input?.model, 'Vertex 모델');
    const region = identifier(input.vertexai_region || 'us-central1', 'Vertex 리전');
    if (!/^[a-z0-9-]+$/.test(region)) throw new ApiError(400, 'Vertex 리전 설정을 확인하세요.', 'VERTEX_REQUEST');
    if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 60 || JSON.stringify(input.messages).length > 24000000) throw new ApiError(400, '분석 메시지 형식을 확인하세요.', 'VERTEX_REQUEST');
    if (!Number.isInteger(input.max_tokens) || input.max_tokens < 1 || input.max_tokens > 65536) throw new ApiError(400, '분석 응답 길이를 확인하세요.', 'VERTEX_REQUEST');
    if (input.reverse_proxy || input.proxy_password) throw new ApiError(400, '프록시 연결은 SillyTavern 연결 프로필을 사용하세요.', 'VERTEX_REQUEST');
    const mode = input.vertexai_auth_mode ?? 'express';
    if (!['express', 'full'].includes(mode)) throw new ApiError(400, 'Vertex 인증 방식을 확인하세요.', 'VERTEX_REQUEST');
    if (input.vertexai_express_project_id) identifier(input.vertexai_express_project_id, 'Vertex 프로젝트');

    const body = {
        chat_completion_source: 'vertexai',
        model,
        messages: input.messages,
        max_tokens: input.max_tokens,
        stream: false,
        vertexai_auth_mode: mode,
        vertexai_region: region,
        vertexai_express_project_id: input.vertexai_express_project_id || '',
        ...(input.secret_id ? { secret_id: input.secret_id } : {}),
        ...(input.temperature !== undefined && input.temperature !== null ? { temperature: input.temperature } : {}),
        ...(input.top_p !== undefined && input.top_p !== null ? { top_p: input.top_p } : {}),
        ...(input.top_k !== undefined && input.top_k !== null && Number(input.top_k) !== 0 ? { top_k: input.top_k } : {}),
        ...(input.reasoning_effort ? { reasoning_effort: input.reasoning_effort } : {}),
        use_sysprompt: input.use_sysprompt !== false,
        ...(input.custom_prompt_post_processing ? { custom_prompt_post_processing: input.custom_prompt_post_processing } : {}),
    };
    const signal = outerSignal ? AbortSignal.any([outerSignal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000);
    let response;
    try {
        response = await baseFetch('/api/backends/chat-completions/generate', { method: 'POST', headers: requestHeaders(), body: JSON.stringify(body), signal });
    } catch (e) {
        if (outerSignal?.aborted) throw e;
        if (e?.name === 'AbortError' || e?.name === 'TimeoutError') throw new ApiError(504, 'Vertex 분석이 중단되었거나 응답 시간이 초과됐습니다. 자동 재시도하지 않았습니다.', 'VERTEX_TIMEOUT');
        throw e;
    }
    const raw = await response.text();
    let data;
    try { data = JSON.parse(raw); } catch { data = null; }
    const apiError = data?.error?.message || (typeof data?.error === 'string' ? data.error : '');
    if (!response.ok || apiError) {
        const status = response.ok ? 502 : response.status;
        throw new ApiError(status >= 500 ? 502 : status, `Vertex ${mode === 'full' ? 'Full' : 'Express'} 요청 실패 (${response.status}). ${apiError || '선택한 키의 모델 권한·리전·프로젝트를 확인하세요.'}`, 'VERTEX_API');
    }
    const candidate = data?.candidates?.[0];
    const finish = candidate?.finishReason || data?.choices?.[0]?.finish_reason;
    if (finish === 'MAX_TOKENS' || finish === 'length') throw new ApiError(400, 'Vertex 응답이 길이 제한으로 잘렸습니다. 분석 장면 수를 줄이거나 프롬프트를 간결하게 조정하세요.', 'VERTEX_OUTPUT');
    const content = data?.choices?.[0]?.message?.content
        ?? candidate?.content?.parts?.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('')
        ?? '';
    if (!content) throw new ApiError(400, 'Vertex가 분석 텍스트를 반환하지 않았습니다. 연결 프로필과 모델 응답을 확인하세요.', 'VERTEX_OUTPUT');
    return { content };
}

installSceneBookTauriCompat();
