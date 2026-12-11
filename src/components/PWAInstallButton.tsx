import React, { useState } from 'react';
import { Download, Share, PlusSquare, X, Smartphone, MoreVertical } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  label?: string;
  alwaysShowGuideFallback?: boolean;
  fullWidth?: boolean;
}

export function PWAInstallButton({
  label = 'Instalar App',
  alwaysShowGuideFallback = false,
  fullWidth = false,
}: PWAInstallButtonProps) {
  const { canInstallNatively, isInstalled, isIOS, promptInstall } = usePWAInstall();
  const [showGuide, setShowGuide] = useState<'ios' | 'android' | null>(null);

  if (isInstalled) return null;
  if (!canInstallNatively && !isIOS && !alwaysShowGuideFallback) return null;

  const handleClick = async () => {
    if (canInstallNatively) {
      const outcome = await promptInstall();
      if (outcome === 'unavailable') {
        setShowGuide(isIOS ? 'ios' : 'android');
      }
    } else if (isIOS) {
      setShowGuide('ios');
    } else {
      setShowGuide('android');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-[11px] font-bold text-sky-300 transition-all cursor-pointer shadow-sm ${
          fullWidth ? 'w-full py-2.5 text-xs' : ''
        }`}
        title="Instalar o aplicativo no dispositivo"
      >
        <Download className="w-3.5 h-3.5 text-sky-400" />
        <span>{label}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
          onClick={() => setShowGuide(null)}
        >
          <div
            className="w-full max-w-sm bg-slate-900 border border-slate-700/80 rounded-2xl p-6 shadow-2xl space-y-4 text-left"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
                  <Smartphone className="w-4 h-4 text-sky-400" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-white text-sm">
                    {showGuide === 'ios'
                      ? 'Instalar no iPhone / iPad'
                      : 'Instalar no Celular (Android / Chrome)'}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Acesse o Diário e Documentos direto da tela inicial
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(null)}
                className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {showGuide === 'ios' ? (
              <ol className="space-y-3 text-xs text-slate-300 bg-slate-950/60 border border-slate-800 rounded-xl p-4">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono font-bold text-sky-400">1.</span>
                  <span>
                    Toque no botão{' '}
                    <strong className="text-white inline-flex items-center gap-1">
                      Compartilhar <Share className="w-3.5 h-3.5 text-sky-400" />
                    </strong>{' '}
                    na barra do Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono font-bold text-sky-400">2.</span>
                  <span>
                    Role e selecione{' '}
                    <strong className="text-white inline-flex items-center gap-1">
                      Adicionar à Tela de Início{' '}
                      <PlusSquare className="w-3.5 h-3.5 text-sky-400" />
                    </strong>
                    .
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono font-bold text-sky-400">3.</span>
                  <span>
                    Confirme tocando em <strong className="text-white">Adicionar</strong> para
                    usar o aplicativo inclusive offline.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-3 text-xs text-slate-300 bg-slate-950/60 border border-slate-800 rounded-xl p-4">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono font-bold text-sky-400">1.</span>
                  <span>
                    No navegador do celular (Chrome / Edge), toque no menu{' '}
                    <strong className="text-white inline-flex items-center gap-0.5">
                      <MoreVertical className="w-3.5 h-3.5 text-sky-400" /> (3 pontinhos)
                    </strong>{' '}
                    no canto superior direito.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono font-bold text-sky-400">2.</span>
                  <span>
                    Toque em <strong className="text-white">Instalar aplicativo</strong> ou{' '}
                    <strong className="text-white">Adicionar à tela inicial</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono font-bold text-sky-400">3.</span>
                  <span>
                    O ícone do <strong className="text-white">LOGGY Piloto</strong> aparecerá na
                    sua tela inicial e funcionará mesmo sem internet.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(null)}
              className="w-full py-2.5 rounded-xl bg-sky-500 hover:bg-sky-600 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              Entendi
            </button>
          </div>
        </div>
      )}
    </>
  );
}
