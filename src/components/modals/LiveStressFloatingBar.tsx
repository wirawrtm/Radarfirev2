import React, { useEffect, useState } from "react";
import {
  abortBackgroundBenchmark,
  getLiveStressState,
  stopLiveStress,
  subscribeLiveStress,
  type LiveStressState,
} from "../../utils/liveStress";

interface LiveStressFloatingBarProps {
  onOpenReportModal: () => void;
}

function fmtDetik(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0,00 detik";
  const sec = ms / 1000;
  const digits = sec < 0.05 ? 3 : 2;
  return `${sec.toFixed(digits).replace(".", ",")} detik`;
}

export const LiveStressFloatingBar: React.FC<LiveStressFloatingBarProps> = ({
  onOpenReportModal,
}) => {
  const [stress, setStress] = useState<LiveStressState>(() =>
    getLiveStressState(),
  );
  const [isMinimized, setIsMinimized] = useState(false);

  useEffect(() => {
    return subscribeLiveStress(setStress);
  }, []);

  if (!stress.isActive && !stress.benchmarkRunning) return null;

  if (isMinimized) {
    return (
      <div className="fixed bottom-4 right-4 z-[115] pointer-events-auto">
        <div className="flex items-center gap-2 bg-[#181a2c] text-white border border-amber-400/70 rounded-full px-3.5 py-2 shadow-2xl text-xs">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400 animate-ping shrink-0" />
          <button
            type="button"
            onClick={() => setIsMinimized(false)}
            className="font-bold cursor-pointer hover:text-amber-200 whitespace-nowrap"
          >
            Tekanan {stress.simulatedUsers} User ({fmtDetik(stress.uiLagMs)})
          </button>
          <button
            type="button"
            onClick={() => {
              stopLiveStress();
              abortBackgroundBenchmark();
            }}
            className="ml-1 px-2 py-0.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] cursor-pointer whitespace-nowrap"
          >
            Matikan
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed bottom-4 right-4 z-[115] w-[calc(100vw-2rem)] max-w-sm pointer-events-auto"
      role="region"
      aria-label="Panel Tekanan Website Aktif"
    >
      <div className="bg-white/95 backdrop-blur-md border-2 border-amber-400 rounded-2xl shadow-2xl p-3.5 text-[#181a2c] space-y-2.5">
        {/* Top Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-600" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-[#181a2c] truncate">
                Tekanan {stress.simulatedUsers} Pengguna + Sinyal Jelek Aktif
              </div>
              <div className="text-[11px] text-[#646987]">
                Silakan operasikan website seperti biasa untuk merasakan beratnya.
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIsMinimized(true)}
            title="Kecilkan panel"
            className="p-1 rounded-lg hover:bg-slate-100 text-[#646987] cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[16px]">
              expand_more
            </span>
          </button>
        </div>

        {/* Live Metrics in Detik */}
        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="px-2.5 py-1.5 rounded-lg bg-[#f8f9ff] border border-[#e3e5fb]">
            <div className="text-[#646987] font-medium">Respons Layar</div>
            <div className="font-mono font-bold text-[#181a2c] text-xs mt-0.5">
              {fmtDetik(stress.uiLagMs)}
            </div>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-amber-50/70 border border-amber-200">
            <div className="text-amber-900 font-medium">Jeda Sinyal Jelek</div>
            <div className="font-mono font-bold text-amber-800 text-xs mt-0.5">
              +{stress.signalDelayRangeText}
            </div>
          </div>
        </div>

        {/* Background Benchmark Progress */}
        {stress.benchmarkRunning && stress.benchmarkProgress && (
          <div className="p-2 rounded-lg bg-[#eef2ff] border border-[#cfd8ff] space-y-1">
            <div className="flex items-center justify-between text-[11px] font-bold text-[#154be2] gap-2">
              <span className="truncate">
                {stress.benchmarkProgress.message}
              </span>
              <span className="font-mono shrink-0">
                {stress.benchmarkProgress.stepIndex}/
                {stress.benchmarkProgress.totalSteps}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white overflow-hidden">
              <div
                className="h-full bg-[#154be2] transition-all duration-200"
                style={{ width: `${stress.benchmarkProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {!stress.benchmarkRunning && stress.benchmarkResult && (
          <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 font-medium">
            Pengujian 200 pengguna selesai — Anda tetap bebas mengoperasikan website di tengah tekanan.
          </div>
        )}

        {/* Controls */}
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={onOpenReportModal}
            className="flex-1 h-8 px-2.5 rounded-lg border border-[#d6d8f5] bg-white hover:bg-[#f1f3ff] text-xs font-bold text-[#154be2] inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-[15px]">
              assessment
            </span>
            <span>Lihat Hasil Tes</span>
          </button>
          <button
            type="button"
            onClick={() => {
              stopLiveStress();
              abortBackgroundBenchmark();
            }}
            className="flex-1 h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <span className="material-symbols-outlined text-[15px]">
              stop_circle
            </span>
            <span>Matikan Tekanan</span>
          </button>
        </div>
      </div>
    </div>
  );
};
