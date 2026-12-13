/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Aeronave, Cliente, HistoricoVoo, ComponenteControlado, InspecaoPeriodica, RevisaoLaudo, AnexoComponente, Caderneta, HistoricoCumprimento } from '../types';
import { calcularAlerta, calcularTodosAlertas, calcularAlertaInspecao, calcularTodosAlertasInspecoes, formatDataBR, obterDataHojeISO } from '../utils';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  getAeronaveDetailCache,
  saveAeronaveDetailCache,
  queuePendingVoo,
  getPendingVoos,
  removePendingVoo,
  resolveAnexoObjectUrl,
  OFFLINE_EVENTS,
} from '../utils/offlineStore';
import {
  isImageAnexo,
  getAnexoDownloadUrl,
  isSameAttachmentRef,
  buildComponentePorteOptions,
  buildInspecaoPorteOptions,
  getDefaultLatestPorteKeys,
} from '../utils/porteObrigatorio';
import {
  filterVoosUltimos30Dias,
  generateDiarioRbac91PdfBlob,
  getFuncaoLabel,
  getNaturezaLabel,
  getPrazoAssinaturaOperador,
} from '../utils/diarioRbac91';
import {
  Wrench,
  Gauge,
  Calendar,
  History,
  FileText,
  Upload,
  AlertTriangle,
  CheckCircle,
  CheckCircle2,
  Plus,
  Trash2,
  Download,
  Printer,
  ChevronRight,
  Clock,
  User,
  ShieldAlert,
  ShieldCheck,
  Paperclip,
  Activity,
  FileSpreadsheet,
  FileCheck2,
  X,
  Eye,
  Edit3,
  PenTool,
  ClipboardCheck,
  CloudUpload,
  BookOpen,
  ExternalLink
} from 'lucide-react';
import InlinePdfViewer from './InlinePdfViewer';
import { VooRbac91FormModal, VooDetailAuditModal } from './DiarioRbac91Modals';

const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024; // 50MB

const serializeAnexosForSave = (list: AnexoComponente[]): AnexoComponente[] =>
  list.map((a) => ({
    nome: a.nome,
    dados: a.dados.startsWith('data:') ? a.dados : '',
    ...(typeof a.preserveIndex === 'number' ? { preserveIndex: a.preserveIndex } : {}),
    ...(a.isImage ? { isImage: true } : {}),
  }));

interface AeronaveDetailProps {
  aeronave: Aeronave;
  cliente: Cliente;
  onRefreshAeronave: () => void;
  userRole?: 'admin' | 'cliente' | 'oficina' | 'piloto' | null;
  pilotoUser?: { id: string; nome: string; email: string; canac?: string } | null;
}

