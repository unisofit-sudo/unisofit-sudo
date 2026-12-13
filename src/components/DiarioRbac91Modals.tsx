/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { Aeronave, HistoricoVoo } from '../types';
import { formatDataBR, obterDataHojeISO } from '../utils';
import {
  FUNCOES_TRIPULANTE,
  NATUREZAS_VOO,
  formatUtcTimestampBR,
  getAuditoriaAcaoLabel,
  getFuncaoLabel,
  getNaturezaLabel,
  getPrazoAssinaturaOperador,
} from '../utils/diarioRbac91';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  FileCheck2,
  History,
  PenTool,
  ShieldCheck,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';

const formatTimeHHMM = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
};

const isValidHHMM = (val: string): boolean => /^([01]\d|2[0-3]):([0-5]\d)$/.test(val);

const calcularDuracaoDecimal = (partida: string, corte: string): number => {
  if (!isValidHHMM(partida) || !isValidHHMM(corte)) return 0;
  const [pH, pM] = partida.split(':').map(Number);
  const [cH, cM] = corte.split(':').map(Number);
  const startMin = pH * 60 + pM;
  let endMin = cH * 60 + cM;
  if (endMin < startMin) {
    endMin += 24 * 60;
  }
  return Number(((endMin - startMin) / 60).toFixed(2));
};

export interface VooRbac91FormModalProps {
  open: boolean;
  mode: 'create' | 'rectify';
  aeronave: Aeronave;
  initialVoo?: HistoricoVoo | null;
  defaultPilotoNome?: string;
  defaultPilotoCanac?: string;
  isOnline: boolean;
  onClose: () => void;
  onSubmitCreate?: (payload: HistoricoVoo) => Promise<string | null>;
  onSubmitRectify?: (
    vooId: string,
    updates: Partial<HistoricoVoo> & { motivo: string }
  ) => Promise<string | null>;
}

