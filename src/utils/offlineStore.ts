import {
  Aeronave,
  AnexoComponente,
  Caderneta,
  Cliente,
  ComponenteControlado,
  HistoricoVoo,
  InspecaoPeriodica,
  RevisaoLaudo,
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
