/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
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
import {
  calcularAlerta,
  calcularAlertaInspecao,
  formatDataBR,
} from '../utils';
import {
  AircraftOfflineSyncMeta,
  OFFLINE_EVENTS,
  OfflineFileRecord,
  OfflinePackageProgress,
  downloadAndCacheOfflineFile,
  formatBytesCompact,
  getAeronaveDetailCache,
  getAircraftSyncMeta,
  getOfflineFilesByAircraft,
  getPendingVoos,
  queuePendingVoo,
  removePendingVoo,
  resolveAnexoObjectUrl,
  saveAeronaveDetailCache,
  syncAircraftOfflinePackage,
} from '../utils/offlineStore';
import {
  getRequiredPorteFilesForAircraft,
  getSelectedPorteFilesForComponente,
  getSelectedPorteFilesForInspecao,
  isImageAnexo,
} from '../utils/porteObrigatorio';
import {
  filterVoosUltimos30Dias,
  generateDiarioRbac91PdfBlob,
  getFuncaoLabel,
  getNaturezaLabel,
} from '../utils/diarioRbac91';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import InlinePdfViewer from './InlinePdfViewer';
import { VooDetailAuditModal, VooRbac91FormModal } from './DiarioRbac91Modals';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  CloudOff,
  CloudUpload,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  HardDriveDownload,
  History,
  PenTool,
  Plane,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react';

interface PilotMobileViewProps {
  aeronave: Aeronave;
  cliente: Cliente;
  onRefreshAeronave: () => void;
  pilotoUser?: { id: string; nome: string; email: string; canac?: string } | null;
}

type PilotTab = 'voos' | 'porte' | 'offline';
type PilotVooFilter = '30d' | 'todos' | 'discrepancias';

