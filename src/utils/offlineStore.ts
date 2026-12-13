import {
  Aeronave,
  AnexoComponente,
  Caderneta,
  Cliente,
  ComponenteControlado,
  HistoricoVoo,
  InspecaoPeriodica,
  RevisaoLaudo,
  UsuarioPiloto,
} from '../types';
import { getRequiredPorteFilesForAircraft } from './porteObrigatorio';

export interface PendingVoo extends HistoricoVoo {
  pendingSync: true;
  queuedAt: string;
  syncError?: string;
}

export interface AircraftDetailSnapshot {
  componentes: ComponenteControlado[];
  inspecoes: InspecaoPeriodica[];
  voos: HistoricoVoo[];
  revisoes: RevisaoLaudo[];
  cadernetas?: Caderneta[];
  updatedAt: string;
}

export interface OfflineFileRecord {
  url: string;
  aeronaveId: string;
  nome: string;
  mimeType: string;
  size: number;
  blob: Blob;
  cachedAt: string;
}

export interface AircraftOfflineSyncMeta {
  aeronaveId: string;
  lastSyncAt: string;
  totalRequiredDocs: number;
  cachedDocs: number;
  totalBytes: number;
  failedUrls: string[];
}

export interface SyncResult {
  syncedCount: number;
  remainingCount: number;
  lastError: string | null;
}

export interface OfflinePackageProgress {
  phase: 'metadata' | 'files' | 'done';
  completed: number;
  total: number;
  currentFileName?: string;
}

export const OFFLINE_EVENTS = {
  PENDING_CHANGED: 'loggy:pending-changed',
  SYNC_COMPLETE: 'loggy:sync-complete',
  FILES_UPDATED: 'loggy:offline-files-updated',
} as const;

const DB_NAME = 'loggy_offline_db';
const DB_VERSION = 2;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_PENDING_VOOS = 'pending_voos';
const STORE_OFFLINE_FILES = 'offline_files';

let syncInFlight: Promise<SyncResult> | null = null;
const packageSyncInFlight = new Map<string, Promise<AircraftOfflineSyncMeta>>();

function openOfflineDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível neste navegador.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_PENDING_VOOS)) {
        db.createObjectStore(STORE_PENDING_VOOS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_OFFLINE_FILES)) {
        const filesStore = db.createObjectStore(STORE_OFFLINE_FILES, { keyPath: 'url' });
        filesStore.createIndex('by_aeronaveId', 'aeronaveId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Erro ao abrir IndexedDB'));
  });
}

async function putSnapshot<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      const store = tx.objectStore(STORE_SNAPSHOTS);
      store.put({ key, value, updatedAt: new Date().toISOString() });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch (err) {
    console.warn('Falha ao salvar cache offline:', key, err);
  }
}

async function getSnapshot<T>(key: string): Promise<T | null> {
  try {
    const db = await openOfflineDB();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const store = tx.objectStore(STORE_SNAPSHOTS);
      const req = store.get(key);
      req.onsuccess = () => {
        db.close();
        resolve(req.result ? (req.result.value as T) : null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return null;
  }
}

export async function saveClientesCache(clientes: Cliente[]): Promise<void> {
  await putSnapshot('clientes', clientes);
}

export async function getClientesCache(): Promise<Cliente[]> {
  return (await getSnapshot<Cliente[]>('clientes')) || [];
}

export async function saveAeronavesCache(aeronaves: Aeronave[]): Promise<void> {
  await putSnapshot('aeronaves', aeronaves);
}

export async function getAeronavesCache(): Promise<Aeronave[]> {
  return (await getSnapshot<Aeronave[]>('aeronaves')) || [];
}

export async function saveAeronaveDetailCache(
  aeronaveId: string,
  detail: Omit<AircraftDetailSnapshot, 'updatedAt'>
): Promise<void> {
  await putSnapshot<AircraftDetailSnapshot>(`detail_${aeronaveId}`, {
    ...detail,
    updatedAt: new Date().toISOString(),
  });
}

export async function getAeronaveDetailCache(
  aeronaveId: string
): Promise<AircraftDetailSnapshot | null> {
  return await getSnapshot<AircraftDetailSnapshot>(`detail_${aeronaveId}`);
}

export async function saveAircraftSyncMeta(meta: AircraftOfflineSyncMeta): Promise<void> {
  await putSnapshot<AircraftOfflineSyncMeta>(`sync_meta_${meta.aeronaveId}`, meta);
}

export async function getAircraftSyncMeta(
  aeronaveId: string
): Promise<AircraftOfflineSyncMeta | null> {
  return await getSnapshot<AircraftOfflineSyncMeta>(`sync_meta_${aeronaveId}`);
}

function emitEvent(name: string, detail?: unknown) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
}

// --- ARMAZENAMENTO DE ARQUIVOS (PDF / IMAGENS) NO INDEXEDDB ---

export async function saveOfflineFile(record: OfflineFileRecord): Promise<void> {
  const db = await openOfflineDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE_FILES, 'readwrite');
    tx.objectStore(STORE_OFFLINE_FILES).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
  emitEvent(OFFLINE_EVENTS.FILES_UPDATED, { aeronaveId: record.aeronaveId, url: record.url });
}

