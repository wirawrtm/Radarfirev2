import React, { useEffect, useMemo, useState } from "react";
import { MONTH_KEYS } from "../../utils/constants";
import { safeParseFloat } from "../../utils/formatters";
import {
  computeCellEndingStock,
  formatWeekRangeShort,
  getTodayIsoLocal,
  getWeekRangeDayCount,
  getWeekRangesForMonth,
  recalculateWeeksIdle,
  resolveMonthAndWeekFromDate,
  rollupMonthCellFromWeeks,
  sanitizeWeeksMap,
  WEEK_KEYS,
  type FiscalMonthKey,
  type WeekConfigFsDoc,
  type WeeklyOpnameCell,
  type WeekKey,
} from "../../utils/firestoreNormalization";

const FISCAL_MONTH_KEYS: FiscalMonthKey[] = [
  "apr",
  "mei",
  "jun",
  "jul",
  "ags",
  "sep",
  "okt",
  "nov",
  "des",
  "jan",
  "feb",
  "mar",
];

interface EditModalProps {
  isOpen: boolean;
  onClose: () => void;
  item: any;
  onSave: (id: any, newQty: string, updatedFields?: any) => void;
  isSaving: boolean;
  activeWeekConfig?: WeekConfigFsDoc;
  initialMonthKey?: FiscalMonthKey;
  initialWeekKey?: WeekKey;
  initialVisitDate?: string;
}