export default function PilotMobileView({
  aeronave,
  cliente,
  onRefreshAeronave,
  pilotoUser,
}: PilotMobileViewProps) {
  const { isOnline, isSyncing, triggerSync } = useOnlineStatus();
  const [activeTab, setActiveTab] = useState<PilotTab>('voos');
  const [vooFilter, setVooFilter] = useState<PilotVooFilter>('30d');

  const [componentes, setComponentes] = useState<ComponenteControlado[]>([]);
  const [inspecoes, setInspecoes] = useState<InspecaoPeriodica[]>([]);
  const [voos, setVoos] = useState<HistoricoVoo[]>([]);
  const [revisoes, setRevisoes] = useState<RevisaoLaudo[]>([]);
  const [cadernetas, setCadernetas] = useState<Caderneta[]>([]);
  const [loading, setLoading] = useState(true);

  const [cachedFilesMap, setCachedFilesMap] = useState<Record<string, OfflineFileRecord>>({});
  const [syncMeta, setSyncMeta] = useState<AircraftOfflineSyncMeta | null>(null);
  const [isDownloadingPackage, setIsDownloadingPackage] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<OfflinePackageProgress | null>(null);
  const [downloadingUrl, setDownloadingUrl] = useState<string | null>(null);

  // Modais do Diário de Bordo RBAC 91
  const [isVooFormOpen, setIsVooFormOpen] = useState(false);
  const [vooFormMode, setVooFormMode] = useState<'create' | 'rectify'>('create');
  const [editingVoo, setEditingVoo] = useState<HistoricoVoo | null>(null);
  const [detailVoo, setDetailVoo] = useState<HistoricoVoo | null>(null);

  const [notice, setNotice] = useState<{ type: 'info' | 'warning' | 'success'; text: string } | null>(
    null
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Preview de PDF / Imagem offline-first
  const [pdfPreview, setPdfPreview] = useState<AnexoComponente | null>(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pdfPreviewBlob, setPdfPreviewBlob] = useState<Blob | null>(null);
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false);
  const [pdfPreviewError, setPdfPreviewError] = useState<string | null>(null);

  const refreshCachedFilesInfo = useCallback(async () => {
    const [records, meta] = await Promise.all([
      getOfflineFilesByAircraft(aeronave.id),
      getAircraftSyncMeta(aeronave.id),
    ]);
    const map: Record<string, OfflineFileRecord> = {};
    for (const r of records) {
      map[r.url] = r;
    }
    setCachedFilesMap(map);
    setSyncMeta(meta);
  }, [aeronave.id]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    const pendingForAircraft = await getPendingVoos(aeronave.id);
    const pendingOrdered = [...pendingForAircraft].reverse();

    const applyOfflineFallback = async () => {
      const cached = await getAeronaveDetailCache(aeronave.id);
      if (cached) {
        setComponentes(cached.componentes);
        setInspecoes(cached.inspecoes);
        const serverIds = new Set(cached.voos.map((v) => v.id));
        const onlyPending = pendingOrdered.filter((p) => !serverIds.has(p.id));
        setVoos([...onlyPending, ...cached.voos]);
        setRevisoes(cached.revisoes);
        if (cached.cadernetas) setCadernetas(cached.cadernetas);
      } else {
        setVoos(pendingOrdered);
      }
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await applyOfflineFallback();
      await refreshCachedFilesInfo();
      setLoading(false);
      return;
    }

    try {
      const [compRes, inspRes, voosRes, revRes, cadRes] = await Promise.all([
        fetch(`/api/componentes?aeronaveId=${aeronave.id}`),
        fetch(`/api/inspecoes-periodicas?aeronaveId=${aeronave.id}`),
        fetch(`/api/historico?aeronaveId=${aeronave.id}`),
        fetch(`/api/revisoes?aeronaveId=${aeronave.id}`),
        fetch(`/api/cadernetas?aeronaveId=${aeronave.id}`),
      ]);

      const isJsonOk = (res: Response) =>
        res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('application/json');

      if (isJsonOk(compRes) && isJsonOk(inspRes) && isJsonOk(voosRes) && isJsonOk(revRes)) {
        const [compData, inspData, voosData, revData] = await Promise.all([
          compRes.json(),
          inspRes.json(),
          voosRes.json(),
          revRes.json(),
        ]);
        const existingCache = await getAeronaveDetailCache(aeronave.id);
        const cadData = isJsonOk(cadRes) ? await cadRes.json() : existingCache?.cadernetas || [];
        setComponentes(compData);
        setInspecoes(inspData);
        const serverIds = new Set((voosData as HistoricoVoo[]).map((v) => v.id));
        const onlyPending = pendingOrdered.filter((p) => !serverIds.has(p.id));
        setVoos([...onlyPending, ...voosData]);
        setRevisoes(revData);
        setCadernetas(cadData);

        await saveAeronaveDetailCache(aeronave.id, {
          componentes: compData,
          inspecoes: inspData,
          voos: voosData,
          revisoes: revData,
          cadernetas: cadData,
        });
      } else {
        await applyOfflineFallback();
      }
    } catch {
      await applyOfflineFallback();
    } finally {
      await refreshCachedFilesInfo();
      setLoading(false);
    }
  }, [aeronave.id, refreshCachedFilesInfo]);

  const handleDownloadOfflinePackage = useCallback(
    async (forceRefreshFiles = false) => {
      if (isDownloadingPackage) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setNotice({
          type: 'warning',
          text: 'Você está sem internet no momento. Os documentos já baixados continuam disponíveis normalmente.',
        });
        return;
      }

      setIsDownloadingPackage(true);
      setDownloadProgress({ phase: 'metadata', completed: 0, total: 1 });
      try {
        const meta = await syncAircraftOfflinePackage(aeronave.id, {
          forceRefreshFiles,
          onProgress: (p) => setDownloadProgress(p),
        });
        setSyncMeta(meta);
        await fetchData();
        if (meta.failedUrls.length === 0) {
          setNotice({
            type: 'success',
            text:
              meta.totalRequiredDocs > 0
                ? `${meta.cachedDocs} ${
                    meta.cachedDocs === 1 ? 'documento salvo' : 'documentos salvos'
                  } no aparelho (${formatBytesCompact(meta.totalBytes)}). Pronto para voo offline!`
                : 'Dados da aeronave e Diário de Bordo sincronizados para uso offline!',
          });
        } else {
          setNotice({
            type: 'warning',
            text: `${meta.cachedDocs} de ${meta.totalRequiredDocs} documentos salvos. ${meta.failedUrls.length} falharam — tente novamente com sinal estável.`,
          });
        }
      } finally {
        setIsDownloadingPackage(false);
        setDownloadProgress(null);
      }
    },
    [aeronave.id, fetchData, isDownloadingPackage]
  );

  // Carregamento inicial + sincronização automática de PDFs obrigatórios quando online
  useEffect(() => {
    void fetchData();
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void syncAircraftOfflinePackage(aeronave.id).then(() => {
        void refreshCachedFilesInfo();
      });
    }
  }, [aeronave.id, fetchData, refreshCachedFilesInfo]);

  useEffect(() => {
    const onPendingChanged = () => void fetchData();
    const onSyncComplete = () => void fetchData();
    const onFilesUpdated = () => void refreshCachedFilesInfo();

    window.addEventListener(OFFLINE_EVENTS.PENDING_CHANGED, onPendingChanged);
    window.addEventListener(OFFLINE_EVENTS.SYNC_COMPLETE, onSyncComplete);
    window.addEventListener(OFFLINE_EVENTS.FILES_UPDATED, onFilesUpdated);
    return () => {
      window.removeEventListener(OFFLINE_EVENTS.PENDING_CHANGED, onPendingChanged);
      window.removeEventListener(OFFLINE_EVENTS.SYNC_COMPLETE, onSyncComplete);
      window.removeEventListener(OFFLINE_EVENTS.FILES_UPDATED, onFilesUpdated);
    };
  }, [fetchData, refreshCachedFilesInfo]);

  // Resolve PDF / Imagem do cache local (IndexedDB), blob gerado ou baixa sob demanda
  useEffect(() => {
    if (!pdfPreview) {
      setPdfPreviewUrl(null);
      setPdfPreviewBlob(null);
      setPdfPreviewError(null);
      setPdfPreviewLoading(false);
      return;
    }

    if (pdfPreview.dados.startsWith('blob:')) {
      setPdfPreviewUrl(pdfPreview.dados);
      setPdfPreviewError(null);
      setPdfPreviewLoading(false);
      return () => {
        try {
          URL.revokeObjectURL(pdfPreview.dados);
        } catch {
          // ignore
        }
      };
    }

    let cancelled = false;
    let revokeFn: (() => void) | null = null;
    setPdfPreviewLoading(true);
    setPdfPreviewError(null);
    setPdfPreviewUrl(null);
    setPdfPreviewBlob(null);

    void resolveAnexoObjectUrl(pdfPreview, aeronave.id)
      .then((res) => {
        if (cancelled) {
          res.revoke();
          return;
        }
        revokeFn = res.revoke;
        setPdfPreviewUrl(res.objectUrl);
        setPdfPreviewBlob(res.blob);
        void refreshCachedFilesInfo();
      })
      .catch((err: any) => {
        if (!cancelled) {
          setPdfPreviewError(err?.message || 'Não foi possível abrir o documento offline.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPdfPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
      if (revokeFn) revokeFn();
    };
  }, [pdfPreview, aeronave.id, refreshCachedFilesInfo]);

  const componentesPorte = useMemo(
    () => componentes.filter((c) => Boolean(c.porteObrigatorio)),
    [componentes]
  );
  const inspecoesPorte = useMemo(
    () => inspecoes.filter((i) => Boolean(i.porteObrigatorio)),
    [inspecoes]
  );
  const requiredPorteFiles = useMemo(
    () => getRequiredPorteFilesForAircraft(componentes, inspecoes, revisoes),
    [componentes, inspecoes, revisoes]
  );
  const cachedRequiredCount = useMemo(
    () => requiredPorteFiles.filter((f) => Boolean(cachedFilesMap[f.url])).length,
    [requiredPorteFiles, cachedFilesMap]
  );
  const cachedTotalBytes = useMemo(
    () =>
      requiredPorteFiles.reduce((acc, f) => acc + (cachedFilesMap[f.url]?.size || 0), 0),
    [requiredPorteFiles, cachedFilesMap]
  );
  const pendingVoosAircraft = useMemo(
    () => voos.filter((v) => Boolean(v.pendingSync)),
    [voos]
  );

  const voosUltimos30 = useMemo(() => filterVoosUltimos30Dias(voos), [voos]);
  const voosDiscrepancias = useMemo(
    () => voos.filter((v) => v.discrepanciaStatus === 'com_discrepancias' || Boolean(v.discrepanciaTexto)),
    [voos]
  );
  const filteredVoos = useMemo(() => {
    if (vooFilter === '30d') return voosUltimos30;
    if (vooFilter === 'discrepancias') return voosDiscrepancias;
    return voos;
  }, [vooFilter, voosUltimos30, voosDiscrepancias]);

  useEffect(() => {
    if (!detailVoo) return;
    const latest = voos.find((v) => v.id === detailVoo.id);
    if (latest) setDetailVoo(latest);
  }, [voos, detailVoo]);

  const openNovoVoo = () => {
    setVooFormMode('create');
    setEditingVoo(null);
    setIsVooFormOpen(true);
  };

  const openRetificarVoo = (v: HistoricoVoo) => {
    setDetailVoo(null);
    setVooFormMode('rectify');
    setEditingVoo(v);
    setIsVooFormOpen(true);
  };

  const handleSubmitCreateVoo = async (vooPayload: HistoricoVoo): Promise<string | null> => {
    const saveOffline = async () => {
      await queuePendingVoo(vooPayload);
      setNotice({
        type: 'info',
        text: `Etapa salva no celular (${vooPayload.horasVoo.toFixed(
          2
        )} hs). Ficará guardada aqui e será enviada automaticamente assim que houver internet.`,
      });
      onRefreshAeronave();
      void fetchData();
      return null;
    };

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return await saveOffline();
      }

      const response = await fetch('/api/historico', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(vooPayload),
      });

      if (response.ok) {
        setNotice({
          type: 'success',
          text: `Etapa ${vooPayload.de} → ${vooPayload.para} (${vooPayload.horasVoo.toFixed(
            2
          )} hs) registrada no Diário RBAC 91!`,
        });
        onRefreshAeronave();
        void fetchData();
        return null;
      }
      if (response.status >= 500) {
        return await saveOffline();
      }
      const errData = await response.json().catch(() => null);
      return errData?.error || 'Não foi possível registrar a etapa.';
    } catch {
      return await saveOffline();
    }
  };

  const handleSubmitRectifyVoo = async (
    vooId: string,
    updates: Partial<HistoricoVoo> & { motivo: string }
  ): Promise<string | null> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return 'Conecte-se à internet para registrar uma retificação oficial.';
    }
    try {
      const response = await fetch(`/api/historico/${vooId}/retificar`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...updates,
          actor: {
            nome: pilotoUser?.nome || updates.piloto || 'Piloto',
            perfil: 'piloto',
            documento: pilotoUser?.canac ? `ANAC ${pilotoUser.canac}` : undefined,
          },
        }),
      });
      if (response.ok) {
        setNotice({
          type: 'success',
          text: 'Etapa retificada com registro na trilha de auditoria.',
        });
        onRefreshAeronave();
        void fetchData();
        return null;
      }
      const errData = await response.json().catch(() => null);
      return errData?.error || 'Não foi possível retificar a etapa.';
    } catch {
      return 'Falha de conexão ao tentar retificar a etapa.';
    }
  };

  const handleSignPiloto = async (voo: HistoricoVoo) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setNotice({
        type: 'warning',
        text: 'Conecte-se à internet para assinar uma etapa já sincronizada.',
      });
      return;
    }
    try {
      const res = await fetch(`/api/historico/${voo.id}/assinar-piloto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: pilotoUser?.nome || voo.piloto,
          canac: pilotoUser?.canac || voo.canac,
        }),
      });
      if (res.ok) {
        setNotice({ type: 'success', text: 'Etapa assinada pelo Piloto em Comando (PIC).' });
        void fetchData();
      } else {
        const err = await res.json().catch(() => null);
        setNotice({ type: 'warning', text: err?.error || 'Não foi possível assinar a etapa.' });
      }
    } catch {
      setNotice({ type: 'warning', text: 'Falha de conexão ao assinar etapa.' });
    }
  };

  const handleResolveDiscrepancia = async (
    voo: HistoricoVoo,
    payload: { texto: string; executante: string; data: string }
  ): Promise<string | null> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return 'Conecte-se à internet para salvar a ação corretiva.';
    }
    try {
      const res = await fetch(`/api/historico/${voo.id}/acao-corretiva`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          actor: {
            nome: pilotoUser?.nome || payload.executante,
            perfil: 'piloto',
            documento: pilotoUser?.canac ? `ANAC ${pilotoUser.canac}` : undefined,
          },
        }),
      });
      if (res.ok) {
        setNotice({ type: 'success', text: 'Ação corretiva registrada na Parte II.' });
        void fetchData();
        return null;
      }
      const err = await res.json().catch(() => null);
      return err?.error || 'Não foi possível registrar a ação corretiva.';
    } catch {
      return 'Falha de conexão ao registrar ação corretiva.';
    }
  };

  const handleOpenPdfMirror = () => {
    const scopeLabel =
      vooFilter === '30d'
        ? 'Últimos 30 dias (Art. 7º)'
        : vooFilter === 'discrepancias'
        ? 'Discrepâncias Técnicas'
        : 'Histórico Completo';
    const { blob, fileName } = generateDiarioRbac91PdfBlob({
      aeronave,
      cliente,
      voos: filteredVoos,
      cadernetas,
      escopoLabel: scopeLabel,
    });
    const objUrl = URL.createObjectURL(blob);
    setPdfPreviewBlob(blob);
    setPdfPreview({ nome: fileName, dados: objUrl });
  };

  const handleDeleteVoo = async (voo: HistoricoVoo) => {
    if (voo.pendingSync) {
      await removePendingVoo(voo.id);
      setConfirmDeleteId(null);
      setNotice({
        type: 'info',
        text: 'Etapa removida da fila offline antes do envio.',
      });
      onRefreshAeronave();
      void fetchData();
      return;
    }

    if (voo.assinaturaPilotoEm || voo.assinaturaOperadorEm) {
      setConfirmDeleteId(null);
      setNotice({
        type: 'warning',
        text: 'Etapas assinadas no RBAC 91 não podem ser excluídas. Use "Retificar" nos detalhes.',
      });
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setNotice({
        type: 'warning',
        text: 'Conecte-se à internet para excluir uma etapa já sincronizada.',
      });
      setConfirmDeleteId(null);
      return;
    }

    try {
      const res = await fetch(`/api/historico/${voo.id}`, { method: 'DELETE' });
      if (res.ok) {
        setConfirmDeleteId(null);
        onRefreshAeronave();
        void fetchData();
      } else {
        const err = await res.json().catch(() => null);
        setConfirmDeleteId(null);
        setNotice({ type: 'warning', text: err?.error || 'Exclusão bloqueada.' });
      }
    } catch {
      setNotice({
        type: 'warning',
        text: 'Falha de conexão ao tentar excluir etapa.',
      });
    }
  };

  const handleCacheSingleFile = async (anexo: AnexoComponente) => {
    if (!anexo.dados) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setNotice({
        type: 'warning',
        text: 'Sem internet no momento para baixar este arquivo.',
      });
      return;
    }
    setDownloadingUrl(anexo.dados);
    try {
      await downloadAndCacheOfflineFile(anexo.dados, aeronave.id, anexo.nome, true);
      await refreshCachedFilesInfo();
    } catch {
      setNotice({
        type: 'warning',
        text: `Não foi possível baixar "${anexo.nome}".`,
      });
    } finally {
      setDownloadingUrl(null);
    }
  };

  return (
    <div className="pb-24 space-y-4">
      {/* Cartão compacto da aeronave */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 shadow-lg space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-11 w-11 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 flex-shrink-0">
              <Plane className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display font-black text-white text-xl tracking-wide">
                  {aeronave.matricula}
                </h2>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-800 text-sky-300 border border-slate-700">
                  {aeronave.modelo}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                {aeronave.fabricante} • {cliente.nome}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold border flex-shrink-0 ${
              isOnline
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
            }`}
          >
            {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            {isOnline ? 'Online' : 'Offline'}
          </span>
        </div>

        {/* Horímetros */}
        <div className="grid grid-cols-3 gap-2">
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl px-2.5 py-2 text-center">
            <span className="block text-[9px] uppercase font-bold text-slate-400">Célula</span>
            <span className="font-mono font-bold text-xs text-sky-400">
              {(aeronave.horasTotais || 0).toFixed(1)}h
            </span>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl px-2.5 py-2 text-center">
            <span className="block text-[9px] uppercase font-bold text-slate-400">Motor</span>
            <span className="font-mono font-bold text-xs text-emerald-400">
              {(aeronave.horasMotor || 0).toFixed(1)}h
            </span>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl px-2.5 py-2 text-center">
            <span className="block text-[9px] uppercase font-bold text-slate-400">Hélice</span>
            <span className="font-mono font-bold text-xs text-amber-400">
              {(aeronave.horasHelice || 0).toFixed(1)}h
            </span>
          </div>
        </div>

        {/* Faixa de status de pacote offline e envio pendente */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80 text-[11px]">
          <button
            type="button"
            onClick={() => setActiveTab('offline')}
            className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white cursor-pointer"
          >
            {requiredPorteFiles.length > 0 && cachedRequiredCount === requiredPorteFiles.length ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
            ) : (
              <HardDriveDownload className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
            )}
            <span>
              {isDownloadingPackage && downloadProgress
                ? `Baixando docs (${downloadProgress.completed}/${downloadProgress.total})...`
                : requiredPorteFiles.length === 0
                ? 'Sem PDFs obrigatórios'
                : `${cachedRequiredCount}/${requiredPorteFiles.length} PDFs offline${
                    cachedTotalBytes > 0 ? ` (${formatBytesCompact(cachedTotalBytes)})` : ''
                  }`}
            </span>
          </button>

          {pendingVoosAircraft.length > 0 ? (
            isOnline ? (
              <button
                type="button"
                onClick={() => void triggerSync()}
                disabled={isSyncing}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-600 text-white font-bold text-[10px] cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                Enviar {pendingVoosAircraft.length}{' '}
                {pendingVoosAircraft.length === 1 ? 'voo' : 'voos'}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold text-[10px]">
                <CloudOff className="w-3 h-3" />
                {pendingVoosAircraft.length} aguardando internet
              </span>
            )
          ) : (
            <button
              type="button"
              onClick={() => void handleDownloadOfflinePackage(false)}
              disabled={isDownloadingPackage || !isOnline}
              className="text-[10px] font-bold text-sky-400 hover:text-sky-300 disabled:opacity-40 cursor-pointer"
            >
              {isDownloadingPackage ? 'Baixando...' : 'Atualizar Offline'}
            </button>
          )}
        </div>
      </section>

      {/* Avisos */}
      {notice && (
        <div
          className={`rounded-xl px-3.5 py-2.5 text-xs border flex items-start justify-between gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-950/50 border-emerald-500/35 text-emerald-200'
              : notice.type === 'warning'
              ? 'bg-amber-950/50 border-amber-500/35 text-amber-200'
              : 'bg-sky-950/50 border-sky-500/35 text-sky-100'
          }`}
        >
          <span className="leading-relaxed">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-0.5 text-slate-400 hover:text-white flex-shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading && (
        <div className="text-center py-12 text-xs text-slate-400 font-mono">
          Carregando informações da aeronave...
        </div>
      )}

      {/* ABA 1: DIÁRIO DE BORDO RBAC 91 */}
      {!loading && activeTab === 'voos' && (
        <div className="space-y-4">
          <div className="flex items-stretch gap-2">
            <button
              type="button"
              onClick={openNovoVoo}
              className="flex-1 min-h-[48px] py-3 px-4 rounded-2xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 active:scale-[0.99] text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-sky-500/20 transition-all cursor-pointer"
            >
              <Plus className="w-5 h-5 flex-shrink-0" />
              <span>Lançar Voo</span>
            </button>
            <button
              type="button"
              onClick={handleOpenPdfMirror}
              className="min-h-[48px] px-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer flex-shrink-0"
              title="Gerar espelho em PDF do Diário de Bordo RBAC 91"
            >
              <Printer className="w-4 h-4 text-sky-400" />
              <span>PDF</span>
            </button>
          </div>

          {/* Filtro rápido de escopo (Últimos 30 dias Art. 7º / Todos / Discrepâncias) */}
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-900 border border-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => setVooFilter('30d')}
              className={`min-h-[40px] rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                vooFilter === '30d'
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              30 dias ({voosUltimos30.length})
            </button>
            <button
              type="button"
              onClick={() => setVooFilter('todos')}
              className={`min-h-[40px] rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                vooFilter === 'todos'
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Todos ({voos.length})
            </button>
            <button
              type="button"
              onClick={() => setVooFilter('discrepancias')}
              className={`min-h-[40px] rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                vooFilter === 'discrepancias'
                  ? 'bg-red-500/20 text-red-300 border border-red-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Panes ({voosDiscrepancias.length})
            </button>
          </div>

          {pendingVoosAircraft.length > 0 && (
            <div className="bg-amber-950/30 border border-amber-500/35 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                  <CloudUpload className="w-4 h-4" />
                  <span>
                    {pendingVoosAircraft.length}{' '}
                    {pendingVoosAircraft.length === 1
                      ? 'etapa aguardando internet'
                      : 'etapas aguardando internet'}
                  </span>
                </div>
                {isOnline && (
                  <button
                    type="button"
                    onClick={() => void triggerSync()}
                    disabled={isSyncing}
                    className="min-h-[36px] px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-extrabold text-xs cursor-pointer"
                  >
                    {isSyncing ? 'Enviando...' : 'Enviar Agora'}
                  </button>
                )}
              </div>
              <p className="text-[11px] text-amber-200/80 leading-relaxed">
                Salvas localmente com sua assinatura e já somadas nas horas da aeronave. O envio ocorre automaticamente ao reconectar.
              </p>
            </div>
          )}

          {filteredVoos.length === 0 ? (
            <div className="bg-slate-900/50 border border-dashed border-slate-700 rounded-2xl p-8 text-center space-y-3">
              <p className="text-xs text-slate-400">
                {vooFilter === 'discrepancias'
                  ? 'Nenhuma discrepância técnica registrada nesta aeronave.'
                  : vooFilter === '30d'
                  ? 'Nenhuma etapa registrada nos últimos 30 dias.'
                  : 'Nenhuma etapa registrada no Diário de Bordo.'}
              </p>
              {vooFilter !== 'discrepancias' && (
                <button
                  type="button"
                  onClick={openNovoVoo}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500/15 border border-sky-500/35 text-xs font-bold text-sky-300 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Registrar Primeira Etapa
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredVoos.map((v) => {
                const hasDiscrepancia =
                  v.discrepanciaStatus === 'com_discrepancias' || Boolean(v.discrepanciaTexto);
                const isSignedPic = Boolean(v.assinaturaPilotoEm);
                const isSignedOp = Boolean(v.assinaturaOperadorEm);
                const canDeleteUnsigned = !isSignedPic && !isSignedOp;

                return (
                  <div
                    key={v.id}
                    className={`rounded-2xl border p-4 space-y-3 ${
                      v.pendingSync
                        ? 'bg-amber-950/20 border-amber-500/40'
                        : hasDiscrepancia && !v.acaoCorretivaTexto
                        ? 'bg-red-950/15 border-red-500/35'
                        : 'bg-slate-900/80 border-slate-800'
                    }`}
                  >
                    {/* Cabeçalho limpo sem excesso de pílulas */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono tabular-nums font-extrabold text-sm text-white">
                            {(v.de || '----').toUpperCase()} → {(v.para || '----').toUpperCase()}
                          </span>
                          <span className="font-mono tabular-nums font-bold text-xs text-emerald-400">
                            +{Number(v.horasVoo || 0).toFixed(2)}h
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                          {v.numeroSequencial ? `#${v.numeroSequencial} · ` : ''}
                          {formatDataBR(v.data)} · {getNaturezaLabel(v.naturezaVoo, true)}
                          {v.retificado ? ' · Retificado' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 flex-shrink-0">
                        {v.pendingSync && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300">
                            <CloudOff className="w-3.5 h-3.5" />
                            Offline
                          </span>
                        )}
                        {canDeleteUnsigned && (
                          confirmDeleteId === v.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteVoo(v)}
                                className="min-h-[36px] px-2.5 py-1 rounded-lg bg-red-600 text-white text-xs font-bold cursor-pointer"
                              >
                                Confirmar
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer"
                              >
                                Não
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(v.id)}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-red-400 rounded-xl hover:bg-slate-800 cursor-pointer"
                              title="Remover registro não assinado"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {/* Horários UTC */}
                    <div className="grid grid-cols-4 gap-1.5 bg-slate-950/65 border border-slate-800/80 rounded-xl p-2.5 text-center font-mono tabular-nums text-[11px]">
                      <div>
                        <span className="block text-[9px] text-slate-500">PART UTC</span>
                        <span className="text-slate-100 font-bold">{v.partida || '--:--'}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-slate-500">DEC UTC</span>
                        <span className="text-slate-100 font-bold">{v.decolagem || '--:--'}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-slate-500">POUSO UTC</span>
                        <span className="text-slate-100 font-bold">{v.pouso || '--:--'}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-slate-500">CORTE UTC</span>
                        <span className="text-slate-100 font-bold">{v.corte || '--:--'}</span>
                      </div>
                    </div>

                    {/* Metadados operacionais RBAC 91 sem pílulas */}
                    <div className="text-[11px] text-slate-300 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {getFuncaoLabel(v.funcaoPiloto)}: <strong>{v.piloto || '-'}</strong>
                          {v.canac ? (
                            <span className="font-mono tabular-nums text-slate-400">
                              {' '}
                              · ANAC {v.canac}
                            </span>
                          ) : (
                            ''
                          )}
                        </span>
                        <span className="font-mono tabular-nums text-slate-400">
                          POB {v.pax ?? 0} · P/C {v.pc ?? 0}
                          {v.combustivelTotal ? ` · Comb. ${v.combustivelTotal}` : ''}
                        </span>
                      </div>
                      <p className="text-slate-400 font-mono tabular-nums">
                        Diu {Number(v.horasDiurno ?? v.horasVoo ?? 0).toFixed(2)}h · Not{' '}
                        {Number(v.horasNoturno || 0).toFixed(2)}h · IFR{' '}
                        {Number(v.horasIfr || 0).toFixed(2)}h
                        {v.segundoTripulanteNome ? ` · 2º Trip.: ${v.segundoTripulanteNome}` : ''}
                      </p>
                    </div>

                    {/* Situação Técnica Parte II & Status de Assinatura */}
                    <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {hasDiscrepancia ? (
                          v.acaoCorretivaTexto ? (
                            <span className="text-emerald-300 inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                              Discrepância liberada
                            </span>
                          ) : (
                            <span className="text-red-300 font-semibold inline-flex items-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                              Pane aberta (Parte II)
                            </span>
                          )
                        ) : (
                          <span className="text-slate-400 inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                            Sem discrepâncias
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        <span className={isSignedPic ? 'text-emerald-400' : 'text-amber-300'}>
                          {isSignedPic ? 'PIC Assinado' : 'PIC Pendente'}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span className={isSignedOp ? 'text-emerald-400' : 'text-slate-400'}>
                          {isSignedOp ? 'Op. OK' : 'Op. Pendente'}
                        </span>
                      </div>
                    </div>

                    {/* Ações de toque >= 44px */}
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setDetailVoo(v)}
                        className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5 text-sky-400" />
                        Detalhes / Auditoria
                      </button>

                      {!v.pendingSync ? (
                        !isSignedPic ? (
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => void handleSignPiloto(v)}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 disabled:opacity-40 text-xs font-bold text-sky-300 flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <PenTool className="w-3.5 h-3.5" />
                            Assinar (PIC)
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => openRetificarVoo(v)}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 disabled:opacity-40 text-xs font-semibold text-amber-300 flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Retificar
                          </button>
                        )
                      ) : (
                        <div className="min-h-[44px] px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] font-semibold text-amber-200 flex items-center justify-center gap-1.5">
                          <FileCheck2 className="w-3.5 h-3.5" />
                          {isSignedPic ? 'Assinatura salva offline' : 'Aguardando envio'}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ABA 2: DOCUMENTOS DE PORTE OBRIGATÓRIO */}
      {!loading && activeTab === 'porte' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 bg-slate-900/70 border border-slate-800 rounded-2xl p-3.5">
            <div className="min-w-0">
              <h3 className="font-display font-bold text-white text-sm flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-amber-400" />
                Porte Obrigatório a Bordo
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {cachedRequiredCount} de {requiredPorteFiles.length} PDFs salvos no aparelho para abertura offline
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadOfflinePackage(false)}
              disabled={isDownloadingPackage || !isOnline}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-40 text-white text-[11px] font-bold flex-shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isDownloadingPackage ? 'Baixando...' : 'Baixar Tudo'}
            </button>
          </div>

          {componentesPorte.length === 0 && inspecoesPorte.length === 0 ? (
            <div className="bg-slate-900/50 border border-dashed border-slate-700 rounded-2xl p-8 text-center text-xs text-slate-400">
              Nenhum componente ou inspeção marcado como Porte Obrigatório para {aeronave.matricula}.
            </div>
          ) : (
            <div className="space-y-4">
              {componentesPorte.map((comp) => {
                const alerta = calcularAlerta(comp, aeronave);
                const { selectedFiles } = getSelectedPorteFilesForComponente(comp, revisoes);

                return (
                  <div
                    key={`mob-porte-comp-${comp.id}`}
                    className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Wrench className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                          <span className="font-bold text-sm text-white">{comp.nome}</span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono flex flex-wrap gap-x-2">
                          <span>
                            {comp.sistema === 'motor'
                              ? 'Motor'
                              : comp.sistema === 'helice'
                              ? 'Hélice'
                              : 'Célula'}
                          </span>
                          {comp.partNumber && <span>• P/N {comp.partNumber}</span>}
                          {comp.serialNumber && <span>• S/N {comp.serialNumber}</span>}
                        </div>
                      </div>

                      <span
                        className={`text-[10px] font-extrabold uppercase px-2 py-1 rounded-lg border flex-shrink-0 ${
                          alerta.status === 'critico'
                            ? 'bg-red-500/15 text-red-300 border-red-500/35'
                            : alerta.status === 'atencao'
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                            : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        }`}
                      >
                        {alerta.status === 'critico'
                          ? 'Vencido'
                          : alerta.status === 'atencao'
                          ? 'Atenção'
                          : 'Regular'}
                      </span>
                    </div>

                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-[11px] text-slate-300 flex flex-wrap justify-between gap-1">
                      <span>
                        Último:{' '}
                        <strong className="text-white">
                          {formatDataBR(comp.ultimaRevisaoData || comp.dataInstalacao)}
                        </strong>
                      </span>
                      {comp.limiteDias > 0 && alerta.dataVencimento && (
                        <span className="font-mono">
                          Validade:{' '}
                          <strong className="text-white">
                            {formatDataBR(alerta.dataVencimento)}
                          </strong>
                        </span>
                      )}
                    </div>

                    {selectedFiles.length === 0 ? (
                      <p className="text-[11px] text-slate-500 italic">
                        Nenhum PDF selecionado para porte obrigatório.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedFiles.map((item, idx) => {
                          const cached = cachedFilesMap[item.anexo.dados];
                          const isDownloadingThis = downloadingUrl === item.anexo.dados;
                          return (
                            <div
                              key={`mob-comp-file-${comp.id}-${idx}`}
                              onClick={() => setPdfPreview(item.anexo)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setPdfPreview(item.anexo);
                                }
                              }}
                              className="bg-slate-950/80 hover:bg-slate-900 border border-slate-800 hover:border-sky-500/40 rounded-xl p-3 space-y-2 cursor-pointer transition-colors"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-100 break-words">
                                    {item.anexo.nome}
                                  </p>
                                  <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25">
                                      {item.origem}
                                    </span>
                                    {cached ? (
                                      <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                                        <CheckCircle2 className="w-2.5 h-2.5" />
                                        Offline OK ({formatBytesCompact(cached.size)})
                                      </span>
                                    ) : (
                                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
                                        Não baixado
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPdfPreview(item.anexo);
                                  }}
                                  className="flex-1 py-2 px-3 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-xs font-bold text-sky-300 flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  Visualizar Documento
                                </button>
                                {!cached && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleCacheSingleFile(item.anexo);
                                    }}
                                    disabled={isDownloadingThis || !isOnline}
                                    className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 disabled:opacity-40 cursor-pointer"
                                  >
                                    {isDownloadingThis ? '...' : 'Baixar'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {inspecoesPorte.map((insp) => {
                const alerta = calcularAlertaInspecao(insp, aeronave);
                const { selectedFiles } = getSelectedPorteFilesForInspecao(insp, revisoes);

                return (
                  <div
                    key={`mob-porte-insp-${insp.id}`}
                    className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <ClipboardCheck className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                          <span className="font-bold text-sm text-white">{insp.nome}</span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          Inspeção • {insp.sistema === 'motor' ? 'Motor' : 'Célula'}
                        </div>
                      </div>

                      <span
                        className={`text-[10px] font-extrabold uppercase px-2 py-1 rounded-lg border flex-shrink-0 ${
                          alerta.status === 'critico'
                            ? 'bg-red-500/15 text-red-300 border-red-500/35'
                            : alerta.status === 'atencao'
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                            : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        }`}
                      >
                        {alerta.status === 'critico'
                          ? 'Vencido'
                          : alerta.status === 'atencao'
                          ? 'Atenção'
                          : 'Regular'}
                      </span>
                    </div>

                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-[11px] text-slate-300 flex flex-wrap justify-between gap-1">
                      <span>
                        Realizada:{' '}
                        <strong className="text-white">{formatDataBR(insp.dataRealizacao)}</strong>
                      </span>
                      {insp.limiteDias > 0 && alerta.dataVencimento && (
                        <span className="font-mono">
                          Validade:{' '}
                          <strong className="text-white">
                            {formatDataBR(alerta.dataVencimento)}
                          </strong>
                        </span>
                      )}
                    </div>

                    {selectedFiles.length === 0 ? (
                      <p className="text-[11px] text-slate-500 italic">
                        Nenhum PDF selecionado para porte obrigatório.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedFiles.map((item, idx) => {
                          const cached = cachedFilesMap[item.anexo.dados];
                          const isDownloadingThis = downloadingUrl === item.anexo.dados;
                          return (
                            <div
                              key={`mob-insp-file-${insp.id}-${idx}`}
                              onClick={() => setPdfPreview(item.anexo)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setPdfPreview(item.anexo);
                                }
                              }}
                              className="bg-slate-950/80 hover:bg-slate-900 border border-slate-800 hover:border-sky-500/40 rounded-xl p-3 space-y-2 cursor-pointer transition-colors"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-slate-100 break-words">
                                  {item.anexo.nome}
                                </p>
                                <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25">
                                    {item.origem}
                                  </span>
                                  {cached ? (
                                    <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                                      <CheckCircle2 className="w-2.5 h-2.5" />
                                      Offline OK ({formatBytesCompact(cached.size)})
                                    </span>
                                  ) : (
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
                                      Não baixado
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPdfPreview(item.anexo);
                                  }}
                                  className="flex-1 py-2 px-3 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-xs font-bold text-sky-300 flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  Visualizar Documento
                                </button>
                                {!cached && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleCacheSingleFile(item.anexo);
                                    }}
                                    disabled={isDownloadingThis || !isOnline}
                                    className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 disabled:opacity-40 cursor-pointer"
                                  >
                                    {isDownloadingThis ? '...' : 'Baixar'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ABA 3: OFFLINE & SINCRONIZAÇÃO */}
      {!loading && activeTab === 'offline' && (
        <div className="space-y-4">
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400">
                <HardDriveDownload className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display font-bold text-white text-sm">
                  Pacote Offline no Celular
                </h3>
                <p className="text-[11px] text-slate-400 leading-relaxed mt-0.5">
                  Mantenha o Diário de Bordo e todos os documentos obrigatórios baixados para abrir sem internet em voo ou no hangar.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                <span className="block text-[10px] text-slate-400 uppercase font-bold">
                  Voos Salvos
                </span>
                <span className="font-mono font-bold text-white text-base">
                  {voos.length}
                </span>
              </div>
              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                <span className="block text-[10px] text-slate-400 uppercase font-bold">
                  PDFs Offline
                </span>
                <span className="font-mono font-bold text-emerald-400 text-base">
                  {cachedRequiredCount}/{requiredPorteFiles.length}
                </span>
              </div>
            </div>

            {syncMeta?.lastSyncAt && (
              <p className="text-[11px] text-slate-400 font-mono">
                Última atualização:{' '}
                <strong className="text-slate-200">
                  {new Date(syncMeta.lastSyncAt).toLocaleString('pt-BR')}
                </strong>
                {cachedTotalBytes > 0 ? ` • ${formatBytesCompact(cachedTotalBytes)}` : ''}
              </p>
            )}

            <button
              type="button"
              onClick={() => void handleDownloadOfflinePackage(true)}
              disabled={isDownloadingPackage || !isOnline}
              className="w-full py-3 px-4 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer shadow-md"
            >
              <Download className={`w-4 h-4 ${isDownloadingPackage ? 'animate-bounce' : ''}`} />
              {isDownloadingPackage
                ? `Baixando (${downloadProgress?.completed || 0}/${downloadProgress?.total || 0})...`
                : 'Baixar / Atualizar Tudo para Offline'}
            </button>

            {pendingVoosAircraft.length > 0 && (
              <button
                type="button"
                onClick={() => void triggerSync()}
                disabled={isSyncing || !isOnline}
                className="w-full py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <CloudUpload className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing
                  ? 'Enviando Voos Pendentes...'
                  : `Enviar ${pendingVoosAircraft.length} ${
                      pendingVoosAircraft.length === 1 ? 'Voo Pendente' : 'Voos Pendentes'
                    } ao Sistema`}
              </button>
            )}
          </div>

          {requiredPorteFiles.length > 0 && (
            <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Status dos Documentos Obrigatórios
              </h4>
              <div className="space-y-2">
                {requiredPorteFiles.map((file, idx) => {
                  const cached = cachedFilesMap[file.url];
                  return (
                    <div
                      key={`off-doc-${idx}-${file.url}`}
                      className="flex items-center justify-between gap-2 bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-200 truncate">{file.nome}</p>
                        <p className="text-[10px] text-slate-400 truncate">
                          {file.itemNome} • {file.origem}
                        </p>
                      </div>
                      {cached ? (
                        <span className="text-[10px] font-bold text-emerald-400 whitespace-nowrap">
                          OK ({formatBytesCompact(cached.size)})
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleCacheSingleFile(file.anexo)}
                          disabled={!isOnline || downloadingUrl === file.url}
                          className="text-[10px] font-bold px-2 py-1 rounded-lg bg-sky-500/15 text-sky-300 border border-sky-500/30 disabled:opacity-40 cursor-pointer"
                        >
                          Baixar
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Barra de Navegação Inferior Fixa para Celular */}
      <nav
        aria-label="Navegação do Piloto"
        className="fixed bottom-0 inset-x-0 z-40 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <div className="max-w-lg mx-auto grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('voos')}
            className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer ${
              activeTab === 'voos'
                ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen className="w-4 h-4 mb-0.5" />
            <span>Diário</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('porte')}
            className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer ${
              activeTab === 'porte'
                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileText className="w-4 h-4 mb-0.5" />
            <span>Docs ({requiredPorteFiles.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('offline')}
            className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer ${
              activeTab === 'offline'
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <HardDriveDownload className="w-4 h-4 mb-0.5" />
            <span>
              Offline
              {pendingVoosAircraft.length > 0 ? ` (${pendingVoosAircraft.length})` : ''}
            </span>
          </button>
        </div>
      </nav>

      <VooRbac91FormModal
        open={isVooFormOpen}
        mode={vooFormMode}
        aeronave={aeronave}
        initialVoo={editingVoo}
        defaultPilotoNome={pilotoUser?.nome || ''}
        defaultPilotoCanac={pilotoUser?.canac || ''}
        isOnline={isOnline}
        onClose={() => setIsVooFormOpen(false)}
        onSubmitCreate={handleSubmitCreateVoo}
        onSubmitRectify={handleSubmitRectifyVoo}
      />

      <VooDetailAuditModal
        voo={detailVoo}
        aeronave={aeronave}
        userRole="piloto"
        actorNome={pilotoUser?.nome || ''}
        actorDocumento={pilotoUser?.canac ? `ANAC ${pilotoUser.canac}` : undefined}
        isOnline={isOnline}
        onClose={() => setDetailVoo(null)}
        onSignPiloto={handleSignPiloto}
        onRectify={openRetificarVoo}
        onResolveDiscrepancia={handleResolveDiscrepancia}
      />

      {/* Modal de Visualização Offline-First de PDF / Imagem */}
      {pdfPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/95 flex flex-col"
          onClick={() => setPdfPreview(null)}
        >
          <div
            className="flex items-center justify-between gap-2 px-4 py-3 bg-slate-900 border-b border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0">
              <p className="text-xs font-bold text-white truncate">{pdfPreview.nome}</p>
              <p className="text-[10px] text-emerald-400 font-mono">
                {cachedFilesMap[pdfPreview.dados] ? 'Disponível Offline' : 'Carregado'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              {pdfPreviewUrl && (
                <>
                  <a
                    href={pdfPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-500/15 border border-sky-500/35 text-[11px] font-bold text-sky-300"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Tela Cheia
                  </a>
                  <a
                    href={pdfPreviewUrl}
                    download={pdfPreview.nome}
                    className="p-2 rounded-lg bg-slate-800 text-slate-200 hover:text-white"
                    title="Baixar arquivo"
                  >
                    <Download className="w-4 h-4" />
                  </a>
                </>
              )}
              <button
                type="button"
                onClick={() => setPdfPreview(null)}
                className="p-2 rounded-lg bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 bg-slate-950 p-1 sm:p-3 flex items-center justify-center overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {pdfPreviewLoading ? (
              <div className="text-xs text-slate-400 font-mono">
                Abrindo documento do armazenamento local...
              </div>
            ) : pdfPreviewError ? (
              <div className="max-w-sm bg-slate-900 border border-amber-500/35 rounded-2xl p-6 text-center space-y-3">
                <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                <p className="text-xs text-amber-200 leading-relaxed">{pdfPreviewError}</p>
                <button
                  type="button"
                  onClick={() => setPdfPreview(null)}
                  className="w-full py-2 rounded-xl bg-slate-800 text-xs font-bold text-white cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            ) : pdfPreviewUrl && isImageAnexo(pdfPreview) ? (
              <img
                src={pdfPreviewUrl}
                alt={pdfPreview.nome}
                className="max-h-full max-w-full rounded-xl object-contain"
              />
            ) : pdfPreviewBlob || pdfPreviewUrl ? (
              <InlinePdfViewer
                blob={pdfPreviewBlob}
                url={pdfPreviewUrl}
                fileName={pdfPreview.nome}
              />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
