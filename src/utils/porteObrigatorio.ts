/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AnexoComponente, ComponenteControlado, InspecaoPeriodica, RevisaoLaudo } from '../types';
import { formatDataBR } from '../utils';

export const isImageAnexo = (anexo: { nome: string; dados: string; isImage?: boolean }): boolean =>
  Boolean(
    anexo.isImage ||
      anexo.dados.startsWith('data:image/') ||
      /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(anexo.nome || '')
  );

export const getAnexoDownloadUrl = (anexo: { dados: string }): string =>
  anexo.dados.startsWith('/api/arquivo/')
    ? `${anexo.dados}${anexo.dados.includes('?') ? '&' : '?'}download=1`
    : anexo.dados;

export const isSameAttachmentRef = (a: AnexoComponente, b: AnexoComponente): boolean =>
  a.nome === b.nome &&
  (a.dados === b.dados ||
    (a.dados.startsWith('/api/arquivo/') && b.dados.startsWith('/api/arquivo/')));

export interface PorteAnexoOption {
  key: string;
  anexo: AnexoComponente;
  origem: string;
  sourceType: 'revisao' | 'componente';
  revisaoId?: string;
  revisaoData?: string;
  isLatestRevisao?: boolean;
}

export interface RequiredPorteFile {
  url: string;
  nome: string;
  isImage: boolean;
  itemId: string;
  itemNome: string;
  itemTipo: 'componente' | 'inspecao';
  origem: string;
  anexo: AnexoComponente;
}

export const getDirectComponenteAnexos = (comp: ComponenteControlado): AnexoComponente[] =>
  comp.anexos && comp.anexos.length > 0
    ? comp.anexos
    : comp.nomeAnexo && comp.dadosAnexo
    ? [{ nome: comp.nomeAnexo, dados: comp.dadosAnexo }]
    : [];

export const buildComponentePorteOptions = (
  compId: string | undefined,
  directAnexos: AnexoComponente[],
  revisoesList: RevisaoLaudo[]
): PorteAnexoOption[] => {
  const options: PorteAnexoOption[] = [];

  const linkedRevs = compId
    ? revisoesList
        .filter(
          (r) =>
            r.componenteId === compId ||
            (Array.isArray(r.componentesIds) && r.componentesIds.includes(compId))
        )
        .sort((a, b) => {
          const dateCmp = (b.data || '').localeCompare(a.data || '');
          if (dateCmp !== 0) return dateCmp;
          return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        })
    : [];

  const newestRevWithFiles = linkedRevs.find((r) => {
    const rFiles =
      r.anexos && r.anexos.length > 0
        ? r.anexos
        : r.nomeAnexo && r.dadosAnexo
        ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
        : [];
    return rFiles.length > 0;
  });

  for (const r of linkedRevs) {
    const rFiles: AnexoComponente[] =
      r.anexos && r.anexos.length > 0
        ? r.anexos
        : r.nomeAnexo && r.dadosAnexo
        ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
        : [];
    rFiles.forEach((rf, idx) => {
      const alreadyInOptions = options.some((o) => isSameAttachmentRef(o.anexo, rf));
      if (!alreadyInOptions) {
        options.push({
          key: `rev:${r.id}:${idx}:${rf.nome}`,
          anexo: rf,
          origem: `${r.tipo === 'cva' ? 'CVA' : 'Revisão'} ${formatDataBR(r.data)}${
            r.oficinaExecutante ? ` • ${r.oficinaExecutante}` : ''
          }`,
          sourceType: 'revisao',
          revisaoId: r.id,
          revisaoData: r.data,
          isLatestRevisao: Boolean(newestRevWithFiles && r.id === newestRevWithFiles.id),
        });
      }
    });
  }

  directAnexos.forEach((anexo, idx) => {
    const alreadyInOptions = options.some((o) => isSameAttachmentRef(o.anexo, anexo));
    if (!alreadyInOptions) {
      options.push({
        key: `comp:${idx}:${anexo.nome}`,
        anexo,
        origem: 'Anexo do Componente',
        sourceType: 'componente',
      });
    }
  });

  return options;
};

