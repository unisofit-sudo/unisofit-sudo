/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { jsPDF } from 'jspdf';
import { Aeronave, Caderneta, Cliente, HistoricoVoo, VooAuditoriaEntry } from '../types';
import { formatDataBR } from '../utils';

export const NATUREZAS_VOO: { value: NonNullable<HistoricoVoo['naturezaVoo']>; label: string; short: string }[] = [
  { value: 'privado', label: 'Privado (RBAC 91)', short: 'Privado' },
  { value: 'instrucao', label: 'Instrução / Treinamento', short: 'Instrução' },
  { value: 'traslado', label: 'Traslado', short: 'Traslado' },
  { value: 'manutencao', label: 'Experiência / Manutenção', short: 'Manut./Exp.' },
  { value: 'outro', label: 'Outro', short: 'Outro' },
];

export const FUNCOES_TRIPULANTE: { value: string; label: string; short: string }[] = [
  { value: 'P1', label: 'P1 · Piloto em Comando (PIC)', short: 'P1 (PIC)' },
  { value: 'P2', label: 'P2 · Copiloto (SIC)', short: 'P2 (SIC)' },
  { value: 'I1', label: 'I1 · Instrutor de Voo', short: 'I1 (INVA)' },
  { value: 'AL', label: 'AL · Piloto em Instrução', short: 'AL (Aluno)' },
  { value: 'OT', label: 'OT · Outro Tripulante', short: 'OT' },
];

export function getNaturezaLabel(val?: string, short = false): string {
  const found = NATUREZAS_VOO.find((n) => n.value === val);
  if (found) return short ? found.short : found.label;
  return short ? 'Privado' : 'Privado (RBAC 91)';
}

export function getFuncaoLabel(val?: string, short = true): string {
  const found = FUNCOES_TRIPULANTE.find((f) => f.value === val);
  if (found) return short ? found.short : found.label;
  return val || 'P1 (PIC)';
}

export function filterVoosUltimos30Dias(voos: HistoricoVoo[]): HistoricoVoo[] {
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 30);
  const cutoffIso = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(
    cutoff.getDate()
  ).padStart(2, '0')}`;
  return voos.filter((v) => v.pendingSync || (v.data || '') >= cutoffIso);
}

export function formatUtcTimestampBR(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min} UTC`;
}

export function getPrazoAssinaturaOperador(voo: HistoricoVoo): {
  status: 'assinado' | 'regular' | 'atencao' | 'vencido';
  diasRestantes: number;
  dataLimiteBR: string;
  texto: string;
} {
  if (voo.assinaturaOperadorEm) {
    return {
      status: 'assinado',
      diasRestantes: 0,
      dataLimiteBR: '',
      texto: `Assinado pelo operador em ${formatUtcTimestampBR(voo.assinaturaOperadorEm)}`,
    };
  }

  const refDateStr = voo.assinaturaPilotoEm
    ? voo.assinaturaPilotoEm.slice(0, 10)
    : voo.data || new Date().toISOString().slice(0, 10);
  const parts = refDateStr.split('-').map(Number);
  const refDate =
    parts.length === 3 && !parts.some(Number.isNaN)
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date();
  const limite = new Date(refDate);
  limite.setDate(limite.getDate() + 30);

  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  limite.setHours(0, 0, 0, 0);

  const diasRestantes = Math.ceil((limite.getTime() - hoje.getTime()) / (1000 * 60 * 60 * 24));
  const dataLimiteBR = `${String(limite.getDate()).padStart(2, '0')}/${String(
    limite.getMonth() + 1
  ).padStart(2, '0')}/${limite.getFullYear()}`;

  if (diasRestantes < 0) {
    return {
      status: 'vencido',
      diasRestantes,
      dataLimiteBR,
      texto: `Prazo de 30d do operador vencido em ${dataLimiteBR}`,
    };
  }
  if (diasRestantes <= 5) {
    return {
      status: 'atencao',
      diasRestantes,
      dataLimiteBR,
      texto:
        diasRestantes === 0
          ? `Vence hoje (${dataLimiteBR}) · Assinatura do operador`
          : `Restam ${diasRestantes}d para assinatura do operador (${dataLimiteBR})`,
    };
  }
  return {
    status: 'regular',
    diasRestantes,
    dataLimiteBR,
    texto: `Assinatura do operador até ${dataLimiteBR} (${diasRestantes}d)`,
  };
}