export const EditModal: React.FC<EditModalProps> = ({
  isOpen,
  onClose,
  item,
  onSave,
  isSaving,
  activeWeekConfig,
  initialMonthKey,
  initialWeekKey,
  initialVisitDate,
}) => {
  const defaultDate = initialVisitDate || getTodayIsoLocal();
  const defaultResolved = useMemo(
    () => resolveMonthAndWeekFromDate(defaultDate, activeWeekConfig),
    [defaultDate, activeWeekConfig],
  );

  const [visitDate, setVisitDate] = useState(defaultDate);
  const [targetMonthKey, setTargetMonthKey] = useState<FiscalMonthKey>(
    initialMonthKey || defaultResolved.monthKey,
  );
  const [selectedWeek, setSelectedWeek] = useState<WeekKey>(
    initialWeekKey || defaultResolved.weekKey,
  );
  const [stockIn, setStockIn] = useState("");
  const [stockOut, setStockOut] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    const nextDate = initialVisitDate || getTodayIsoLocal();
    const resolved = resolveMonthAndWeekFromDate(nextDate, activeWeekConfig);
    setVisitDate(nextDate);
    setTargetMonthKey(initialMonthKey || resolved.monthKey);
    setSelectedWeek(initialWeekKey || resolved.weekKey);
  }, [isOpen, item?.id, initialVisitDate, initialMonthKey, initialWeekKey, activeWeekConfig]);

  useEffect(() => {
    if (!item) {
      setStockIn("");
      setStockOut("");
      return;
    }
    const existingWeeks = sanitizeWeeksMap(item[`weeks_${targetMonthKey}`]);
    const existingWeekCell = existingWeeks?.[selectedWeek];
    if (existingWeekCell) {
      setStockIn(existingWeekCell.in > 0 ? String(existingWeekCell.in) : "");
      setStockOut(existingWeekCell.pog > 0 ? String(existingWeekCell.pog) : "");
    } else if (!existingWeeks && item[`has_${targetMonthKey}`] && item[`upd_${targetMonthKey}`] === "sales") {
      // Legacy monthly-only sales entry without weekly map: show existing monthly delta if editing W1
      if (selectedWeek === "w1") {
        const curIn = safeParseFloat(item[`in_${targetMonthKey}`]);
        const curOut = safeParseFloat(item[`pog_${targetMonthKey}`]);
        setStockIn(curIn > 0 ? String(curIn) : "");
        setStockOut(curOut > 0 ? String(curOut) : "");
      } else {
        setStockIn("");
        setStockOut("");
      }
    } else {
      setStockIn("");
      setStockOut("");
    }
  }, [item, targetMonthKey, selectedWeek]);

  const monthWeekRanges = useMemo(
    () => getWeekRangesForMonth(targetMonthKey, activeWeekConfig),
    [targetMonthKey, activeWeekConfig],
  );

  const priorStockInfo = useMemo(() => {
    if (!item) {
      return { prevLabel: "AWAL", prevVal: 0, monthOpeningStock: 0, priorWeeksPog: 0, priorWeeksIn: 0 };
    }

    // Determine physical stock coming into targetMonthKey from prior fiscal/calendar month
    let monthOpeningLabel = "AWAL";
    let monthOpeningStock = 0;
    let foundPriorMonth = false;
    const curFiscalIdx = FISCAL_MONTH_KEYS.indexOf(targetMonthKey);
    for (let i = curFiscalIdx - 1; i >= 0; i--) {
      const mk = FISCAL_MONTH_KEYS[i];
      if (item[`has_${mk}`]) {
        monthOpeningLabel = mk.toUpperCase();
        monthOpeningStock = safeParseFloat(item[mk]);
        foundPriorMonth = true;
        break;
      }
    }
    if (!foundPriorMonth) {
      monthOpeningLabel = "AWAL";
      monthOpeningStock = 0;
    }

    const legacyIn = safeParseFloat(item[`in_${targetMonthKey}`]);
    const legacyOut = safeParseFloat(item[`pog_${targetMonthKey}`]);
    const hasLegacyMonthlyOnly = Boolean(
      !item[`weeks_${targetMonthKey}`] &&
        item[`has_${targetMonthKey}`] &&
        item[`upd_${targetMonthKey}`] === "sales" &&
        (legacyIn > 0 || legacyOut > 0),
    );

    // Step through earlier weeks within targetMonthKey to find prior week's physical stock & cumulative IN/POG
    const parsedExistingWeeks = sanitizeWeeksMap(item[`weeks_${targetMonthKey}`]);
    const effectivePriorWeeks: Partial<Record<WeekKey, WeeklyOpnameCell>> | undefined =
      parsedExistingWeeks ||
      (hasLegacyMonthlyOnly
        ? {
            w1: {
              in: legacyIn,
              idle: Number((monthOpeningStock - legacyOut).toFixed(4)),
              pog: legacyOut,
              visit_date: monthWeekRanges.w1?.start || getTodayIsoLocal(),
              updated_by: "sales",
            },
          }
        : undefined);
    const curWeekIdx = WEEK_KEYS.indexOf(selectedWeek);
    let priorWeeksPog = 0;
    let priorWeeksIn = 0;
    if (effectivePriorWeeks && curWeekIdx > 0) {
      let running = monthOpeningStock;
      let lastWk: WeekKey | null = null;
      for (let i = 0; i < curWeekIdx; i++) {
        const wk = WEEK_KEYS[i];
        const wCell = effectivePriorWeeks[wk];
        if (wCell) {
          running = computeCellEndingStock(wCell, running, { isWeekly: true });
          priorWeeksPog += safeParseFloat(wCell.pog);
          priorWeeksIn += safeParseFloat(wCell.in);
          lastWk = wk;
        }
      }
      if (lastWk) {
        return {
          prevLabel: `${targetMonthKey.toUpperCase()} · ${lastWk.toUpperCase()}`,
          prevVal: running,
          monthOpeningStock,
          priorWeeksPog: Number(priorWeeksPog.toFixed(4)),
          priorWeeksIn: Number(priorWeeksIn.toFixed(4)),
          hasLegacyPreservedInW1: hasLegacyMonthlyOnly && selectedWeek !== "w1",
        };
      }
    }

    return {
      prevLabel: monthOpeningLabel,
      prevVal: monthOpeningStock,
      monthOpeningStock,
      priorWeeksPog: 0,
      priorWeeksIn: 0,
      hasLegacyPreservedInW1: false,
    };
  }, [item, targetMonthKey, selectedWeek, monthWeekRanges]);

  if (!isOpen) return null;

  const {
    prevLabel,
    prevVal,
    monthOpeningStock,
    priorWeeksPog,
    priorWeeksIn,
    hasLegacyPreservedInW1,
  } = priorStockInfo;
  const activeRange = monthWeekRanges[selectedWeek];
  const activeDaysCount = getWeekRangeDayCount(activeRange);

  const isInvalidIn =
    stockIn.trim() !== "" && (isNaN(Number(stockIn)) || Number(stockIn) < 0);
  const isInvalidOut =
    stockOut.trim() !== "" && (isNaN(Number(stockOut)) || Number(stockOut) < 0);

  const stockInNum =
    stockIn.trim() === "" || isInvalidIn ? 0 : Number(stockIn) || 0;
  const stockOutNum =
    stockOut.trim() === "" || isInvalidOut ? 0 : Number(stockOut) || 0;

  const rawTotalStock = prevVal + stockInNum - stockOutNum;
  const isDeficit = rawTotalStock < 0;
  const calculatedTotalStock = Math.max(0, Number(rawTotalStock.toFixed(4)));
  const carryoverBeforeWeek = Number((monthOpeningStock - priorWeeksPog).toFixed(4));
  const calculatedIdle = Number((carryoverBeforeWeek - stockOutNum).toFixed(4));
  const cumulativeMonthIn = Number((priorWeeksIn + stockInNum).toFixed(4));

  const handleSaveClick = () => {
    if (isSaving || isInvalidIn || isInvalidOut || isDeficit) return;

    const existingWeeks = sanitizeWeeksMap(item?.[`weeks_${targetMonthKey}`]) || {};
    const legacySeed: Partial<Record<WeekKey, WeeklyOpnameCell>> =
      hasLegacyPreservedInW1 && !existingWeeks.w1
        ? {
            w1: {
              in: safeParseFloat(item?.[`in_${targetMonthKey}`]),
              idle: Number(
                (
                  monthOpeningStock - safeParseFloat(item?.[`pog_${targetMonthKey}`])
                ).toFixed(4),
              ),
              pog: safeParseFloat(item?.[`pog_${targetMonthKey}`]),
              visit_date: monthWeekRanges.w1?.start || getTodayIsoLocal(),
              updated_by: "sales",
            },
          }
        : {};
    const weekCell: WeeklyOpnameCell = {
      in: stockInNum,
      idle: calculatedIdle,
      pog: stockOutNum,
      visit_date: visitDate || getTodayIsoLocal(),
      updated_by: "sales",
    };
    const mergedWeeks =
      recalculateWeeksIdle(
        {
          ...legacySeed,
          ...existingWeeks,
          [selectedWeek]: weekCell,
        },
        monthOpeningStock,
      ) ||
      sanitizeWeeksMap({
        ...legacySeed,
        ...existingWeeks,
        [selectedWeek]: weekCell,
      });
    const rolled =
      rollupMonthCellFromWeeks(mergedWeeks, "sales", monthOpeningStock) || {
        in: stockInNum,
        idle: calculatedIdle,
        pog: stockOutNum,
        updated_by: "sales" as const,
        weeks: { [selectedWeek]: weekCell },
      };

    const monthEndingStock = computeCellEndingStock(rolled, monthOpeningStock);

    onSave(item.id, String(monthEndingStock), {
      _targetMonthKey: targetMonthKey,
      _targetWeekKey: selectedWeek,
      [targetMonthKey]: monthEndingStock,
      [`in_${targetMonthKey}`]: rolled.in,
      [`pog_${targetMonthKey}`]: rolled.pog,
      [`idle_raw_${targetMonthKey}`]: rolled.idle,
      [`has_${targetMonthKey}`]: true,
      [`edited_${targetMonthKey}`]: true,
      [`upd_${targetMonthKey}`]: rolled.updated_by,
      [`weeks_${targetMonthKey}`]: rolled.weeks,
    });
  };

  return (
    <div className="fixed inset-0 z-[110] bg-[#181a2c]/50 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-[400px] rounded-[24px] p-6 shadow-2xl border border-[#edecff] animate-in fade-in zoom-in-95 duration-200 my-auto">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="size-11 bg-[#edecff] rounded-full flex items-center justify-center text-primary shrink-0">
            <span className="material-symbols-outlined text-[22px]">
              edit_note
            </span>
          </div>
          <div className="text-right">
            <span className="inline-block px-2.5 py-1 rounded-lg bg-[#f4f2ff] border border-[#dce2ff] text-[10px] font-bold text-primary uppercase tracking-wider">
              {targetMonthKey.toUpperCase()} · {selectedWeek.toUpperCase()}
            </span>
            <p className="text-[10px] text-[#8E94B7] font-semibold mt-0.5">
              {formatWeekRangeShort(activeRange)}
              {activeDaysCount > 0 ? ` (${activeDaysCount} hr)` : ""}
            </p>
          </div>
        </div>

        <h2 className="text-lg font-semibold text-[#181a2c] leading-tight mb-1">
          Edit Stok Mingguan (W1–W4)
        </h2>
        <p className="text-[10px] text-[#8E94B7] font-semibold uppercase tracking-wider mb-4">
          Input Stock In &amp; Stock Out per minggu kunjungan
        </p>

        <div className="space-y-4 mb-6">
          <div className="p-3.5 bg-[#fbf8ff] border border-[#edecff] rounded-2xl space-y-2.5">
            <div className="flex justify-between items-center gap-2">
              <span className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider">
                Hybrid / Varietas
              </span>
              <span
                className="text-xs font-bold text-primary text-right max-w-[190px] truncate"
                title={item?.hybrid}
              >
                {item?.hybrid}
              </span>
            </div>

            <div className="h-px bg-[#edecff]" />

            <div className="flex justify-between items-center">
              <span className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider">
                Nomor Lot
              </span>
              <span className="text-xs font-mono font-bold text-[#181a2c]">
                {item?.lot}
              </span>
            </div>

            <div className="h-px bg-[#edecff]" />

            <div className="flex justify-between items-center">
              <span className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider">
                Stok Sebelumnya ({prevLabel})
              </span>
              <span className="text-xs font-bold text-slate-700">
                {prevVal} Kg
              </span>
            </div>
          </div>

          <div className="px-3.5 py-2.5 rounded-2xl bg-[#fbf8ff] border border-[#edecff] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                calendar_today
              </span>
              <span className="text-xs font-bold text-[#181a2c] truncate">
                Minggu ke-{selectedWeek.replace(/^w/i, "") || "1"} ({selectedWeek.toUpperCase()})
              </span>
              <span className="text-[10px] font-semibold text-[#635b6e] uppercase shrink-0">
                · {targetMonthKey.toUpperCase()}
              </span>
            </div>
            <span className="text-[10px] font-semibold text-primary bg-white border border-[#dce2ff] px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
              {formatWeekRangeShort(activeRange)}
              {activeDaysCount > 0 ? ` · ${activeDaysCount}hr` : ""}
            </span>
          </div>

          {hasLegacyPreservedInW1 && (
            <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[10px] font-medium text-amber-800">
              Data bulanan sebelumnya di {targetMonthKey.toUpperCase()} tetap dipertahankan di W1 agar tidak tertimpa.
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider ml-1 block">
                Stock In (Kg)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={stockIn}
                onChange={(e) => setStockIn(e.target.value)}
                placeholder="0"
                className="w-full h-11 bg-[#fbf8ff] border border-[#edecff] rounded-xl px-4 font-bold text-xs text-[#111] outline-none focus:border-primary transition-all"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider ml-1 block">
                Stock Out (Kg)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={stockOut}
                onChange={(e) => setStockOut(e.target.value)}
                placeholder="0"
                className="w-full h-11 bg-[#fbf8ff] border border-[#edecff] rounded-xl px-4 font-bold text-xs text-[#111] outline-none focus:border-primary transition-all"
                autoFocus
              />
            </div>
          </div>

          <div
            className={`p-3.5 rounded-2xl border space-y-2.5 ${
              isDeficit
                ? "bg-red-50 border-red-200"
                : "bg-[#f4f2ff] border-[#dce2ff]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider block">
                  Idle ({selectedWeek.toUpperCase()})
                </span>
                <span className="text-[10px] font-medium text-[#635b6e] block mt-0.5">
                  Carryover {carryoverBeforeWeek} − Out {stockOutNum} Kg
                </span>
              </div>
              <span
                className={`text-sm font-extrabold shrink-0 ${
                  calculatedIdle > 0
                    ? "text-amber-700"
                    : calculatedIdle < 0
                      ? "text-rose-600"
                      : "text-slate-500"
                }`}
              >
                {calculatedIdle} Kg
              </span>
            </div>

            <div className="h-px bg-[#dce2ff]" />

            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider block">
                  Real Stock ({selectedWeek.toUpperCase()})
                </span>
                <span className="text-[10px] font-medium text-[#635b6e] block mt-0.5">
                  {calculatedIdle < 0
                    ? `Stock In ${cumulativeMonthIn} + Idle (${calculatedIdle}) Kg`
                    : `Stock In ${cumulativeMonthIn} + Idle ${calculatedIdle} Kg`}
                </span>
                {isDeficit && (
                  <span className="text-[10px] font-bold text-red-600 block mt-0.5">
                    Stock Out melebihi stok ({prevVal + stockInNum} Kg)
                  </span>
                )}
              </div>
              <span
                className={`text-base font-extrabold shrink-0 ${
                  isDeficit ? "text-red-600" : "text-primary"
                }`}
              >
                {calculatedTotalStock} Kg
              </span>
            </div>
          </div>
        </div>

        <div className="flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 py-3 text-[#635b6e] font-semibold text-xs uppercase tracking-wider hover:bg-[#f4f2ff] rounded-full transition-colors cursor-pointer"
          >
            Batal
          </button>
          <button
            onClick={handleSaveClick}
            disabled={isSaving || isInvalidIn || isInvalidOut || isDeficit}
            className={`flex-[2] py-3 rounded-full font-semibold text-xs uppercase tracking-wider transition-all ${
              isSaving || isInvalidIn || isInvalidOut || isDeficit
                ? "bg-[#e0e0fa] text-[#8E94B7] cursor-not-allowed"
                : "bg-gradient-to-r from-primary to-cyan-400 text-white shadow-[0_4px_12px_rgba(21,75,226,0.25)] active:scale-[0.98] cursor-pointer"
            }`}
          >
            {isSaving ? "Saving..." : `Simpan ${selectedWeek.toUpperCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
};