export const buildInspecaoPorteOptions = (
  inspId: string | undefined,
  revisoesList: RevisaoLaudo[]
): PorteAnexoOption[] => {
  if (!inspId) return [];
  const options: PorteAnexoOption[] = [];

  const linkedRevs = revisoesList
    .filter((r) => Array.isArray(r.inspecoesIds) && r.inspecoesIds.includes(inspId))
    .sort((a, b) => {
      const dateCmp = (b.data || '').localeCompare(a.data || '');
      if (dateCmp !== 0) return dateCmp;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });

  const newestRevWithFiles = linkedRevs.find((r) => {
    const rFiles =
      r.anexos && r.anexos.length > 0
        ? r.anexos
        : r.nomeAnexo && r.dadosAnexo
        ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
        : [];
    return rFiles.length > 0;
  });

  for (const r of linkedRevs) {
    const rFiles: AnexoComponente[] =
      r.anexos && r.anexos.length > 0
        ? r.anexos
        : r.nomeAnexo && r.dadosAnexo
        ? [{ nome: r.nomeAnexo, dados: r.dadosAnexo }]
        : [];
    rFiles.forEach((rf, idx) => {
      const alreadyInOptions = options.some((o) => isSameAttachmentRef(o.anexo, rf));
      if (!alreadyInOptions) {
        options.push({
          key: `rev:${r.id}:${idx}:${rf.nome}`,
          anexo: rf,
          origem: `${r.tipo === 'cva' ? 'CVA' : 'Revisão'} ${formatDataBR(r.data)}${
            r.oficinaExecutante ? ` • ${r.oficinaExecutante}` : ''
          }`,
          sourceType: 'revisao',
          revisaoId: r.id,
          revisaoData: r.data,
          isLatestRevisao: Boolean(newestRevWithFiles && r.id === newestRevWithFiles.id),
        });
      }
    });
  }

  return options;
};

export const getDefaultLatestPorteKeys = (options: PorteAnexoOption[]): string[] => {
  const latestRevKeys = options.filter((o) => o.isLatestRevisao).map((o) => o.key);
  if (latestRevKeys.length > 0) return latestRevKeys;
  return options.map((o) => o.key);
};

export const getSelectedPorteFilesForComponente = (
  comp: ComponenteControlado,
  revisoes: RevisaoLaudo[]
): { allOptions: PorteAnexoOption[]; selectedFiles: PorteAnexoOption[] } => {
  const baseFiles = getDirectComponenteAnexos(comp);
  const allOptions = buildComponentePorteOptions(comp.id, baseFiles, revisoes);
  const selectedFiles = Array.isArray(comp.porteObrigatorioAnexos)
    ? allOptions.filter((opt) => comp.porteObrigatorioAnexos!.includes(opt.key))
    : allOptions;
  return { allOptions, selectedFiles };
};

export const getSelectedPorteFilesForInspecao = (
  insp: InspecaoPeriodica,
  revisoes: RevisaoLaudo[]
): { allOptions: PorteAnexoOption[]; selectedFiles: PorteAnexoOption[] } => {
  const allOptions = buildInspecaoPorteOptions(insp.id, revisoes);
  const selectedFiles = Array.isArray(insp.porteObrigatorioAnexos)
    ? allOptions.filter((opt) => insp.porteObrigatorioAnexos!.includes(opt.key))
    : allOptions;
  return { allOptions, selectedFiles };
};

export const getRequiredPorteFilesForAircraft = (
  componentes: ComponenteControlado[],
  inspecoes: InspecaoPeriodica[],
  revisoes: RevisaoLaudo[]
): RequiredPorteFile[] => {
  const seenUrls = new Set<string>();
  const result: RequiredPorteFile[] = [];

  for (const comp of componentes) {
    if (!comp.porteObrigatorio) continue;
    const { selectedFiles } = getSelectedPorteFilesForComponente(comp, revisoes);
    for (const opt of selectedFiles) {
      const url = opt.anexo?.dados;
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);
      result.push({
        url,
        nome: opt.anexo.nome,
        isImage: isImageAnexo(opt.anexo),
        itemId: comp.id,
        itemNome: comp.nome,
        itemTipo: 'componente',
        origem: opt.origem,
        anexo: opt.anexo,
      });
    }
  }

  for (const insp of inspecoes) {
    if (!insp.porteObrigatorio) continue;
    const { selectedFiles } = getSelectedPorteFilesForInspecao(insp, revisoes);
    for (const opt of selectedFiles) {
      const url = opt.anexo?.dados;
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);
      result.push({
        url,
        nome: opt.anexo.nome,
        isImage: isImageAnexo(opt.anexo),
        itemId: insp.id,
        itemNome: insp.nome,
        itemTipo: 'inspecao',
        origem: opt.origem,
        anexo: opt.anexo,
      });
    }
  }

  return result;
};