export async function getOfflineFile(url: string): Promise<OfflineFileRecord | null> {
  try {
    const db = await openOfflineDB();
    return await new Promise<OfflineFileRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_OFFLINE_FILES, 'readonly');
      const req = tx.objectStore(STORE_OFFLINE_FILES).get(url);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as OfflineFileRecord) || null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return null;
  }
}

export async function getOfflineFilesByAircraft(
  aeronaveId: string
): Promise<OfflineFileRecord[]> {
  try {
    const db = await openOfflineDB();
    return await new Promise<OfflineFileRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_OFFLINE_FILES, 'readonly');
      const store = tx.objectStore(STORE_OFFLINE_FILES);
      const index = store.index('by_aeronaveId');
      const req = index.getAll(aeronaveId);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as OfflineFileRecord[]) || []);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return [];
  }
}

export async function deleteOfflineFile(url: string): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OFFLINE_FILES, 'readwrite');
      tx.objectStore(STORE_OFFLINE_FILES).delete(url);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // ignore
  }
}

export async function clearUnusedAircraftFiles(
  aeronaveId: string,
  keepUrls: Set<string>
): Promise<void> {
  const existing = await getOfflineFilesByAircraft(aeronaveId);
  for (const item of existing) {
    if (!keepUrls.has(item.url)) {
      await deleteOfflineFile(item.url);
    }
  }
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64 = ''] = dataUrl.split(',');
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch?.[1] || 'application/pdf';
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export async function downloadAndCacheOfflineFile(
  url: string,
  aeronaveId: string,
  nome: string,
  forceRefresh = false
): Promise<OfflineFileRecord> {
  if (!forceRefresh) {
    const existing = await getOfflineFile(url);
    if (existing && existing.blob && existing.blob.size > 0) {
      return existing;
    }
  }

  if (url.startsWith('data:')) {
    const blob = dataUrlToBlob(url);
    const record: OfflineFileRecord = {
      url,
      aeronaveId,
      nome,
      mimeType: blob.type || 'application/pdf',
      size: blob.size,
      blob,
      cachedAt: new Date().toISOString(),
    };
    await saveOfflineFile(record);
    return record;
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Erro HTTP ${response.status} ao baixar ${nome}`);
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error(`Resposta HTML inválida recebida para ${nome}`);
  }

  const blob = await response.blob();
  if (blob.size === 0) {
    throw new Error(`Arquivo ${nome} vazio.`);
  }

  const inferredMime =
    blob.type ||
    contentType ||
    (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(nome) ? 'image/jpeg' : 'application/pdf');

  const record: OfflineFileRecord = {
    url,
    aeronaveId,
    nome,
    mimeType: inferredMime,
    size: blob.size,
    blob,
    cachedAt: new Date().toISOString(),
  };

  await saveOfflineFile(record);
  return record;
}

export interface ResolvedAnexoPreview {
  objectUrl: string;
  blob: Blob;
  revoke: () => void;
  cachedOffline: boolean;
  sizeBytes?: number;
}

export async function resolveAnexoObjectUrl(
  anexo: AnexoComponente,
  aeronaveId: string
): Promise<ResolvedAnexoPreview> {
  const url = anexo.dados;
  if (!url) {
    throw new Error('Documento sem arquivo anexado.');
  }

  // 1. Verifica primeiro no IndexedDB
  const cached = await getOfflineFile(url);
  if (cached && cached.blob && cached.blob.size > 0) {
    const objectUrl = URL.createObjectURL(cached.blob);
    return {
      objectUrl,
      blob: cached.blob,
      revoke: () => URL.revokeObjectURL(objectUrl),
      cachedOffline: true,
      sizeBytes: cached.size,
    };
  }

  // 2. Se for data URL direto
  if (url.startsWith('data:')) {
    const blob = dataUrlToBlob(url);
    const objectUrl = URL.createObjectURL(blob);
    return {
      objectUrl,
      blob,
      revoke: () => URL.revokeObjectURL(objectUrl),
      cachedOffline: true,
      sizeBytes: blob.size,
    };
  }

  // 3. Caso não esteja em cache, tenta baixar se estiver online (ou via cache SW)
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error(
      'Este documento ainda não foi baixado no aparelho. Conecte-se à internet e toque em "Baixar Tudo para Offline".'
    );
  }

  const downloaded = await downloadAndCacheOfflineFile(url, aeronaveId, anexo.nome, true);
  const objectUrl = URL.createObjectURL(downloaded.blob);
  return {
    objectUrl,
    blob: downloaded.blob,
    revoke: () => URL.revokeObjectURL(objectUrl),
    cachedOffline: true,
    sizeBytes: downloaded.size,
  };
}

export async function syncAircraftOfflinePackage(
  aeronaveId: string,
  options?: {
    forceRefreshFiles?: boolean;
    onProgress?: (progress: OfflinePackageProgress) => void;
  }
): Promise<AircraftOfflineSyncMeta> {
  const existingFlight = packageSyncInFlight.get(aeronaveId);
  if (existingFlight && !options?.forceRefreshFiles) {
    return existingFlight;
  }

  const run = (async (): Promise<AircraftOfflineSyncMeta> => {
    options?.onProgress?.({ phase: 'metadata', completed: 0, total: 1 });

    let detail = await getAeronaveDetailCache(aeronaveId);

    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const [compRes, inspRes, voosRes, revRes, cadRes] = await Promise.all([
          fetch(`/api/componentes?aeronaveId=${aeronaveId}`),
          fetch(`/api/inspecoes-periodicas?aeronaveId=${aeronaveId}`),
          fetch(`/api/historico?aeronaveId=${aeronaveId}`),
          fetch(`/api/revisoes?aeronaveId=${aeronaveId}`),
          fetch(`/api/cadernetas?aeronaveId=${aeronaveId}`),
        ]);
        const isJsonOk = (res: Response) =>
          res.ok &&
          (res.headers.get('content-type') || '').toLowerCase().includes('application/json');

        if (isJsonOk(compRes) && isJsonOk(inspRes) && isJsonOk(voosRes) && isJsonOk(revRes)) {
          const [componentes, inspecoes, voos, revisoes] = await Promise.all([
            compRes.json(),
            inspRes.json(),
            voosRes.json(),
            revRes.json(),
          ]);
          const cadernetas = isJsonOk(cadRes) ? await cadRes.json() : [];
          await saveAeronaveDetailCache(aeronaveId, {
            componentes,
            inspecoes,
            voos,
            revisoes,
            cadernetas,
          });
          detail = {
            componentes,
            inspecoes,
            voos,
            revisoes,
            cadernetas,
            updatedAt: new Date().toISOString(),
          };
        }
      } catch (err) {
        console.warn('Falha ao atualizar metadados durante sync offline:', err);
      }
    }

    const requiredFiles = detail
      ? getRequiredPorteFilesForAircraft(
          detail.componentes,
          detail.inspecoes,
          detail.revisoes
        )
      : [];

    const keepUrls = new Set(requiredFiles.map((f) => f.url));
    await clearUnusedAircraftFiles(aeronaveId, keepUrls);

    const total = requiredFiles.length;
    let completed = 0;
    const failedUrls: string[] = [];

    for (const file of requiredFiles) {
      options?.onProgress?.({
        phase: 'files',
        completed,
        total,
        currentFileName: file.nome,
      });

      const alreadyCached = await getOfflineFile(file.url);
      if (
        !options?.forceRefreshFiles &&
        alreadyCached &&
        alreadyCached.blob &&
        alreadyCached.blob.size > 0
      ) {
        completed += 1;
        continue;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        failedUrls.push(file.url);
        completed += 1;
        continue;
      }

      try {
        await downloadAndCacheOfflineFile(
          file.url,
          aeronaveId,
          file.nome,
          Boolean(options?.forceRefreshFiles)
        );
      } catch (err) {
        console.warn('Falha ao baixar documento obrigatório offline:', file.nome, err);
        failedUrls.push(file.url);
      }
      completed += 1;
    }

    const cachedRecords = await getOfflineFilesByAircraft(aeronaveId);
    const cachedSet = new Set(cachedRecords.map((r) => r.url));
    const cachedDocs = requiredFiles.filter((f) => cachedSet.has(f.url)).length;
    const totalBytes = cachedRecords
      .filter((r) => keepUrls.has(r.url))
      .reduce((acc, r) => acc + (r.size || 0), 0);

    const meta: AircraftOfflineSyncMeta = {
      aeronaveId,
      lastSyncAt: new Date().toISOString(),
      totalRequiredDocs: requiredFiles.length,
      cachedDocs,
      totalBytes,
      failedUrls,
    };

    await saveAircraftSyncMeta(meta);
    options?.onProgress?.({ phase: 'done', completed: total, total });
    emitEvent(OFFLINE_EVENTS.FILES_UPDATED, { aeronaveId });
    return meta;
  })();

  packageSyncInFlight.set(aeronaveId, run);
  try {
    return await run;
  } finally {
    packageSyncInFlight.delete(aeronaveId);
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// --- AUTENTICAÇÃO OFFLINE (CREDENCIAIS EM HASH SHA-256) ---

export interface OfflineAuthRecord {
  key: string;
  role: 'admin' | 'cliente' | 'oficina' | 'piloto';
  clienteId?: string;
  identifiers: string[];
  salt: string;
  passwordHash: string;
  user: any;
  pilotoUser?: {
    id: string;
    nome: string;
    email: string;
    canac?: string;
    tipoPrazo?: 'indeterminado' | 'determinado';
    prazoAcesso?: string;
  };
  tipoPrazo?: 'indeterminado' | 'determinado';
  prazoAcesso?: string;
  updatedAt: string;
}

const OFFLINE_AUTH_SNAPSHOT_KEY = 'offline_auth_records';
const OFFLINE_AUTH_LS_KEY = 'loggy_offline_auth_v1';

function sha256FallbackHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H)
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

async function hashOfflinePassword(password: string, salt: string): Promise<string> {
  const payload = `${salt}:${password}`;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(payload)
      );
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below if subtle throws
  }
  return sha256FallbackHex(payload);
}

function generateSalt(): string {
  try {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const arr = new Uint8Array(12);
      crypto.getRandomValues(arr);
      return Array.from(arr)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // ignore
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function getOfflineAuthRecords(): Promise<OfflineAuthRecord[]> {
  const idbList = await getSnapshot<OfflineAuthRecord[]>(OFFLINE_AUTH_SNAPSHOT_KEY);
  if (Array.isArray(idbList) && idbList.length > 0) {
    return idbList;
  }
  try {
    const raw = localStorage.getItem(OFFLINE_AUTH_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

async function setOfflineAuthRecords(records: OfflineAuthRecord[]): Promise<void> {
  await putSnapshot<OfflineAuthRecord[]>(OFFLINE_AUTH_SNAPSHOT_KEY, records);
  try {
    localStorage.setItem(OFFLINE_AUTH_LS_KEY, JSON.stringify(records));
  } catch {
    // ignore localStorage quota errors
  }
}

export async function saveOfflineAuthRecord(params: {
  key: string;
  role: 'admin' | 'cliente' | 'oficina' | 'piloto';
  clienteId?: string;
  identifiers: string[];
  password: string;
  user: any;
  pilotoUser?: {
    id: string;
    nome: string;
    email: string;
    canac?: string;
    tipoPrazo?: 'indeterminado' | 'determinado';
    prazoAcesso?: string;
  };
  tipoPrazo?: 'indeterminado' | 'determinado';
  prazoAcesso?: string;
}): Promise<void> {
  const cleanIdentifiers = Array.from(
    new Set(
      params.identifiers
        .map((id) => String(id || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  if (cleanIdentifiers.length === 0 || !params.password) return;

  const salt = generateSalt();
  const passwordHash = await hashOfflinePassword(params.password, salt);
  const record: OfflineAuthRecord = {
    key: params.key,
    role: params.role,
    clienteId: params.clienteId,
    identifiers: cleanIdentifiers,
    salt,
    passwordHash,
    user: params.user,
    ...(params.pilotoUser ? { pilotoUser: params.pilotoUser } : {}),
    ...(params.tipoPrazo ? { tipoPrazo: params.tipoPrazo } : {}),
    ...(params.prazoAcesso ? { prazoAcesso: params.prazoAcesso } : {}),
    updatedAt: new Date().toISOString(),
  };

  const existing = await getOfflineAuthRecords();
  const next = existing.filter((r) => r.key !== record.key);
  next.push(record);
  await setOfflineAuthRecords(next);
}

export async function syncClientPilotsForOfflineLogin(cliente: Cliente): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  try {
    const res = await fetch(`/api/usuarios-pilotos?clienteId=${encodeURIComponent(cliente.id)}`);
    if (!res.ok) return;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return;
    const pilots: UsuarioPiloto[] = await res.json();
    if (!Array.isArray(pilots)) return;

    const existing = await getOfflineAuthRecords();
    // Remove registros antigos de pilotos deste cliente para refletir exclusões/alterações de senha
    const next = existing.filter(
      (r) => !(r.role === 'piloto' && r.clienteId === cliente.id)
    );

    for (const p of pilots) {
      const identifiers = Array.from(
        new Set(
          [p.canac, p.email]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean)
        )
      );
      if (identifiers.length === 0 || !p.senha) continue;
      const salt = generateSalt();
      const passwordHash = await hashOfflinePassword(p.senha, salt);
      next.push({
        key: `piloto:${p.id}`,
        role: 'piloto',
        clienteId: cliente.id,
        identifiers,
        salt,
        passwordHash,
        user: cliente,
        pilotoUser: {
          id: p.id,
          nome: p.nome,
          email: p.email || '',
          canac: p.canac || '',
          tipoPrazo: p.tipoPrazo,
          prazoAcesso: p.prazoAcesso || '',
        },
        tipoPrazo: p.tipoPrazo,
        prazoAcesso: p.prazoAcesso || '',
        updatedAt: new Date().toISOString(),
      });
    }

    await setOfflineAuthRecords(next);
  } catch {
    // Ignora silenciosamente se ficar offline durante prefetch
  }
}

export async function hasOfflineAuthRecords(onlyPilot = false): Promise<boolean> {
  const records = await getOfflineAuthRecords();
  if (!onlyPilot) return records.length > 0;
  return records.some((r) => r.role === 'piloto');
}

export async function attemptOfflineLogin(
  identifier: string,
  password: string,
  onlyPilot: boolean
): Promise<
  | {
      success: true;
      role: 'admin' | 'cliente' | 'oficina' | 'piloto';
      user: any;
      pilotoUser?: OfflineAuthRecord['pilotoUser'];
    }
  | { success: false; error: string }
> {
  const raw = String(identifier || '').trim();
  const cleanEmail = raw.toLowerCase();
  const normalizedCanac = raw.replace(/\s+/g, '').toLowerCase();

  const records = await getOfflineAuthRecords();
  if (records.length === 0) {
    return {
      success: false,
      error:
        'Sem conexão com a internet. Faça o primeiro acesso conectado à internet neste aparelho para habilitar o login offline.',
    };
  }

  const matchedIdentifierRecords = records.filter(
    (r) =>
      r.identifiers.includes(cleanEmail) || r.identifiers.includes(normalizedCanac)
  );

  if (matchedIdentifierRecords.length === 0) {
    return {
      success: false,
      error:
        'Usuário não encontrado no cache offline deste aparelho. Conecte-se à internet para realizar o primeiro acesso.',
    };
  }

  const passwordMatched: OfflineAuthRecord[] = [];
  for (const rec of matchedIdentifierRecords) {
    const candidateHash = await hashOfflinePassword(password, rec.salt);
    if (candidateHash === rec.passwordHash) {
      passwordMatched.push(rec);
    }
  }

  if (passwordMatched.length === 0) {
    return {
      success: false,
      error: 'Credenciais ou senha inválidos (verificação offline).',
    };
  }

  let chosen = passwordMatched[0];
  if (onlyPilot) {
    const pilotMatch = passwordMatched.find((r) => r.role === 'piloto');
    if (!pilotMatch) {
      return {
        success: false,
        error:
          'Acesso restrito a Pilotos neste aplicativo. Utilize seu Código ANAC (6 dígitos) ou e-mail de piloto.',
      };
    }
    chosen = pilotMatch;
  }

  const tipoPrazo = chosen.tipoPrazo || chosen.pilotoUser?.tipoPrazo;
  const prazoAcesso = chosen.prazoAcesso || chosen.pilotoUser?.prazoAcesso;
  if (tipoPrazo === 'determinado' && prazoAcesso) {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
    if (prazoAcesso < today) {
      return {
        success: false,
        error: `Acesso expirado! O período concedido terminou em ${prazoAcesso
          .split('-')
          .reverse()
          .join('/')}.`,
      };
    }
  }

  return {
    success: true,
    role: chosen.role,
    user: chosen.user,
    pilotoUser: chosen.pilotoUser,
  };
}

// --- FILA DE VOOS PENDENTES (DIÁRIO OFFLINE) ---

export async function queuePendingVoo(voo: HistoricoVoo): Promise<PendingVoo> {
  const item: PendingVoo = {
    ...voo,
    pendingSync: true,
    queuedAt: voo.queuedAt || new Date().toISOString(),
    syncError: undefined,
  };
  const db = await openOfflineDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PENDING_VOOS, 'readwrite');
    tx.objectStore(STORE_PENDING_VOOS).put(item);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
  emitEvent(OFFLINE_EVENTS.PENDING_CHANGED);
  return item;
}

export async function getPendingVoos(aeronaveId?: string): Promise<PendingVoo[]> {
  try {
    const db = await openOfflineDB();
    const list = await new Promise<PendingVoo[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PENDING_VOOS, 'readonly');
      const req = tx.objectStore(STORE_PENDING_VOOS).getAll();
      req.onsuccess = () => {
        db.close();
        resolve((req.result as PendingVoo[]) || []);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
    const filtered = aeronaveId ? list.filter((v) => v.aeronaveId === aeronaveId) : list;
    return filtered.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  } catch {
    return [];
  }
}

export async function removePendingVoo(id: string): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PENDING_VOOS, 'readwrite');
      tx.objectStore(STORE_PENDING_VOOS).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
    emitEvent(OFFLINE_EVENTS.PENDING_CHANGED);
  } catch (err) {
    console.warn('Erro ao remover voo pendente:', err);
  }
}

async function updatePendingVooError(item: PendingVoo, errorMsg: string): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PENDING_VOOS, 'readwrite');
      tx.objectStore(STORE_PENDING_VOOS).put({ ...item, syncError: errorMsg });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // ignore
  }
}

/**
 * Aplica as horas pendentes (Partida -> Corte) igualmente para Célula, Motor e Hélice,
 * permitindo que o Mapa de Controle & Alertas e Inspeções Periódicas sejam recalculados offline.
 */
export function applyPendingVoosToAeronave(
  aeronave: Aeronave,
  pendingVoos: PendingVoo[]
): Aeronave {
  const delta = pendingVoos
    .filter((v) => v.aeronaveId === aeronave.id)
    .reduce((acc, v) => acc + Number(v.horasVoo || 0), 0);

  if (delta <= 0) return aeronave;

  return {
    ...aeronave,
    horasTotais: Number(((aeronave.horasTotais || 0) + delta).toFixed(2)),
    horasMotor: Number(((aeronave.horasMotor || 0) + delta).toFixed(2)),
    horasHelice: Number(((aeronave.horasHelice || 0) + delta).toFixed(2)),
  };
}

export function applyPendingVoosToAeronavesList(
  aeronaves: Aeronave[],
  pendingVoos: PendingVoo[]
): Aeronave[] {
  if (pendingVoos.length === 0) return aeronaves;
  return aeronaves.map((aero) => applyPendingVoosToAeronave(aero, pendingVoos));
}

export async function syncPendingVoos(): Promise<SyncResult> {
  if (syncInFlight) {
    return syncInFlight;
  }

  syncInFlight = (async () => {
    const queue = await getPendingVoos();
    if (queue.length === 0) {
      return { syncedCount: 0, remainingCount: 0, lastError: null };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        syncedCount: 0,
        remainingCount: queue.length,
        lastError: 'Dispositivo sem conexão.',
      };
    }

    let syncedCount = 0;
    let lastError: string | null = null;

    for (const item of queue) {
      try {
        const { pendingSync: _ps, queuedAt: _qa, syncError: _se, ...payload } = item;
        const response = await fetch('/api/historico', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          lastError = `Erro ${response.status} ao sincronizar voo.`;
          await updatePendingVooError(item, errText || lastError);
          break;
        }

        await removePendingVoo(item.id);
        syncedCount += 1;
      } catch (err: any) {
        lastError = err?.message || 'Falha de rede durante sincronização.';
        await updatePendingVooError(item, lastError);
        break;
      }
    }

    const remaining = await getPendingVoos();
    const result: SyncResult = {
      syncedCount,
      remainingCount: remaining.length,
      lastError,
    };

    emitEvent(OFFLINE_EVENTS.PENDING_CHANGED);
    if (syncedCount > 0) {
      emitEvent(OFFLINE_EVENTS.SYNC_COMPLETE, result);
    }

    return result;
  })();

  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}
