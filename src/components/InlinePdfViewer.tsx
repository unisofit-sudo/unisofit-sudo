/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ZoomIn, ZoomOut, RotateCcw, AlertTriangle } from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface InlinePdfViewerProps {
  blob?: Blob | null;
  url?: string | null;
  fileName?: string;
}

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  zoom: number;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  containerWidth,
  zoom,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendering, setRendering] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      setRendering(true);
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const targetCssWidth = Math.max(260, containerWidth - 16);
        const fitScale = targetCssWidth / baseViewport.width;
        const scale = fitScale * zoom;
        const viewport = page.getViewport({ scale });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        });
        await renderTask.promise;
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException') {
          console.warn(`Erro ao renderizar página ${pageNumber}:`, err);
        }
      } finally {
        if (!cancelled) {
          setRendering(false);
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, pageNumber, containerWidth, zoom]);

  return (
    <div className="relative flex flex-col items-center">
      <div className="bg-white rounded-lg shadow-xl overflow-hidden border border-slate-700/40 relative">
        {rendering && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-900/20 text-[11px] font-mono text-slate-600 pointer-events-none">
            Renderizando pág. {pageNumber}...
          </div>
        )}
        <canvas ref={canvasRef} className="block" />
      </div>
      <span className="mt-1 text-[10px] font-mono text-slate-500">
        Página {pageNumber}
      </span>
    </div>
  );
};

export default function InlinePdfViewer({ blob, url, fileName }: InlinePdfViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(360);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [loadingDoc, setLoadingDoc] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      if (el.clientWidth > 0) {
        setContainerWidth(Math.min(el.clientWidth, 920));
      }
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let activeDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setLoadingDoc(true);
    setErrorMsg(null);
    setPdfDoc(null);
    setNumPages(0);
    setZoom(1);

    const load = async () => {
      try {
        if (blob) {
          const buffer = await blob.arrayBuffer();
          if (cancelled) return;
          loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
        } else if (url) {
          loadingTask = pdfjsLib.getDocument({ url });
        } else {
          throw new Error('Documento vazio ou indisponível.');
        }

        const doc = await loadingTask.promise;
        if (cancelled) {
          await doc.cleanup();
          await loadingTask.destroy();
          return;
        }
        activeDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
      } catch (err: any) {
        if (!cancelled) {
          console.warn('Falha ao carregar PDF inline:', err);
          setErrorMsg(
            err?.message ||
              `Não foi possível exibir "${fileName || 'o documento'}" inline.`
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingDoc(false);
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      if (activeDoc) {
        void activeDoc.cleanup();
      }
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [blob, url, fileName]);

  return (
    <div className="w-full h-full flex flex-col bg-slate-950 rounded-xl overflow-hidden">
      {/* Barra de controles de página e zoom */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-900/90 border-b border-slate-800 flex-shrink-0">
        <span className="text-[11px] font-mono text-slate-300">
          {loadingDoc
            ? 'Abrindo PDF...'
            : numPages > 0
            ? `${numPages} ${numPages === 1 ? 'página' : 'páginas'}`
            : 'PDF'}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
            disabled={zoom <= 0.75 || !pdfDoc}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
            title="Diminuir zoom"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-mono font-bold text-slate-300 min-w-[42px] text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
            disabled={zoom >= 2.5 || !pdfDoc}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
            title="Aumentar zoom"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          {zoom !== 1 && (
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title="Ajustar à tela"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Área rolável com as páginas renderizadas */}
      <div
        ref={containerRef}
        className="flex-1 overflow-auto p-2 sm:p-4 flex flex-col items-center gap-4"
      >
        {loadingDoc ? (
          <div className="py-16 text-xs font-mono text-slate-400">
            Renderizando documento...
          </div>
        ) : errorMsg ? (
          <div className="w-full max-w-md my-auto bg-slate-900 border border-amber-500/35 rounded-2xl p-5 text-center space-y-3">
            <AlertTriangle className="w-7 h-7 text-amber-400 mx-auto" />
            <p className="text-xs text-amber-200 leading-relaxed">{errorMsg}</p>
            {url && (
              <p className="text-[11px] text-slate-400">
                Use os botões <strong className="text-white">Tela Cheia</strong> ou{' '}
                <strong className="text-white">Baixar</strong> acima.
              </p>
            )}
          </div>
        ) : (
          pdfDoc &&
          Array.from({ length: numPages }, (_, idx) => (
            <PdfPageCanvas
              key={`pdf-page-${idx + 1}`}
              pdfDoc={pdfDoc}
              pageNumber={idx + 1}
              containerWidth={containerWidth}
              zoom={zoom}
            />
          ))
        )}
      </div>
    </div>
  );
}