export function VooRbac91FormModal({
  open,
  mode,
  aeronave,
  initialVoo,
  defaultPilotoNome = '',
  defaultPilotoCanac = '',
  isOnline,
  onClose,
  onSubmitCreate,
  onSubmitRectify,
}: VooRbac91FormModalProps) {
  const [data, setData] = useState(obterDataHojeISO());
  const [de, setDe] = useState('');
  const [para, setPara] = useState('');
  const [partida, setPartida] = useState('');
  const [decolagem, setDecolagem] = useState('');
  const [pouso, setPouso] = useState('');
  const [corte, setCorte] = useState('');
  const [naturezaVoo, setNaturezaVoo] =
    useState<NonNullable<HistoricoVoo['naturezaVoo']>>('privado');
  const [combustivelTotal, setCombustivelTotal] = useState('');
  const [cargaTotal, setCargaTotal] = useState('');
  const [pax, setPax] = useState('');
  const [pc, setPc] = useState('');

  const [horasNoturno, setHorasNoturno] = useState('0');
  const [horasIfr, setHorasIfr] = useState('0');
  const [showTemposExtra, setShowTemposExtra] = useState(false);

  const [piloto, setPiloto] = useState(defaultPilotoNome);
  const [canac, setCanac] = useState(defaultPilotoCanac);
  const [funcaoPiloto, setFuncaoPiloto] = useState('P1');

  const [hasSegundoTripulante, setHasSegundoTripulante] = useState(false);
  const [segundoNome, setSegundoNome] = useState('');
  const [segundoCanac, setSegundoCanac] = useState('');
  const [segundoFuncao, setSegundoFuncao] = useState('P2');

  const [discrepanciaStatus, setDiscrepanciaStatus] = useState<
    'sem_discrepancias' | 'com_discrepancias'
  >('sem_discrepancias');
  const [discrepanciaTexto, setDiscrepanciaTexto] = useState('');
  const [descricao, setDescricao] = useState('');

  const [assinarComoPiloto, setAssinarComoPiloto] = useState(true);
  const [motivoRetificacao, setMotivoRetificacao] = useState('');

  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormError('');
    setSaving(false);
    setMotivoRetificacao('');

    if (mode === 'rectify' && initialVoo) {
      setData(initialVoo.data || obterDataHojeISO());
      setDe(initialVoo.de || '');
      setPara(initialVoo.para || '');
      setPartida(initialVoo.partida || '');
      setDecolagem(initialVoo.decolagem || '');
      setPouso(initialVoo.pouso || '');
      setCorte(initialVoo.corte || '');
      setNaturezaVoo(initialVoo.naturezaVoo || 'privado');
      setCombustivelTotal(initialVoo.combustivelTotal || '');
      setCargaTotal(initialVoo.cargaTotal || '');
      setPax(initialVoo.pax !== undefined ? String(initialVoo.pax) : '');
      setPc(initialVoo.pc !== undefined ? String(initialVoo.pc) : '');
      const notVal = Number(initialVoo.horasNoturno || 0);
      const ifrVal = Number(initialVoo.horasIfr || 0);
      setHorasNoturno(String(notVal));
      setHorasIfr(String(ifrVal));
      setShowTemposExtra(notVal > 0 || ifrVal > 0 || Boolean(initialVoo.cargaTotal));
      setPiloto(initialVoo.piloto || defaultPilotoNome);
      setCanac(initialVoo.canac || defaultPilotoCanac);
      setFuncaoPiloto(initialVoo.funcaoPiloto || 'P1');
      const hasCrew2 = Boolean(initialVoo.segundoTripulanteNome || initialVoo.segundoTripulanteCanac);
      setHasSegundoTripulante(hasCrew2);
      setSegundoNome(initialVoo.segundoTripulanteNome || '');
      setSegundoCanac(initialVoo.segundoTripulanteCanac || '');
      setSegundoFuncao(initialVoo.segundoTripulanteFuncao || 'P2');
      setDiscrepanciaStatus(initialVoo.discrepanciaStatus || 'sem_discrepancias');
      setDiscrepanciaTexto(initialVoo.discrepanciaTexto || '');
      setDescricao(initialVoo.descricao || '');
      setAssinarComoPiloto(Boolean(initialVoo.assinaturaPilotoEm));
    } else {
      setData(obterDataHojeISO());
      setDe('');
      setPara('');
      setPartida('');
      setDecolagem('');
      setPouso('');
      setCorte('');
      setNaturezaVoo('privado');
      setCombustivelTotal('');
      setCargaTotal('');
      setPax('');
      setPc('1');
      setHorasNoturno('0');
      setHorasIfr('0');
      setShowTemposExtra(false);
      setPiloto(defaultPilotoNome);
      setCanac(defaultPilotoCanac);
      setFuncaoPiloto('P1');
      setHasSegundoTripulante(false);
      setSegundoNome('');
      setSegundoCanac('');
      setSegundoFuncao('P2');
      setDiscrepanciaStatus('sem_discrepancias');
      setDiscrepanciaTexto('');
      setDescricao('');
      setAssinarComoPiloto(true);
    }
  }, [open, mode, initialVoo, defaultPilotoNome, defaultPilotoCanac]);

  if (!open) return null;

  const totalDecimal = calcularDuracaoDecimal(partida, corte);
  const noturnoNum = Math.min(totalDecimal, Math.max(0, Number(horasNoturno || 0) || 0));
  const diurnoCalculado = Number(Math.max(0, totalDecimal - noturnoNum).toFixed(2));
  const ifrNum = Math.min(totalDecimal, Math.max(0, Number(horasIfr || 0) || 0));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError('');

    const deClean = de.trim().toUpperCase();
    const paraClean = para.trim().toUpperCase();

    if (deClean.length !== 4 || paraClean.length !== 4) {
      setFormError('Informe Origem (De) e Destino (Para) com 4 letras ICAO (ex: SBSP).');
      return;
    }

    if (
      !isValidHHMM(partida) ||
      !isValidHHMM(decolagem) ||
      !isValidHHMM(pouso) ||
      !isValidHHMM(corte)
    ) {
      setFormError('Preencha Partida, Decolagem, Pouso e Corte em UTC no formato HH:MM.');
      return;
    }

    if (totalDecimal <= 0) {
      setFormError('A duração calculada entre Partida e Corte deve ser maior que zero.');
      return;
    }

    const canacClean = canac.replace(/\D/g, '').slice(0, 6);
    if (canacClean.length !== 6) {
      setFormError('O Código ANAC (6 dígitos) do Piloto em Comando é obrigatório no RBAC 91.');
      return;
    }

    if (!piloto.trim()) {
      setFormError('Informe o nome do Piloto em Comando (PIC).');
      return;
    }

    if (hasSegundoTripulante && segundoCanac.trim() && segundoCanac.replace(/\D/g, '').length !== 6) {
      setFormError('O Código ANAC do 2º tripulante deve conter 6 dígitos.');
      return;
    }

    if (discrepanciaStatus === 'com_discrepancias' && !discrepanciaTexto.trim()) {
      setFormError('Descreva a discrepância técnica encontrada ou selecione "Sem discrepâncias".');
      return;
    }

    if (mode === 'rectify' && !motivoRetificacao.trim()) {
      setFormError('Informe o motivo da retificação para a trilha de auditoria ANAC.');
      return;
    }

    const nowIso = new Date().toISOString();

    setSaving(true);
    try {
      if (mode === 'rectify' && initialVoo && onSubmitRectify) {
        const err = await onSubmitRectify(initialVoo.id, {
          data,
          de: deClean,
          para: paraClean,
          partida,
          decolagem,
          pouso,
          corte,
          pax: pax !== '' ? Number(pax) : 0,
          pc: pc !== '' ? Number(pc) : 0,
          piloto: piloto.trim(),
          canac: canacClean,
          funcaoPiloto,
          horasVoo: totalDecimal,
          horasDiurno: diurnoCalculado,
          horasNoturno: Number(noturnoNum.toFixed(2)),
          horasIfr: Number(ifrNum.toFixed(2)),
          combustivelTotal: combustivelTotal.trim() || undefined,
          cargaTotal: cargaTotal.trim() || undefined,
          naturezaVoo,
          segundoTripulanteNome: hasSegundoTripulante ? segundoNome.trim() || undefined : undefined,
          segundoTripulanteCanac: hasSegundoTripulante
            ? segundoCanac.replace(/\D/g, '').slice(0, 6) || undefined
            : undefined,
          segundoTripulanteFuncao: hasSegundoTripulante ? segundoFuncao : undefined,
          descricao: descricao.trim(),
          discrepanciaStatus,
          discrepanciaTexto: discrepanciaStatus === 'com_discrepancias' ? discrepanciaTexto.trim() : undefined,
          discrepanciaDetectadaPor:
            discrepanciaStatus === 'com_discrepancias'
              ? `${piloto.trim()} (ANAC ${canacClean})`
              : undefined,
          motivo: motivoRetificacao.trim(),
        });
        if (err) {
          setFormError(err);
          return;
        }
        onClose();
        return;
      }

      if (mode === 'create' && onSubmitCreate) {
        const payload: HistoricoVoo = {
          id: `voo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          aeronaveId: aeronave.id,
          data,
          de: deClean,
          para: paraClean,
          partida,
          decolagem,
          pouso,
          corte,
          pax: pax !== '' ? Number(pax) : 0,
          pc: pc !== '' ? Number(pc) : 0,
          canac: canacClean,
          funcaoPiloto,
          horasVoo: totalDecimal,
          horasDiurno: diurnoCalculado,
          horasNoturno: Number(noturnoNum.toFixed(2)),
          horasIfr: Number(ifrNum.toFixed(2)),
          combustivelTotal: combustivelTotal.trim() || undefined,
          cargaTotal: cargaTotal.trim() || undefined,
          naturezaVoo,
          segundoTripulanteNome: hasSegundoTripulante ? segundoNome.trim() || undefined : undefined,
          segundoTripulanteCanac: hasSegundoTripulante
            ? segundoCanac.replace(/\D/g, '').slice(0, 6) || undefined
            : undefined,
          segundoTripulanteFuncao: hasSegundoTripulante ? segundoFuncao : undefined,
          piloto: piloto.trim(),
          descricao: descricao.trim(),
          discrepanciaStatus,
          discrepanciaTexto: discrepanciaStatus === 'com_discrepancias' ? discrepanciaTexto.trim() : undefined,
          discrepanciaDetectadaPor:
            discrepanciaStatus === 'com_discrepancias'
              ? `${piloto.trim()} (ANAC ${canacClean})`
              : undefined,
          ...(assinarComoPiloto
            ? {
                assinaturaPilotoNome: piloto.trim(),
                assinaturaPilotoCanac: canacClean,
                assinaturaPilotoEm: nowIso,
              }
            : {}),
        };

        const err = await onSubmitCreate(payload);
        if (err) {
          setFormError(err);
          return;
        }
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-slate-900 border border-slate-700/80 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag handle mobile */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center bg-slate-900">
          <div className="w-10 h-1 rounded-full bg-slate-700" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 flex-shrink-0">
          <div className="min-w-0">
            <h3 className="font-display font-bold text-white text-base truncate">
              {mode === 'rectify'
                ? `Retificar Etapa #${initialVoo?.numeroSequencial || '-'} · ${aeronave.matricula}`
                : `Lançar Voo · ${aeronave.matricula}`}
            </h3>
            <p className="text-xs text-slate-400 truncate mt-0.5">
              {mode === 'rectify'
                ? 'A alteração gera histórico auditável sem apagar o registro anterior.'
                : isOnline
                ? 'Horários em UTC · Resolução ANAC nº 773/2025'
                : 'Modo Offline: ficará salvo no aparelho para envio automático'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer flex-shrink-0"
            aria-label="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
          {mode === 'rectify' && (
            <div className="bg-amber-950/35 border border-amber-500/35 rounded-xl p-3.5 space-y-2">
              <label className="block text-xs font-semibold text-amber-200">
                Motivo da Retificação (Obrigatório na Auditoria ANAC) *
              </label>
              <input
                type="text"
                required
                value={motivoRetificacao}
                onChange={(e) => setMotivoRetificacao(e.target.value)}
                placeholder="Ex: Ajuste no horário de corte conforme registro real de voo"
                className="w-full min-h-[44px] bg-slate-950 border border-amber-500/40 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-amber-400"
              />
            </div>
          )}

          {/* Data, Origem, Destino e Natureza */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-medium text-slate-400 mb-1">Data *</label>
              <input
                type="date"
                required
                value={data}
                onChange={(e) => setData(e.target.value)}
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">De (ICAO) *</label>
              <input
                type="text"
                required
                maxLength={4}
                value={de}
                onChange={(e) =>
                  setDe(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4))
                }
                placeholder="SBSP"
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums font-bold uppercase text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Para (ICAO) *</label>
              <input
                type="text"
                required
                maxLength={4}
                value={para}
                onChange={(e) =>
                  setPara(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4))
                }
                placeholder="SBGL"
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums font-bold uppercase text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-medium text-slate-400 mb-1">Natureza *</label>
              <select
                value={naturezaVoo}
                onChange={(e) =>
                  setNaturezaVoo(e.target.value as NonNullable<HistoricoVoo['naturezaVoo']>)
                }
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
              >
                {NATUREZAS_VOO.map((n) => (
                  <option key={n.value} value={n.value}>
                    {n.short}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Horários UTC */}
          <div className="space-y-2.5 pt-2 border-t border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-sky-400" />
                Horários em UTC (HH:MM) *
              </span>
              <span className="font-mono tabular-nums text-xs font-bold text-emerald-400">
                Total: {totalDecimal > 0 ? `${totalDecimal.toFixed(2)}h` : '--'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Partida UTC *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={5}
                  value={partida}
                  onChange={(e) => setPartida(formatTimeHHMM(e.target.value))}
                  placeholder="11:00"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-center text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Decolagem UTC *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={5}
                  value={decolagem}
                  onChange={(e) => setDecolagem(formatTimeHHMM(e.target.value))}
                  placeholder="11:10"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-center text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Pouso UTC *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={5}
                  value={pouso}
                  onChange={(e) => setPouso(formatTimeHHMM(e.target.value))}
                  placeholder="12:15"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-center text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Corte UTC *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={5}
                  value={corte}
                  onChange={(e) => setCorte(formatTimeHHMM(e.target.value))}
                  placeholder="12:25"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-center text-white focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>

            {/* Discriminação Diurno / Noturno / IFR / Carga */}
            <button
              type="button"
              onClick={() => setShowTemposExtra((v) => !v)}
              className="w-full min-h-[40px] flex items-center justify-between px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-300 hover:border-slate-700 cursor-pointer"
            >
              <span className="font-mono tabular-nums truncate">
                Diurno: {diurnoCalculado.toFixed(2)}h · Noturno: {noturnoNum.toFixed(2)}h · IFR:{' '}
                {ifrNum.toFixed(2)}h
              </span>
              <span className="inline-flex items-center gap-1 text-sky-400 font-semibold flex-shrink-0 ml-2">
                {showTemposExtra ? 'Ocultar' : 'Ajustar'}
                {showTemposExtra ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </span>
            </button>

            {showTemposExtra && (
              <div className="grid grid-cols-3 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Noturno (Hs)</label>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    max={totalDecimal || 24}
                    value={horasNoturno}
                    onChange={(e) => setHorasNoturno(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">IFR (Hs)</label>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    max={totalDecimal || 24}
                    value={horasIfr}
                    onChange={(e) => setHorasIfr(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Carga (P&B)</label>
                  <input
                    type="text"
                    value={cargaTotal}
                    onChange={(e) => setCargaTotal(e.target.value)}
                    placeholder="0 kg"
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Combustível, POB/PAX, Pousos/Ciclos */}
          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-800">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Combustível Partida
              </label>
              <input
                type="text"
                value={combustivelTotal}
                onChange={(e) => setCombustivelTotal(e.target.value)}
                placeholder="Ex: 240 L"
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Pessoas (POB)</label>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                value={pax}
                onChange={(e) => setPax(e.target.value)}
                placeholder="1"
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Pousos / Ciclos</label>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                value={pc}
                onChange={(e) => setPc(e.target.value)}
                placeholder="1"
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-sky-500"
              />
            </div>
          </div>

          {/* Tripulação */}
          <div className="space-y-3 pt-2 border-t border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300">Tripulação</span>
              <button
                type="button"
                onClick={() => setHasSegundoTripulante((v) => !v)}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-sky-300 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                {hasSegundoTripulante ? 'Remover 2º Tripulante' : '+ 2º Tripulante'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
              <div className="sm:col-span-3">
                <label className="block text-[11px] text-slate-400 mb-1">
                  Piloto em Comando (PIC) *
                </label>
                <input
                  type="text"
                  required
                  value={piloto}
                  onChange={(e) => setPiloto(e.target.value)}
                  placeholder="Nome completo"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">CANAC (6 dígitos) *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  value={canac}
                  onChange={(e) => setCanac(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-[11px] text-slate-400 mb-1">Função</label>
                <select
                  value={funcaoPiloto}
                  onChange={(e) => setFuncaoPiloto(e.target.value)}
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
                >
                  {FUNCOES_TRIPULANTE.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.value}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {hasSegundoTripulante && (
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-3 pt-2 border-t border-slate-800/70">
                <div className="sm:col-span-3">
                  <label className="block text-[11px] text-slate-400 mb-1">2º Tripulante</label>
                  <input
                    type="text"
                    value={segundoNome}
                    onChange={(e) => setSegundoNome(e.target.value)}
                    placeholder="Copiloto / Aluno / Instrutor"
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">CANAC (6 dígitos)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={segundoCanac}
                    onChange={(e) => setSegundoCanac(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="654321"
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className="block text-[11px] text-slate-400 mb-1">Função</label>
                  <select
                    value={segundoFuncao}
                    onChange={(e) => setSegundoFuncao(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
                  >
                    {FUNCOES_TRIPULANTE.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.value}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Parte II - Situação Técnica e Ocorrências */}
          <div className="space-y-3 pt-2 border-t border-slate-800">
            <label className="block text-xs font-semibold text-slate-300">
              Parte II · Situação Técnica da Aeronave *
            </label>
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 border border-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => setDiscrepanciaStatus('sem_discrepancias')}
                className={`min-h-[44px] rounded-lg px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  discrepanciaStatus === 'sem_discrepancias'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                <span>Sem discrepâncias</span>
              </button>
              <button
                type="button"
                onClick={() => setDiscrepanciaStatus('com_discrepancias')}
                className={`min-h-[44px] rounded-lg px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  discrepanciaStatus === 'com_discrepancias'
                    ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>Com discrepância</span>
              </button>
            </div>

            {discrepanciaStatus === 'com_discrepancias' && (
              <div>
                <label className="block text-[11px] text-red-300 font-medium mb-1">
                  Descrição da Discrepância / Pane Detectada *
                </label>
                <textarea
                  rows={2}
                  required
                  value={discrepanciaTexto}
                  onChange={(e) => setDiscrepanciaTexto(e.target.value)}
                  placeholder="Descreva a pane/anormalidade para ação corretiva da oficina..."
                  className="w-full bg-slate-950 border border-red-500/40 rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-red-400"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                Ocorrências / Observações de Voo
              </label>
              <textarea
                rows={2}
                value={descricao}
                onChange={(e) => setDescricao(e.target.value)}
                placeholder="Observações operacionais do voo (opcional)"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
              />
            </div>
          </div>

          {mode === 'create' && (
            <label className="flex items-start gap-3 bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 cursor-pointer">
              <input
                type="checkbox"
                checked={assinarComoPiloto}
                onChange={(e) => setAssinarComoPiloto(e.target.checked)}
                className="mt-0.5 h-5 w-5 rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-500"
              />
              <div className="text-xs leading-relaxed">
                <span className="font-semibold text-white block">
                  Assinar e travar etapa como Piloto em Comando (PIC)
                </span>
                <span className="text-slate-400">
                  Declaro que os dados de voo e a situação técnica conferem. Após assinado, o registro só poderá ser retificado com histórico auditável.
                </span>
              </div>
            </label>
          )}

          {formError && (
            <div className="bg-red-950/50 border border-red-500/40 rounded-xl px-3.5 py-2.5 text-xs text-red-200">
              {formError}
            </div>
          )}

          <div className="pt-2 pb-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm font-medium cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[48px] px-6 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white text-sm font-bold cursor-pointer shadow-lg shadow-sky-500/15"
            >
              {saving
                ? 'Salvando...'
                : mode === 'rectify'
                ? 'Salvar Retificação Auditável'
                : isOnline
                ? assinarComoPiloto
                  ? 'Assinar e Lançar Voo'
                  : 'Lançar Voo'
                : 'Salvar Etapa Offline no Aparelho'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface VooDetailAuditModalProps {
  voo: HistoricoVoo | null;
  aeronave: Aeronave;
  userRole?: 'admin' | 'cliente' | 'oficina' | 'piloto' | null;
  actorNome: string;
  actorDocumento?: string;
  isOnline: boolean;
  onClose: () => void;
  onSignPiloto?: (voo: HistoricoVoo) => Promise<void>;
  onSignOperador?: (voo: HistoricoVoo) => Promise<void>;
  onRectify?: (voo: HistoricoVoo) => void;
  onResolveDiscrepancia?: (
    voo: HistoricoVoo,
    payload: { texto: string; executante: string; data: string }
  ) => Promise<string | null>;
}

export function VooDetailAuditModal({
  voo,
  aeronave,
  userRole,
  actorNome,
  isOnline,
  onClose,
  onSignPiloto,
  onSignOperador,
  onRectify,
  onResolveDiscrepancia,
}: VooDetailAuditModalProps) {
  const [showCorrectiveForm, setShowCorrectiveForm] = useState(false);
  const [corTexto, setCorTexto] = useState('');
  const [corExecutante, setCorExecutante] = useState(actorNome || '');
  const [corData, setCorData] = useState(obterDataHojeISO());
  const [corError, setCorError] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  useEffect(() => {
    setShowCorrectiveForm(false);
    setCorTexto(voo?.acaoCorretivaTexto || '');
    setCorExecutante(voo?.acaoCorretivaExecutante || actorNome || '');
    setCorData(voo?.acaoCorretivaData || obterDataHojeISO());
    setCorError('');
    setBusyAction(false);
  }, [voo, actorNome]);

  if (!voo) return null;

  const canSignOperador = (userRole === 'cliente' || userRole === 'admin') && !voo.pendingSync;
  const canSignPiloto = !voo.assinaturaPilotoEm && !voo.pendingSync && userRole !== 'oficina';
  const canResolveDiscrepancia =
    (voo.discrepanciaStatus === 'com_discrepancias' || Boolean(voo.discrepanciaTexto)) &&
    !voo.pendingSync &&
    (userRole === 'oficina' || userRole === 'admin' || userRole === 'cliente');
  const canRectify = !voo.pendingSync && userRole !== 'oficina';

  const prazoOp = getPrazoAssinaturaOperador(voo);

  const handleSaveCorrective = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onResolveDiscrepancia) return;
    if (!corTexto.trim() || !corExecutante.trim()) {
      setCorError('Informe a ação corretiva e a oficina/mecânico executante.');
      return;
    }
    setBusyAction(true);
    setCorError('');
    try {
      const err = await onResolveDiscrepancia(voo, {
        texto: corTexto.trim(),
        executante: corExecutante.trim(),
        data: corData,
      });
      if (err) {
        setCorError(err);
      } else {
        setShowCorrectiveForm(false);
      }
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-slate-900 border border-slate-700/80 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center bg-slate-900">
          <div className="w-10 h-1 rounded-full bg-slate-700" />
        </div>

        <div className="px-4 sm:px-6 py-3.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-display font-bold text-white text-base truncate">
              Etapa #{voo.numeroSequencial || '-'} · {voo.de || '----'} → {voo.para || '----'}
            </h3>
            <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
              {aeronave.matricula} · {formatDataBR(voo.data)} · {getNaturezaLabel(voo.naturezaVoo, true)}
              {voo.retificado ? ' · Retificado' : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5 text-xs">
          {/* Parte I - Horários e Tempos */}
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-2 text-center bg-slate-950/70 border border-slate-800 rounded-xl p-3 font-mono tabular-nums">
              <div>
                <span className="block text-[10px] text-slate-500">PART UTC</span>
                <span className="text-sm font-bold text-white">{voo.partida || '--:--'}</span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-500">DECOL UTC</span>
                <span className="text-sm font-bold text-white">{voo.decolagem || '--:--'}</span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-500">POUSO UTC</span>
                <span className="text-sm font-bold text-white">{voo.pouso || '--:--'}</span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-500">CORTE UTC</span>
                <span className="text-sm font-bold text-white">{voo.corte || '--:--'}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-300 font-mono tabular-nums">
              <div className="bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
                <span className="block text-[10px] text-slate-500">Total / Diurno</span>
                <span className="font-bold text-emerald-400">
                  {Number(voo.horasVoo || 0).toFixed(2)}h /{' '}
                  {Number(voo.horasDiurno ?? voo.horasVoo ?? 0).toFixed(2)}h
                </span>
              </div>
              <div className="bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
                <span className="block text-[10px] text-slate-500">Noturno / IFR</span>
                <span className="font-bold text-sky-300">
                  {Number(voo.horasNoturno || 0).toFixed(2)}h / {Number(voo.horasIfr || 0).toFixed(2)}h
                </span>
              </div>
              <div className="bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
                <span className="block text-[10px] text-slate-500">Combustível / Carga</span>
                <span className="font-bold text-white">
                  {voo.combustivelTotal || '-'} / {voo.cargaTotal || '0'}
                </span>
              </div>
              <div className="bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
                <span className="block text-[10px] text-slate-500">POB / Pousos</span>
                <span className="font-bold text-white">
                  {voo.pax ?? 0} / {voo.pc ?? 0}
                </span>
              </div>
            </div>

            <div className="bg-slate-950/50 border border-slate-800 rounded-xl px-3.5 py-2.5 space-y-1">
              <p className="text-slate-300">
                <span className="text-slate-500">Tripulante 1:</span>{' '}
                <strong className="text-white">{voo.piloto || '-'}</strong> ·{' '}
                <span className="font-mono tabular-nums">
                  ANAC {voo.canac || '-'} · {getFuncaoLabel(voo.funcaoPiloto)}
                </span>
              </p>
              {voo.segundoTripulanteNome && (
                <p className="text-slate-300">
                  <span className="text-slate-500">Tripulante 2:</span>{' '}
                  <strong className="text-white">{voo.segundoTripulanteNome}</strong> ·{' '}
                  <span className="font-mono tabular-nums">
                    ANAC {voo.segundoTripulanteCanac || '-'} ·{' '}
                    {getFuncaoLabel(voo.segundoTripulanteFuncao)}
                  </span>
                </p>
              )}
              {voo.descricao && (
                <p className="text-slate-300 pt-1 border-t border-slate-800/80">
                  <span className="text-slate-500">Ocorrências:</span> {voo.descricao}
                </p>
              )}
            </div>
          </div>

          {/* Parte II - Situação Técnica */}
          <div className="space-y-2.5 pt-2 border-t border-slate-800">
            <h4 className="font-semibold text-white flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-amber-400" />
              Parte II · Situação Técnica da Aeronave
            </h4>

            {voo.discrepanciaStatus === 'com_discrepancias' || voo.discrepanciaTexto ? (
              <div className="bg-red-950/30 border border-red-500/35 rounded-xl p-3.5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-red-200 font-medium leading-relaxed">
                    {voo.discrepanciaTexto || 'Discrepância técnica registrada.'}
                  </p>
                </div>
                <p className="text-[11px] text-red-300/80">
                  Reportado por: {voo.discrepanciaDetectadaPor || voo.piloto || '-'}
                </p>

                {voo.acaoCorretivaTexto ? (
                  <div className="pt-2 border-t border-red-500/20 text-emerald-200 space-y-0.5">
                    <p className="font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      Ação Corretiva / Liberação:
                    </p>
                    <p>{voo.acaoCorretivaTexto}</p>
                    <p className="text-[11px] text-emerald-300/80 font-mono">
                      Executante: {voo.acaoCorretivaExecutante || '-'} · Data:{' '}
                      {voo.acaoCorretivaData ? formatDataBR(voo.acaoCorretivaData) : '-'}
                    </p>
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-300 font-medium">
                    Aguardando ação corretiva / liberação de manutenção.
                  </p>
                )}

                {canResolveDiscrepancia && !showCorrectiveForm && (
                  <button
                    type="button"
                    onClick={() => setShowCorrectiveForm(true)}
                    disabled={!isOnline}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/35 text-emerald-200 font-semibold cursor-pointer disabled:opacity-40"
                  >
                    {voo.acaoCorretivaTexto ? 'Atualizar Ação Corretiva' : 'Registrar Ação Corretiva (APRS)'}
                  </button>
                )}

                {showCorrectiveForm && (
                  <form onSubmit={handleSaveCorrective} className="space-y-2.5 pt-2 border-t border-slate-800">
                    <textarea
                      rows={2}
                      required
                      value={corTexto}
                      onChange={(e) => setCorTexto(e.target.value)}
                      placeholder="Descreva a ação corretiva executada e referência técnica..."
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={corExecutante}
                        onChange={(e) => setCorExecutante(e.target.value)}
                        placeholder="Mecânico / Oficina + CANAC/COM"
                        className="w-full min-h-[40px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="date"
                        required
                        value={corData}
                        onChange={(e) => setCorData(e.target.value)}
                        className="w-full min-h-[40px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                      />
                    </div>
                    {corError && <p className="text-red-300 text-[11px]">{corError}</p>}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCorrectiveForm(false)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={busyAction}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold cursor-pointer"
                      >
                        {busyAction ? 'Salvando...' : 'Salvar Liberação'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ) : (
              <p className="text-emerald-300 bg-emerald-950/25 border border-emerald-500/25 rounded-xl px-3.5 py-2.5 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                Sem discrepâncias técnicas reportadas nesta etapa.
              </p>
            )}
          </div>

          {/* Assinaturas (Res. 773/2025 Art. 10) */}
          <div className="space-y-2.5 pt-2 border-t border-slate-800">
            <h4 className="font-semibold text-white flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
              Assinaturas Eletrônicas (RBAC 91 · Prazo Operador 30 dias)
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-400 block">
                  1. Piloto em Comando (PIC)
                </span>
                {voo.assinaturaPilotoEm ? (
                  <>
                    <p className="text-emerald-300 font-semibold flex items-center gap-1.5">
                      <FileCheck2 className="w-3.5 h-3.5" />
                      {voo.assinaturaPilotoNome || voo.piloto}
                    </p>
                    <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                      ANAC {voo.assinaturaPilotoCanac || voo.canac || '-'} ·{' '}
                      {formatUtcTimestampBR(voo.assinaturaPilotoEm)}
                    </p>
                  </>
                ) : (
                  <div className="space-y-2">
                    <p className="text-amber-300 text-[11px]">Aguardando assinatura do PIC.</p>
                    {canSignPiloto && onSignPiloto && (
                      <button
                        type="button"
                        disabled={!isOnline || busyAction}
                        onClick={async () => {
                          setBusyAction(true);
                          try {
                            await onSignPiloto(voo);
                          } finally {
                            setBusyAction(false);
                          }
                        }}
                        className="min-h-[40px] w-full px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-600 disabled:opacity-40 text-white font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5"
                      >
                        <PenTool className="w-3.5 h-3.5" />
                        Assinar Etapa (PIC)
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-400 block">
                  2. Operador / Proprietário (30 dias)
                </span>
                {voo.assinaturaOperadorEm ? (
                  <>
                    <p className="text-emerald-300 font-semibold flex items-center gap-1.5">
                      <FileCheck2 className="w-3.5 h-3.5" />
                      {voo.assinaturaOperadorNome || 'Operador'}
                    </p>
                    <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {formatUtcTimestampBR(voo.assinaturaOperadorEm)}
                    </p>
                  </>
                ) : (
                  <div className="space-y-2">
                    <p
                      className={`text-[11px] ${
                        prazoOp.status === 'vencido'
                          ? 'text-red-300'
                          : prazoOp.status === 'atencao'
                          ? 'text-amber-300'
                          : 'text-slate-300'
                      }`}
                    >
                      {prazoOp.texto}
                    </p>
                    {canSignOperador && onSignOperador && (
                      <button
                        type="button"
                        disabled={!isOnline || busyAction}
                        onClick={async () => {
                          setBusyAction(true);
                          try {
                            await onSignOperador(voo);
                          } finally {
                            setBusyAction(false);
                          }
                        }}
                        className="min-h-[40px] w-full px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5"
                      >
                        <PenTool className="w-3.5 h-3.5" />
                        Validar como Operador
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Trilha de Auditoria (Res. 458/2017) */}
          <div className="space-y-2.5 pt-2 border-t border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-semibold text-white flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-slate-400" />
                Trilha de Auditoria ({voo.auditoria?.length || 0})
              </h4>
              {canRectify && onRectify && (
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => onRectify(voo)}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-amber-300 font-semibold cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Retificar Registro
                </button>
              )}
            </div>

            {!voo.auditoria || voo.auditoria.length === 0 ? (
              <p className="text-[11px] text-slate-500">
                {voo.pendingSync
                  ? 'A trilha de auditoria oficial será consolidada ao sincronizar com o servidor.'
                  : 'Registro legado anterior à ativação da trilha de auditoria.'}
              </p>
            ) : (
              <div className="space-y-2">
                {voo.auditoria.map((ev) => (
                  <div
                    key={ev.id}
                    className="bg-slate-950/60 border border-slate-800 rounded-xl px-3.5 py-2.5 space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-semibold text-slate-200">
                        {getAuditoriaAcaoLabel(ev.acao)}
                      </span>
                      <span className="font-mono tabular-nums text-[10px] text-slate-400">
                        {formatUtcTimestampBR(ev.timestamp)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Por: <strong className="text-slate-200">{ev.atorNome}</strong>
                      {ev.atorDocumento ? ` (${ev.atorDocumento})` : ''}
                    </p>
                    {ev.motivo && (
                      <p className="text-[11px] text-amber-200/90">Motivo: {ev.motivo}</p>
                    )}
                    {ev.alteracoes && Object.keys(ev.alteracoes).length > 0 && (
                      <div className="pt-1 space-y-0.5 text-[10px] font-mono text-slate-400">
                        {Object.entries(ev.alteracoes).map(([campo, diff]) => (
                          <div key={campo} className="truncate">
                            {campo}: {String(diff.antes ?? 'vazio')} →{' '}
                            <span className="text-sky-300">{String(diff.depois ?? 'vazio')}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