export default function AeronaveDetail({
  aeronave,
  cliente,
  onRefreshAeronave,
  userRole,
  pilotoUser
}: AeronaveDetailProps) {
  const isPilotOnly = userRole === 'piloto';
  const [activeTab, setActiveTab] = useState<'mapa' | 'componentes' | 'inspecoes' | 'voos' | 'cadernetas' | 'laudos' | 'porte'>(
    isPilotOnly ? 'voos' : 'mapa'
  );

  useEffect(() => {
    if (isPilotOnly && activeTab !== 'voos' && activeTab !== 'porte') {
      setActiveTab('voos');
    }
  }, [isPilotOnly, activeTab]);
  
  // Dados dinâmicos buscados do servidor
  const [componentes, setComponentes] = useState<ComponenteControlado[]>([]);
  const [inspecoes, setInspecoes] = useState<InspecaoPeriodica[]>([]);
  const [voos, setVoos] = useState<HistoricoVoo[]>([]);
  const [revisoes, setRevisoes] = useState<RevisaoLaudo[]>([]);
  const [cadernetas, setCadernetas] = useState<Caderneta[]>([]);
  const [loading, setLoading] = useState(false);
  const [alertFilter, setAlertFilter] = useState<'todos' | 'critico' | 'atencao'>('todos');
  const [mapaSistemaFilter, setMapaSistemaFilter] = useState<'todos' | 'celula' | 'motor' | 'helice'>('todos');
  const [compSistemaFilter, setCompSistemaFilter] = useState<'todos' | 'celula' | 'motor' | 'helice'>('todos');
  const [inspSistemaFilter, setInspSistemaFilter] = useState<'todos' | 'celula' | 'motor'>('todos');
  const [cadFilter, setCadFilter] = useState<'todos' | 'celula' | 'motor' | 'helice'>('todos');

  const { isOnline } = useOnlineStatus();

  // Diário de Bordo RBAC 91 (Modais, filtros e confirmações)
  const [isVooFormOpen, setIsVooFormOpen] = useState(false);
  const [vooFormMode, setVooFormMode] = useState<'create' | 'rectify'>('create');
  const [editingVoo, setEditingVoo] = useState<HistoricoVoo | null>(null);
  const [detailVoo, setDetailVoo] = useState<HistoricoVoo | null>(null);
  const [vooFilter, setVooFilter] = useState<'30d' | 'todos' | 'pendentes' | 'discrepancias'>('30d');
  const [confirmDeleteVooId, setConfirmDeleteVooId] = useState<string | null>(null);
  const [batchSigningOperador, setBatchSigningOperador] = useState(false);
  const [vooListNotice, setVooListNotice] = useState<{ type: 'info' | 'warning' | 'success'; text: string } | null>(null);

  // Formulário: Cadastrar Componente
  const [isCompFormOpen, setIsCompFormOpen] = useState(false);
  const [compEditing, setCompEditing] = useState<ComponenteControlado | null>(null);
  const [compNome, setCompNome] = useState('');
  const [compPartNumber, setCompPartNumber] = useState('');
  const [compSerialNumber, setCompSerialNumber] = useState('');
  const [compLimiteHoras, setCompLimiteHoras] = useState(500);
  const [compLimiteDias, setCompLimiteDias] = useState(365);
  const [compSistema, setCompSistema] = useState<'celula' | 'motor' | 'helice'>('celula');
  const [compHorasInstalacao, setCompHorasInstalacao] = useState(aeronave.horasTotais);
  const [compHorasInstalacaoMotor, setCompHorasInstalacaoMotor] = useState(aeronave.horasMotor);
  const [compHorasInstalacaoHelice, setCompHorasInstalacaoHelice] = useState(aeronave.horasHelice);
  const [compDataInstalacao, setCompDataInstalacao] = useState(new Date().toISOString().split('T')[0]);
  const [compUltimaRevisaoHoras, setCompUltimaRevisaoHoras] = useState(0);
  const [compUltimaRevisaoData, setCompUltimaRevisaoData] = useState(new Date().toISOString().split('T')[0]);
  const [compAttachments, setCompAttachments] = useState<AnexoComponente[]>([]);
  const [compError, setCompError] = useState<string | null>(null);
  const [compMarca, setCompMarca] = useState('');
  const [compOficinaExecutante, setCompOficinaExecutante] = useState('');
  const [compCondicao, setCompCondicao] = useState<'novo' | 'overhaul'>('novo');
  const [compPorteObrigatorio, setCompPorteObrigatorio] = useState(false);
  const [compPorteObrigatorioAnexos, setCompPorteObrigatorioAnexos] = useState<string[] | null>(null);

  const getAeronaveHoursForSistema = (sistema: 'celula' | 'motor' | 'helice') => {
    if (sistema === 'motor') return aeronave.horasMotor || 0;
    if (sistema === 'helice') return aeronave.horasHelice || 0;
    return aeronave.horasTotais || 0;
  };

  // Formulário: Inspeções Periódicas
  const [isInspFormOpen, setIsInspFormOpen] = useState(false);
  const [inspEditing, setInspEditing] = useState<InspecaoPeriodica | null>(null);
  const [inspNome, setInspNome] = useState('');
  const [inspSistema, setInspSistema] = useState<'celula' | 'motor'>('celula');
  const [inspConteudo, setInspConteudo] = useState('');
  const [inspObservacao, setInspObservacao] = useState('');
  const [inspLimiteHoras, setInspLimiteHoras] = useState(50);
  const [inspLimiteDias, setInspLimiteDias] = useState(365);
  const [inspDataRealizacao, setInspDataRealizacao] = useState(obterDataHojeISO());
  const [inspHorasCelula, setInspHorasCelula] = useState(aeronave.horasTotais);
  const [inspHorasMotor, setInspHorasMotor] = useState(aeronave.horasMotor || 0);
  const [inspOficinaExecutante, setInspOficinaExecutante] = useState('');
  const [inspPorteObrigatorio, setInspPorteObrigatorio] = useState(false);
  const [inspPorteObrigatorioAnexos, setInspPorteObrigatorioAnexos] = useState<string[] | null>(null);

  // Formulário: Nova Revisão / Carga de Laudo / Renovação de CVA
  const [isRevFormOpen, setIsRevFormOpen] = useState(false);
  const [revData, setRevData] = useState(obterDataHojeISO());
  const [revHoras, setRevHoras] = useState(aeronave.horasTotais);
  const [revHorasMotor, setRevHorasMotor] = useState(aeronave.horasMotor || 0);
  const [revHorasHelice, setRevHorasHelice] = useState(aeronave.horasHelice || 0);
  const [revTipo, setRevTipo] = useState<'preventiva' | 'corretiva' | 'periodica' | 'cva'>('periodica');
  const [revDescricao, setRevDescricao] = useState('');
  const [revOficina, setRevOficina] = useState('');
  const [revComponenteId, setRevComponenteId] = useState<string>('');
  const [revCvaCompIds, setRevCvaCompIds] = useState<string[]>([]);
  const [revCvaInspIds, setRevCvaInspIds] = useState<string[]>([]);
  const [cvaCompSearch, setCvaCompSearch] = useState('');
  const [cvaInspSearch, setCvaInspSearch] = useState('');
  const [revSaving, setRevSaving] = useState(false);
  const [revError, setRevError] = useState<string | null>(null);
  const [revListError, setRevListError] = useState<string | null>(null);
  const [addingPdfRevId, setAddingPdfRevId] = useState<string | null>(null);
  const [editingOficinaRevId, setEditingOficinaRevId] = useState<string | null>(null);
  const [editingOficinaValue, setEditingOficinaValue] = useState('');
  const [savingOficinaRevId, setSavingOficinaRevId] = useState<string | null>(null);
  const [revAttachments, setRevAttachments] = useState<AnexoComponente[]>([]);

  // Formulário: Cadernetas (Célula, Motor, Hélice)
  const [isCadFormOpen, setIsCadFormOpen] = useState(false);
  const [cadEditing, setCadEditing] = useState<Caderneta | null>(null);
  const [cadTipo, setCadTipo] = useState<'celula' | 'motor' | 'helice'>('celula');
  const [cadNome, setCadNome] = useState('');
  const [cadFabricante, setCadFabricante] = useState('');
  const [cadModelo, setCadModelo] = useState('');
  const [cadNumeroSerie, setCadNumeroSerie] = useState('');
  const [cadAttachments, setCadAttachments] = useState<AnexoComponente[]>([]);
  const [cadError, setCadError] = useState<string | null>(null);
  const [cadSaving, setCadSaving] = useState(false);
  const [cadDeleteConfirmId, setCadDeleteConfirmId] = useState<string | null>(null);
  const [pdfPreview, setPdfPreview] = useState<AnexoComponente | null>(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pdfPreviewBlob, setPdfPreviewBlob] = useState<Blob | null>(null);
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false);
  const [pdfPreviewError, setPdfPreviewError] = useState<string | null>(null);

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
      })
      .catch((err: any) => {
        if (!cancelled) {
          setPdfPreviewError(err?.message || 'Não foi possível carregar o documento.');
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
  }, [pdfPreview, aeronave.id]);

  // --- CARGA DE DADOS (COM CACHE OFFLINE + FILA DE VOOS PENDENTES) ---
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
        if (cached.cadernetas) {
          setCadernetas(cached.cadernetas);
        }
      } else {
        setVoos(pendingOrdered);
      }
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await applyOfflineFallback();
      setLoading(false);
      return;
    }

    try {
      const [compRes, inspRes, voosRes, revRes, cadRes] = await Promise.all([
        fetch(`/api/componentes?aeronaveId=${aeronave.id}`),
        fetch(`/api/inspecoes-periodicas?aeronaveId=${aeronave.id}`),
        fetch(`/api/historico?aeronaveId=${aeronave.id}`),
        fetch(`/api/revisoes?aeronaveId=${aeronave.id}`),
        fetch(`/api/cadernetas?aeronaveId=${aeronave.id}`)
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
        const cadData = isJsonOk(cadRes) ? await cadRes.json() : [];

        setComponentes(compData);
        setInspecoes(inspData);
        setRevisoes(revData);
        setCadernetas(cadData);

        const serverIds = new Set((voosData as HistoricoVoo[]).map((v) => v.id));
        const onlyPending = pendingOrdered.filter((p) => !serverIds.has(p.id));
        setVoos([...onlyPending, ...voosData]);

        void saveAeronaveDetailCache(aeronave.id, {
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
      setLoading(false);
    }
  }, [aeronave.id]);

  useEffect(() => {
    void fetchData();

    const onSyncOrPending = () => {
      void fetchData();
    };
    window.addEventListener(OFFLINE_EVENTS.SYNC_COMPLETE, onSyncOrPending);
    window.addEventListener(OFFLINE_EVENTS.PENDING_CHANGED, onSyncOrPending);
    return () => {
      window.removeEventListener(OFFLINE_EVENTS.SYNC_COMPLETE, onSyncOrPending);
      window.removeEventListener(OFFLINE_EVENTS.PENDING_CHANGED, onSyncOrPending);
    };
  }, [fetchData]);

  // Calcula os alertas com base nas horas atuais da aeronave (Componentes + Inspeções Periódicas)
  const alertasComponentes = calcularTodosAlertas(componentes, aeronave);
  const alertasInspecoes = calcularTodosAlertasInspecoes(inspecoes, aeronave);
  const alertas = [...alertasComponentes, ...alertasInspecoes];
  const alertasPorStatus = alertas.filter(a => {
    if (alertFilter === 'critico') return a.status === 'critico';
    if (alertFilter === 'atencao') return a.status === 'atencao';
    return true;
  });
  const alertasFiltrados = alertasPorStatus.filter(a => {
    const sis = a.sistema || 'celula';
    if (mapaSistemaFilter !== 'todos') return sis === mapaSistemaFilter;
    return true;
  });

  const countCriticos = alertas.filter(a => a.status === 'critico').length;
  const countAtencao = alertas.filter(a => a.status === 'atencao').length;
  const componentesPorteObrigatorio = componentes.filter((c) => Boolean(c.porteObrigatorio));
  const inspecoesPorteObrigatorio = inspecoes.filter((i) => Boolean(i.porteObrigatorio));
  const porteObrigatorioCount = componentesPorteObrigatorio.length + inspecoesPorteObrigatorio.length;

  // --- DIÁRIO DE BORDO RBAC 91 (CRIAÇÃO, RETIFICAÇÃO, ASSINATURAS & PDF) ---
  useEffect(() => {
    if (!detailVoo) return;
    const latest = voos.find((v) => v.id === detailVoo.id);
    if (latest) setDetailVoo(latest);
  }, [voos, detailVoo]);

  const voosUltimos30 = useMemo(() => filterVoosUltimos30Dias(voos), [voos]);
  const voosPendentesOperador = useMemo(
    () => voos.filter((v) => !v.pendingSync && !v.assinaturaOperadorEm),
    [voos]
  );
  const voosDiscrepancias = useMemo(
    () => voos.filter((v) => v.discrepanciaStatus === 'com_discrepancias' || Boolean(v.discrepanciaTexto)),
    [voos]
  );
  const filteredVoos = useMemo(() => {
    if (vooFilter === '30d') return voosUltimos30;
    if (vooFilter === 'pendentes') return voosPendentesOperador;
    if (vooFilter === 'discrepancias') return voosDiscrepancias;
    return voos;
  }, [vooFilter, voosUltimos30, voosPendentesOperador, voosDiscrepancias, voos]);

  const actorNomePadrao =
    userRole === 'piloto'
      ? pilotoUser?.nome || 'Piloto'
      : userRole === 'cliente'
      ? cliente.nome
      : userRole === 'oficina'
      ? 'Oficina / Manutenção'
      : 'Administração';
  const actorPerfilPadrao =
    userRole === 'piloto'
      ? 'piloto'
      : userRole === 'cliente'
      ? 'cliente'
      : userRole === 'oficina'
      ? 'oficina'
      : 'admin';
  const actorDocPadrao =
    userRole === 'piloto'
      ? pilotoUser?.canac
        ? `ANAC ${pilotoUser.canac}`
        : undefined
      : cliente.documento || undefined;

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
      setVooListNotice({
        type: 'info',
        text: `Etapa salva offline (${vooPayload.horasVoo.toFixed(2)} hs Partida → Corte). As horas já foram atualizadas e a etapa será sincronizada automaticamente ao reconectar.`,
      });
      onRefreshAeronave();
      void fetchData();
      return null;
    };

    if (!isOnline) {
      return await saveOffline();
    }

    try {
      const response = await fetch('/api/historico', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(vooPayload),
      });
      if (response.ok) {
        setVooListNotice({
          type: 'success',
          text: `Etapa ${vooPayload.de} → ${vooPayload.para} (${vooPayload.horasVoo.toFixed(2)} hs) registrada no Diário RBAC 91.`,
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
    if (!isOnline) {
      return 'Conecte-se à internet para registrar uma retificação oficial.';
    }
    try {
      const response = await fetch(`/api/historico/${vooId}/retificar`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...updates,
          actor: {
            nome: actorNomePadrao,
            perfil: actorPerfilPadrao,
            documento: actorDocPadrao,
          },
        }),
      });
      if (response.ok) {
        setVooListNotice({
          type: 'success',
          text: 'Etapa retificada e registrada na trilha de auditoria RBAC 91.',
        });
        onRefreshAeronave();
        void fetchData();
        return null;
      }
      const errData = await response.json().catch(() => null);
      return errData?.error || 'Não foi possível retificar a etapa.';
    } catch {
      return 'Falha de conexão ao retificar etapa.';
    }
  };

  const handleSignPiloto = async (voo: HistoricoVoo) => {
    if (!isOnline) {
      setVooListNotice({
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
          nome: pilotoUser?.nome || voo.piloto || actorNomePadrao,
          canac: pilotoUser?.canac || voo.canac,
        }),
      });
      if (res.ok) {
        setVooListNotice({
          type: 'success',
          text: 'Etapa assinada pelo Piloto em Comando (PIC).',
        });
        void fetchData();
      } else {
        const err = await res.json().catch(() => null);
        setVooListNotice({ type: 'warning', text: err?.error || 'Não foi possível assinar como PIC.' });
      }
    } catch {
      setVooListNotice({ type: 'warning', text: 'Falha de conexão ao assinar etapa.' });
    }
  };

  const handleSignOperador = async (voo: HistoricoVoo) => {
    if (!isOnline) {
      setVooListNotice({
        type: 'warning',
        text: 'Conecte-se à internet para registrar a assinatura do Operador / Proprietário.',
      });
      return;
    }
    try {
      const res = await fetch(`/api/historico/${voo.id}/assinar-operador`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: cliente.nome || actorNomePadrao,
          perfil: userRole === 'admin' ? 'admin' : 'cliente',
          documento: cliente.documento || undefined,
        }),
      });
      if (res.ok) {
        setVooListNotice({
          type: 'success',
          text: 'Etapa conferida e assinada pelo Operador / Proprietário.',
        });
        void fetchData();
      } else {
        const err = await res.json().catch(() => null);
        setVooListNotice({ type: 'warning', text: err?.error || 'Não foi possível assinar como Operador.' });
      }
    } catch {
      setVooListNotice({ type: 'warning', text: 'Falha de conexão ao registrar assinatura do Operador.' });
    }
  };

  const handleSignOperadorBatch = async () => {
    if (!isOnline) {
      setVooListNotice({
        type: 'warning',
        text: 'Conecte-se à internet para assinar as etapas pendentes em lote.',
      });
      return;
    }
    if (voosPendentesOperador.length === 0) return;
    setBatchSigningOperador(true);
    try {
      const res = await fetch('/api/historico/assinar-operador-lote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aeronaveId: aeronave.id,
          vooIds: voosPendentesOperador.map((v) => v.id),
          nome: cliente.nome || actorNomePadrao,
          perfil: userRole === 'admin' ? 'admin' : 'cliente',
          documento: cliente.documento || undefined,
        }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        setVooListNotice({
          type: 'success',
          text: `${data?.assinados ?? voosPendentesOperador.length} etapa(s) conferida(s) e assinada(s) pelo Operador / Proprietário.`,
        });
        void fetchData();
      } else {
        const err = await res.json().catch(() => null);
        setVooListNotice({ type: 'warning', text: err?.error || 'Falha ao assinar lote de etapas.' });
      }
    } catch {
      setVooListNotice({ type: 'warning', text: 'Falha de conexão ao assinar etapas em lote.' });
    } finally {
      setBatchSigningOperador(false);
    }
  };

  const handleResolveDiscrepancia = async (
    voo: HistoricoVoo,
    payload: { texto: string; executante: string; data: string }
  ): Promise<string | null> => {
    if (!isOnline) {
      return 'Conecte-se à internet para salvar a ação corretiva.';
    }
    try {
      const res = await fetch(`/api/historico/${voo.id}/acao-corretiva`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          actor: {
            nome: actorNomePadrao,
            perfil: actorPerfilPadrao,
            documento: actorDocPadrao,
          },
        }),
      });
      if (res.ok) {
        setVooListNotice({
          type: 'success',
          text: 'Ação corretiva registrada na Parte II com sucesso.',
        });
        void fetchData();
        return null;
      }
      const err = await res.json().catch(() => null);
      return err?.error || 'Não foi possível salvar a ação corretiva.';
    } catch {
      return 'Falha de conexão ao salvar ação corretiva.';
    }
  };

  const handleOpenPdfMirror = () => {
    const scopeLabel =
      vooFilter === '30d'
        ? 'Últimos 30 dias (Art. 7º)'
        : vooFilter === 'pendentes'
        ? 'Pendentes Assinatura Operador'
        : vooFilter === 'discrepancias'
        ? 'Discrepâncias Técnicas (Parte II)'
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
      setConfirmDeleteVooId(null);
      setVooListNotice({
        type: 'info',
        text: 'Etapa removida da fila offline antes do envio.',
      });
      onRefreshAeronave();
      void fetchData();
      return;
    }

    if (voo.assinaturaPilotoEm || voo.assinaturaOperadorEm) {
      setConfirmDeleteVooId(null);
      setVooListNotice({
        type: 'warning',
        text: 'Etapas assinadas no Diário RBAC 91 são imutáveis e não podem ser excluídas. Use "Retificar".',
      });
      return;
    }

    if (!isOnline) {
      setConfirmDeleteVooId(null);
      setVooListNotice({
        type: 'warning',
        text: 'Para excluir um registro já sincronizado, é necessário estar conectado à internet.',
      });
      return;
    }

    try {
      const res = await fetch(`/api/historico/${voo.id}`, { method: 'DELETE' });
      if (res.ok) {
        setConfirmDeleteVooId(null);
        onRefreshAeronave();
        void fetchData();
      } else {
        const err = await res.json().catch(() => null);
        setConfirmDeleteVooId(null);
        setVooListNotice({
          type: 'warning',
          text: err?.error || 'Não foi possível excluir esta etapa.',
        });
      }
    } catch {
      setConfirmDeleteVooId(null);
      setVooListNotice({
        type: 'warning',
        text: 'Falha de conexão ao tentar excluir etapa.',
      });
    }
  };

  // --- SUBMISSÃO COMPONENTE ---
  const handleSaveComponente = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compNome.trim()) return;

    // Salva exatamente as horas informadas de uso acumulado do componente, preservando revisões já registradas após a instalação
    const hasPosteriorRevisao = Boolean(
      compEditing && compUltimaRevisaoData && (!compDataInstalacao || compUltimaRevisaoData > compDataInstalacao)
    );
    const dbUltimaRevisaoHoras = compCondicao === 'novo' ? 0 : Number(compUltimaRevisaoHoras || 0);
    const dbUltimaRevisaoData =
      compCondicao === 'novo' && !hasPosteriorRevisao
        ? compDataInstalacao
        : (compUltimaRevisaoData || compDataInstalacao);

    const serializedCompAttachments = serializeAnexosForSave(compAttachments);
    const compOptionsForSave = buildComponentePorteOptions(compEditing?.id, compAttachments, revisoes);
    const resolvedCompPorteAnexos = compPorteObrigatorio
      ? compPorteObrigatorioAnexos !== null
        ? compPorteObrigatorioAnexos
        : getDefaultLatestPorteKeys(compOptionsForSave)
      : compPorteObrigatorioAnexos;

    const compPayload = {
      id: compEditing?.id,
      aeronaveId: aeronave.id,
      nome: compNome.trim(),
      partNumber: compPartNumber.trim(),
      serialNumber: compSerialNumber.trim(),
      limiteHoras: Number(compLimiteHoras || 0),
      limiteDias: Number(compLimiteDias || 0),
      horasInstalacao: Number(compHorasInstalacao || 0),
      horasInstalacaoMotor: Number(compHorasInstalacaoMotor || 0),
      horasInstalacaoHelice: Number(compHorasInstalacaoHelice || 0),
      dataInstalacao: compDataInstalacao,
      ultimaRevisaoHoras: dbUltimaRevisaoHoras,
      ultimaRevisaoData: dbUltimaRevisaoData,
      anexos: serializedCompAttachments,
      nomeAnexo: serializedCompAttachments[0]?.nome || undefined,
      dadosAnexo: serializedCompAttachments[0]?.dados || undefined,
      marca: compMarca.trim() || undefined,
      condicao: compCondicao,
      oficinaExecutante: compOficinaExecutante.trim() || undefined,
      sistema: compSistema,
      porteObrigatorio: compPorteObrigatorio,
      porteObrigatorioAnexos: resolvedCompPorteAnexos
    };

    try {
      const url = '/api/componentes';
      const method = compEditing ? 'PUT' : 'POST';
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(compPayload)
      });
      if (response.ok) {
        setIsCompFormOpen(false);
        setCompEditing(null);
        fetchData();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleEditComponente = (c: ComponenteControlado) => {
    setCompEditing(c);
    setCompNome(c.nome);
    setCompPartNumber(c.partNumber || '');
    setCompSerialNumber(c.serialNumber || '');
    setCompLimiteHoras(c.limiteHoras);
    setCompLimiteDias(c.limiteDias);
    setCompSistema(c.sistema || 'celula');
    setCompHorasInstalacao(c.horasInstalacao);
    setCompHorasInstalacaoMotor(c.horasInstalacaoMotor || 0);
    setCompHorasInstalacaoHelice(c.horasInstalacaoHelice || 0);
    setCompDataInstalacao(c.dataInstalacao);

    // Em representação direta, c.ultimaRevisaoHoras armazena diretamente as horas de uso do componente
    setCompUltimaRevisaoHoras(c.condicao === 'novo' ? 0 : c.ultimaRevisaoHoras);

    setCompUltimaRevisaoData(c.ultimaRevisaoData);
    const initialAttachments: AnexoComponente[] =
      c.anexos && c.anexos.length > 0
        ? c.anexos
        : c.nomeAnexo && c.dadosAnexo
        ? [{ nome: c.nomeAnexo, dados: c.dadosAnexo }]
        : [];
    setCompAttachments(initialAttachments);
    setCompError(null);
    setCompMarca(c.marca || '');
    setCompOficinaExecutante(c.oficinaExecutante || '');
    setCompCondicao(c.condicao || 'novo');
    setCompPorteObrigatorio(Boolean(c.porteObrigatorio));
    setCompPorteObrigatorioAnexos(Array.isArray(c.porteObrigatorioAnexos) ? c.porteObrigatorioAnexos : null);
    setIsCompFormOpen(true);
  };

  const handleDeleteComponente = async (id: string) => {
    if (confirm('Deseja realmente remover este componente controlado? Os logs históricos relacionados deixarão de referenciá-lo.')) {
      try {
        const res = await fetch(`/api/componentes/${id}`, { method: 'DELETE' });
        if (res.ok) fetchData();
      } catch (e) {
        console.error(e);
      }
    }
  };

  // --- PROCESSAR ANEXO (CONVERSÃO BASE64) ---
  const handleRevFilesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    if (files.length === 0) return;

    setRevError(null);
    const oversized = files.filter((f) => f.size > MAX_ATTACHMENT_BYTES);
    if (oversized.length > 0) {
      setRevError(`Arquivo(s) acima do limite de 50MB ignorado(s): ${oversized.map((f) => f.name).join(', ')}.`);
    }

    const validFiles = files.filter((f) => f.size <= MAX_ATTACHMENT_BYTES);
    validFiles.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const data = reader.result as string;
        setRevAttachments((prev) => [...prev, { nome: file.name, dados: data }]);
      };
      reader.readAsDataURL(file);
    });

    e.target.value = '';
  };

  const handleRemoveRevAttachment = (index: number) => {
    setRevAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleCompFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    if (files.length === 0) return;

    setCompError(null);
    const oversized = files.filter(f => f.size > MAX_ATTACHMENT_BYTES);
    if (oversized.length > 0) {
      setCompError(`O(s) arquivo(s) ${oversized.map(f => f.name).join(', ')} excede(m) o limite de 50MB por arquivo e foi(ram) ignorado(s).`);
    }

    const validFiles = files.filter(f => f.size <= MAX_ATTACHMENT_BYTES);
    validFiles.forEach(file => {
      const reader = new FileReader();
      reader.onload = () => {
        const data = reader.result as string;
        setCompAttachments(prev => [...prev, { nome: file.name, dados: data }]);
      };
      reader.readAsDataURL(file);
    });

    e.target.value = '';
  };

  const handleRemoveCompAttachment = (index: number) => {
    setCompAttachments(prev => prev.filter((_, i) => i !== index));
    setCompPorteObrigatorioAnexos((prev) => {
      if (!prev) return prev;
      return prev
        .map((k) => {
          if (!k.startsWith('comp:')) return k;
          const rest = k.slice(5);
          const sep = rest.indexOf(':');
          if (sep === -1) return k;
          const idx = Number(rest.slice(0, sep));
          const nome = rest.slice(sep + 1);
          if (idx === index) return null;
          if (idx > index) return `comp:${idx - 1}:${nome}`;
          return k;
        })
        .filter((k): k is string => k !== null);
    });
  };

  const openNovoComponente = () => {
    setCompEditing(null);
    setCompNome('');
    setCompPartNumber('');
    setCompSerialNumber('');
    setCompLimiteHoras(500);
    setCompLimiteDias(365);
    setCompSistema('celula');
    setCompHorasInstalacao(aeronave.horasTotais);
    setCompHorasInstalacaoMotor(aeronave.horasMotor);
    setCompHorasInstalacaoHelice(aeronave.horasHelice);
    setCompDataInstalacao(new Date().toISOString().split('T')[0]);
    setCompUltimaRevisaoHoras(0);
    setCompUltimaRevisaoData(new Date().toISOString().split('T')[0]);
    setCompAttachments([]);
    setCompError(null);
    setCompMarca('');
    setCompOficinaExecutante('');
    setCompCondicao('novo');
    setCompPorteObrigatorio(false);
    setCompPorteObrigatorioAnexos(null);
    setIsCompFormOpen(true);
  };

  // --- SUBMISSÃO INSPEÇÕES PERIÓDICAS ---
  const openNovaInspecao = () => {
    setInspEditing(null);
    setInspNome('');
    setInspSistema('celula');
    setInspConteudo('');
    setInspObservacao('');
    setInspLimiteHoras(50);
    setInspLimiteDias(365);
    setInspDataRealizacao(obterDataHojeISO());
    setInspHorasCelula(aeronave.horasTotais);
    setInspHorasMotor(aeronave.horasMotor || 0);
    setInspOficinaExecutante('');
    setInspPorteObrigatorio(false);
    setInspPorteObrigatorioAnexos(null);
    setIsInspFormOpen(true);
  };

  const handleEditInspecao = (insp: InspecaoPeriodica) => {
    setInspEditing(insp);
    setInspNome(insp.nome);
    setInspSistema(insp.sistema || 'celula');
    setInspConteudo(insp.conteudo || '');
    setInspObservacao(insp.observacao || '');
    setInspLimiteHoras(insp.limiteHoras || 0);
    setInspLimiteDias(insp.limiteDias || 0);
    setInspDataRealizacao(insp.dataRealizacao || obterDataHojeISO());
    setInspHorasCelula(insp.horasCelulaNaInspecao || 0);
    setInspHorasMotor(insp.horasMotorNaInspecao || 0);
    setInspOficinaExecutante(insp.oficinaExecutante || '');
    setInspPorteObrigatorio(Boolean(insp.porteObrigatorio));
    setInspPorteObrigatorioAnexos(Array.isArray(insp.porteObrigatorioAnexos) ? insp.porteObrigatorioAnexos : null);
    setIsInspFormOpen(true);
  };

  const handleSaveInspecao = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspNome.trim()) return;

    const inspOptionsForSave = buildInspecaoPorteOptions(inspEditing?.id, revisoes);
    const resolvedInspPorteAnexos = inspPorteObrigatorio
      ? inspPorteObrigatorioAnexos !== null
        ? inspPorteObrigatorioAnexos
        : getDefaultLatestPorteKeys(inspOptionsForSave)
      : inspPorteObrigatorioAnexos;

    const inspPayload = {
      id: inspEditing?.id,
      aeronaveId: aeronave.id,
      nome: inspNome.trim(),
      sistema: inspSistema,
      conteudo: inspConteudo.trim(),
      observacao: inspObservacao.trim() || undefined,
      limiteHoras: Number(inspLimiteHoras || 0),
      limiteDias: Number(inspLimiteDias || 0),
      dataRealizacao: inspDataRealizacao,
      horasCelulaNaInspecao: Number(inspHorasCelula || 0),
      horasMotorNaInspecao: inspSistema === 'motor' ? Number(inspHorasMotor || 0) : 0,
      oficinaExecutante: inspOficinaExecutante.trim() || undefined,
      porteObrigatorio: inspPorteObrigatorio,
      porteObrigatorioAnexos: resolvedInspPorteAnexos
    };

    try {
      const method = inspEditing ? 'PUT' : 'POST';
      const response = await fetch('/api/inspecoes-periodicas', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(inspPayload)
      });
      if (response.ok) {
        setIsInspFormOpen(false);
        setInspEditing(null);
        fetchData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteInspecao = async (id: string) => {
    if (confirm('Deseja realmente remover esta inspeção periódica?')) {
      try {
        const res = await fetch(`/api/inspecoes-periodicas/${id}`, { method: 'DELETE' });
        if (res.ok) fetchData();
      } catch (err) {
        console.error(err);
      }
    }
  };

  // --- SUBMISSÃO CADERNETAS (CÉLULA, MOTOR, HÉLICE) ---
  const openNovaCaderneta = (defaultTipo: 'celula' | 'motor' | 'helice' = 'celula') => {
    setCadEditing(null);
    setCadTipo(defaultTipo);
    setCadNome('');
    setCadFabricante('');
    setCadModelo('');
    setCadNumeroSerie('');
    setCadAttachments([]);
    setCadError(null);
    setIsCadFormOpen(true);
  };

  const handleEditCaderneta = (cad: Caderneta) => {
    setCadEditing(cad);
    setCadTipo(cad.tipo || 'celula');
    setCadNome(cad.nome || '');
    setCadFabricante(cad.fabricante || '');
    setCadModelo(cad.modelo || '');
    setCadNumeroSerie(cad.numeroSerie || '');
    setCadAttachments(Array.isArray(cad.anexos) ? cad.anexos : []);
    setCadError(null);
    setIsCadFormOpen(true);
  };

  const handleCadPdfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    if (files.length === 0) return;

    setCadError(null);
    const invalidType = files.filter(
      (f) => f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')
    );
    const oversized = files.filter((f) => f.size > MAX_ATTACHMENT_BYTES);

    if (invalidType.length > 0 || oversized.length > 0) {
      const msgs: string[] = [];
      if (invalidType.length > 0) {
        msgs.push(`Apenas arquivos PDF são aceitos (${invalidType.map((f) => f.name).join(', ')} ignorado).`);
      }
      if (oversized.length > 0) {
        msgs.push(`Arquivo(s) acima de 50MB ignorado(s): ${oversized.map((f) => f.name).join(', ')}.`);
      }
      setCadError(msgs.join(' '));
    }

    const validFiles = files.filter(
      (f) =>
        (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) &&
        f.size <= MAX_ATTACHMENT_BYTES
    );

    validFiles.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const data = reader.result as string;
        setCadAttachments((prev) => [...prev, { nome: file.name, dados: data }]);
      };
      reader.readAsDataURL(file);
    });

    e.target.value = '';
  };

  const handleRemoveCadAttachment = (index: number) => {
    setCadAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSaveCaderneta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cadNome.trim()) {
      setCadError('Informe o Nome da caderneta.');
      return;
    }

    setCadSaving(true);
    setCadError(null);

    const payload = {
      id: cadEditing?.id,
      aeronaveId: aeronave.id,
      tipo: cadTipo,
      nome: cadNome.trim(),
      fabricante: cadFabricante.trim(),
      modelo: cadModelo.trim(),
      numeroSerie: cadNumeroSerie.trim(),
      anexos: serializeAnexosForSave(cadAttachments),
    };

    try {
      const method = cadEditing ? 'PUT' : 'POST';
      const response = await fetch('/api/cadernetas', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        setIsCadFormOpen(false);
        setCadEditing(null);
        await fetchData();
      } else {
        const data = await response.json().catch(() => ({}));
        setCadError(data.error || 'Erro ao salvar caderneta.');
      }
    } catch (err) {
      console.error(err);
      setCadError('Sem conexão com o servidor ao salvar caderneta.');
    } finally {
      setCadSaving(false);
    }
  };

  const handleDeleteCaderneta = async (id: string) => {
    try {
      const res = await fetch(`/api/cadernetas/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setCadDeleteConfirmId(null);
        await fetchData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  // --- SUBMISSÃO REVISÃO / LAUDO / CVA ---
  const openNovaRevisao = (tipoDefault: 'periodica' | 'cva' = 'periodica') => {
    setRevTipo(tipoDefault);
    setRevData(obterDataHojeISO());
    setRevHoras(aeronave.horasTotais);
    setRevHorasMotor(aeronave.horasMotor || 0);
    setRevHorasHelice(aeronave.horasHelice || 0);
    setRevOficina('');
    setRevComponenteId('');
    setRevCvaCompIds([]);
    setRevCvaInspIds([]);
    setCvaCompSearch('');
    setCvaInspSearch('');
    setRevDescricao(
      tipoDefault === 'cva'
        ? 'Renovação de CVA com cumprimento dos componentes e inspeções periódicas selecionados.'
        : ''
    );
    setRevAttachments([]);
    setRevError(null);
    setIsRevFormOpen(true);
  };

  const handleAddRevisao = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revDescricao.trim()) return;

    setRevSaving(true);
    setRevError(null);
    const isCva = revTipo === 'cva';
    const payload = {
      aeronaveId: aeronave.id,
      componenteId: isCva ? undefined : (revComponenteId || undefined),
      componentesIds: isCva ? revCvaCompIds : (revComponenteId ? [revComponenteId] : []),
      inspecoesIds: isCva ? revCvaInspIds : [],
      data: revData,
      horasNaRevisao: Number(revHoras || 0),
      horasMotorNaRevisao: isCva ? Number(revHorasMotor || 0) : undefined,
      horasHeliceNaRevisao: isCva ? Number(revHorasHelice || 0) : undefined,
      oficinaExecutante: revOficina.trim() || undefined,
      tipo: revTipo,
      descricao: revDescricao.trim(),
      nomeAnexo: revAttachments[0]?.nome || undefined,
      dadosAnexo: revAttachments[0]?.dados || undefined,
      anexos: revAttachments
    };

    try {
      const response = await fetch('/api/revisoes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (response.ok) {
        setIsRevFormOpen(false);
        setRevDescricao('');
        setRevOficina('');
        setRevComponenteId('');
        setRevCvaCompIds([]);
        setRevCvaInspIds([]);
        setRevAttachments([]);
        setRevError(null);
        await fetchData(); // Recarrega revisões, componentes e inspeções atualizados!
        onRefreshAeronave();
      } else {
        const errData = await response.json().catch(() => ({}));
        setRevError(errData.error || 'Erro ao registrar revisão/CVA no servidor.');
      }
    } catch (e) {
      console.error(e);
      setRevError('Falha de comunicação com o servidor ao salvar revisão/CVA.');
    } finally {
      setRevSaving(false);
    }
  };

  const handleSaveRevisaoOficina = async (revisaoId: string) => {
    const clean = editingOficinaValue.trim();
    if (!clean) {
      setRevListError('Informe o nome da oficina executante.');
      return;
    }

    setSavingOficinaRevId(revisaoId);
    setRevListError(null);
    try {
      const response = await fetch(`/api/revisoes/${revisaoId}/oficina`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oficinaExecutante: clean }),
      });
      if (response.ok) {
        setEditingOficinaRevId(null);
        setEditingOficinaValue('');
        await fetchData();
      } else {
        const errData = await response.json().catch(() => ({}));
        setRevListError(errData.error || 'Erro ao atualizar oficina executante.');
      }
    } catch (err) {
      console.error(err);
      setRevListError('Falha de comunicação ao atualizar oficina executante.');
    } finally {
      setSavingOficinaRevId(null);
    }
  };

  const handleAppendPdfToRevisao = async (
    revisaoId: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files || []) as File[];
    e.target.value = '';
    if (files.length === 0) return;

    setRevListError(null);

    const invalidType = files.filter(
      (f) => f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')
    );
    const oversized = files.filter((f) => f.size > MAX_ATTACHMENT_BYTES);

    const warnings: string[] = [];
    if (invalidType.length > 0) {
      warnings.push(`Apenas arquivos PDF são aceitos (${invalidType.map((f) => f.name).join(', ')} ignorado).`);
    }
    if (oversized.length > 0) {
      warnings.push(`Arquivo(s) acima de 50MB ignorado(s): ${oversized.map((f) => f.name).join(', ')}.`);
    }

    const validFiles = files.filter(
      (f) =>
        (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) &&
        f.size <= MAX_ATTACHMENT_BYTES
    );

    if (validFiles.length === 0) {
      if (warnings.length > 0) setRevListError(warnings.join(' '));
      return;
    }

    setAddingPdfRevId(revisaoId);
    try {
      const novosAnexos = await Promise.all(
        validFiles.map(
          (file) =>
            new Promise<AnexoComponente>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve({ nome: file.name, dados: reader.result as string });
              reader.onerror = () => reject(new Error(`Falha ao ler o arquivo ${file.name}`));
              reader.readAsDataURL(file);
            })
        )
      );

      const response = await fetch(`/api/revisoes/${revisaoId}/anexos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anexos: novosAnexos }),
      });

      if (response.ok) {
        await fetchData();
        if (warnings.length > 0) setRevListError(warnings.join(' '));
      } else {
        const errData = await response.json().catch(() => ({}));
        setRevListError(errData.error || 'Erro ao adicionar PDF ao registro.');
      }
    } catch (err: any) {
      console.error(err);
      setRevListError(err?.message || 'Erro ao anexar PDF ao registro.');
    } finally {
      setAddingPdfRevId(null);
    }
  };

  const handleDeleteRevisao = async (id: string) => {
    if (confirm('Tem certeza de que deseja excluir este registro de revisão/CVA?')) {
      try {
        const res = await fetch(`/api/revisoes/${id}`, { method: 'DELETE' });
        if (res.ok) fetchData();
      } catch (e) {
        console.error(e);
      }
    }
  };

  const handlePrint = () => {
    window.print();
  };

  // Prepara formulário de laudo direcionado para um componente
  const openRevisaoForComponente = (c: ComponenteControlado) => {
    setRevTipo('periodica');
    setRevData(obterDataHojeISO());
    setRevComponenteId(c.id);
    setRevCvaCompIds([]);
    setRevCvaInspIds([]);
    setRevOficina('');
    setRevHoras(getAeronaveHoursForSistema(c.sistema || 'celula'));
    setRevDescricao(`Inspeção periódica realizada no componente ${c.nome}. PN: ${c.partNumber}, SN: ${c.serialNumber}.`);
    setRevAttachments([]);
    setRevError(null);
    setIsRevFormOpen(true);
    setActiveTab('laudos');
  };

  return (
    <div className="space-y-6" id={`aeronave-workspace-${aeronave.matricula}`}>
      {/* Visual principal da aeronave */}
      <div className="bg-slate-800/40 rounded-2xl p-4 sm:p-6 border border-slate-700/50 shadow-xl overflow-hidden flex flex-col gap-5">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-5 w-full">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-400">
              <span className="font-bold uppercase tracking-wider text-emerald-400">
                AERONAVE ATIVA
              </span>
              <span className="text-slate-600">·</span>
              <span>Operador: <strong className="text-slate-200">{cliente.nome}</strong></span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-display font-extrabold text-white tracking-tight flex flex-wrap items-center gap-2">
              {aeronave.matricula}
              <span className="text-xs font-semibold text-slate-300 px-2.5 py-1 bg-slate-700/50 rounded-lg border border-slate-600/30">
                {aeronave.fabricante} {aeronave.modelo}
              </span>
            </h1>
            <p className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
              <span>Fabricação: <strong className="text-slate-300">{aeronave.ano}</strong></span>
              {aeronave.numeroSerie && (
                <>
                  <span className="text-slate-600">·</span>
                  <span>S/N: <strong className="text-slate-300">{aeronave.numeroSerie}</strong></span>
                </>
              )}
              <span className="text-slate-600">·</span>
              <span>ID: <strong className="text-slate-300">{aeronave.id}</strong></span>
            </p>
          </div>
          
          <div className="bg-slate-900/60 backdrop-blur-md rounded-2xl p-4 border border-slate-700/30 w-full md:w-auto flex items-center gap-4 flex-shrink-0">
            <div className="p-2.5 bg-sky-500/10 text-sky-400 rounded-xl border border-sky-500/20 self-center">
              <Gauge className="w-6 h-6" />
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="grid grid-cols-3 gap-x-4 divide-x divide-slate-800">
                <div className="pr-2">
                  <p className="text-[9px] text-sky-400 font-bold uppercase tracking-wider mb-0.5">Célula</p>
                  <p className="text-sm sm:text-base font-black text-slate-100">{aeronave.horasTotais.toFixed(1)}<span className="text-[10px] font-normal text-slate-400 ml-0.5">hs</span></p>
                </div>
                <div className="px-3">
                  <p className="text-[9px] text-emerald-400 font-bold uppercase tracking-wider mb-0.5">Motor</p>
                  <p className="text-sm sm:text-base font-black text-slate-100">{(aeronave.horasMotor || 0).toFixed(1)}<span className="text-[10px] font-normal text-slate-400 ml-0.5">hs</span></p>
                </div>
                <div className="pl-3">
                  <p className="text-[9px] text-amber-400 font-bold uppercase tracking-wider mb-0.5">Hélice</p>
                  <p className="text-sm sm:text-base font-black text-slate-100">{(aeronave.horasHelice || 0).toFixed(1)}<span className="text-[10px] font-normal text-slate-400 ml-0.5">hs</span></p>
                </div>
              </div>
              <span className="text-[9px] text-slate-500 block leading-none">Tempo em Serviço (T.S.N.)</span>
            </div>
          </div>
        </div>

        {!isPilotOnly && (
          <>
            {/* Linha divisória discreta */}
            <div className="h-px bg-slate-700/20 w-full" />

            {/* Contador de Alertas Rápidos - Sem absolute para evitar escritos sobrepostos */}
            <div className="flex flex-wrap gap-4 text-[10px] uppercase font-bold tracking-wider">
              <div className="flex items-center gap-2 bg-slate-900/30 px-3 py-1.5 rounded-xl border border-slate-700/30 text-slate-300">
                <span className="h-2 w-2 rounded-full bg-emerald-500"></span>
                <span>Componentes Monitorados: <strong>{componentes.length}</strong></span>
              </div>

              <div className="flex items-center gap-2 bg-slate-900/30 px-3 py-1.5 rounded-xl border border-slate-700/30 text-slate-300">
                <span className="h-2 w-2 rounded-full bg-sky-500"></span>
                <span>Inspeções Periódicas: <strong>{inspecoes.length}</strong></span>
              </div>

              <button
                type="button"
                onClick={() => { setActiveTab('mapa'); setAlertFilter('critico'); }}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border transition-all cursor-pointer ${
                  countCriticos > 0 
                    ? 'bg-red-500/15 border-red-500/30 text-red-300 hover:bg-red-500/25 animate-pulse' 
                    : 'bg-slate-900/30 border-slate-700/30 text-slate-400 hover:bg-slate-800/40'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${countCriticos > 0 ? 'bg-red-500' : 'bg-slate-600'}`}></span>
                <span>Vencidos / Críticos: <strong>{countCriticos}</strong></span>
              </button>

              <button
                type="button"
                onClick={() => { setActiveTab('mapa'); setAlertFilter('atencao'); }}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border transition-all cursor-pointer ${
                  countAtencao > 0 
                    ? 'bg-amber-500/15 border-amber-500/30 text-amber-300 hover:bg-amber-500/25' 
                    : 'bg-slate-900/30 border-slate-700/30 text-slate-400 hover:bg-slate-800/40'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${countAtencao > 0 ? 'bg-amber-400' : 'bg-slate-600'}`}></span>
                <span>Alerta de Atenção: <strong>{countAtencao}</strong></span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Tabs */}
      {isPilotOnly ? (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/40 border border-slate-700/40 px-3 py-2.5 rounded-2xl">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('voos')}
              className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl ${
                activeTab === 'voos'
                  ? 'bg-sky-500/15 text-sky-400 border border-sky-500/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 border border-transparent'
              }`}
            >
              <History className="w-4 h-4" />
              <span>Diário de Bordo ({voos.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('porte')}
              className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl ${
                activeTab === 'porte'
                  ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 border border-transparent'
              }`}
            >
              <FileText className="w-4 h-4" />
              <span>Documentos de Porte Obrigatório ({porteObrigatorioCount})</span>
            </button>
          </div>
          {pilotoUser?.nome && (
            <span className="text-[11px] text-slate-400 px-2">
              Piloto: <strong className="text-slate-200">{pilotoUser.nome}</strong>
              {pilotoUser.canac ? ` • CANAC ${pilotoUser.canac}` : ''}
            </span>
          )}
        </div>
      ) : (
        <div className="flex overflow-x-auto sm:flex-wrap border-b border-slate-700/40 gap-1 bg-slate-900/30 p-1 rounded-2xl max-w-full sm:w-fit">
          <button
            onClick={() => setActiveTab('mapa')}
            className={`flex items-center gap-2 px-3.5 sm:px-4 min-h-[40px] py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl whitespace-nowrap flex-shrink-0 ${
              activeTab === 'mapa'
                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
            }`}
          >
            <AlertTriangle className="w-4 h-4" />
            Mapa de Controle & Alertas
          </button>

          <button
            onClick={() => setActiveTab('componentes')}
            className={`flex items-center gap-2 px-3.5 sm:px-4 min-h-[40px] py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl whitespace-nowrap flex-shrink-0 ${
              activeTab === 'componentes'
                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
            }`}
          >
            <Wrench className="w-4 h-4" />
            Componentes Controlados ({componentes.length})
          </button>

          <button
            onClick={() => setActiveTab('inspecoes')}
            className={`flex items-center gap-2 px-3.5 sm:px-4 min-h-[40px] py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl whitespace-nowrap flex-shrink-0 ${
              activeTab === 'inspecoes'
                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
            }`}
          >
            <ClipboardCheck className="w-4 h-4" />
            Inspeções Periódicas ({inspecoes.length})
          </button>

          <button
            onClick={() => setActiveTab('voos')}
            className={`flex items-center gap-2 px-3.5 sm:px-4 min-h-[40px] py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl whitespace-nowrap flex-shrink-0 ${
              activeTab === 'voos'
                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
            }`}
          >
            <History className="w-4 h-4" />
            Diário de Bordo ({voos.length})
          </button>

          <button
            onClick={() => setActiveTab('cadernetas')}
            className={`flex items-center gap-2 px-3.5 sm:px-4 min-h-[40px] py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl whitespace-nowrap flex-shrink-0 ${
              activeTab === 'cadernetas'
                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            Cadernetas & FCDA ({cadernetas.length})
          </button>

          <button
            onClick={() => setActiveTab('laudos')}
            className={`flex items-center gap-2 px-3.5 sm:px-4 min-h-[40px] py-2 text-xs font-semibold cursor-pointer transition-all rounded-xl whitespace-nowrap flex-shrink-0 ${
              activeTab === 'laudos'
                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/25'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
            }`}
          >
            <FileText className="w-4 h-4" />
            Revisões, Inspeções & CVA ({revisoes.length})
          </button>
        </div>
      )}

      {/* --- CONTEÚDO DA TAB --- */}
      <div className="bg-slate-800/20 rounded-2xl border border-slate-700/50 p-4 sm:p-6 shadow-xl" id="tab-content" style={{ contentVisibility: 'auto' }}>
        
        {/* LOADING STATE */}
        {loading && (
          <div className="py-12 text-center text-xs text-slate-500 font-mono">
            Carregando dados da aeronave...
          </div>
        )}

        {/* --- TAB 1: MAPA DE CONTROLE --- */}
        {!loading && activeTab === 'mapa' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3">
              <div>
                <h3 className="text-base font-display font-bold text-white tracking-tight">Inspeções Periódicas & Gargalos</h3>
                <p className="text-xs text-slate-400">Status automatizado com base nas horas de voo atuais (Célula: {aeronave.horasTotais.toFixed(1)} hs • Motor: {(aeronave.horasMotor || 0).toFixed(1)} hs • Hélice: {(aeronave.horasHelice || 0).toFixed(1)} hs)</p>
              </div>
              <div className="flex items-center gap-2">
                {/* Filtro do Alerta */}
                <select
                  value={alertFilter}
                  onChange={(e) => setAlertFilter(e.target.value as any)}
                  className="bg-slate-950 border border-slate-700 hover:border-slate-600 rounded-xl text-xs px-3 py-2 text-slate-200 focus:outline-none focus:border-sky-500 cursor-pointer"
                >
                  <option value="todos">Todos os Itens</option>
                  <option value="critico">⚠️ Vencidos ou Críticos</option>
                  <option value="atencao">⚡ Próximos do limite</option>
                </select>

                <button
                  onClick={handlePrint}
                  className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-750 text-slate-250 border border-slate-700 font-semibold px-3 py-2 rounded-xl text-xs transition-all cursor-pointer shadow-sm"
                  title="Imprimir Mapa"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Gerar Relatório</span>
                </button>
              </div>
            </div>

            {/* Filtro por Sistema (Célula / Motor / Hélice) */}
            <div className="flex flex-wrap items-center gap-2 bg-slate-900/40 p-2 rounded-xl border border-slate-800/70 w-fit">
              {(
                [
                  { id: 'todos', label: 'Todos', count: alertasPorStatus.length, activeClass: 'bg-slate-700 text-white border-slate-500' },
                  { id: 'celula', label: 'Célula', count: alertasPorStatus.filter(a => (a.sistema || 'celula') === 'celula').length, activeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
                  { id: 'motor', label: 'Motor', count: alertasPorStatus.filter(a => a.sistema === 'motor').length, activeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
                  { id: 'helice', label: 'Hélice', count: alertasPorStatus.filter(a => a.sistema === 'helice').length, activeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMapaSistemaFilter(opt.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
                    mapaSistemaFilter === opt.id
                      ? opt.activeClass
                      : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span className="text-[10px] font-mono opacity-80">({opt.count})</span>
                </button>
              ))}
            </div>

            {alertasFiltrados.length === 0 ? (
              <div className="text-center py-12 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-6 text-slate-400 text-xs font-mono">
                {alertFilter === 'todos' && mapaSistemaFilter === 'todos'
                  ? 'Nenhum componente ou inspeção periódica cadastrado para emissão de alertas.'
                  : 'Nenhum item se enquadra nos filtros selecionados.'}
              </div>
            ) : (
              <div className="space-y-8">
                {(
                  [
                    {
                      key: 'celula' as const,
                      title: 'Célula',
                      hours: aeronave.horasTotais,
                      badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
                      dotClass: 'bg-sky-400',
                    },
                    {
                      key: 'motor' as const,
                      title: 'Motor',
                      hours: aeronave.horasMotor || 0,
                      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
                      dotClass: 'bg-emerald-400',
                    },
                    {
                      key: 'helice' as const,
                      title: 'Hélice',
                      hours: aeronave.horasHelice || 0,
                      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                      dotClass: 'bg-amber-400',
                    },
                  ]
                )
                  .filter((sec) => mapaSistemaFilter === 'todos' || mapaSistemaFilter === sec.key)
                  .map((sec) => {
                    const groupAlertas = alertasFiltrados.filter((al) => (al.sistema || 'celula') === sec.key);
                    if (groupAlertas.length === 0) return null;

                    return (
                      <div key={sec.key} className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
                          <div className="flex items-center gap-2.5">
                            <span className={`h-2.5 w-2.5 rounded-full ${sec.dotClass}`} />
                            <h4 className="font-display font-bold text-sm text-white uppercase tracking-wider">
                              {sec.title}
                            </h4>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${sec.badgeClass}`}>
                              {groupAlertas.length} {groupAlertas.length === 1 ? 'item' : 'itens'}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-400">
                            Horas atuais ({sec.title}): <strong className="text-slate-200">{sec.hours.toFixed(1)} hs</strong>
                          </span>
                        </div>

                        <div className="grid grid-cols-1 gap-5">
                          {groupAlertas.map((al) => {
                            const isInspecao = al.tipoItem === 'inspecao';
                            const compOriginal = !isInspecao ? componentes.find(c => c.id === al.idComponente) : undefined;
                            const inspOriginal = isInspecao ? inspecoes.find(i => i.id === al.idComponente) : undefined;
                            if (!compOriginal && !inspOriginal) return null;

                            const sistema = isInspecao ? inspOriginal!.sistema : compOriginal!.sistema;
                            const limiteHoras = isInspecao ? inspOriginal!.limiteHoras : compOriginal!.limiteHoras;
                            const limiteDias = isInspecao ? inspOriginal!.limiteDias : compOriginal!.limiteDias;
                            
                            // Detalhes estéticos conforme nível de risco
                            let cardBorderClass = 'border-slate-800 bg-slate-900/10';
                            let bgAlertClass = 'bg-emerald-500/10 text-emerald-405 border border-emerald-500/20';
                            let textAlertClass = 'text-emerald-450 font-mono font-semibold';
                            let statusLabel = 'REGULAR';
                            
                            if (al.status === 'critico') {
                              cardBorderClass = 'border-red-500/40 bg-red-950/10 relative shadow-sm shadow-red-500/5';
                              bgAlertClass = 'bg-red-500/20 text-red-300 border border-red-500/30';
                              textAlertClass = 'text-red-400 font-extrabold font-mono';
                              statusLabel = '⚠️ CRÍTICO / VENCIDO';
                            } else if (al.status === 'atencao') {
                              cardBorderClass = 'border-amber-500/40 bg-amber-950/10 relative shadow-sm shadow-amber-500/5';
                              bgAlertClass = 'bg-amber-500/20 text-amber-300 border border-amber-500/30';
                              textAlertClass = 'text-amber-300 font-bold font-mono';
                              statusLabel = '⚡ ATENÇÃO / PRAZO PRÓXIMO';
                            }

                            return (
                              <div
                                key={`${al.tipoItem || 'comp'}-${al.idComponente}`}
                                className={`border rounded-2xl p-5 ${cardBorderClass} flex flex-col md:flex-row justify-between gap-5 transition-all`}
                                id={`alert-card-${al.idComponente}`}
                              >
                                <div className="flex-1 space-y-3">
                                  <div className="flex items-start justify-between md:justify-start gap-3">
                                    <div>
                                      <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                                        <span className={`inline-block text-[9px] px-2 py-0.5 rounded-full font-black uppercase ${bgAlertClass}`}>
                                          {statusLabel}
                                        </span>
                                        <span className={`inline-block text-[9px] px-2 py-0.5 rounded-full font-bold uppercase border ${
                                          isInspecao
                                            ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                                            : 'bg-slate-800 text-slate-300 border-slate-700'
                                        }`}>
                                          {isInspecao ? 'Inspeção Periódica' : 'Componente'}
                                        </span>
                                        <span className={`inline-block text-[9px] px-2 py-0.5 rounded-full font-bold uppercase border ${
                                          sistema === 'motor'
                                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                            : sistema === 'helice'
                                            ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                            : 'bg-sky-500/10 text-sky-400 border-sky-500/20'
                                        }`}>
                                          {sistema === 'celula' ? 'Célula' : sistema === 'motor' ? 'Motor' : 'Hélice'}
                                        </span>
                                      </div>
                                      <h4 className="font-display font-extrabold text-sm text-white tracking-tight leading-none">{al.nomeComponente}</h4>
                                      {isInspecao && inspOriginal ? (
                                        <div className="text-[10px] text-slate-400 mt-1.5 space-y-0.5">
                                          {inspOriginal.oficinaExecutante && (
                                            <p>Oficina: <strong className="text-emerald-400">{inspOriginal.oficinaExecutante}</strong></p>
                                          )}
                                          {inspOriginal.conteudo && (
                                            <p className="text-slate-300 line-clamp-2">{inspOriginal.conteudo}</p>
                                          )}
                                          {inspOriginal.observacao && (
                                            <p className="text-slate-400 italic line-clamp-1">Obs: {inspOriginal.observacao}</p>
                                          )}
                                        </div>
                                      ) : compOriginal ? (
                                        <p className="text-[10px] text-slate-400 mt-1.5">
                                          P/N: <strong className="text-slate-200">{compOriginal.partNumber || 'N/D'}</strong> • 
                                          S/N: <strong className="text-slate-200">{compOriginal.serialNumber || 'N/D'}</strong>
                                          {compOriginal.oficinaExecutante && (
                                            <> • Oficina: <strong className="text-emerald-400">{compOriginal.oficinaExecutante}</strong></>
                                          )}
                                        </p>
                                      ) : null}
                                    </div>
                                  </div>

                                  {/* Dados de referência */}
                                  <div className="grid grid-cols-2 gap-4 text-xs bg-slate-900/50 p-3.5 rounded-xl border border-slate-750/30">
                                    <div>
                                      <span className="text-slate-405 text-[10px] block font-semibold mb-1">
                                        {isInspecao ? 'Última Inspeção Realizada' : 'Última Revisão Realizada'}
                                      </span>
                                      <span className="font-semibold text-slate-200 mt-0.5 flex items-center gap-1.5">
                                        <Calendar className="w-3.5 h-3.5 text-slate-500" />
                                        {formatDataBR(al.dataUltima)}
                                      </span>
                                      {isInspecao && inspOriginal ? (
                                        <div className="text-[10px] text-slate-505 italic mt-0.5 space-y-0.5 font-mono">
                                          <div>Célula: {(inspOriginal.horasCelulaNaInspecao || 0).toFixed(1)} hs</div>
                                          {inspOriginal.sistema === 'motor' && (
                                            <div className="text-emerald-400">Motor: {(inspOriginal.horasMotorNaInspecao || 0).toFixed(1)} hs</div>
                                          )}
                                        </div>
                                      ) : (
                                        <span className="text-[10px] text-slate-505 italic block mt-0.5">
                                          Com {al.horasUltima.toFixed(1)} hs voo ({sistema === 'celula' ? 'Célula' : sistema === 'motor' ? 'Motor' : 'Hélice'})
                                        </span>
                                      )}
                                    </div>
                                    <div>
                                      <span className="text-slate-405 text-[10px] block font-semibold mb-1">Vencimento Planejado</span>
                                      {limiteDias > 0 && al.dataVencimento && (
                                        <span className="font-semibold text-slate-200 mt-0.5 flex items-center gap-1.5">
                                          <Calendar className="w-3.5 h-3.5 text-slate-500" />
                                          {formatDataBR(al.dataVencimento)}
                                        </span>
                                      )}
                                      {limiteHoras > 0 && (
                                        <div className="space-y-0.5 mt-1 font-mono">
                                          {sistema === 'celula' && al.horasLimiteCelula !== undefined && (
                                            <span className="font-semibold text-slate-200 flex items-center gap-1.5 text-xs">
                                              <Clock className="w-3.5 h-3.5 text-slate-500" />
                                              Célula: {al.horasLimiteCelula.toFixed(1)} hs
                                            </span>
                                          )}
                                          {sistema === 'motor' && (
                                            <>
                                              {al.horasLimiteCelula !== undefined && (
                                                <span className="font-semibold text-slate-200 flex items-center gap-1.5 text-xs">
                                                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                                                  Célula: {al.horasLimiteCelula.toFixed(1)} hs
                                                </span>
                                              )}
                                              {al.horasLimiteMotor !== undefined && (
                                                <span className="font-semibold text-emerald-400 flex items-center gap-1.5 text-[11px] pl-5">
                                                  Motor: {al.horasLimiteMotor.toFixed(1)} hs
                                                </span>
                                              )}
                                            </>
                                          )}
                                          {sistema === 'helice' && (
                                            <>
                                              {al.horasLimiteCelula !== undefined && (
                                                <span className="font-semibold text-slate-200 flex items-center gap-1.5 text-xs">
                                                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                                                  Célula: {al.horasLimiteCelula.toFixed(1)} hs
                                                </span>
                                              )}
                                              {al.horasLimiteHelice !== undefined && (
                                                <span className="font-semibold text-amber-400 flex items-center gap-1.5 text-[11px] pl-5">
                                                  Hélice: {al.horasLimiteHelice.toFixed(1)} hs
                                                </span>
                                              )}
                                            </>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {/* Medidores de Margem */}
                                <div className="w-full md:w-80 flex flex-col justify-center space-y-4 border-t pt-4 md:border-t-0 md:pt-0 border-slate-800/60">
                                  
                                  {/* Margem de Horas */}
                                  {(al.metric === 'horas' || al.metric === 'ambas') && limiteHoras > 0 && (
                                    <div className="space-y-2">
                                      <div className="flex flex-col space-y-1">
                                        <span className="text-slate-400 text-[10px] uppercase font-bold tracking-wide">Margem por Horas de Voo</span>
                                        
                                        {sistema === 'celula' && al.horasRestantesCelula !== undefined && (
                                          <div className="flex justify-between text-xs font-semibold">
                                            <span className="text-slate-350">Célula:</span>
                                            <span className={textAlertClass}>
                                              {al.horasRestantesCelula <= 0 ? 'Vencido!' : `${al.horasRestantesCelula.toFixed(1)} hs rest.`}
                                            </span>
                                          </div>
                                        )}
                                        
                                        {sistema === 'motor' && (
                                          <div className="space-y-1.5 bg-slate-950/40 p-2.5 rounded-xl border border-slate-800/50">
                                            {al.horasRestantesCelula !== undefined && (
                                              <div className="flex justify-between text-xs font-semibold">
                                                <span className="text-slate-350">Célula:</span>
                                                <span className={textAlertClass}>
                                                  {al.horasRestantesCelula <= 0 ? 'Vencido!' : `${al.horasRestantesCelula.toFixed(1)} hs rest.`}
                                                </span>
                                              </div>
                                            )}
                                            {al.horasRestantesMotor !== undefined && (
                                              <div className="flex justify-between text-xs font-semibold border-t border-slate-900 pt-1.5">
                                                <span className="text-emerald-400">Motor:</span>
                                                <span className="text-emerald-400 font-mono font-bold">
                                                  {al.horasRestantesMotor <= 0 ? 'Vencido!' : `${al.horasRestantesMotor.toFixed(1)} hs rest.`}
                                                </span>
                                              </div>
                                            )}
                                          </div>
                                        )}

                                        {sistema === 'helice' && (
                                          <div className="space-y-1.5 bg-slate-950/40 p-2.5 rounded-xl border border-slate-800/50">
                                            {al.horasRestantesCelula !== undefined && (
                                              <div className="flex justify-between text-xs font-semibold">
                                                <span className="text-slate-350">Célula:</span>
                                                <span className={textAlertClass}>
                                                  {al.horasRestantesCelula <= 0 ? 'Vencido!' : `${al.horasRestantesCelula.toFixed(1)} hs rest.`}
                                                </span>
                                              </div>
                                            )}
                                            {al.horasRestantesHelice !== undefined && (
                                              <div className="flex justify-between text-xs font-semibold border-t border-slate-900 pt-1.5">
                                                <span className="text-amber-400">Hélice:</span>
                                                <span className="text-amber-400 font-mono font-bold">
                                                  {al.horasRestantesHelice <= 0 ? 'Vencido!' : `${al.horasRestantesHelice.toFixed(1)} hs rest.`}
                                                </span>
                                              </div>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                      
                                      {/* Barra de Progresso */}
                                      <div className="w-full bg-slate-950/80 rounded-full h-2 overflow-hidden border border-slate-800/80">
                                        <div
                                          className={`h-full rounded-full ${al.status === 'critico' ? 'bg-red-500' : al.status === 'atencao' ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                          style={{ width: `${Math.max(0, Math.min(100, (al.horasRestantes / limiteHoras) * 100))}%` }}
                                        ></div>
                                      </div>
                                      <div className="flex justify-between text-[9px] text-slate-500 font-medium font-mono">
                                        <span>
                                          {isInspecao && inspOriginal
                                            ? `Realizada: ${inspOriginal.sistema === 'motor' ? inspOriginal.horasMotorNaInspecao || 0 : inspOriginal.horasCelulaNaInspecao || 0} hs (${inspOriginal.sistema === 'motor' ? 'Motor' : 'Célula'})`
                                            : `Instalado: ${compOriginal?.horasInstalacao || 0} hs (${sistema === 'celula' ? 'Célula' : sistema === 'motor' ? 'Motor' : 'Hélice'})`}
                                        </span>
                                        <span>Intervalo: {limiteHoras} hs</span>
                                      </div>
                                    </div>
                                  )}

                                  {/* Margem de Dias */}
                                  {(al.metric === 'dias' || al.metric === 'ambas') && limiteDias > 0 && (
                                    <div className="space-y-1">
                                      <div className="flex justify-between text-xs font-semibold">
                                        <span className="text-slate-400 text-[10px] uppercase font-bold">Margem Calendária (Dias)</span>
                                        <span className={textAlertClass}>
                                          {al.diasRestantes <= 0 ? 'Vencido!' : `${al.diasRestantes} dias restantes`}
                                        </span>
                                      </div>
                                      
                                      {/* Barra de Progresso */}
                                      <div className="w-full bg-slate-950/80 rounded-full h-2 overflow-hidden border border-slate-800/80">
                                        <div
                                          className={`h-full rounded-full ${al.status === 'critico' ? 'bg-red-500' : al.status === 'atencao' ? 'bg-amber-400' : 'bg-emerald-500'}`}
                                          style={{ width: `${Math.max(0, Math.min(100, (al.diasRestantes / limiteDias) * 100))}%` }}
                                        ></div>
                                      </div>
                                      <div className="flex justify-between text-[9px] text-slate-500 font-medium font-mono">
                                        <span>Prazo: {limiteDias} dias</span>
                                        <span>Vencimento: {formatDataBR(al.dataVencimento)}</span>
                                      </div>
                                    </div>
                                  )}

                                  {/* Botão Ação Rápida */}
                                  <div className="pt-2 text-right">
                                    {isInspecao && inspOriginal ? (
                                      <button
                                        onClick={() => {
                                          handleEditInspecao(inspOriginal);
                                          setActiveTab('inspecoes');
                                        }}
                                        className="inline-flex items-center gap-1 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 text-xs font-bold py-1.5 px-3 rounded-xl border border-indigo-500/25 transition-all cursor-pointer"
                                      >
                                        <ClipboardCheck className="w-3.5 h-3.5" />
                                        {userRole === 'oficina' ? 'Visualizar Inspeção' : 'Abrir / Atualizar Inspeção'}
                                      </button>
                                    ) : compOriginal ? (
                                      <button
                                        onClick={() => openRevisaoForComponente(compOriginal)}
                                        className="inline-flex items-center gap-1 bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 text-xs font-bold py-1.5 px-3 rounded-xl border border-sky-500/25 transition-all cursor-pointer"
                                      >
                                        <Wrench className="w-3.5 h-3.5" />
                                        Iniciar Revisão / Laudo
                                      </button>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        )}

        {!loading && activeTab === 'componentes' && (
          isCompFormOpen ? (() => {
            const isCompReadOnly = userRole === 'oficina';
            return (
            <div className="bg-slate-900 rounded-2xl border border-slate-700/60 shadow-2xl p-6 sm:p-8 space-y-6 w-full max-w-3xl mx-auto animate-fade-in">
              <div className="flex justify-between items-center pb-4 border-b border-slate-850">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight flex items-center gap-2">
                    <Wrench className="w-5 h-5 text-sky-400" />
                    {isCompReadOnly ? 'Detalhes do Componente' : compEditing ? 'Editar Componente' : 'Cadastrar Componente Controlado'}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {isCompReadOnly ? 'Visualize os dados do componente e baixe os documentos anexados.' : 'Preencha os dados do componente e seus limites de rastreamento.'}
                  </p>
                </div>
                <button
                  onClick={() => setIsCompFormOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-all cursor-pointer border border-slate-800"
                >
                  ✕ Voltar
                </button>
              </div>

              <form onSubmit={handleSaveComponente} className="space-y-6">
                <fieldset disabled={isCompReadOnly} className="space-y-6">
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Nome do Componente ou Peça *</label>
                    <input
                      type="text"
                      required
                      value={compNome}
                      onChange={(e) => setCompNome(e.target.value)}
                      placeholder="Ex: Magneto do Motor Esquerdo, Turbocompressor"
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-medium placeholder-slate-600 transition-colors"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Este componente está associado a:</label>
                    <div className="grid grid-cols-3 gap-3">
                      <label className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                        compSistema === 'celula' 
                          ? 'bg-sky-500/10 border-sky-500/50 text-white shadow-md shadow-sky-500/5' 
                          : 'bg-slate-1000 border-slate-750 text-slate-400 hover:border-slate-700'
                      }`}>
                        <input
                          type="radio"
                          name="sistema"
                          value="celula"
                          checked={compSistema === 'celula'}
                          onChange={() => setCompSistema('celula')}
                          className="sr-only"
                        />
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${compSistema === 'celula' ? 'border-sky-500' : 'border-slate-600'}`}>
                          {compSistema === 'celula' && <div className="w-2 h-2 rounded-full bg-sky-500" />}
                        </div>
                        <span className="text-xs font-semibold">Célula</span>
                      </label>

                      <label className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                        compSistema === 'motor' 
                          ? 'bg-emerald-500/10 border-emerald-500/50 text-white shadow-md shadow-emerald-500/5' 
                          : 'bg-slate-1000 border-slate-750 text-slate-400 hover:border-slate-700'
                      }`}>
                        <input
                          type="radio"
                          name="sistema"
                          value="motor"
                          checked={compSistema === 'motor'}
                          onChange={() => setCompSistema('motor')}
                          className="sr-only"
                        />
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${compSistema === 'motor' ? 'border-emerald-500' : 'border-slate-600'}`}>
                          {compSistema === 'motor' && <div className="w-2 h-2 rounded-full bg-emerald-500" />}
                        </div>
                        <span className="text-xs font-semibold">Motor</span>
                      </label>

                      <label className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                        compSistema === 'helice' 
                          ? 'bg-amber-500/10 border-amber-500/50 text-white shadow-md shadow-amber-500/5' 
                          : 'bg-slate-1000 border-slate-750 text-slate-400 hover:border-slate-700'
                      }`}>
                        <input
                          type="radio"
                          name="sistema"
                          value="helice"
                          checked={compSistema === 'helice'}
                          onChange={() => setCompSistema('helice')}
                          className="sr-only"
                        />
                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${compSistema === 'helice' ? 'border-amber-500' : 'border-slate-600'}`}>
                          {compSistema === 'helice' && <div className="w-2 h-2 rounded-full bg-amber-500" />}
                        </div>
                        <span className="text-xs font-semibold">Hélice</span>
                      </label>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Marca / Fabricante</label>
                    <input
                      type="text"
                      value={compMarca}
                      onChange={(e) => setCompMarca(e.target.value)}
                      placeholder="Ex: Lycoming, Champion"
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Oficina Executante</label>
                    <input
                      type="text"
                      value={compOficinaExecutante}
                      onChange={(e) => setCompOficinaExecutante(e.target.value)}
                      placeholder="Ex: Oficina Aero Sol, Hangar 12"
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Part Number (P/N)</label>
                    <input
                      type="text"
                      value={compPartNumber}
                      onChange={(e) => setCompPartNumber(e.target.value)}
                      placeholder="Ex: PN-90234"
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Serial Number (S/N)</label>
                    <input
                      type="text"
                      value={compSerialNumber}
                      onChange={(e) => setCompSerialNumber(e.target.value)}
                      placeholder="Ex: SN-54231-G"
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-400">Condição de Entrada do Componente *</label>
                  <div className="grid grid-cols-2 gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        setCompCondicao('novo');
                        setCompUltimaRevisaoHoras(0);
                        setCompUltimaRevisaoData(compDataInstalacao);
                      }}
                      className={`flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl border text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${
                        compCondicao === 'novo'
                          ? 'bg-emerald-500/10 border-emerald-500 text-emerald-400 shadow-lg shadow-emerald-500/5'
                          : 'bg-slate-1000 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600'
                      }`}
                    >
                      <span className={`w-2.5 h-2.5 rounded-full border-2 ${compCondicao === 'novo' ? 'border-emerald-400 bg-emerald-400' : 'border-slate-600'}`}></span>
                      Novo
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCompCondicao('overhaul');
                        if (!compEditing && compUltimaRevisaoHoras === 0) {
                          setCompUltimaRevisaoHoras(compHorasInstalacao);
                        }
                      }}
                      className={`flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl border text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${
                        compCondicao === 'overhaul'
                          ? 'bg-purple-500/10 border-purple-500 text-purple-400 shadow-lg shadow-purple-500/5'
                          : 'bg-slate-1000 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600'
                      }`}
                    >
                      <span className={`w-2.5 h-2.5 rounded-full border-2 ${compCondicao === 'overhaul' ? 'border-purple-400 bg-purple-400' : 'border-slate-600'}`}></span>
                      Overhauled
                    </button>
                  </div>
                </div>

                <div className="bg-slate-950/50 p-5 rounded-xl space-y-4 border border-slate-800">
                  <p className="text-[10px] uppercase font-bold tracking-widest text-sky-400 font-mono">Parâmetros de Limites e Vencimentos</p>

                  <div className="grid grid-cols-2 gap-5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Limite por Horas Voadas</label>
                      <input
                        type="number"
                        value={compLimiteHoras}
                        onChange={(e) => setCompLimiteHoras(Number(e.target.value))}
                        min={0}
                        className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-bold font-mono transition-colors"
                      />
                      <span className="text-[9px] text-slate-500 italic mt-1.5 block leading-normal">Zere se não for controlado por horas</span>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Limite por Dias Calendário</label>
                      <input
                        type="number"
                        value={compLimiteDias}
                        onChange={(e) => setCompLimiteDias(Number(e.target.value))}
                        min={0}
                        className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-bold font-mono transition-colors"
                      />
                      <span className="text-[9px] text-slate-500 italic mt-1.5 block leading-normal">Zere se não houver validade temporal</span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Data da Instalação *</label>
                    <input
                      type="date"
                      required
                      value={compDataInstalacao}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCompDataInstalacao(val);
                        if (compCondicao === 'novo') {
                          setCompUltimaRevisaoData(val);
                        }
                      }}
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                      Horas Totais da Célula na Instalação *
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      required
                      value={compHorasInstalacao}
                      onChange={(e) => setCompHorasInstalacao(Number(e.target.value))}
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-mono transition-colors"
                    />
                  </div>
                </div>

                {compSistema === 'motor' && (
                  <div>
                    <label className="block text-xs font-semibold text-emerald-400 mb-1.5">
                      Horas Totais do Motor na Instalação *
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      required
                      value={compHorasInstalacaoMotor}
                      onChange={(e) => setCompHorasInstalacaoMotor(Number(e.target.value))}
                      className="w-full bg-slate-1000 border border-emerald-500/55 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 text-slate-100 font-mono transition-colors"
                    />
                  </div>
                )}

                {compSistema === 'helice' && (
                  <div>
                    <label className="block text-xs font-semibold text-amber-400 mb-1.5">
                      Horas Totais da Hélice na Instalação *
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      required
                      value={compHorasInstalacaoHelice}
                      onChange={(e) => setCompHorasInstalacaoHelice(Number(e.target.value))}
                      className="w-full bg-slate-1000 border border-amber-500/55 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-amber-500 text-slate-100 font-mono transition-colors"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                      Data Última Revisão *{' '}
                      {compCondicao === 'novo' && (
                        compUltimaRevisaoData && compDataInstalacao && compUltimaRevisaoData !== compDataInstalacao ? (
                          <span className="text-[10px] text-sky-400 italic">(Atualizada por Revisão / CVA)</span>
                        ) : (
                          <span className="text-[10px] text-emerald-400 italic">(Igual à Instalação para Novo)</span>
                        )
                      )}
                    </label>
                    <input
                      type="date"
                      required
                      disabled={compCondicao === 'novo'}
                      value={compUltimaRevisaoData}
                      onChange={(e) => setCompUltimaRevisaoData(e.target.value)}
                      className={`w-full border rounded-xl px-4 py-3 text-sm focus:outline-none text-slate-100 transition-colors ${
                        compCondicao === 'novo'
                          ? 'bg-slate-950 border-slate-800 text-slate-500 cursor-not-allowed opacity-60'
                          : 'bg-slate-1000 border-slate-700 focus:border-sky-500'
                      }`}
                    />
                  </div>
                   <div>
                     <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                       Horas Totais do Componente * {compCondicao === 'novo' && <span className="text-[10px] text-emerald-400 italic">(0 horas para Novo)</span>}
                     </label>
                     <input
                       type="number"
                       step="0.1"
                       required
                       disabled={compCondicao === 'novo'}
                       value={compUltimaRevisaoHoras}
                       onChange={(e) => setCompUltimaRevisaoHoras(Number(e.target.value))}
                       className={`w-full border rounded-xl px-4 py-3 text-sm focus:outline-none text-slate-100 font-mono transition-colors ${
                         compCondicao === 'novo'
                           ? 'bg-slate-950 border-slate-800 text-slate-500 cursor-not-allowed opacity-60'
                           : 'bg-slate-1000 border-slate-700 focus:border-sky-500'
                       }`}
                     />
                   </div>
                </div>

                <div className="space-y-3">
                  <label
                    className={`flex items-start gap-3 p-4 rounded-xl border transition-all ${
                      isCompReadOnly ? 'cursor-default' : 'cursor-pointer'
                    } ${
                      compPorteObrigatorio
                        ? 'bg-amber-500/10 border-amber-500/40 text-amber-100'
                        : 'bg-slate-950/40 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={compPorteObrigatorio}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setCompPorteObrigatorio(checked);
                        if (checked && compPorteObrigatorioAnexos === null) {
                          const opts = buildComponentePorteOptions(compEditing?.id, compAttachments, revisoes);
                          setCompPorteObrigatorioAnexos(getDefaultLatestPorteKeys(opts));
                        }
                      }}
                      className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500"
                    />
                    <div className="space-y-0.5">
                      <span className="block text-xs font-bold text-white">
                        Documento / Item de Porte Obrigatório a Bordo
                      </span>
                      <span className="block text-[11px] text-slate-400">
                        Quando marcado, selecione abaixo exatamente quais arquivos PDF devem aparecer para o piloto junto ao Diário de Bordo.
                      </span>
                    </div>
                  </label>

                  {compPorteObrigatorio && (() => {
                    const porteOptions = buildComponentePorteOptions(compEditing?.id, compAttachments, revisoes);
                    const effectiveKeys =
                      compPorteObrigatorioAnexos !== null
                        ? compPorteObrigatorioAnexos
                        : getDefaultLatestPorteKeys(porteOptions);

                    const togglePorteKey = (key: string) => {
                      const next = effectiveKeys.includes(key)
                        ? effectiveKeys.filter((k) => k !== key)
                        : [...effectiveKeys, key];
                      setCompPorteObrigatorioAnexos(next);
                    };

                    return (
                      <div className="bg-slate-950/70 border border-amber-500/30 rounded-xl p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="block text-xs font-bold text-amber-200">
                              Arquivos PDF exibidos no Porte Obrigatório ({effectiveKeys.filter((k) => porteOptions.some((o) => o.key === k)).length}/{porteOptions.length})
                            </span>
                            {compPorteObrigatorioAnexos === null && porteOptions.length > 0 && (
                              <span className="block text-[10px] text-amber-300/80">
                                Pré-selecionamos os arquivos mais recentes. Ajuste se necessário e clique em Salvar.
                              </span>
                            )}
                          </div>
                          {!isCompReadOnly && porteOptions.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setCompPorteObrigatorioAnexos(getDefaultLatestPorteKeys(porteOptions))}
                                className="px-2 py-1 rounded-lg text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 cursor-pointer transition-colors"
                              >
                                Só Última Revisão
                              </button>
                              <button
                                type="button"
                                onClick={() => setCompPorteObrigatorioAnexos(porteOptions.map((o) => o.key))}
                                className="px-2 py-1 rounded-lg text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 cursor-pointer transition-colors"
                              >
                                Todos
                              </button>
                              <button
                                type="button"
                                onClick={() => setCompPorteObrigatorioAnexos([])}
                                className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 cursor-pointer transition-colors"
                              >
                                Limpar
                              </button>
                            </div>
                          )}
                        </div>

                        {porteOptions.length === 0 ? (
                          <p className="text-[11px] text-slate-500 italic">
                            Nenhum PDF anexado a este componente ou às revisões/CVA vinculados ainda.
                          </p>
                        ) : (
                          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                            {porteOptions.map((opt) => {
                              const checked = effectiveKeys.includes(opt.key);
                              return (
                                <div
                                  key={`porte-opt-comp-${opt.key}`}
                                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs transition-colors ${
                                    checked
                                      ? 'bg-amber-500/10 border-amber-500/35 text-white'
                                      : 'bg-slate-900/60 border-slate-800 text-slate-400'
                                  }`}
                                >
                                  <label className={`flex items-center gap-2.5 min-w-0 flex-1 ${isCompReadOnly ? 'cursor-default' : 'cursor-pointer'}`}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => togglePorteKey(opt.key)}
                                      className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500 flex-shrink-0"
                                    />
                                    <span className="truncate font-medium text-slate-200">{opt.anexo.nome}</span>
                                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border flex-shrink-0 ${
                                      opt.sourceType === 'revisao'
                                        ? 'bg-sky-500/15 text-sky-300 border-sky-500/25'
                                        : 'bg-slate-800 text-slate-300 border-slate-700'
                                    }`}>
                                      {opt.origem}
                                    </span>
                                    {opt.isLatestRevisao && (
                                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex-shrink-0">
                                        Mais recente
                                      </span>
                                    )}
                                  </label>
                                  {!isCompReadOnly && (
                                    <button
                                      type="button"
                                      onClick={() => setPdfPreview(opt.anexo)}
                                      className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer flex-shrink-0"
                                      title="Visualizar arquivo"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                <div className="space-y-2.5">
                  <label className="block text-xs font-semibold text-slate-400">
                    {isCompReadOnly
                      ? 'Documentos, Fichas Técnicas ou Notas Fiscais Anexados'
                      : 'Anexar Documentos, Fichas Técnicas ou Notas Fiscais (PDF ou Imagem)'}
                  </label>
                  {!isCompReadOnly && (
                    <div className="border border-dashed border-slate-700 rounded-xl p-5 bg-slate-950/20 text-center relative hover:bg-slate-950/40 transition-colors">
                      <input
                        type="file"
                        multiple
                        accept=".pdf,image/*"
                        onChange={handleCompFileChange}
                        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                      />
                      <div className="space-y-1">
                        <Upload className="w-6 h-6 text-slate-500 mx-auto" />
                        <p className="text-xs text-slate-300">
                          {compAttachments.length > 0
                            ? `Clique ou arraste para adicionar mais arquivos (${compAttachments.length} ${compAttachments.length === 1 ? 'anexado' : 'anexados'})`
                            : 'Clique ou arraste um ou mais arquivos aqui para fazer o upload'}
                        </p>
                        <p className="text-[10px] text-slate-500">Você pode selecionar vários arquivos. Tamanho máximo recomendado: 50MB por arquivo</p>
                      </div>
                    </div>
                  )}

                  {compError && (
                    <div className="bg-red-950/50 border border-red-500/40 text-red-300 text-xs rounded-xl px-4 py-2.5 flex items-center justify-between gap-2">
                      <span>{compError}</span>
                      <button type="button" onClick={() => setCompError(null)} className="text-red-300 hover:text-white cursor-pointer">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {(() => {
                    const revAnexos: Array<{ id: string; data: string; nome: string; dados: string }> = [];
                    if (compEditing) {
                      for (const r of revisoes) {
                        const isLinked =
                          r.componenteId === compEditing.id ||
                          (Array.isArray(r.componentesIds) && r.componentesIds.includes(compEditing.id));
                        if (!isLinked) continue;
                        const rFiles: AnexoComponente[] =
                          r.anexos && r.anexos.length > 0
                            ? r.anexos
                            : r.nomeAnexo && r.dadosAnexo
                            ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
                            : [];
                        rFiles.forEach((rf, idx) => {
                          const dupInComp = compAttachments.some((a) => isSameAttachmentRef(a, rf));
                          const dupInRev = revAnexos.some((a) => a.nome === rf.nome && a.dados === rf.dados);
                          if (!dupInComp && !dupInRev) {
                            revAnexos.push({
                              id: `${r.id}-${idx}`,
                              data: r.data,
                              nome: rf.nome,
                              dados: rf.dados,
                            });
                          }
                        });
                      }
                    }

                    if (compAttachments.length === 0 && revAnexos.length === 0) {
                      return isCompReadOnly ? (
                        <p className="text-xs text-slate-500 italic py-2">Nenhum documento anexado a este componente.</p>
                      ) : null;
                    }

                    return (
                      <div className="space-y-1.5 pt-1">
                        {compAttachments.map((anexo, index) => (
                          <div
                            key={`${anexo.nome}-${index}`}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/60 border border-slate-800 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Paperclip className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                              <span className="text-slate-200 truncate">{anexo.nome}</span>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button
                                type="button"
                                onClick={() => setPdfPreview(anexo)}
                                className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                                title="Visualizar arquivo"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <a
                                href={getAnexoDownloadUrl(anexo)}
                                download={anexo.nome}
                                className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors"
                                title="Baixar arquivo"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                              {!isCompReadOnly && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveCompAttachment(index)}
                                  className="p-1 text-slate-400 hover:text-red-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                                  title="Remover anexo"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}

                        {revAnexos.map((anexo) => (
                          <div
                            key={`rev-anexo-${anexo.id}`}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-sky-950/25 border border-sky-500/25 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Paperclip className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                              <span className="text-slate-200 truncate">{anexo.nome}</span>
                              <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25 flex-shrink-0">
                                Inspeção {formatDataBR(anexo.data)}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button
                                type="button"
                                onClick={() => setPdfPreview({ nome: anexo.nome, dados: anexo.dados })}
                                className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                                title="Visualizar arquivo"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <a
                                href={getAnexoDownloadUrl(anexo)}
                                download={anexo.nome}
                                className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors"
                                title="Baixar arquivo"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                </fieldset>

                {compEditing && (() => {
                  const currentData = compEditing.ultimaRevisaoData || compEditing.dataInstalacao || '';
                  const currentOficina = (compEditing.oficinaExecutante || '').trim();
                  const histEntries: HistoricoCumprimento[] = [...(compEditing.historico || [])];

                  for (const r of revisoes) {
                    const isLinked =
                      r.componenteId === compEditing.id ||
                      (Array.isArray(r.componentesIds) && r.componentesIds.includes(compEditing.id));
                    if (!isLinked) continue;
                    const rOficina = (r.oficinaExecutante || '').trim();
                    const matchesCurrent =
                      r.data === currentData &&
                      (!rOficina || rOficina.toLowerCase() === currentOficina.toLowerCase());
                    const alreadyInHist = histEntries.some(
                      (h) =>
                        h.data === r.data &&
                        (h.oficinaExecutante || '').trim().toLowerCase() === rOficina.toLowerCase()
                    );
                    if (!matchesCurrent && !alreadyInHist) {
                      histEntries.push({
                        id: r.id,
                        data: r.data,
                        horasCelula: r.horasNaRevisao,
                        horasMotor: r.horasMotorNaRevisao,
                        horasHelice: r.horasHeliceNaRevisao,
                        oficinaExecutante: r.oficinaExecutante,
                        origem: r.tipo === 'cva' ? 'cva' : 'revisao',
                        revisaoId: r.id,
                        descricao: r.tipo === 'cva' ? 'Renovação de CVA' : 'Revisão / Laudo',
                      });
                    }
                  }

                  histEntries.sort((a, b) => (b.data || '').localeCompare(a.data || ''));

                  return (
                    <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                          <History className="w-3.5 h-3.5" />
                          Histórico de Cumprimentos & Revisões
                        </h4>
                        <span className="text-[10px] font-mono text-slate-400">
                          {histEntries.length} {histEntries.length === 1 ? 'registro anterior' : 'registros anteriores'}
                        </span>
                      </div>

                      <div className="bg-sky-500/10 border border-sky-500/25 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
                              Cumprimento Atual
                            </span>
                            <span className="font-bold text-white">
                              {currentData ? formatDataBR(currentData) : '-'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-300">
                            Oficina: <strong className="text-white">{currentOficina || 'Não informada'}</strong>
                          </p>
                        </div>
                        <span className="text-[11px] font-mono text-sky-300">
                          {compEditing.sistema === 'motor'
                            ? `Motor: ${(compEditing.horasInstalacaoMotor ?? compEditing.horasInstalacao ?? 0).toFixed(1)} hs`
                            : compEditing.sistema === 'helice'
                            ? `Hélice: ${(compEditing.horasInstalacaoHelice ?? compEditing.horasInstalacao ?? 0).toFixed(1)} hs`
                            : `Célula: ${(compEditing.horasInstalacao ?? 0).toFixed(1)} hs`}
                        </span>
                      </div>

                      {histEntries.length === 0 ? (
                        <p className="text-[11px] text-slate-500 italic">
                          Nenhum histórico anterior registrado antes do cumprimento atual.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                          {histEntries.map((h, idx) => (
                            <div
                              key={h.id || `comp-hist-${idx}`}
                              className="bg-slate-900/70 border border-slate-800/80 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-bold text-slate-200">
                                    {h.data ? formatDataBR(h.data) : 'Anterior ao CVA'}
                                  </span>
                                  <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                                    {h.origem === 'cva'
                                      ? 'CVA'
                                      : h.origem === 'revisao'
                                      ? 'Revisão'
                                      : h.descricao || 'Anterior'}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-400">
                                  Oficina:{' '}
                                  <strong className="text-slate-200">
                                    {h.oficinaExecutante || 'Não informada'}
                                  </strong>
                                </p>
                              </div>
                              <div className="text-[10px] font-mono text-slate-400 text-right">
                                {h.horasMotor !== undefined && h.horasMotor > 0
                                  ? `Motor: ${h.horasMotor.toFixed(1)} hs`
                                  : h.horasHelice !== undefined && h.horasHelice > 0
                                  ? `Hélice: ${h.horasHelice.toFixed(1)} hs`
                                  : h.horasCelula !== undefined && h.horasCelula > 0
                                  ? `Célula: ${h.horasCelula.toFixed(1)} hs`
                                  : ''}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="pt-5 border-t border-slate-800 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsCompFormOpen(false)}
                    className="px-5 py-3 text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-xl transition-all cursor-pointer"
                  >
                    {isCompReadOnly ? 'Fechar' : 'Cancelar'}
                  </button>
                  {!isCompReadOnly && (
                    <button
                      type="submit"
                      className="px-6 py-3 text-xs font-bold text-white bg-sky-500 hover:bg-sky-650 rounded-xl transition-colors cursor-pointer shadow-lg shadow-sky-500/10"
                    >
                      {compEditing ? 'Salvar Edição' : 'Cadastrar Componente'}
                    </button>
                  )}
                </div>
              </form>
            </div>
            );
          })() : (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight">Componentes e Peças Controladas</h3>
                  <p className="text-xs text-slate-400">Cadastre as peças que possuem desgaste por horas de voo ou tempo limite.</p>
                </div>
                {userRole !== 'oficina' && (
                  <button
                    onClick={openNovoComponente}
                    className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer shadow-md shadow-sky-500/10 w-fit"
                  >
                    <Plus className="w-4 h-4" />
                    Cadastrar Componente
                  </button>
                )}
              </div>

              {componentes.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 bg-slate-900/40 p-2 rounded-xl border border-slate-800/70 w-fit">
                  {(
                    [
                      { id: 'todos', label: 'Todos', count: componentes.length, activeClass: 'bg-slate-700 text-white border-slate-500' },
                      { id: 'celula', label: 'Célula', count: componentes.filter(c => (c.sistema || 'celula') === 'celula').length, activeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
                      { id: 'motor', label: 'Motor', count: componentes.filter(c => c.sistema === 'motor').length, activeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
                      { id: 'helice', label: 'Hélice', count: componentes.filter(c => c.sistema === 'helice').length, activeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCompSistemaFilter(opt.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
                        compSistemaFilter === opt.id
                          ? opt.activeClass
                          : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="text-[10px] font-mono opacity-80">({opt.count})</span>
                    </button>
                  ))}
                </div>
              )}

              {componentes.length === 0 ? (
                <div className="text-center py-16 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-8 text-slate-400 text-xs font-mono">
                  Nenhum componente mapeado nesta aeronave. Inicie o rastreamento clicando no botão acima!
                </div>
              ) : (() => {
                const compGroups = (
                  [
                    {
                      key: 'celula' as const,
                      title: 'Célula',
                      hours: aeronave.horasTotais,
                      badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
                      dotClass: 'bg-sky-400',
                    },
                    {
                      key: 'motor' as const,
                      title: 'Motor',
                      hours: aeronave.horasMotor || 0,
                      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
                      dotClass: 'bg-emerald-400',
                    },
                    {
                      key: 'helice' as const,
                      title: 'Hélice',
                      hours: aeronave.horasHelice || 0,
                      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                      dotClass: 'bg-amber-400',
                    },
                  ]
                )
                  .filter((sec) => compSistemaFilter === 'todos' || compSistemaFilter === sec.key)
                  .map((sec) => ({
                    ...sec,
                    items: componentes.filter((c) => (c.sistema || 'celula') === sec.key),
                  }))
                  .filter((sec) => sec.items.length > 0);

                if (compGroups.length === 0) {
                  return (
                    <div className="text-center py-12 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-6 text-slate-400 text-xs font-mono">
                      Nenhum componente cadastrado para o sistema selecionado.
                    </div>
                  );
                }

                return (
                  <div className="space-y-8">
                    {compGroups.map((sec) => (
                      <div key={sec.key} className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                          <div className="flex items-center gap-2.5">
                            <span className={`h-2.5 w-2.5 rounded-full ${sec.dotClass}`} />
                            <h4 className="font-display font-bold text-sm text-white uppercase tracking-wider">
                              {sec.title}
                            </h4>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${sec.badgeClass}`}>
                              {sec.items.length} {sec.items.length === 1 ? 'componente' : 'componentes'}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-400">
                            Horas atuais ({sec.title}): <strong className="text-slate-200">{sec.hours.toFixed(1)} hs</strong>
                          </span>
                        </div>

                        <div className="overflow-x-auto border border-slate-700/50 rounded-2xl bg-slate-900/30">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="bg-slate-800/45 text-slate-400 uppercase text-[10px] font-bold tracking-wider border-b border-slate-705/35">
                                <th className="p-4">Componente</th>
                                <th className="p-4">P/N e S/N</th>
                                <th className="p-4">Limites Fixados</th>
                                <th className="p-4">Instalação na Aeronave</th>
                                <th className="p-4">Última Revisão Realizada</th>
                                <th className="p-4 text-right">Ações</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/40 text-slate-300">
                              {sec.items.map((c) => {
                                const alerta = calcularAlerta(c, aeronave);
                                return (
                                  <tr key={c.id} className="hover:bg-slate-850/40 transition-colors" id={`comp-row-${c.id}`}>
                                    <td className="p-4 font-semibold text-white">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className={`h-2.5 w-2.5 rounded-full flex-shrink-0 animate-pulse ${
                                          alerta.status === 'critico' ? 'bg-red-500 shadow-[0_0_8px_#ef4444]' : alerta.status === 'atencao' ? 'bg-amber-400 shadow-[0_0_8px_#fbbf24]' : 'bg-emerald-500 shadow-[0_0_8px_#10b981]'
                                        }`} title={`Status: ${alerta.status}`}></span>
                                        <button
                                          type="button"
                                          onClick={() => handleEditComponente(c)}
                                          className="text-left hover:text-sky-400 transition-colors cursor-pointer"
                                          title="Abrir componente e anexos"
                                        >
                                          {c.nome}
                                        </button>
                                        {c.condicao && (
                                          <span className={`text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase tracking-widest ${
                                            c.condicao === 'novo'
                                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                              : 'bg-purple-500/10 text-purple-400 border border-purple-500/20'
                                          }`}>
                                            {c.condicao === 'novo' ? 'Novo' : 'Overhauled'}
                                          </span>
                                        )}
                                        {c.sistema && (
                                          <span className={`text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase tracking-widest ${
                                            c.sistema === 'motor'
                                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                              : c.sistema === 'helice'
                                              ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                                              : 'bg-sky-500/10 text-sky-400 border-sky-500/20'
                                          }`}>
                                            {c.sistema === 'celula' ? 'Célula' : c.sistema === 'motor' ? 'Motor' : 'Hélice'}
                                          </span>
                                        )}
                                        {c.porteObrigatorio && (
                                          <span className="text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase tracking-widest bg-amber-500/15 text-amber-300 border border-amber-500/35">
                                            Porte Obrigatório
                                            {Array.isArray(c.porteObrigatorioAnexos) ? ` (${c.porteObrigatorioAnexos.length} PDF)` : ''}
                                          </span>
                                        )}
                                        {(() => {
                                          const baseAnexos: AnexoComponente[] =
                                            c.anexos && c.anexos.length > 0
                                              ? c.anexos
                                              : c.nomeAnexo && c.dadosAnexo
                                              ? [{ nome: c.nomeAnexo, dados: c.dadosAnexo }]
                                              : [];
                                          const extraRevFiles: AnexoComponente[] = [];
                                          for (const r of revisoes) {
                                            const isLinked =
                                              r.componenteId === c.id ||
                                              (Array.isArray(r.componentesIds) && r.componentesIds.includes(c.id));
                                            if (!isLinked) continue;
                                            const rFiles =
                                              r.anexos && r.anexos.length > 0
                                                ? r.anexos
                                                : r.nomeAnexo && r.dadosAnexo
                                                ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
                                                : [];
                                            for (const rf of rFiles) {
                                              if (
                                              !baseAnexos.some((a) => isSameAttachmentRef(a, rf)) &&
                                                !extraRevFiles.some((a) => a.nome === rf.nome && a.dados === rf.dados)
                                              ) {
                                                extraRevFiles.push(rf);
                                              }
                                            }
                                          }
                                          const totalAnexos = baseAnexos.length + extraRevFiles.length;
                                          if (totalAnexos === 0) return null;
                                          return (
                                            <button
                                              type="button"
                                              onClick={() => handleEditComponente(c)}
                                              className="inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full font-bold bg-slate-800 text-sky-300 border border-slate-700 hover:border-sky-500/40 cursor-pointer"
                                              title="Ver anexos do componente"
                                            >
                                              <Paperclip className="w-2.5 h-2.5" />
                                              {totalAnexos}
                                            </button>
                                          );
                                        })()}
                                      </div>
                                    </td>
                                    <td className="p-4">
                                      <div className="space-y-1">
                                        {c.marca && (
                                          <div className="text-[10px] font-bold text-sky-400 uppercase tracking-wider">
                                            {c.marca}
                                          </div>
                                        )}
                                        <div className="space-y-0.5 font-mono text-[11px] text-slate-400">
                                          <div>P/N: <strong className="text-slate-200">{c.partNumber || '-'}</strong></div>
                                          <div>S/N: <strong className="text-slate-200">{c.serialNumber || '-'}</strong></div>
                                          {c.oficinaExecutante && (
                                            <div className="text-[10px] text-emerald-400 font-sans mt-1">
                                              Oficina: <strong className="font-semibold text-slate-200">{c.oficinaExecutante}</strong>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    </td>
                                    <td className="p-4 font-semibold text-slate-200">
                                      <div className="space-y-0.5">
                                        {c.limiteHoras > 0 && <div className="flex items-center gap-1"><Clock className="w-3 h-3 text-sky-400" /> {c.limiteHoras} hs voo</div>}
                                        {c.limiteDias > 0 && <div className="flex items-center gap-1"><Calendar className="w-3 h-3 text-sky-400" /> {c.limiteDias} dias can.</div>}
                                        {c.limiteHoras === 0 && c.limiteDias === 0 && <span className="text-slate-500 italic font-medium">Livre / Não param.</span>}
                                      </div>
                                    </td>
                                    <td className="p-4">
                                      <div className="space-y-0.5 text-slate-300">
                                        <div>{formatDataBR(c.dataInstalacao)}</div>
                                        <div className="space-y-0.5 text-[10px] font-mono text-slate-500">
                                          <div>Célula: <strong className="text-slate-300">{c.horasInstalacao || 0} hs</strong></div>
                                          {c.sistema === 'motor' && (
                                            <div>Motor: <strong className="text-emerald-400">{c.horasInstalacaoMotor || 0} hs</strong></div>
                                          )}
                                          {c.sistema === 'helice' && (
                                            <div>Hélice: <strong className="text-amber-400">{c.horasInstalacaoHelice || 0} hs</strong></div>
                                          )}
                                        </div>
                                      </div>
                                    </td>
                                    <td className="p-4">
                                      <div className="space-y-0.5 text-slate-300">
                                        <div>{formatDataBR(c.ultimaRevisaoData || c.dataInstalacao)}</div>
                                        <div className="text-slate-500 text-[10px] font-mono">
                                          Aos {c.sistema === 'motor' ? (c.horasInstalacaoMotor ?? c.horasInstalacao) : c.sistema === 'helice' ? (c.horasInstalacaoHelice ?? c.horasInstalacao) : c.horasInstalacao} hs voo
                                        </div>
                                        {c.historico && c.historico.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => handleEditComponente(c)}
                                            className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                                          >
                                            <History className="w-3 h-3" />
                                            Ver histórico ({c.historico.length})
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                    <td className="p-4 text-right">
                                      <div className="flex items-center justify-end gap-1">
                                        <button
                                          onClick={() => openRevisaoForComponente(c)}
                                          className="p-1.5 text-slate-400 hover:text-sky-400 rounded-lg hover:bg-slate-800 transition-colors"
                                          title="Anexar Revisão"
                                        >
                                          <Upload className="w-3.5 h-3.5" />
                                        </button>
                                        {userRole === 'oficina' ? (
                                          <button
                                            onClick={() => handleEditComponente(c)}
                                            className="p-1.5 text-slate-400 hover:text-sky-400 rounded-lg hover:bg-slate-800 transition-colors"
                                            title="Visualizar Componente e Anexos"
                                          >
                                            <Eye className="w-3.5 h-3.5" />
                                          </button>
                                        ) : (
                                          <>
                                            <button
                                              onClick={() => handleEditComponente(c)}
                                              className="p-1.5 text-slate-400 hover:text-sky-400 rounded-lg hover:bg-slate-800 transition-colors"
                                              title="Editar"
                                            >
                                              <History className="w-3.5 h-3.5" />
                                            </button>
                                            <button
                                              onClick={() => handleDeleteComponente(c.id)}
                                              className="p-1.5 text-slate-400 hover:text-red-400 rounded-lg hover:bg-slate-800 transition-colors"
                                              title="Excluir"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                          </>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          )
        )}

        {/* --- TAB: INSPEÇÕES PERIÓDICAS --- */}
        {!loading && activeTab === 'inspecoes' && (
          isInspFormOpen ? (() => {
            const isInspReadOnly = userRole === 'oficina';
            return (
              <div className="bg-slate-900 rounded-2xl border border-slate-700/60 shadow-2xl p-6 sm:p-8 space-y-6 w-full max-w-3xl mx-auto animate-fade-in">
                <div className="flex justify-between items-center pb-4 border-b border-slate-850">
                  <div>
                    <h3 className="text-base font-display font-bold text-white tracking-tight flex items-center gap-2">
                      <ClipboardCheck className="w-5 h-5 text-sky-400" />
                      {isInspReadOnly ? 'Detalhes da Inspeção Periódica' : inspEditing ? 'Editar Inspeção Periódica' : 'Cadastrar Inspeção Periódica'}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {isInspReadOnly
                        ? 'Visualize os detalhes, horas registradas e prazos da inspeção.'
                        : 'Configure a inspeção periódica associada à célula ou ao motor e seus limites de controle.'}
                    </p>
                  </div>
                  <button
                    onClick={() => setIsInspFormOpen(false)}
                    className="px-3.5 py-1.5 text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-all cursor-pointer border border-slate-800"
                  >
                    ✕ Voltar
                  </button>
                </div>

                <form onSubmit={handleSaveInspecao} className="space-y-6">
                  <fieldset disabled={isInspReadOnly} className="space-y-6">
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Nome da Inspeção *</label>
                        <input
                          type="text"
                          required
                          value={inspNome}
                          onChange={(e) => setInspNome(e.target.value)}
                          placeholder="Ex: Inspeção de 50 Horas, Inspeção de 100 Horas, IAM / CVA"
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-medium placeholder-slate-600 transition-colors"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Esta inspeção está associada a: *</label>
                        <div className="grid grid-cols-2 gap-3">
                          <label className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                            inspSistema === 'celula'
                              ? 'bg-sky-500/10 border-sky-500/50 text-white shadow-md shadow-sky-500/5'
                              : 'bg-slate-1000 border-slate-750 text-slate-400 hover:border-slate-700'
                          }`}>
                            <input
                              type="radio"
                              name="inspSistema"
                              value="celula"
                              checked={inspSistema === 'celula'}
                              onChange={() => setInspSistema('celula')}
                              className="sr-only"
                            />
                            <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${inspSistema === 'celula' ? 'border-sky-500' : 'border-slate-600'}`}>
                              {inspSistema === 'celula' && <div className="w-2 h-2 rounded-full bg-sky-500" />}
                            </div>
                            <span className="text-xs font-semibold">Célula</span>
                          </label>

                          <label className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                            inspSistema === 'motor'
                              ? 'bg-emerald-500/10 border-emerald-500/50 text-white shadow-md shadow-emerald-500/5'
                              : 'bg-slate-1000 border-slate-750 text-slate-400 hover:border-slate-700'
                          }`}>
                            <input
                              type="radio"
                              name="inspSistema"
                              value="motor"
                              checked={inspSistema === 'motor'}
                              onChange={() => setInspSistema('motor')}
                              className="sr-only"
                            />
                            <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${inspSistema === 'motor' ? 'border-emerald-500' : 'border-slate-600'}`}>
                              {inspSistema === 'motor' && <div className="w-2 h-2 rounded-full bg-emerald-500" />}
                            </div>
                            <span className="text-xs font-semibold">Motor</span>
                          </label>
                        </div>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Conteúdo da Inspeção *</label>
                        <textarea
                          required
                          rows={3}
                          value={inspConteudo}
                          onChange={(e) => setInspConteudo(e.target.value)}
                          placeholder="Descreva os itens verificados, serviços e procedimentos desta inspeção..."
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors resize-none"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Observação</label>
                        <textarea
                          rows={2}
                          value={inspObservacao}
                          onChange={(e) => setInspObservacao(e.target.value)}
                          placeholder="Observações adicionais, recomendações ou pendências..."
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors resize-none"
                        />
                      </div>
                    </div>

                    <div className="bg-slate-950/50 p-5 rounded-xl space-y-4 border border-slate-800">
                      <p className="text-[10px] uppercase font-bold tracking-widest text-sky-400 font-mono">Parâmetros de Limites e Vencimentos</p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                        <div>
                          <label className="block text-xs font-semibold text-slate-400 mb-1.5">Limite por Horas</label>
                          <input
                            type="number"
                            value={inspLimiteHoras}
                            onChange={(e) => setInspLimiteHoras(Number(e.target.value))}
                            min={0}
                            className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-bold font-mono transition-colors"
                          />
                          <span className="text-[9px] text-slate-500 italic mt-1.5 block leading-normal">Zere se não for controlada por horas</span>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-400 mb-1.5">Limite por Dias</label>
                          <input
                            type="number"
                            value={inspLimiteDias}
                            onChange={(e) => setInspLimiteDias(Number(e.target.value))}
                            min={0}
                            className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-bold font-mono transition-colors"
                          />
                          <span className="text-[9px] text-slate-500 italic mt-1.5 block leading-normal">Zere se não houver validade temporal</span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Data em que foi feita *</label>
                        <input
                          type="date"
                          required
                          value={inspDataRealizacao}
                          onChange={(e) => setInspDataRealizacao(e.target.value)}
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Oficina que fez</label>
                        <input
                          type="text"
                          value={inspOficinaExecutante}
                          onChange={(e) => setInspOficinaExecutante(e.target.value)}
                          placeholder="Ex: Oficina Aero Sol, Hangar 12"
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                        />
                      </div>
                    </div>

                    <div className={`grid grid-cols-1 ${inspSistema === 'motor' ? 'sm:grid-cols-2' : ''} gap-5`}>
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                          Horas Totais de Célula na Inspeção *
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          required
                          value={inspHorasCelula}
                          onChange={(e) => setInspHorasCelula(Number(e.target.value))}
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-mono transition-colors"
                        />
                      </div>

                      {inspSistema === 'motor' && (
                        <div>
                          <label className="block text-xs font-semibold text-emerald-400 mb-1.5">
                            Horas Totais de Motor na Inspeção *
                          </label>
                          <input
                            type="number"
                            step="0.1"
                            required
                            value={inspHorasMotor}
                            onChange={(e) => setInspHorasMotor(Number(e.target.value))}
                            className="w-full bg-slate-1000 border border-emerald-500/55 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 text-slate-100 font-mono transition-colors"
                          />
                        </div>
                      )}
                    </div>

                    <div className="space-y-3">
                      <label
                        className={`flex items-start gap-3 p-4 rounded-xl border transition-all ${
                          isInspReadOnly ? 'cursor-default' : 'cursor-pointer'
                        } ${
                          inspPorteObrigatorio
                            ? 'bg-amber-500/10 border-amber-500/40 text-amber-100'
                            : 'bg-slate-950/40 border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={inspPorteObrigatorio}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setInspPorteObrigatorio(checked);
                            if (checked && inspPorteObrigatorioAnexos === null) {
                              const opts = buildInspecaoPorteOptions(inspEditing?.id, revisoes);
                              setInspPorteObrigatorioAnexos(getDefaultLatestPorteKeys(opts));
                            }
                          }}
                          className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500"
                        />
                        <div className="space-y-0.5">
                          <span className="block text-xs font-bold text-white">
                            Item / Documento de Porte Obrigatório a Bordo
                          </span>
                          <span className="block text-[11px] text-slate-400">
                            Quando marcado, selecione abaixo exatamente quais PDFs das revisões/CVA vinculados devem aparecer para o piloto junto ao Diário de Bordo.
                          </span>
                        </div>
                      </label>

                      {inspPorteObrigatorio && (() => {
                        const porteOptions = buildInspecaoPorteOptions(inspEditing?.id, revisoes);
                        const effectiveKeys =
                          inspPorteObrigatorioAnexos !== null
                            ? inspPorteObrigatorioAnexos
                            : getDefaultLatestPorteKeys(porteOptions);

                        const togglePorteKey = (key: string) => {
                          const next = effectiveKeys.includes(key)
                            ? effectiveKeys.filter((k) => k !== key)
                            : [...effectiveKeys, key];
                          setInspPorteObrigatorioAnexos(next);
                        };

                        return (
                          <div className="bg-slate-950/70 border border-amber-500/30 rounded-xl p-3.5 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <span className="block text-xs font-bold text-amber-200">
                                  Arquivos PDF exibidos no Porte Obrigatório ({effectiveKeys.filter((k) => porteOptions.some((o) => o.key === k)).length}/{porteOptions.length})
                                </span>
                                {inspPorteObrigatorioAnexos === null && porteOptions.length > 0 && (
                                  <span className="block text-[10px] text-amber-300/80">
                                    Pré-selecionamos os arquivos mais recentes. Ajuste se necessário e clique em Salvar.
                                  </span>
                                )}
                              </div>
                              {!isInspReadOnly && porteOptions.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setInspPorteObrigatorioAnexos(getDefaultLatestPorteKeys(porteOptions))}
                                    className="px-2 py-1 rounded-lg text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 cursor-pointer transition-colors"
                                  >
                                    Só Última Revisão
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInspPorteObrigatorioAnexos(porteOptions.map((o) => o.key))}
                                    className="px-2 py-1 rounded-lg text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 cursor-pointer transition-colors"
                                  >
                                    Todos
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInspPorteObrigatorioAnexos([])}
                                    className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 cursor-pointer transition-colors"
                                  >
                                    Limpar
                                  </button>
                                </div>
                              )}
                            </div>

                            {porteOptions.length === 0 ? (
                              <p className="text-[11px] text-slate-500 italic">
                                Nenhum PDF vinculado via Revisão ou CVA para esta inspeção ainda.
                              </p>
                            ) : (
                              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                                {porteOptions.map((opt) => {
                                  const checked = effectiveKeys.includes(opt.key);
                                  return (
                                    <div
                                      key={`porte-opt-insp-${opt.key}`}
                                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs transition-colors ${
                                        checked
                                          ? 'bg-amber-500/10 border-amber-500/35 text-white'
                                          : 'bg-slate-900/60 border-slate-800 text-slate-400'
                                      }`}
                                    >
                                      <label className={`flex items-center gap-2.5 min-w-0 flex-1 ${isInspReadOnly ? 'cursor-default' : 'cursor-pointer'}`}>
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() => togglePorteKey(opt.key)}
                                          className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500 flex-shrink-0"
                                        />
                                        <span className="truncate font-medium text-slate-200">{opt.anexo.nome}</span>
                                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25 flex-shrink-0">
                                          {opt.origem}
                                        </span>
                                        {opt.isLatestRevisao && (
                                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex-shrink-0">
                                            Mais recente
                                          </span>
                                        )}
                                      </label>
                                      {!isInspReadOnly && (
                                        <button
                                          type="button"
                                          onClick={() => setPdfPreview(opt.anexo)}
                                          className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer flex-shrink-0"
                                          title="Visualizar arquivo"
                                        >
                                          <Eye className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </fieldset>

                  {inspEditing && (() => {
                    const currentInspData = inspEditing.dataRealizacao || '';
                    const currentInspOficina = (inspEditing.oficinaExecutante || '').trim();
                    const inspHistEntries: HistoricoCumprimento[] = [...(inspEditing.historico || [])];

                    for (const r of revisoes) {
                      const isLinked =
                        Array.isArray(r.inspecoesIds) && r.inspecoesIds.includes(inspEditing.id);
                      if (!isLinked) continue;
                      const rOficina = (r.oficinaExecutante || '').trim();
                      const matchesCurrent =
                        r.data === currentInspData &&
                        (!rOficina || rOficina.toLowerCase() === currentInspOficina.toLowerCase());
                      const alreadyInHist = inspHistEntries.some(
                        (h) =>
                          h.data === r.data &&
                          (h.oficinaExecutante || '').trim().toLowerCase() === rOficina.toLowerCase()
                      );
                      if (!matchesCurrent && !alreadyInHist) {
                        inspHistEntries.push({
                          id: r.id,
                          data: r.data,
                          horasCelula: r.horasNaRevisao,
                          horasMotor: r.horasMotorNaRevisao,
                          oficinaExecutante: r.oficinaExecutante,
                          origem: r.tipo === 'cva' ? 'cva' : 'revisao',
                          revisaoId: r.id,
                          descricao: r.tipo === 'cva' ? 'Renovação de CVA' : 'Revisão / Laudo',
                        });
                      }
                    }

                    inspHistEntries.sort((a, b) => (b.data || '').localeCompare(a.data || ''));

                    return (
                      <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                            <History className="w-3.5 h-3.5" />
                            Histórico de Cumprimentos
                          </h4>
                          <span className="text-[10px] font-mono text-slate-400">
                            {inspHistEntries.length}{' '}
                            {inspHistEntries.length === 1 ? 'registro anterior' : 'registros anteriores'}
                          </span>
                        </div>

                        <div className="bg-sky-500/10 border border-sky-500/25 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
                                Cumprimento Atual
                              </span>
                              <span className="font-bold text-white">
                                {currentInspData ? formatDataBR(currentInspData) : '-'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-300">
                              Oficina:{' '}
                              <strong className="text-white">
                                {currentInspOficina || 'Não informada'}
                              </strong>
                            </p>
                          </div>
                          <div className="text-[11px] font-mono text-sky-300 text-right">
                            <div>Célula: {(inspEditing.horasCelulaNaInspecao || 0).toFixed(1)} hs</div>
                            {inspEditing.sistema === 'motor' && (
                              <div className="text-emerald-300">
                                Motor: {(inspEditing.horasMotorNaInspecao || 0).toFixed(1)} hs
                              </div>
                            )}
                          </div>
                        </div>

                        {inspHistEntries.length === 0 ? (
                          <p className="text-[11px] text-slate-500 italic">
                            Nenhum cumprimento anterior registrado antes da realização atual.
                          </p>
                        ) : (
                          <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                            {inspHistEntries.map((h, idx) => (
                              <div
                                key={h.id || `insp-hist-${idx}`}
                                className="bg-slate-900/70 border border-slate-800/80 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-slate-200">
                                      {h.data ? formatDataBR(h.data) : 'Anterior ao CVA'}
                                    </span>
                                    <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                                      {h.origem === 'cva'
                                        ? 'CVA'
                                        : h.origem === 'revisao'
                                        ? 'Revisão'
                                        : h.descricao || 'Anterior'}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-400">
                                    Oficina:{' '}
                                    <strong className="text-slate-200">
                                      {h.oficinaExecutante || 'Não informada'}
                                    </strong>
                                  </p>
                                </div>
                                <div className="text-[10px] font-mono text-slate-400 text-right">
                                  {h.horasCelula !== undefined && h.horasCelula > 0 && (
                                    <div>Célula: {h.horasCelula.toFixed(1)} hs</div>
                                  )}
                                  {inspEditing.sistema === 'motor' &&
                                    h.horasMotor !== undefined &&
                                    h.horasMotor > 0 && (
                                      <div className="text-emerald-400">
                                        Motor: {h.horasMotor.toFixed(1)} hs
                                      </div>
                                    )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  <div className="pt-5 border-t border-slate-800 flex justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setIsInspFormOpen(false)}
                      className="px-5 py-3 text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-xl transition-all cursor-pointer"
                    >
                      {isInspReadOnly ? 'Fechar' : 'Cancelar'}
                    </button>
                    {!isInspReadOnly && (
                      <button
                        type="submit"
                        className="px-6 py-3 text-xs font-bold text-white bg-sky-500 hover:bg-sky-650 rounded-xl transition-colors cursor-pointer shadow-lg shadow-sky-500/10"
                      >
                        {inspEditing ? 'Salvar Edição' : 'Cadastrar Inspeção'}
                      </button>
                    )}
                  </div>
                </form>
              </div>
            );
          })() : (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight">Inspeções Periódicas</h3>
                  <p className="text-xs text-slate-400">Cadastre as inspeções periódicas de célula e motor para controle automático no mapa de alertas.</p>
                </div>
                {userRole !== 'oficina' && (
                  <button
                    onClick={openNovaInspecao}
                    className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer shadow-md shadow-sky-500/10 w-fit"
                  >
                    <Plus className="w-4 h-4" />
                    Cadastrar Inspeção
                  </button>
                )}
              </div>

              {inspecoes.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 bg-slate-900/40 p-2 rounded-xl border border-slate-800/70 w-fit">
                  {(
                    [
                      { id: 'todos', label: 'Todos', count: inspecoes.length, activeClass: 'bg-slate-700 text-white border-slate-500' },
                      { id: 'celula', label: 'Célula', count: inspecoes.filter(i => (i.sistema || 'celula') === 'celula').length, activeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
                      { id: 'motor', label: 'Motor', count: inspecoes.filter(i => i.sistema === 'motor').length, activeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setInspSistemaFilter(opt.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
                        inspSistemaFilter === opt.id
                          ? opt.activeClass
                          : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="text-[10px] font-mono opacity-80">({opt.count})</span>
                    </button>
                  ))}
                </div>
              )}

              {inspecoes.length === 0 ? (
                <div className="text-center py-16 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-8 text-slate-400 text-xs font-mono">
                  Nenhuma inspeção periódica cadastrada nesta aeronave. Clique no botão acima para adicionar!
                </div>
              ) : (() => {
                const inspGroups = (
                  [
                    {
                      key: 'celula' as const,
                      title: 'Célula',
                      hours: aeronave.horasTotais,
                      badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
                      dotClass: 'bg-sky-400',
                    },
                    {
                      key: 'motor' as const,
                      title: 'Motor',
                      hours: aeronave.horasMotor || 0,
                      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
                      dotClass: 'bg-emerald-400',
                    },
                  ]
                )
                  .filter((sec) => inspSistemaFilter === 'todos' || inspSistemaFilter === sec.key)
                  .map((sec) => ({
                    ...sec,
                    items: inspecoes.filter((i) => (i.sistema || 'celula') === sec.key),
                  }))
                  .filter((sec) => sec.items.length > 0);

                if (inspGroups.length === 0) {
                  return (
                    <div className="text-center py-12 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-6 text-slate-400 text-xs font-mono">
                      Nenhuma inspeção periódica cadastrada para o sistema selecionado.
                    </div>
                  );
                }

                return (
                  <div className="space-y-8">
                    {inspGroups.map((sec) => (
                      <div key={sec.key} className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                          <div className="flex items-center gap-2.5">
                            <span className={`h-2.5 w-2.5 rounded-full ${sec.dotClass}`} />
                            <h4 className="font-display font-bold text-sm text-white uppercase tracking-wider">
                              {sec.title}
                            </h4>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${sec.badgeClass}`}>
                              {sec.items.length} {sec.items.length === 1 ? 'inspeção' : 'inspeções'}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-400">
                            Horas atuais ({sec.title}): <strong className="text-slate-200">{sec.hours.toFixed(1)} hs</strong>
                          </span>
                        </div>

                        <div className="overflow-x-auto border border-slate-700/50 rounded-2xl bg-slate-900/30">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="bg-slate-800/45 text-slate-400 uppercase text-[10px] font-bold tracking-wider border-b border-slate-705/35">
                                <th className="p-4">Inspeção</th>
                                <th className="p-4">Conteúdo / Observação</th>
                                <th className="p-4">Limites Fixados</th>
                                <th className="p-4">Última Realização</th>
                                <th className="p-4 text-right">Ações</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/40 text-slate-300">
                              {sec.items.map((insp) => {
                                const alerta = calcularAlertaInspecao(insp, aeronave);
                                return (
                                  <tr key={insp.id} className="hover:bg-slate-850/40 transition-colors" id={`insp-row-${insp.id}`}>
                                    <td className="p-4 font-semibold text-white">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className={`h-2.5 w-2.5 rounded-full flex-shrink-0 animate-pulse ${
                                          alerta.status === 'critico' ? 'bg-red-500 shadow-[0_0_8px_#ef4444]' : alerta.status === 'atencao' ? 'bg-amber-400 shadow-[0_0_8px_#fbbf24]' : 'bg-emerald-500 shadow-[0_0_8px_#10b981]'
                                        }`} title={`Status: ${alerta.status}`}></span>
                                        <button
                                          type="button"
                                          onClick={() => handleEditInspecao(insp)}
                                          className="text-left hover:text-sky-400 transition-colors cursor-pointer"
                                          title="Abrir detalhes da inspeção"
                                        >
                                          {insp.nome}
                                        </button>
                                        <span className={`text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase tracking-widest ${
                                          insp.sistema === 'motor'
                                            ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                            : 'bg-sky-500/10 text-sky-400 border border-sky-500/20'
                                        }`}>
                                          {insp.sistema === 'motor' ? 'Motor' : 'Célula'}
                                        </span>
                                        {insp.porteObrigatorio && (
                                          <span className="text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase tracking-widest bg-amber-500/15 text-amber-300 border border-amber-500/35">
                                            Porte Obrigatório
                                            {Array.isArray(insp.porteObrigatorioAnexos) ? ` (${insp.porteObrigatorioAnexos.length} PDF)` : ''}
                                          </span>
                                        )}
                                      </div>
                                      {insp.oficinaExecutante && (
                                        <div className="text-[10px] text-emerald-400 font-normal mt-1 pl-4">
                                          Oficina: <strong className="font-semibold text-slate-200">{insp.oficinaExecutante}</strong>
                                        </div>
                                      )}
                                    </td>
                                    <td className="p-4 max-w-xs">
                                      <div className="space-y-1">
                                        <p className="text-slate-200 line-clamp-2">{insp.conteudo || '-'}</p>
                                        {insp.observacao && (
                                          <p className="text-[10px] text-slate-400 italic line-clamp-1">Obs: {insp.observacao}</p>
                                        )}
                                      </div>
                                    </td>
                                    <td className="p-4 font-semibold text-slate-200">
                                      <div className="space-y-0.5">
                                        {insp.limiteHoras > 0 && <div className="flex items-center gap-1"><Clock className="w-3 h-3 text-sky-400" /> {insp.limiteHoras} hs voo</div>}
                                        {insp.limiteDias > 0 && <div className="flex items-center gap-1"><Calendar className="w-3 h-3 text-sky-400" /> {insp.limiteDias} dias can.</div>}
                                        {insp.limiteHoras === 0 && insp.limiteDias === 0 && <span className="text-slate-500 italic font-medium">Livre / Não param.</span>}
                                      </div>
                                    </td>
                                    <td className="p-4">
                                      <div className="space-y-0.5 text-slate-300">
                                        <div>{formatDataBR(insp.dataRealizacao)}</div>
                                        <div className="space-y-0.5 text-[10px] font-mono text-slate-500">
                                          <div>Célula: <strong className="text-slate-300">{insp.horasCelulaNaInspecao || 0} hs</strong></div>
                                          {insp.sistema === 'motor' && (
                                            <div>Motor: <strong className="text-emerald-400">{insp.horasMotorNaInspecao || 0} hs</strong></div>
                                          )}
                                        </div>
                                        {insp.historico && insp.historico.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => handleEditInspecao(insp)}
                                            className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                                          >
                                            <History className="w-3 h-3" />
                                            Ver histórico ({insp.historico.length})
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                    <td className="p-4 text-right">
                                      <div className="flex items-center justify-end gap-1">
                                        {userRole === 'oficina' ? (
                                          <button
                                            onClick={() => handleEditInspecao(insp)}
                                            className="p-1.5 text-slate-400 hover:text-sky-400 rounded-lg hover:bg-slate-800 transition-colors"
                                            title="Visualizar Inspeção"
                                          >
                                            <Eye className="w-3.5 h-3.5" />
                                          </button>
                                        ) : (
                                          <>
                                            <button
                                              onClick={() => handleEditInspecao(insp)}
                                              className="p-1.5 text-slate-400 hover:text-sky-400 rounded-lg hover:bg-slate-800 transition-colors"
                                              title="Editar"
                                            >
                                              <History className="w-3.5 h-3.5" />
                                            </button>
                                            <button
                                              onClick={() => handleDeleteInspecao(insp.id)}
                                              className="p-1.5 text-slate-400 hover:text-red-400 rounded-lg hover:bg-slate-800 transition-colors"
                                              title="Excluir"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                          </>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          )
        )}

        {/* --- TAB 3: DIÁRIO DE BORDO ELETRÔNICO (RBAC 91) --- */}
        {!loading && activeTab === 'voos' && (
          <div className="space-y-4 sm:space-y-5">
            {/* Cabeçalho & Termo de Abertura Compacto */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-base font-display font-bold text-white tracking-tight">
                  Diário de Bordo Eletrônico · RBAC 91
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {aeronave.matricula} · {aeronave.fabricante} {aeronave.modelo}
                  {aeronave.numeroSerie ? ` · S/N ${aeronave.numeroSerie}` : ''} · Operador: {cliente.nome}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenPdfMirror}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer"
                >
                  <FileCheck2 className="w-4 h-4 text-sky-400" />
                  Espelho PDF
                </button>
                {userRole !== 'oficina' && (
                  <button
                    type="button"
                    onClick={openNovoVoo}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-bold px-4 py-2 rounded-xl text-xs transition-colors cursor-pointer shadow-md shadow-sky-500/15"
                  >
                    <Plus className="w-4 h-4" />
                    Lançar Voo
                  </button>
                )}
              </div>
            </div>

            {vooListNotice && (
              <div
                className={`flex items-start justify-between gap-3 rounded-xl px-4 py-3 text-xs border ${
                  vooListNotice.type === 'warning'
                    ? 'bg-amber-950/40 border-amber-500/35 text-amber-200'
                    : vooListNotice.type === 'success'
                    ? 'bg-emerald-950/40 border-emerald-500/35 text-emerald-200'
                    : 'bg-sky-950/45 border-sky-500/35 text-sky-200'
                }`}
              >
                <span>{vooListNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setVooListNotice(null)}
                  className="text-slate-400 hover:text-white cursor-pointer p-1"
                  aria-label="Fechar aviso"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Banner de Assinatura em Lote do Operador (Prazo 30 dias RBAC 91) */}
            {(userRole === 'cliente' || userRole === 'admin') && voosPendentesOperador.length > 0 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/70 border border-amber-500/35 rounded-2xl px-4 py-3">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-xs font-bold text-amber-200">
                    {voosPendentesOperador.length} etapa(s) aguardando conferência e assinatura do Operador / Proprietário
                  </p>
                  <p className="text-[11px] text-slate-400">
                    O RBAC 91 exige a assinatura do operador em até 30 dias após o voo.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={batchSigningOperador || !isOnline}
                  onClick={() => void handleSignOperadorBatch()}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-50 text-amber-200 border border-amber-500/40 text-xs font-bold cursor-pointer transition-colors flex-shrink-0"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {batchSigningOperador ? 'Assinando...' : `Assinar ${voosPendentesOperador.length} Pendentes`}
                </button>
              </div>
            )}

            {isPilotOnly && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 flex-shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-amber-200">
                      Documentos de Porte Obrigatório ({porteObrigatorioCount})
                    </p>
                    <p className="text-[11px] text-amber-200/75">
                      {porteObrigatorioCount > 0
                        ? 'Consulte a validade dos documentos obrigatórios a bordo e abra os PDFs relacionados.'
                        : 'Nenhum componente ou inspeção marcado como porte obrigatório até o momento.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('porte')}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-xs font-bold cursor-pointer transition-colors flex-shrink-0"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Abrir Documentos
                </button>
              </div>
            )}

            {/* Filtro Segmentado (Inspeção 30 dias / Todos / Pendências) */}
            <div className="flex overflow-x-auto gap-1.5 p-1 bg-slate-900/70 border border-slate-800 rounded-xl max-w-full sm:w-fit">
              <button
                type="button"
                onClick={() => setVooFilter('30d')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  vooFilter === '30d'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Últimos 30 dias ({voosUltimos30.length})
              </button>
              <button
                type="button"
                onClick={() => setVooFilter('todos')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  vooFilter === 'todos'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Todos ({voos.length})
              </button>
              <button
                type="button"
                onClick={() => setVooFilter('pendentes')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  vooFilter === 'pendentes'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Pend. Operador ({voosPendentesOperador.length})
              </button>
              <button
                type="button"
                onClick={() => setVooFilter('discrepancias')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  vooFilter === 'discrepancias'
                    ? 'bg-red-500/20 text-red-300 border border-red-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Panes / Técnica ({voosDiscrepancias.length})
              </button>
            </div>

            {filteredVoos.length === 0 ? (
              <div className="text-center py-14 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-6 text-slate-400 text-xs font-mono">
                {voos.length === 0
                  ? 'Nenhum voo registrado no diário de bordo. Registre uma etapa para iniciar a escrituração digital RBAC 91.'
                  : 'Nenhuma etapa encontrada neste filtro.'}
              </div>
            ) : (
              <>
                {/* Layout Mobile Empilhado (< 768px) */}
                <div className="md:hidden space-y-3">
                  {filteredVoos.map((v) => {
                    const hasDiscrepancy =
                      v.discrepanciaStatus === 'com_discrepancias' || Boolean(v.discrepanciaTexto);
                    const hasCorrective = Boolean(v.acaoCorretivaTexto);
                    const isSigned = Boolean(v.assinaturaPilotoEm || v.assinaturaOperadorEm);
                    const prazoOp = getPrazoAssinaturaOperador(v);
                    const canSignOpThis =
                      (userRole === 'cliente' || userRole === 'admin') && !v.pendingSync && !v.assinaturaOperadorEm;
                    const canSignPicThis =
                      userRole !== 'oficina' && !v.pendingSync && !v.assinaturaPilotoEm;

                    return (
                      <div
                        key={`mobile-voo-${v.id}`}
                        className={`rounded-2xl border p-4 space-y-3 ${
                          v.pendingSync
                            ? 'bg-amber-950/15 border-amber-500/35'
                            : 'bg-slate-900/60 border-slate-700/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[11px] font-mono font-bold text-sky-400 tabular-nums">
                                #{v.numeroSequencial ?? '—'}
                              </span>
                              <span className="text-xs font-semibold text-slate-200">
                                {formatDataBR(v.data)}
                              </span>
                              <span className="text-[11px] text-slate-400">
                                · {getNaturezaLabel(v.naturezaVoo)}
                              </span>
                            </div>
                            <p className="text-base font-extrabold font-mono text-white tracking-wide">
                              {v.de || '----'} <span className="text-sky-400">→</span> {v.para || '----'}
                            </p>
                          </div>
                          <div className="text-right flex-shrink-0">
                            <p className="text-base font-black font-mono tabular-nums text-sky-400">
                              {v.horasVoo.toFixed(2)}h
                            </p>
                            <p className="text-[10px] font-mono tabular-nums text-slate-400">
                              {v.partida || '--:--'}–{v.corte || '--:--'} UTC
                            </p>
                          </div>
                        </div>

                        <div className="text-[11px] text-slate-300 font-mono tabular-nums flex flex-wrap gap-x-2.5 gap-y-1">
                          <span>Dec {v.decolagem || '--:--'}</span>
                          <span className="text-slate-600">·</span>
                          <span>Pouso {v.pouso || '--:--'}</span>
                          <span className="text-slate-600">·</span>
                          <span>POB {v.pax ?? 0}</span>
                          <span className="text-slate-600">·</span>
                          <span>Pousos {v.pc ?? 0}</span>
                          {v.combustivelTotal && (
                            <>
                              <span className="text-slate-600">·</span>
                              <span>Comb {v.combustivelTotal}</span>
                            </>
                          )}
                        </div>

                        <div className="text-xs text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-medium text-white">
                            {v.piloto || 'N/D'} ({getFuncaoLabel(v.funcaoPiloto || 'P1')})
                          </span>
                          {v.canac && <span className="text-slate-400 font-mono text-[11px]">· CANAC {v.canac}</span>}
                          {v.segundoTripulanteNome && (
                            <span className="text-slate-400 text-[11px]">
                              · {v.segundoTripulanteNome} ({getFuncaoLabel(v.segundoTripulanteFuncao || 'P2')})
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-[11px]">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className={v.assinaturaPilotoEm ? 'text-emerald-300 font-semibold' : 'text-amber-300'}>
                              {v.assinaturaPilotoEm ? 'PIC Assinado' : 'PIC Pendente'}
                            </span>
                            <span className="text-slate-600">·</span>
                            <span
                              className={
                                prazoOp.status === 'assinado'
                                  ? 'text-emerald-300 font-semibold'
                                  : prazoOp.status === 'vencido'
                                  ? 'text-red-300 font-semibold'
                                  : 'text-amber-300'
                              }
                            >
                              {prazoOp.texto}
                            </span>
                          </div>
                          <span
                            className={`font-semibold ${
                              hasDiscrepancy
                                ? hasCorrective
                                  ? 'text-emerald-300'
                                  : 'text-red-300'
                                : 'text-slate-400'
                            }`}
                          >
                            {hasDiscrepancy
                              ? hasCorrective
                                ? 'Pane liberada'
                                : 'Com discrepância'
                              : 'Sem discrepâncias'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setDetailVoo(v)}
                            className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 cursor-pointer"
                          >
                            <Eye className="w-4 h-4 text-sky-400" />
                            Detalhes / Auditoria
                          </button>

                          {canSignOpThis && (
                            <button
                              type="button"
                              onClick={() => void handleSignOperador(v)}
                              className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-xs font-bold text-emerald-300 cursor-pointer"
                            >
                              <ShieldCheck className="w-4 h-4" />
                              Assinar Op.
                            </button>
                          )}

                          {!canSignOpThis && canSignPicThis && (
                            <button
                              type="button"
                              onClick={() => void handleSignPiloto(v)}
                              className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-xs font-bold text-sky-300 cursor-pointer"
                            >
                              <PenTool className="w-4 h-4" />
                              Assinar PIC
                            </button>
                          )}

                          {userRole !== 'oficina' && !v.pendingSync && isSigned && (
                            <button
                              type="button"
                              onClick={() => openRetificarVoo(v)}
                              className="min-h-[44px] inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                              title="Retificar etapa com auditoria"
                            >
                              <Edit3 className="w-4 h-4 text-amber-300" />
                              Retificar
                            </button>
                          )}

                          {userRole !== 'oficina' && !isSigned && (!isPilotOnly || v.pendingSync) && (
                            confirmDeleteVooId === v.id ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteVoo(v)}
                                  className="min-h-[44px] px-3 py-2 rounded-xl bg-red-500 text-white text-xs font-bold cursor-pointer"
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteVooId(null)}
                                  className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs cursor-pointer"
                                >
                                  Não
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteVooId(v.id)}
                                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-xl cursor-pointer"
                                title="Excluir etapa não assinada"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Layout Desktop Tabela (>= 768px) */}
                <div className="hidden md:block overflow-x-auto border border-slate-700/50 rounded-2xl bg-slate-900/30">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-800/45 text-slate-400 uppercase text-[10px] font-bold tracking-wider border-b border-slate-700/40">
                        <th className="p-3.5"># / Data / Natureza</th>
                        <th className="p-3.5">Rota & UTC</th>
                        <th className="p-3.5">Tempos / Comb / P-C</th>
                        <th className="p-3.5">Tripulação & Assinaturas</th>
                        <th className="p-3.5">Parte II (Técnica)</th>
                        <th className="p-3.5 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/40 text-slate-300">
                      {filteredVoos.map((v) => {
                        const hasDiscrepancy =
                          v.discrepanciaStatus === 'com_discrepancias' || Boolean(v.discrepanciaTexto);
                        const hasCorrective = Boolean(v.acaoCorretivaTexto);
                        const isSigned = Boolean(v.assinaturaPilotoEm || v.assinaturaOperadorEm);
                        const prazoOp = getPrazoAssinaturaOperador(v);
                        const canSignOpThis =
                          (userRole === 'cliente' || userRole === 'admin') && !v.pendingSync && !v.assinaturaOperadorEm;
                        const canSignPicThis =
                          userRole !== 'oficina' && !v.pendingSync && !v.assinaturaPilotoEm;

                        return (
                          <tr
                            key={v.id}
                            className={`hover:bg-slate-800/30 transition-colors ${v.pendingSync ? 'bg-amber-950/15' : ''}`}
                            id={`voo-row-${v.id}`}
                          >
                            <td className="p-3.5 whitespace-nowrap align-top">
                              <div className="space-y-1">
                                <div className="flex items-center gap-2 font-bold text-white">
                                  <span className="font-mono text-sky-400 tabular-nums">
                                    #{v.numeroSequencial ?? '—'}
                                  </span>
                                  <span>{formatDataBR(v.data)}</span>
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  {getNaturezaLabel(v.naturezaVoo)}
                                </div>
                                {v.pendingSync && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-300">
                                    <CloudUpload className="w-3 h-3" />
                                    Pendente Offline
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="p-3.5 whitespace-nowrap align-top font-mono tabular-nums">
                              <div className="font-bold text-slate-100 text-sm">
                                {v.de || '----'} <span className="text-sky-400">→</span> {v.para || '----'}
                              </div>
                              <div className="text-[11px] text-slate-400 mt-1">
                                Part {v.partida || '--:--'} · Dec {v.decolagem || '--:--'}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                Pouso {v.pouso || '--:--'} · Corte {v.corte || '--:--'}
                              </div>
                            </td>

                            <td className="p-3.5 whitespace-nowrap align-top font-mono tabular-nums">
                              <div className="font-black text-sky-400 text-sm">
                                {v.horasVoo.toFixed(2)} hs
                              </div>
                              <div className="text-[10px] text-slate-400 mt-0.5">
                                Diu {(v.horasDiurno ?? v.horasVoo).toFixed(2)} · Not {(v.horasNoturno ?? 0).toFixed(2)} · IFR {(v.horasIfr ?? 0).toFixed(2)}
                              </div>
                              <div className="text-[11px] text-slate-300 mt-1">
                                POB {v.pax ?? 0} · Pousos {v.pc ?? 0}
                                {v.combustivelTotal ? ` · ${v.combustivelTotal}` : ''}
                              </div>
                            </td>

                            <td className="p-3.5 align-top space-y-1">
                              <div className="text-slate-100 font-semibold">
                                {v.piloto || 'N/D'} ({getFuncaoLabel(v.funcaoPiloto || 'P1')})
                                {v.canac ? ` · ${v.canac}` : ''}
                              </div>
                              {v.segundoTripulanteNome && (
                                <div className="text-[11px] text-slate-400">
                                  {v.segundoTripulanteNome} ({getFuncaoLabel(v.segundoTripulanteFuncao || 'P2')})
                                  {v.segundoTripulanteCanac ? ` · ${v.segundoTripulanteCanac}` : ''}
                                </div>
                              )}
                              <div className="text-[11px] flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-0.5">
                                <span className={v.assinaturaPilotoEm ? 'text-emerald-300 font-semibold' : 'text-amber-300'}>
                                  {v.assinaturaPilotoEm ? 'PIC Assinado' : 'PIC Pendente'}
                                </span>
                                <span className="text-slate-600">·</span>
                                <span
                                  className={
                                    prazoOp.status === 'assinado'
                                      ? 'text-emerald-300 font-semibold'
                                      : prazoOp.status === 'vencido'
                                      ? 'text-red-300 font-semibold'
                                      : 'text-amber-300'
                                  }
                                >
                                  {prazoOp.texto}
                                </span>
                              </div>
                            </td>

                            <td className="p-3.5 align-top max-w-xs">
                              {hasDiscrepancy ? (
                                <div className="space-y-1">
                                  <span
                                    className={`text-[11px] font-bold ${
                                      hasCorrective ? 'text-emerald-300' : 'text-red-300'
                                    }`}
                                  >
                                    {hasCorrective ? 'Discrepância Liberada' : 'Com Discrepância'}
                                  </span>
                                  {v.discrepanciaTexto && (
                                    <p className="text-[11px] text-slate-300 line-clamp-2">
                                      {v.discrepanciaTexto}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[11px] text-emerald-300/90 font-medium">
                                  Sem discrepâncias
                                </span>
                              )}
                              {v.descricao && (
                                <p className="text-[11px] text-slate-400 italic mt-1 line-clamp-2">
                                  {v.descricao}
                                </p>
                              )}
                            </td>

                            <td className="p-3.5 text-right align-top whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setDetailVoo(v)}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                  title="Abrir detalhes completos, Parte II e Trilha de Auditoria"
                                >
                                  <Eye className="w-3.5 h-3.5 text-sky-400" />
                                  Detalhes
                                </button>

                                {canSignOpThis && (
                                  <button
                                    type="button"
                                    onClick={() => void handleSignOperador(v)}
                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                    title="Assinar etapa como Operador / Proprietário"
                                  >
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                    Assinar Op.
                                  </button>
                                )}

                                {canSignPicThis && (
                                  <button
                                    type="button"
                                    onClick={() => void handleSignPiloto(v)}
                                    className="px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                    title="Assinar etapa como Piloto em Comando (PIC)"
                                  >
                                    <PenTool className="w-3.5 h-3.5" />
                                    PIC
                                  </button>
                                )}

                                {userRole !== 'oficina' && !v.pendingSync && (
                                  <button
                                    type="button"
                                    onClick={() => openRetificarVoo(v)}
                                    className="p-1.5 text-slate-400 hover:text-amber-300 hover:bg-slate-800 rounded-lg cursor-pointer"
                                    title="Retificar etapa com auditoria"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                )}

                                {userRole !== 'oficina' && !isSigned && (!isPilotOnly || v.pendingSync) && (
                                  confirmDeleteVooId === v.id ? (
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteVoo(v)}
                                        className="px-2 py-1 rounded bg-red-500 text-white text-[10px] font-bold cursor-pointer"
                                      >
                                        Excluir
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteVooId(null)}
                                        className="px-2 py-1 rounded bg-slate-800 text-slate-300 text-[10px] cursor-pointer"
                                      >
                                        Não
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteVooId(v.id)}
                                      className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-lg cursor-pointer"
                                      title={v.pendingSync ? 'Remover voo pendente da fila offline' : 'Excluir etapa não assinada'}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* --- TAB: DOCUMENTOS DE PORTE OBRIGATÓRIO (ACESSO DO PILOTO) --- */}
        {!loading && activeTab === 'porte' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-display font-bold text-white tracking-tight flex items-center gap-2">
                  <FileText className="w-5 h-5 text-amber-400" />
                  Documentos & Itens de Porte Obrigatório
                </h3>
                <p className="text-xs text-slate-400">
                  Verifique a situação dos documentos obrigatórios da aeronave {aeronave.matricula} e abra os PDFs anexados antes do voo.
                </p>
              </div>
              {isPilotOnly && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('voos');
                    openNovoVoo();
                  }}
                  className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer shadow-md shadow-sky-500/10 w-fit"
                >
                  <Plus className="w-4 h-4" />
                  Registrar Novo Voo
                </button>
              )}
            </div>

            {porteObrigatorioCount === 0 ? (
              <div className="text-center py-16 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-8 text-slate-400 text-xs font-mono">
                Nenhum componente ou inspeção marcado como Porte Obrigatório para esta aeronave.
              </div>
            ) : (
              <div className="space-y-6">
                {componentesPorteObrigatorio.length > 0 && (
                  <div className="space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-sky-400 flex items-center gap-2">
                      <Wrench className="w-4 h-4" />
                      Componentes / Documentos Controlados ({componentesPorteObrigatorio.length})
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {componentesPorteObrigatorio.map((c) => {
                        const alerta = calcularAlerta(c, aeronave);
                        const baseFiles: AnexoComponente[] =
                          c.anexos && c.anexos.length > 0
                            ? c.anexos
                            : c.nomeAnexo && c.dadosAnexo
                            ? [{ nome: c.nomeAnexo, dados: c.dadosAnexo }]
                            : [];
                        const allOptions = buildComponentePorteOptions(c.id, baseFiles, revisoes);
                        const allFiles = Array.isArray(c.porteObrigatorioAnexos)
                          ? allOptions.filter((opt) => c.porteObrigatorioAnexos!.includes(opt.key))
                          : allOptions;

                        return (
                          <div
                            key={`porte-comp-${c.id}`}
                            className="bg-slate-900 border border-slate-700/65 rounded-2xl p-4.5 space-y-3 shadow-md"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-extrabold text-sm text-white">{c.nome}</span>
                                  <span className="text-[9px] px-2 py-0.5 rounded-full font-bold uppercase bg-amber-500/15 text-amber-300 border border-amber-500/35">
                                    Porte Obrigatório
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-400 font-mono flex flex-wrap gap-x-3 gap-y-0.5">
                                  <span>
                                    Sistema:{' '}
                                    <strong className="text-slate-200">
                                      {c.sistema === 'motor' ? 'Motor' : c.sistema === 'helice' ? 'Hélice' : 'Célula'}
                                    </strong>
                                  </span>
                                  {c.partNumber && <span>P/N: <strong className="text-slate-200">{c.partNumber}</strong></span>}
                                  {c.serialNumber && <span>S/N: <strong className="text-slate-200">{c.serialNumber}</strong></span>}
                                </div>
                              </div>
                              <span
                                className={`text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-lg border flex-shrink-0 ${
                                  alerta.status === 'critico'
                                    ? 'bg-red-500/15 text-red-300 border-red-500/35'
                                    : alerta.status === 'atencao'
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                }`}
                              >
                                {alerta.status === 'critico' ? 'Vencido / Crítico' : alerta.status === 'atencao' ? 'Atenção' : 'Regular'}
                              </span>
                            </div>

                            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 text-slate-300">
                              <span>
                                Último cumprimento:{' '}
                                <strong className="text-white">
                                  {formatDataBR(c.ultimaRevisaoData || c.dataInstalacao)}
                                </strong>
                                {c.oficinaExecutante ? ` • ${c.oficinaExecutante}` : ''}
                              </span>
                              {c.limiteDias > 0 && alerta.dataVencimento && (
                                <span className="font-mono text-slate-400">
                                  Validade: <strong className="text-slate-200">{formatDataBR(alerta.dataVencimento)}</strong>
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Documentos PDF ({allFiles.length})
                              </span>
                              {allFiles.length === 0 ? (
                                <p className="text-[11px] text-slate-500 italic">
                                  {allOptions.length > 0 && Array.isArray(c.porteObrigatorioAnexos)
                                    ? 'Nenhum arquivo selecionado para exibição no porte obrigatório.'
                                    : 'Nenhum PDF anexado a este item.'}
                                </p>
                              ) : (
                                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                                  {allFiles.map((item, idx) => (
                                    <div
                                      key={`porte-comp-${c.id}-file-${idx}`}
                                      className="flex items-center justify-between gap-2 bg-slate-950/70 border border-slate-800 rounded-lg px-3 py-2 text-xs"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/25 flex-shrink-0">
                                          {isImageAnexo(item.anexo) ? 'IMG' : 'PDF'}
                                        </span>
                                        <span className="text-slate-200 truncate">{item.anexo.nome}</span>
                                        {item.sourceType === 'revisao' && (
                                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25 flex-shrink-0">
                                            {item.origem}
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-1.5 flex-shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => setPdfPreview(item.anexo)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 rounded-lg transition-colors cursor-pointer"
                                          title="Abrir documento"
                                        >
                                          <Eye className="w-3 h-3" />
                                          Abrir
                                        </button>
                                        <a
                                          href={getAnexoDownloadUrl(item.anexo)}
                                          download={item.anexo.nome}
                                          className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
                                          title="Baixar documento"
                                        >
                                          <Download className="w-3.5 h-3.5" />
                                        </a>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {inspecoesPorteObrigatorio.length > 0 && (
                  <div className="space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-2">
                      <ClipboardCheck className="w-4 h-4" />
                      Inspeções Periódicas ({inspecoesPorteObrigatorio.length})
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {inspecoesPorteObrigatorio.map((insp) => {
                        const alerta = calcularAlertaInspecao(insp, aeronave);
                        const allOptions = buildInspecaoPorteOptions(insp.id, revisoes);
                        const linkedFiles = Array.isArray(insp.porteObrigatorioAnexos)
                          ? allOptions.filter((opt) => insp.porteObrigatorioAnexos!.includes(opt.key))
                          : allOptions;

                        return (
                          <div
                            key={`porte-insp-${insp.id}`}
                            className="bg-slate-900 border border-slate-700/65 rounded-2xl p-4.5 space-y-3 shadow-md"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-extrabold text-sm text-white">{insp.nome}</span>
                                  <span className="text-[9px] px-2 py-0.5 rounded-full font-bold uppercase bg-amber-500/15 text-amber-300 border border-amber-500/35">
                                    Porte Obrigatório
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-400 font-mono">
                                  Sistema:{' '}
                                  <strong className="text-slate-200">
                                    {insp.sistema === 'motor' ? 'Motor' : 'Célula'}
                                  </strong>
                                </div>
                              </div>
                              <span
                                className={`text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-lg border flex-shrink-0 ${
                                  alerta.status === 'critico'
                                    ? 'bg-red-500/15 text-red-300 border-red-500/35'
                                    : alerta.status === 'atencao'
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                }`}
                              >
                                {alerta.status === 'critico' ? 'Vencido / Crítico' : alerta.status === 'atencao' ? 'Atenção' : 'Regular'}
                              </span>
                            </div>

                            {insp.conteudo && (
                              <p className="text-xs text-slate-300 line-clamp-2">{insp.conteudo}</p>
                            )}

                            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 text-slate-300">
                              <span>
                                Última realização:{' '}
                                <strong className="text-white">{formatDataBR(insp.dataRealizacao)}</strong>
                                {insp.oficinaExecutante ? ` • ${insp.oficinaExecutante}` : ''}
                              </span>
                              {insp.limiteDias > 0 && alerta.dataVencimento && (
                                <span className="font-mono text-slate-400">
                                  Validade: <strong className="text-slate-200">{formatDataBR(alerta.dataVencimento)}</strong>
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Documentos PDF Relacionados ({linkedFiles.length})
                              </span>
                              {linkedFiles.length === 0 ? (
                                <p className="text-[11px] text-slate-500 italic">
                                  {allOptions.length > 0 && Array.isArray(insp.porteObrigatorioAnexos)
                                    ? 'Nenhum arquivo selecionado para exibição no porte obrigatório.'
                                    : 'Nenhum PDF vinculado via Revisão ou CVA ainda.'}
                                </p>
                              ) : (
                                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                                  {linkedFiles.map((item, idx) => (
                                    <div
                                      key={`porte-insp-${insp.id}-file-${idx}`}
                                      className="flex items-center justify-between gap-2 bg-slate-950/70 border border-slate-800 rounded-lg px-3 py-2 text-xs"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/25 flex-shrink-0">
                                          {isImageAnexo(item.anexo) ? 'IMG' : 'PDF'}
                                        </span>
                                        <span className="text-slate-200 truncate">{item.anexo.nome}</span>
                                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25 flex-shrink-0">
                                          {item.origem}
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-1.5 flex-shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => setPdfPreview(item.anexo)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 rounded-lg transition-colors cursor-pointer"
                                          title="Abrir documento"
                                        >
                                          <Eye className="w-3 h-3" />
                                          Abrir
                                        </button>
                                        <a
                                          href={getAnexoDownloadUrl(item.anexo)}
                                          download={item.anexo.nome}
                                          className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
                                          title="Baixar documento"
                                        >
                                          <Download className="w-3.5 h-3.5" />
                                        </a>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* --- TAB: CADERNETAS (CÉLULA, MOTOR, HÉLICE) --- */}
        {!loading && activeTab === 'cadernetas' && (
          isCadFormOpen ? (
            <div className="bg-slate-900 rounded-2xl border border-slate-700/60 shadow-2xl p-6 sm:p-8 space-y-6 w-full max-w-3xl mx-auto animate-fade-in">
              <div className="flex justify-between items-center pb-4 border-b border-slate-850">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight flex items-center gap-2">
                    <BookOpen className="w-5 h-5 text-sky-400" />
                    {userRole === 'oficina'
                      ? 'Detalhes da Caderneta'
                      : cadEditing
                      ? 'Editar Caderneta'
                      : 'Cadastrar Nova Caderneta'}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Registre Caderneta de Célula, Motor ou Hélice com os dados de identificação e múltiplos PDFs anexados.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsCadFormOpen(false);
                    setCadEditing(null);
                    setCadError(null);
                  }}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-all cursor-pointer border border-slate-800"
                >
                  ✕ Voltar
                </button>
              </div>

              {cadError && (
                <div className="bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-medium px-4 py-3 rounded-xl flex items-center justify-between gap-2">
                  <span>{cadError}</span>
                  <button
                    type="button"
                    onClick={() => setCadError(null)}
                    className="text-red-300 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <form onSubmit={handleSaveCaderneta} className="space-y-6">
                <fieldset disabled={userRole === 'oficina'} className="space-y-6">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-2">Tipo de Caderneta *</label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {(
                        [
                          { id: 'celula', label: 'Caderneta de Célula', activeCls: 'bg-sky-500/15 border-sky-500/50 text-sky-300', dotCls: 'bg-sky-400' },
                          { id: 'motor', label: 'Caderneta de Motor', activeCls: 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300', dotCls: 'bg-emerald-400' },
                          { id: 'helice', label: 'Caderneta de Hélice', activeCls: 'bg-amber-500/15 border-amber-500/50 text-amber-300', dotCls: 'bg-amber-400' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setCadTipo(opt.id)}
                          className={`flex items-center justify-center gap-2 px-3 py-3 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                            cadTipo === opt.id
                              ? opt.activeCls
                              : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                          }`}
                        >
                          <span className={`h-2 w-2 rounded-full ${opt.dotCls}`} />
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Nome *</label>
                      <input
                        type="text"
                        required
                        value={cadNome}
                        onChange={(e) => setCadNome(e.target.value)}
                        placeholder="Ex: Caderneta de Motor #1 / Caderneta de Célula PT-XYZ"
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Fabricante</label>
                      <input
                        type="text"
                        value={cadFabricante}
                        onChange={(e) => setCadFabricante(e.target.value)}
                        placeholder="Ex: Lycoming, Cessna, Hartzell"
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Modelo</label>
                      <input
                        type="text"
                        value={cadModelo}
                        onChange={(e) => setCadModelo(e.target.value)}
                        placeholder="Ex: IO-360-A1B6, 172S"
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Número de Série</label>
                      <input
                        type="text"
                        value={cadNumeroSerie}
                        onChange={(e) => setCadNumeroSerie(e.target.value)}
                        placeholder="Ex: S/N L-34512-51E"
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-sm font-mono focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                      />
                    </div>
                  </div>

                  {/* Upload Múltiplo de PDFs */}
                  <div className="space-y-3">
                    <label className="block text-xs font-semibold text-slate-400">
                      Anexar PDFs da Caderneta (Múltiplos arquivos PDF permitidos)
                    </label>

                    {userRole !== 'oficina' && (
                      <div className="relative border-2 border-dashed border-slate-700 hover:border-sky-500/60 bg-slate-950/60 rounded-2xl p-5 text-center transition-all cursor-pointer group">
                        <input
                          type="file"
                          multiple
                          accept=".pdf,application/pdf"
                          onChange={handleCadPdfChange}
                          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        />
                        <div className="space-y-1.5">
                          <Upload className="w-6 h-6 text-slate-500 group-hover:text-sky-400 mx-auto transition-colors" />
                          <p className="text-xs text-slate-300 font-semibold">
                            Clique ou arraste um ou mais PDFs aqui
                          </p>
                          <p className="text-[10px] text-slate-500">
                            Formato exclusivo PDF • Máximo recomendado: 50MB por arquivo
                          </p>
                        </div>
                      </div>
                    )}

                    {cadAttachments.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold text-slate-400">
                          PDFs Anexados ({cadAttachments.length})
                        </p>
                        <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                          {cadAttachments.map((anexo, idx) => (
                            <div
                              key={`${anexo.nome}-${idx}`}
                              className="flex items-center justify-between gap-3 bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="text-[9px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/25 flex-shrink-0">
                                  PDF
                                </span>
                                <span className="text-xs text-slate-200 font-medium truncate">
                                  {anexo.nome}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setPdfPreview(anexo)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 rounded-lg transition-colors cursor-pointer"
                                  title="Visualizar PDF"
                                >
                                  <Eye className="w-3 h-3" />
                                  Abrir
                                </button>
                                <a
                                  href={getAnexoDownloadUrl(anexo)}
                                  download={anexo.nome}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
                                  title="Baixar PDF"
                                >
                                  <Download className="w-3 h-3" />
                                  Baixar
                                </a>
                                {userRole !== 'oficina' && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveCadAttachment(idx)}
                                    className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                                    title="Remover PDF"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </fieldset>

                <div className="pt-5 border-t border-slate-800 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setIsCadFormOpen(false);
                      setCadEditing(null);
                      setCadError(null);
                    }}
                    className="px-5 py-3 text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-xl transition-all cursor-pointer"
                  >
                    {userRole === 'oficina' ? 'Fechar' : 'Cancelar'}
                  </button>
                  {userRole !== 'oficina' && (
                    <button
                      type="submit"
                      disabled={cadSaving}
                      className="px-6 py-3 text-xs font-bold text-white bg-sky-500 hover:bg-sky-600 disabled:opacity-50 rounded-xl transition-all cursor-pointer shadow-lg shadow-sky-500/10 active:scale-[0.98]"
                    >
                      {cadSaving
                        ? 'Salvando...'
                        : cadEditing
                        ? 'Salvar Alterações da Caderneta'
                        : 'Salvar Caderneta'}
                    </button>
                  )}
                </div>
              </form>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight">
                    Cadernetas & FCDA da Aeronave
                  </h3>
                  <p className="text-xs text-slate-400">
                    Gerencie as cadernetas de Célula, Motor e Hélice com identificação completa e múltiplos PDFs anexados.
                  </p>
                </div>
                {userRole !== 'oficina' && (
                  <button
                    type="button"
                    onClick={() => openNovaCaderneta(cadFilter === 'todos' ? 'celula' : cadFilter)}
                    className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer shadow-md shadow-sky-500/10 self-start sm:self-auto"
                  >
                    <Plus className="w-4 h-4" />
                    Nova Caderneta
                  </button>
                )}
              </div>

              {/* Filtro por tipo de caderneta */}
              <div className="flex flex-wrap items-center gap-1.5 bg-slate-900/60 p-1 rounded-xl border border-slate-700/50 w-fit">
                {(
                  [
                    { id: 'todos', label: `Todas (${cadernetas.length})` },
                    { id: 'celula', label: `Caderneta de Célula (${cadernetas.filter(c => c.tipo === 'celula').length})` },
                    { id: 'motor', label: `Caderneta de Motor (${cadernetas.filter(c => c.tipo === 'motor').length})` },
                    { id: 'helice', label: `Caderneta de Hélice (${cadernetas.filter(c => c.tipo === 'helice').length})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCadFilter(tab.id)}
                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all cursor-pointer ${
                      cadFilter === tab.id
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {(() => {
                const cadSections = (
                  [
                    {
                      key: 'celula' as const,
                      title: 'Caderneta de Célula',
                      dotClass: 'bg-sky-400',
                      badgeClass: 'bg-sky-500/10 text-sky-400 border-sky-500/20',
                      items: cadernetas.filter((c) => c.tipo === 'celula'),
                    },
                    {
                      key: 'motor' as const,
                      title: 'Caderneta de Motor',
                      dotClass: 'bg-emerald-400',
                      badgeClass: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
                      items: cadernetas.filter((c) => c.tipo === 'motor'),
                    },
                    {
                      key: 'helice' as const,
                      title: 'Caderneta de Hélice',
                      dotClass: 'bg-amber-400',
                      badgeClass: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
                      items: cadernetas.filter((c) => c.tipo === 'helice'),
                    },
                  ]
                ).filter((sec) => cadFilter === 'todos' || sec.key === cadFilter);

                const totalVisible = cadSections.reduce((acc, sec) => acc + sec.items.length, 0);

                if (totalVisible === 0) {
                  return (
                    <div className="text-center py-16 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-8 text-slate-400 text-xs font-mono space-y-3">
                      <p>
                        Nenhuma caderneta cadastrada{cadFilter !== 'todos' ? ' nesta categoria' : ''}.
                      </p>
                      {userRole !== 'oficina' && (
                        <button
                          type="button"
                          onClick={() => openNovaCaderneta(cadFilter === 'todos' ? 'celula' : cadFilter)}
                          className="inline-flex items-center gap-1.5 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-sans font-semibold px-4 py-2 rounded-xl text-xs transition-colors cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Cadastrar {cadFilter === 'motor' ? 'Caderneta de Motor' : cadFilter === 'helice' ? 'Caderneta de Hélice' : cadFilter === 'celula' ? 'Caderneta de Célula' : 'Primeira Caderneta'}
                        </button>
                      )}
                    </div>
                  );
                }

                return (
                  <div className="space-y-8">
                    {cadSections.map((sec) => {
                      if (cadFilter === 'todos' && sec.items.length === 0) return null;
                      return (
                        <div key={sec.key} className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                            <div className="flex items-center gap-2.5">
                              <span className={`h-2.5 w-2.5 rounded-full ${sec.dotClass}`} />
                              <h4 className="font-display font-bold text-sm text-white uppercase tracking-wider">
                                {sec.title}
                              </h4>
                              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${sec.badgeClass}`}>
                                {sec.items.length} {sec.items.length === 1 ? 'caderneta' : 'cadernetas'}
                              </span>
                            </div>
                            {userRole !== 'oficina' && (
                              <button
                                type="button"
                                onClick={() => openNovaCaderneta(sec.key)}
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                Nova {sec.title}
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {sec.items.map((cad) => {
                              const pdfs = Array.isArray(cad.anexos) ? cad.anexos : [];
                              return (
                                <div
                                  key={cad.id}
                                  className="bg-slate-900 border border-slate-700/65 rounded-2xl p-5 flex flex-col justify-between gap-4 shadow-md hover:border-slate-600/80 transition-all"
                                  id={`cad-card-${cad.id}`}
                                >
                                  <div className="space-y-3">
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="space-y-1 min-w-0">
                                        <span className={`inline-block text-[9px] px-2 py-0.5 rounded-lg font-extrabold uppercase tracking-wider border ${sec.badgeClass}`}>
                                          {sec.title}
                                        </span>
                                        <h5 className="text-sm font-display font-bold text-white truncate">
                                          {cad.nome}
                                        </h5>
                                      </div>

                                      <div className="flex items-center gap-1 flex-shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => handleEditCaderneta(cad)}
                                          className="p-1.5 text-slate-400 hover:text-sky-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                                          title={userRole === 'oficina' ? 'Visualizar Caderneta' : 'Editar Caderneta'}
                                        >
                                          {userRole === 'oficina' ? (
                                            <Eye className="w-3.5 h-3.5" />
                                          ) : (
                                            <History className="w-3.5 h-3.5" />
                                          )}
                                        </button>
                                        {userRole !== 'oficina' && (
                                          cadDeleteConfirmId === cad.id ? (
                                            <div className="flex items-center gap-1 bg-red-950/60 border border-red-500/40 rounded-lg px-2 py-1">
                                              <button
                                                type="button"
                                                onClick={() => void handleDeleteCaderneta(cad.id)}
                                                className="text-[10px] font-bold text-red-300 hover:text-white cursor-pointer"
                                              >
                                                Confirmar
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => setCadDeleteConfirmId(null)}
                                                className="text-[10px] font-semibold text-slate-400 hover:text-white cursor-pointer ml-1"
                                              >
                                                Cancelar
                                              </button>
                                            </div>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() => setCadDeleteConfirmId(cad.id)}
                                              className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                                              title="Excluir Caderneta"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                          )
                                        )}
                                      </div>
                                    </div>

                                    <div className="grid grid-cols-3 gap-2 bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-[11px]">
                                      <div className="min-w-0">
                                        <span className="block text-[9px] uppercase tracking-wider text-slate-500 font-bold">
                                          Fabricante
                                        </span>
                                        <span className="font-semibold text-slate-200 truncate block">
                                          {cad.fabricante || '-'}
                                        </span>
                                      </div>
                                      <div className="min-w-0">
                                        <span className="block text-[9px] uppercase tracking-wider text-slate-500 font-bold">
                                          Modelo
                                        </span>
                                        <span className="font-semibold text-slate-200 truncate block">
                                          {cad.modelo || '-'}
                                        </span>
                                      </div>
                                      <div className="min-w-0">
                                        <span className="block text-[9px] uppercase tracking-wider text-slate-500 font-bold">
                                          Nº de Série
                                        </span>
                                        <span className="font-mono font-semibold text-slate-200 truncate block">
                                          {cad.numeroSerie || '-'}
                                        </span>
                                      </div>
                                    </div>
                                  </div>

                                  <div className="border-t border-slate-800/70 pt-3 space-y-2">
                                    <div className="flex items-center justify-between text-[11px]">
                                      <span className="font-semibold text-slate-400 flex items-center gap-1.5">
                                        <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                                        PDFs Anexados ({pdfs.length})
                                      </span>
                                    </div>
                                    {pdfs.length === 0 ? (
                                      <p className="text-[11px] text-slate-500 italic">Nenhum PDF anexado ainda.</p>
                                    ) : (
                                      <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                                        {pdfs.map((anexo, idx) => (
                                          <div
                                            key={`${cad.id}-pdf-${idx}`}
                                            className="flex items-center justify-between gap-2 bg-slate-950/60 border border-slate-800/70 rounded-lg px-2.5 py-1.5 text-xs"
                                          >
                                            <div className="flex items-center gap-2 min-w-0">
                                              <span className="text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/25 flex-shrink-0">
                                                PDF
                                              </span>
                                              <span className="text-[11px] text-slate-200 truncate">
                                                {anexo.nome}
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-1 flex-shrink-0">
                                              <button
                                                type="button"
                                                onClick={() => setPdfPreview(anexo)}
                                                className="p-1 text-sky-400 hover:text-sky-300 hover:bg-slate-800 rounded transition-colors cursor-pointer"
                                                title="Visualizar PDF"
                                              >
                                                <Eye className="w-3.5 h-3.5" />
                                              </button>
                                              <a
                                                href={getAnexoDownloadUrl(anexo)}
                                                download={anexo.nome}
                                                className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition-colors"
                                                title="Baixar PDF"
                                              >
                                                <Download className="w-3.5 h-3.5" />
                                              </a>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )
        )}

        {!loading && activeTab === 'laudos' && (
          isRevFormOpen ? (
            <div className="bg-slate-900 rounded-2xl border border-slate-700/60 shadow-2xl p-6 sm:p-8 space-y-6 w-full max-w-4xl mx-auto animate-fade-in">
              <div className="flex justify-between items-center pb-4 border-b border-slate-850">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight flex items-center gap-2">
                    <FileText className="w-5 h-5 text-sky-400" />
                    {revTipo === 'cva'
                      ? 'Lançar Renovação de CVA'
                      : 'Registrar Nova Ficha de Revisão ou Inspeção'}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {revTipo === 'cva'
                      ? 'Selecione os componentes controlados e inspeções periódicas cumpridos nesta renovação de CVA para atualizar automaticamente todos os vencimentos.'
                      : 'Registre o histórico de manutenção de um componente ou da célula geral e anexe laudos.'}
                  </p>
                </div>
                <button
                  onClick={() => setIsRevFormOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-all cursor-pointer border border-slate-800"
                >
                  ✕ Voltar
                </button>
              </div>

              {revError && (
                <div className="bg-red-950/50 border border-red-500/40 text-red-300 text-xs rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                  <span>{revError}</span>
                  <button
                    type="button"
                    onClick={() => setRevError(null)}
                    className="text-red-300 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <form onSubmit={handleAddRevisao} className="space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Tipo de Manutenção *</label>
                    <select
                      required
                      value={revTipo}
                      onChange={(e) => {
                        const nextTipo = e.target.value as 'preventiva' | 'corretiva' | 'periodica' | 'cva';
                        setRevTipo(nextTipo);
                        if (nextTipo === 'cva') {
                          setRevHoras(aeronave.horasTotais);
                          setRevHorasMotor(aeronave.horasMotor || 0);
                          setRevHorasHelice(aeronave.horasHelice || 0);
                          if (!revDescricao.trim()) {
                            setRevDescricao('Renovação de CVA com cumprimento dos componentes e inspeções periódicas selecionados.');
                          }
                        }
                      }}
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 transition-colors"
                    >
                      <option value="periodica" className="bg-slate-900">Periódica / Preventiva Requerida</option>
                      <option value="preventiva" className="bg-slate-900">Inspeção Preventiva Opcional</option>
                      <option value="corretiva" className="bg-slate-900">Manutenção Corretiva (Substituição de Peça)</option>
                      <option value="cva" className="bg-slate-900">Renovação de CVA (Múltiplos Componentes & Inspeções)</option>
                    </select>
                  </div>

                  {revTipo !== 'cva' ? (
                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Componente Alvo</label>
                      <select
                        value={revComponenteId}
                        onChange={(e) => {
                          const newId = e.target.value;
                          setRevComponenteId(newId);
                          const selected = componentes.find(c => c.id === newId);
                          setRevHoras(getAeronaveHoursForSistema(selected?.sistema || 'celula'));
                        }}
                        className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 transition-colors"
                      >
                        <option value="" className="bg-slate-900">-- Aeronave Geral (Geral ou Célula) --</option>
                        {componentes.map(comp => (
                          <option key={comp.id} value={comp.id} className="bg-slate-900 text-slate-100">Peça: {comp.nome} (P/N: {comp.partNumber || 'ND'})</option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1.5">Data da Renovação do CVA *</label>
                      <input
                        type="date"
                        required
                        value={revData}
                        onChange={(e) => setRevData(e.target.value)}
                        className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 transition-colors"
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1.5">Oficina Executante</label>
                    <input
                      type="text"
                      value={revOficina}
                      onChange={(e) => setRevOficina(e.target.value)}
                      placeholder="Ex: Master - COM 200708-42/ANAC"
                      className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-600 transition-colors"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      {revTipo === 'cva'
                        ? 'Será aplicada também aos componentes e inspeções marcados como cumpridos neste CVA.'
                        : 'Caso selecione um componente, sua oficina executante também será atualizada.'}
                    </span>
                  </div>

                  {revTipo !== 'cva' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">Data da Execução *</label>
                        <input
                          type="date"
                          required
                          value={revData}
                          onChange={(e) => setRevData(e.target.value)}
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                          {(() => {
                            const sel = componentes.find(c => c.id === revComponenteId);
                            if (sel?.sistema === 'motor') return 'H.V. do Motor na Revisão *';
                            if (sel?.sistema === 'helice') return 'H.V. da Hélice na Revisão *';
                            return 'H.V. Célula na Revisão *';
                          })()}
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          required
                          value={revHoras}
                          onChange={(e) => setRevHoras(Number(e.target.value))}
                          className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-bold font-mono transition-colors"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center bg-slate-950/50 border border-slate-800/80 rounded-xl px-4 py-3 text-[11px] text-slate-400">
                      As datas e oficinas anteriores de cada componente e inspeção serão preservadas no histórico de cumprimentos.
                    </div>
                  )}
                </div>

                {revTipo === 'cva' && (
                  <div className="space-y-5">
                    {/* Horímetros no momento do CVA */}
                    <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-sky-400">
                        Horas da Aeronave na Renovação do CVA
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-400 mb-1">H.V. Célula *</label>
                          <input
                            type="number"
                            step="0.1"
                            required
                            value={revHoras}
                            onChange={(e) => setRevHoras(Number(e.target.value))}
                            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-sky-500 text-slate-100 font-bold font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-emerald-400 mb-1">H.V. Motor *</label>
                          <input
                            type="number"
                            step="0.1"
                            required
                            value={revHorasMotor}
                            onChange={(e) => setRevHorasMotor(Number(e.target.value))}
                            className="w-full bg-slate-900 border border-emerald-500/40 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-emerald-500 text-slate-100 font-bold font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-amber-400 mb-1">H.V. Hélice *</label>
                          <input
                            type="number"
                            step="0.1"
                            required
                            value={revHorasHelice}
                            onChange={(e) => setRevHorasHelice(Number(e.target.value))}
                            className="w-full bg-slate-900 border border-amber-500/40 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-amber-500 text-slate-100 font-bold font-mono"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Ações rápidas de seleção no CVA */}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-purple-500/10 border border-purple-500/25 rounded-xl px-4 py-2.5 text-xs">
                      <span className="text-purple-200 font-medium">
                        Selecionados para cumprimento: <strong className="text-white">{revCvaCompIds.length}</strong> componente(s) e <strong className="text-white">{revCvaInspIds.length}</strong> inspeção(ões)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const vencCompIds = componentes
                            .filter((c) => {
                              const al = calcularAlerta(c, aeronave);
                              return al.status === 'critico' || al.status === 'atencao';
                            })
                            .map((c) => c.id);
                          const vencInspIds = inspecoes
                            .filter((i) => {
                              const al = calcularAlertaInspecao(i, aeronave);
                              return al.status === 'critico' || al.status === 'atencao';
                            })
                            .map((i) => i.id);
                          setRevCvaCompIds(vencCompIds);
                          setRevCvaInspIds(vencInspIds);
                        }}
                        className="px-3 py-1 rounded-lg bg-purple-500/20 hover:bg-purple-500/30 text-purple-200 border border-purple-500/40 font-bold text-[11px] transition-colors cursor-pointer"
                      >
                        Marcar Todos Vencidos / Atenção
                      </button>
                    </div>

                    {/* Seleção de Componentes Cadastrados */}
                    <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <h4 className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
                            <Wrench className="w-3.5 h-3.5 text-sky-400" />
                            Componentes Controlados Cumpridos ({revCvaCompIds.length}/{componentes.length})
                          </h4>
                          <p className="text-[11px] text-slate-400">
                            Marque os componentes revisados/substituídos neste CVA.
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setRevCvaCompIds(componentes.map((c) => c.id))}
                            className="text-[11px] font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                          >
                            Selecionar todos
                          </button>
                          <span className="text-slate-600">•</span>
                          <button
                            type="button"
                            onClick={() => setRevCvaCompIds([])}
                            className="text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
                          >
                            Limpar
                          </button>
                        </div>
                      </div>

                      {componentes.length > 0 && (
                        <input
                          type="text"
                          value={cvaCompSearch}
                          onChange={(e) => setCvaCompSearch(e.target.value)}
                          placeholder="Filtrar componente por nome, P/N ou S/N..."
                          className="w-full bg-slate-900 border border-slate-700/80 rounded-xl px-3.5 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                        />
                      )}

                      {componentes.length === 0 ? (
                        <p className="text-xs text-slate-500 italic py-2">Nenhum componente cadastrado nesta aeronave.</p>
                      ) : (
                        <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                          {componentes
                            .filter((c) => {
                              const q = cvaCompSearch.trim().toLowerCase();
                              if (!q) return true;
                              return (
                                c.nome.toLowerCase().includes(q) ||
                                (c.partNumber || '').toLowerCase().includes(q) ||
                                (c.serialNumber || '').toLowerCase().includes(q)
                              );
                            })
                            .map((comp) => {
                              const al = calcularAlerta(comp, aeronave);
                              const checked = revCvaCompIds.includes(comp.id);
                              const sis = comp.sistema || 'celula';
                              return (
                                <label
                                  key={comp.id}
                                  className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border cursor-pointer transition-all ${
                                    checked
                                      ? 'bg-sky-500/15 border-sky-500/45 text-white'
                                      : 'bg-slate-900/60 border-slate-800/80 text-slate-300 hover:border-slate-700'
                                  }`}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setRevCvaCompIds((prev) =>
                                          prev.includes(comp.id)
                                            ? prev.filter((id) => id !== comp.id)
                                            : [...prev, comp.id]
                                        )
                                      }
                                      className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500 focus:ring-sky-500"
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-xs font-bold truncate">{comp.nome}</span>
                                        <span
                                          className={`text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase ${
                                            sis === 'motor'
                                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                              : sis === 'helice'
                                              ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                              : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                          }`}
                                        >
                                          {sis === 'celula' ? 'Célula' : sis === 'motor' ? 'Motor' : 'Hélice'}
                                        </span>
                                      </div>
                                      <div className="text-[10px] text-slate-400 font-mono truncate">
                                        P/N: {comp.partNumber || '-'} • S/N: {comp.serialNumber || '-'} • Últ.: {formatDataBR(al.dataUltima || comp.dataInstalacao)}
                                      </div>
                                    </div>
                                  </div>
                                  <span
                                    className={`text-[9px] px-2 py-0.5 rounded-full font-extrabold uppercase flex-shrink-0 border ${
                                      al.status === 'critico'
                                        ? 'bg-red-500/15 text-red-300 border-red-500/35'
                                        : al.status === 'atencao'
                                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                    }`}
                                  >
                                    {al.status === 'critico' ? 'Vencido / Crítico' : al.status === 'atencao' ? 'Atenção' : 'Regular'}
                                  </span>
                                </label>
                              );
                            })}
                        </div>
                      )}
                    </div>

                    {/* Seleção de Inspeções Periódicas */}
                    <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <h4 className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
                            <ClipboardCheck className="w-3.5 h-3.5 text-emerald-400" />
                            Inspeções Periódicas Cumpridas ({revCvaInspIds.length}/{inspecoes.length})
                          </h4>
                          <p className="text-[11px] text-slate-400">
                            Marque as inspeções periódicas cumpridas nesta renovação de CVA.
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setRevCvaInspIds(inspecoes.map((i) => i.id))}
                            className="text-[11px] font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                          >
                            Selecionar todas
                          </button>
                          <span className="text-slate-600">•</span>
                          <button
                            type="button"
                            onClick={() => setRevCvaInspIds([])}
                            className="text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
                          >
                            Limpar
                          </button>
                        </div>
                      </div>

                      {inspecoes.length > 0 && (
                        <input
                          type="text"
                          value={cvaInspSearch}
                          onChange={(e) => setCvaInspSearch(e.target.value)}
                          placeholder="Filtrar inspeção periódica por nome ou conteúdo..."
                          className="w-full bg-slate-900 border border-slate-700/80 rounded-xl px-3.5 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                        />
                      )}

                      {inspecoes.length === 0 ? (
                        <p className="text-xs text-slate-500 italic py-2">Nenhuma inspeção periódica cadastrada nesta aeronave.</p>
                      ) : (
                        <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                          {inspecoes
                            .filter((insp) => {
                              const q = cvaInspSearch.trim().toLowerCase();
                              if (!q) return true;
                              return (
                                insp.nome.toLowerCase().includes(q) ||
                                (insp.conteudo || '').toLowerCase().includes(q)
                              );
                            })
                            .map((insp) => {
                              const al = calcularAlertaInspecao(insp, aeronave);
                              const checked = revCvaInspIds.includes(insp.id);
                              const sis = insp.sistema || 'celula';
                              return (
                                <label
                                  key={insp.id}
                                  className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border cursor-pointer transition-all ${
                                    checked
                                      ? 'bg-emerald-500/15 border-emerald-500/45 text-white'
                                      : 'bg-slate-900/60 border-slate-800/80 text-slate-300 hover:border-slate-700'
                                  }`}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setRevCvaInspIds((prev) =>
                                          prev.includes(insp.id)
                                            ? prev.filter((id) => id !== insp.id)
                                            : [...prev, insp.id]
                                        )
                                      }
                                      className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-xs font-bold truncate">{insp.nome}</span>
                                        <span
                                          className={`text-[8px] px-1.5 py-0.5 rounded-full font-extrabold uppercase ${
                                            sis === 'motor'
                                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                              : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                          }`}
                                        >
                                          {sis === 'motor' ? 'Motor' : 'Célula'}
                                        </span>
                                      </div>
                                      <div className="text-[10px] text-slate-400 font-mono truncate">
                                        Última: {formatDataBR(insp.dataRealizacao)} • {sis === 'motor' ? `Motor ${(insp.horasMotorNaInspecao || 0).toFixed(1)} hs` : `Célula ${(insp.horasCelulaNaInspecao || 0).toFixed(1)} hs`}
                                      </div>
                                    </div>
                                  </div>
                                  <span
                                    className={`text-[9px] px-2 py-0.5 rounded-full font-extrabold uppercase flex-shrink-0 border ${
                                      al.status === 'critico'
                                        ? 'bg-red-500/15 text-red-300 border-red-500/35'
                                        : al.status === 'atencao'
                                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                    }`}
                                  >
                                    {al.status === 'critico' ? 'Vencido / Crítico' : al.status === 'atencao' ? 'Atenção' : 'Regular'}
                                  </span>
                                </label>
                              );
                            })}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    {revTipo === 'cva' ? 'Observações / Detalhes da Renovação do CVA *' : 'Laudo Descritivo / Serviços Executados *'}
                  </label>
                  <textarea
                    required
                    value={revDescricao}
                    onChange={(e) => setRevDescricao(e.target.value)}
                    placeholder={
                      revTipo === 'cva'
                        ? 'Ex: Renovação de CVA realizada pela oficina X, O.S. nº..., cumprindo os itens e inspeções marcados.'
                        : 'Descreva detalhadamente o serviço realizado. Ex: Efetuado abertura do magneto, limpeza de platinados, aferição e re-torque com troca da gaxeta de vedação...'
                    }
                    rows={4}
                    className="w-full bg-slate-1000 border border-slate-700 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-sky-500 text-slate-100 placeholder-slate-605 transition-colors"
                  ></textarea>
                </div>

                <div className="space-y-2.5">
                  <label className="block text-xs font-semibold text-slate-400">
                    {revTipo === 'cva'
                      ? 'Anexar CVA / Ficha / Relatório de Cumprimento (Múltiplos PDFs ou Imagens)'
                      : 'Anexar Laudo Técnico ou Recibo de Peça (Múltiplos PDFs ou Imagens)'}
                  </label>
                  <div className="border border-dashed border-slate-700 rounded-xl p-5 bg-slate-950/20 text-center relative hover:bg-slate-950/40 transition-colors">
                    <input
                      type="file"
                      multiple
                      accept=".pdf,image/*"
                      onChange={handleRevFilesChange}
                      className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                    />
                    <div className="space-y-1">
                      <Upload className="w-6 h-6 text-slate-500 mx-auto" />
                      <p className="text-xs text-slate-300">
                        {revAttachments.length > 0
                          ? `Clique ou arraste para adicionar mais arquivos (${revAttachments.length} ${revAttachments.length === 1 ? 'anexado' : 'anexados'})`
                          : 'Clique ou arraste um ou mais arquivos aqui para fazer o upload'}
                      </p>
                      <p className="text-[10px] text-slate-500">Você pode selecionar vários arquivos. Tamanho máximo recomendado: 50MB por arquivo</p>
                    </div>
                  </div>

                  {revAttachments.length > 0 && (
                    <div className="space-y-1.5 pt-1 max-h-48 overflow-y-auto pr-1">
                      {revAttachments.map((anexo, idx) => (
                        <div
                          key={`${anexo.nome}-${idx}`}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/60 border border-slate-800 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Paperclip className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                            <span className="text-slate-200 truncate">{anexo.nome}</span>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <button
                              type="button"
                              onClick={() => setPdfPreview(anexo)}
                              className="p-1 text-slate-400 hover:text-sky-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                              title="Visualizar arquivo"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveRevAttachment(idx)}
                              className="p-1 text-slate-400 hover:text-red-400 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                              title="Remover anexo"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-5 border-t border-slate-800 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsRevFormOpen(false)}
                    className="px-5 py-3 text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-xl transition-all cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={revSaving}
                    className="px-6 py-3 text-xs font-bold text-white bg-sky-500 hover:bg-sky-600 disabled:opacity-50 rounded-xl transition-all cursor-pointer shadow-lg shadow-sky-500/10 active:scale-[0.98]"
                  >
                    {revSaving
                      ? 'Salvando...'
                      : revTipo === 'cva'
                      ? 'Registrar CVA & Atualizar Cumprimentos'
                      : 'Salvar laudo de Revisão'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-display font-bold text-white tracking-tight">Revisões, Inspeções & CVA</h3>
                  <p className="text-xs text-slate-400">Registre revisões, laudos e renovações de CVA atualizando automaticamente componentes e inspeções cumpridas.</p>
                </div>
                {userRole !== 'oficina' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openNovaRevisao('cva')}
                      className="flex items-center gap-1.5 bg-purple-500/20 hover:bg-purple-500/30 text-purple-200 border border-purple-500/40 font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer"
                    >
                      <ClipboardCheck className="w-4 h-4" />
                      Lançar Renovação de CVA
                    </button>
                    <button
                      type="button"
                      onClick={() => openNovaRevisao('periodica')}
                      className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-semibold px-3.5 py-2 rounded-xl text-xs transition-colors cursor-pointer shadow-md shadow-sky-500/10"
                    >
                      <Plus className="w-4 h-4" />
                      Registrar Revisão ou Laudo
                    </button>
                  </div>
                )}
              </div>

              {revListError && (
                <div className="bg-red-950/50 border border-red-500/40 text-red-300 text-xs rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                  <span>{revListError}</span>
                  <button
                    type="button"
                    onClick={() => setRevListError(null)}
                    className="text-red-300 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {revisoes.length === 0 ? (
                <div className="text-center py-16 border border-dashed border-slate-700/60 bg-slate-900/10 rounded-2xl p-8 text-slate-400 text-xs font-mono">
                  Nenhum registro encontrado. Clique em "Lançar Renovação de CVA" ou "Registrar Revisão ou Laudo" acima.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {revisoes.map((r) => {
                    const compAssociado = componentes.find(c => c.id === r.componenteId);
                    const cvaComps = (r.componentesIds || [])
                      .map((id) => componentes.find((c) => c.id === id))
                      .filter(Boolean) as ComponenteControlado[];
                    const cvaInsps = (r.inspecoesIds || [])
                      .map((id) => inspecoes.find((i) => i.id === id))
                      .filter(Boolean) as InspecaoPeriodica[];
                    const revFiles: AnexoComponente[] =
                      r.anexos && r.anexos.length > 0
                        ? r.anexos
                        : r.nomeAnexo && r.dadosAnexo
                        ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
                        : [];
                    return (
                      <div
                        key={r.id}
                        className="bg-slate-900 border border-slate-700/65 rounded-2xl p-4.5 hover:shadow-lg hover:shadow-sky-500/2 transition-all flex flex-col justify-between shadow-md"
                        id={`rev-card-${r.id}`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <span className={`text-[9px] px-2 py-0.5 rounded-lg font-bold uppercase tracking-wider ${
                              r.tipo === 'cva'
                                ? 'bg-purple-950/50 text-purple-300 border border-purple-700/70'
                                : r.tipo === 'preventiva'
                                ? 'bg-emerald-950/40 text-emerald-400 border border-emerald-800'
                                : r.tipo === 'corretiva'
                                ? 'bg-red-950/40 text-red-400 border border-red-800'
                                : 'bg-sky-950/40 text-sky-400 border border-sky-800'
                            }`}>
                              {r.tipo === 'cva' ? 'RENOVAÇÃO DE CVA' : `REVISÃO ${r.tipo}`}
                            </span>
                            <span className="text-slate-400 text-[10px] font-mono">{formatDataBR(r.data)}</span>
                          </div>

                          <div className="text-xs">
                            {r.tipo === 'cva' ? (
                              <>
                                <p className="font-extrabold text-white flex items-center gap-1.5">
                                  <ClipboardCheck className="w-3.5 h-3.5 text-purple-400 flex-shrink-0" />
                                  Renovação de CVA ({cvaComps.length} comp. • {cvaInsps.length} insp.)
                                </p>
                                <p className="text-slate-500 text-[10px] mt-0.5 font-mono">
                                  Célula: {r.horasNaRevisao.toFixed(1)} hs
                                  {r.horasMotorNaRevisao !== undefined ? ` • Motor: ${r.horasMotorNaRevisao.toFixed(1)} hs` : ''}
                                  {r.horasHeliceNaRevisao !== undefined ? ` • Hélice: ${r.horasHeliceNaRevisao.toFixed(1)} hs` : ''}
                                </p>
                              </>
                            ) : compAssociado ? (
                              <>
                                <p className="font-extrabold text-white flex items-center gap-1.5">
                                  <Wrench className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                                  Componente: {compAssociado.nome}
                                </p>
                                <p className="text-slate-500 text-[10px] mt-0.5 font-mono">Efetuada aos {r.horasNaRevisao.toFixed(1)} hs voo</p>
                              </>
                            ) : (
                              <>
                                <p className="font-extrabold text-white flex items-center gap-1.5">
                                  <ShieldAlert className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                                  Revisão Especial de Célula / Geral
                                </p>
                                <p className="text-slate-500 text-[10px] mt-0.5 font-mono">Efetuada aos {r.horasNaRevisao.toFixed(1)} hs voo</p>
                              </>
                            )}
                          </div>

                          {/* Oficina Executante no card salvo (com opção de inserir/editar posteriormente) */}
                          <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3 py-2 text-[11px]">
                            {editingOficinaRevId === r.id ? (
                              <div className="space-y-2">
                                <label className="block text-[10px] font-bold uppercase tracking-wider text-sky-400">
                                  Oficina Executante
                                </label>
                                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                                  <input
                                    type="text"
                                    value={editingOficinaValue}
                                    onChange={(e) => setEditingOficinaValue(e.target.value)}
                                    placeholder="Ex: Master - COM 200708-42/ANAC"
                                    className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                                  />
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={savingOficinaRevId === r.id}
                                      onClick={() => void handleSaveRevisaoOficina(r.id)}
                                      className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer"
                                    >
                                      {savingOficinaRevId === r.id ? 'Salvando...' : 'Salvar'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingOficinaRevId === r.id}
                                      onClick={() => {
                                        setEditingOficinaRevId(null);
                                        setEditingOficinaValue('');
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold cursor-pointer"
                                    >
                                      Cancelar
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <span className="text-slate-400">Oficina Executante: </span>
                                  {r.oficinaExecutante ? (
                                    <strong className="text-emerald-300">{r.oficinaExecutante}</strong>
                                  ) : (
                                    <span className="text-amber-300/90 italic">Não informada</span>
                                  )}
                                </div>
                                {userRole !== 'oficina' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingOficinaRevId(r.id);
                                      setEditingOficinaValue(r.oficinaExecutante || '');
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 border border-sky-500/25 text-[10px] font-bold flex-shrink-0 cursor-pointer transition-colors"
                                  >
                                    {r.oficinaExecutante ? 'Editar Oficina' : 'Informar Oficina'}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {r.tipo === 'cva' && (cvaComps.length > 0 || cvaInsps.length > 0) && (
                            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3 space-y-2 text-[11px]">
                              {cvaComps.length > 0 && (
                                <div>
                                  <span className="block text-[9px] font-bold uppercase tracking-wider text-sky-400 mb-1">
                                    Componentes Cumpridos ({cvaComps.length})
                                  </span>
                                  <div className="flex flex-wrap gap-1">
                                    {cvaComps.map((c) => (
                                      <span
                                        key={c.id}
                                        className="px-2 py-0.5 rounded-md bg-sky-500/10 text-sky-200 border border-sky-500/20 text-[10px]"
                                      >
                                        {c.nome}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                              {cvaInsps.length > 0 && (
                                <div>
                                  <span className="block text-[9px] font-bold uppercase tracking-wider text-emerald-400 mb-1">
                                    Inspeções Cumpridas ({cvaInsps.length})
                                  </span>
                                  <div className="flex flex-wrap gap-1">
                                    {cvaInsps.map((i) => (
                                      <span
                                        key={i.id}
                                        className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-200 border border-emerald-500/20 text-[10px]"
                                      >
                                        {i.nome}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          <p className="text-xs text-slate-300 bg-slate-950/70 p-3 rounded-xl border border-slate-800/80 font-medium italic">
                            {r.descricao}
                          </p>
                        </div>

                        <div className="border-t border-slate-800/60 mt-4 pt-3 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-1.5">
                              <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                              Documentos ({revFiles.length})
                            </span>
                            <div className="flex items-center gap-1.5">
                              {userRole !== 'oficina' && (
                                <label
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors ${
                                    addingPdfRevId === r.id
                                      ? 'bg-slate-800 text-slate-400 border-slate-700 cursor-wait'
                                      : 'bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 border-sky-500/25 cursor-pointer'
                                  }`}
                                  title="Adicionar mais arquivos PDF (máx. 50MB cada)"
                                >
                                  <Plus className="w-3 h-3" />
                                  {addingPdfRevId === r.id ? 'Anexando...' : 'Adicionar PDF'}
                                  <input
                                    type="file"
                                    multiple
                                    accept=".pdf,application/pdf"
                                    disabled={addingPdfRevId === r.id}
                                    onChange={(e) => void handleAppendPdfToRevisao(r.id, e)}
                                    className="hidden"
                                  />
                                </label>
                              )}
                              {userRole !== 'oficina' && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRevisao(r.id)}
                                  className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-lg transition-colors border-0 cursor-pointer"
                                  title="Excluir Registro"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {revFiles.length === 0 ? (
                            <p className="text-[10px] text-slate-500 italic">Nenhum documento digital anexado</p>
                          ) : (
                            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                              {revFiles.map((anexo, idx) => (
                                <div
                                  key={`${r.id}-anexo-${idx}`}
                                  className="flex items-center justify-between gap-2 bg-slate-950/60 border border-slate-800/70 rounded-lg px-2.5 py-1.5 text-xs"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/25 flex-shrink-0">
                                      {isImageAnexo(anexo) ? 'IMG' : 'PDF'}
                                    </span>
                                    <span className="text-[11px] text-slate-200 truncate">{anexo.nome}</span>
                                  </div>
                                  <div className="flex items-center gap-1 flex-shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setPdfPreview(anexo)}
                                      className="p-1 text-sky-400 hover:text-sky-300 hover:bg-slate-800 rounded transition-colors cursor-pointer"
                                      title="Visualizar Anexo"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                    <a
                                      href={getAnexoDownloadUrl(anexo)}
                                      download={anexo.nome}
                                      className="p-1 text-slate-400 hover:text-sky-400 hover:bg-slate-800 rounded transition-colors flex-shrink-0"
                                      title="Baixar Anexo"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                    </a>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )
        )}
      </div>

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
        userRole={userRole}
        actorNome={actorNomePadrao}
        actorDocumento={actorDocPadrao}
        isOnline={isOnline}
        onClose={() => setDetailVoo(null)}
        onSignPiloto={handleSignPiloto}
        onSignOperador={handleSignOperador}
        onRectify={openRetificarVoo}
        onResolveDiscrepancia={handleResolveDiscrepancia}
      />

      {/* Modal de Visualização Inline de PDF / Imagem */}
      {pdfPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPdfPreview(null)}
        >
          <div
            className="bg-slate-900 border border-slate-700/70 rounded-2xl shadow-2xl w-full max-w-5xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[9px] font-extrabold uppercase px-2 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/25 flex-shrink-0">
                  {isImageAnexo(pdfPreview) ? 'IMG' : 'PDF'}
                </span>
                <span className="text-sm font-semibold text-white truncate">{pdfPreview.nome}</span>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {pdfPreviewUrl && (
                  <a
                    href={pdfPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 rounded-lg transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Tela Cheia
                  </a>
                )}
                {(pdfPreviewUrl || pdfPreview.dados) && (
                  <a
                    href={pdfPreviewUrl || getAnexoDownloadUrl(pdfPreview)}
                    download={pdfPreview.nome}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 rounded-lg transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Baixar Arquivo
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPdfPreview(null)}
                  className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                  title="Fechar visualização"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-2 sm:p-3 bg-slate-950 flex items-center justify-center h-[75vh]">
              {pdfPreviewLoading ? (
                <div className="text-xs text-slate-400 py-12 font-mono">
                  Carregando documento...
                </div>
              ) : pdfPreviewError ? (
                <div className="text-center max-w-md py-12 px-4 space-y-2">
                  <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                  <p className="text-xs text-amber-200 leading-relaxed">{pdfPreviewError}</p>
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
        </div>
      )}
    </div>
  );
}