export function getAuditoriaAcaoLabel(acao: VooAuditoriaEntry['acao']): string {
  switch (acao) {
    case 'criacao':
      return 'Registro inicial';
    case 'assinatura_piloto':
      return 'Assinatura do Piloto (PIC)';
    case 'assinatura_operador':
      return 'Validação do Operador';
    case 'retificacao':
      return 'Retificação de lançamento';
    case 'acao_corretiva':
      return 'Ação Corretiva / Liberação Técnica';
    default:
      return acao;
  }
}

export function generateDiarioRbac91PdfBlob(params: {
  aeronave: Aeronave;
  cliente: Cliente;
  voos: HistoricoVoo[];
  cadernetas?: Caderneta[];
  escopoLabel?: string;
}): { blob: Blob; fileName: string } {
  const { aeronave, cliente, voos, cadernetas = [], escopoLabel = 'Últimos 30 dias' } = params;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 10;
  const contentW = pageW - margin * 2;

  const celulaCad = cadernetas.find((c) => c.tipo === 'celula');
  const serialAeronave = aeronave.numeroSerie || celulaCad?.numeroSerie || 'Não informado';
  const sortedAsc = [...voos].sort((a, b) => {
    const seqA = a.numeroSequencial ?? 0;
    const seqB = b.numeroSequencial ?? 0;
    if (seqA !== seqB) return seqA - seqB;
    return (a.data || '').localeCompare(b.data || '');
  });

  const drawHeader = (pageNum: number) => {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, 8, contentW, 18, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('DIÁRIO DE BORDO ELETRÔNICO · RBAC 91 (Resolução ANAC nº 773/2025)', margin + 4, 15);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(186, 230, 253);
    doc.text(
      `Espelho Operacional (${escopoLabel}) · Emitido em ${formatUtcTimestampBR(new Date().toISOString())}`,
      margin + 4,
      21.5
    );
    doc.setTextColor(226, 232, 240);
    doc.text(`Página ${pageNum}`, pageW - margin - 4, 15, { align: 'right' });

    // Termo de Abertura / Identificação da Aeronave (Art. 5º)
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.rect(margin, 28, contentW, 16, 'FD');
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(`MATRÍCULA: ${aeronave.matricula}`, margin + 3, 33.5);
    doc.text(`MODELO: ${aeronave.fabricante} ${aeronave.modelo} (${aeronave.ano})`, margin + 56, 33.5);
    doc.text(`N/S: ${serialAeronave}`, margin + 150, 33.5);
    doc.text(
      `HORAS ATUAIS: Célula ${(aeronave.horasTotais || 0).toFixed(1)}h · Motor ${(
        aeronave.horasMotor || 0
      ).toFixed(1)}h · Hélice ${(aeronave.horasHelice || 0).toFixed(1)}h`,
      margin + 195,
      33.5
    );

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text(
      `OPERADOR / PROPRIETÁRIO: ${cliente.nome}${cliente.documento ? ` · CPF/CNPJ: ${cliente.documento}` : ''}`,
      margin + 3,
      40
    );
    doc.text(`ETAPAS LISTADAS: ${sortedAsc.length}`, pageW - margin - 3, 40, { align: 'right' });
  };

  let pageNum = 1;
  drawHeader(pageNum);
  let y = 48;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 12) {
      doc.addPage();
      pageNum += 1;
      drawHeader(pageNum);
      y = 48;
    }
  };

  const drawTableHeader = () => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, y, contentW, 8, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    const cols = [
      { x: margin + 2, text: 'SEQ' },
      { x: margin + 12, text: 'DATA' },
      { x: margin + 31, text: 'DE → PARA' },
      { x: margin + 55, text: 'HORÁRIOS UTC (P / D / P / C)' },
      { x: margin + 104, text: 'TOT / DIU / NOT / IFR' },
      { x: margin + 146, text: 'COMB / CARGA' },
      { x: margin + 178, text: 'PAX/PC' },
      { x: margin + 194, text: 'NAT.' },
      { x: margin + 214, text: 'TRIPULAÇÃO & ASSINATURAS' },
    ];
    cols.forEach((c) => doc.text(c.text, c.x, y + 5.3));
    y += 8;
  };

  if (sortedAsc.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhum voo registrado no período selecionado.', margin + 4, y + 8);
  } else {
    drawTableHeader();
    sortedAsc.forEach((v, idx) => {
      const hasDiscrepancia = v.discrepanciaStatus === 'com_discrepancias' || Boolean(v.discrepanciaTexto);
      const obsLines: string[] = [];
      if (v.descricao) obsLines.push(`Obs: ${v.descricao}`);
      if (hasDiscrepancia) {
        obsLines.push(
          `Parte II Discrepância (${v.discrepanciaDetectadaPor || v.piloto || 'PIC'}): ${
            v.discrepanciaTexto || 'Registrada'
          }`
        );
      } else {
        obsLines.push('Parte II Situação Técnica: Sem discrepâncias.');
      }
      if (v.acaoCorretivaTexto) {
        obsLines.push(
          `Ação Corretiva (${v.acaoCorretivaExecutante || 'Oficina'} em ${
            v.acaoCorretivaData ? formatDataBR(v.acaoCorretivaData) : '-'
          }): ${v.acaoCorretivaTexto}`
        );
      }
      if (v.retificado) {
        obsLines.push(
          `[RETIFICADO] Registro retificado com trilha de auditoria (${v.auditoria?.length || 0} eventos).`
        );
      }

      const wrappedObs = doc.splitTextToSize(obsLines.join(' | '), contentW - 6);
      const rowHeight = 12 + wrappedObs.length * 3.3 + 2;

      if (y + rowHeight > pageH - 12) {
        ensureSpace(rowHeight + 10);
        drawTableHeader();
      }

      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
      doc.setDrawColor(226, 232, 240);
      doc.rect(margin, y, contentW, rowHeight, 'FD');

      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.text(`#${v.numeroSequencial || idx + 1}`, margin + 2, y + 4.5);
      doc.setFont('helvetica', 'normal');
      doc.text(formatDataBR(v.data), margin + 12, y + 4.5);
      doc.setFont('helvetica', 'bold');
      doc.text(`${v.de || '----'} -> ${v.para || '----'}`, margin + 31, y + 4.5);
      doc.setFont('helvetica', 'normal');
      doc.text(
        `${v.partida || '--:--'} / ${v.decolagem || '--:--'} / ${v.pouso || '--:--'} / ${v.corte || '--:--'}`,
        margin + 55,
        y + 4.5
      );
      doc.text(
        `${Number(v.horasVoo || 0).toFixed(2)} / ${Number(v.horasDiurno ?? v.horasVoo ?? 0).toFixed(
          2
        )} / ${Number(v.horasNoturno || 0).toFixed(2)} / ${Number(v.horasIfr || 0).toFixed(2)}`,
        margin + 104,
        y + 4.5
      );
      doc.text(
        `${v.combustivelTotal || '-'} / ${v.cargaTotal || '0'}`,
        margin + 146,
        y + 4.5
      );
      doc.text(`${v.pax ?? 0} / ${v.pc ?? 0}`, margin + 178, y + 4.5);
      doc.text(getNaturezaLabel(v.naturezaVoo, true), margin + 194, y + 4.5);

      const crew1 = `${v.funcaoPiloto || 'P1'}: ${v.piloto || '-'} (${v.canac || '-'})`;
      const crew2 = v.segundoTripulanteNome
        ? ` | ${v.segundoTripulanteFuncao || 'P2'}: ${v.segundoTripulanteNome} (${
            v.segundoTripulanteCanac || '-'
          })`
        : '';
      doc.text((crew1 + crew2).slice(0, 56), margin + 214, y + 4.5);

      doc.setFontSize(6.3);
      doc.setTextColor(71, 85, 105);
      const picSig = v.assinaturaPilotoEm
        ? `PIC Assinado: ${formatUtcTimestampBR(v.assinaturaPilotoEm)}`
        : 'PIC: Pendente';
      const opSig = v.assinaturaOperadorEm
        ? `Operador Assinado: ${formatUtcTimestampBR(v.assinaturaOperadorEm)}`
        : 'Operador: Pendente';
      doc.text(`${picSig} · ${opSig}`, margin + 214, y + 8.5);

      doc.setFontSize(6.5);
      doc.setTextColor(51, 65, 85);
      doc.text(wrappedObs, margin + 3, y + 12.2);

      y += rowHeight;
    });
  }

  const blob = doc.output('blob');
  const todayStr = new Date().toISOString().slice(0, 10);
  const fileName = `diario_bordo_${aeronave.matricula}_RBAC91_${todayStr}.pdf`;
  return { blob, fileName };
}
