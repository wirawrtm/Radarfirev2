import React, { useEffect, useMemo, useState } from "react";
import { MONTH_KEYS } from "../../utils/constants";
import { safeParseFloat } from "../../utils/formatters";
import {
  formatWeekRangeShort,
  getTodayIsoLocal,
  getWeekRangeDayCount,
  getWeekRangesForMonth,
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
    let prevLabel = "";
    let prevVal = 0;

    if (!item) {
      return { prevLabel: "AWAL", prevVal: 0 };
    }

    // 1. Check earlier weeks within the same month first
    const existingWeeks = sanitizeWeeksMap(item[`weeks_${targetMonthKey}`]);
    const curWeekIdx = WEEK_KEYS.indexOf(selectedWeek);
    if (existingWeeks && curWeekIdx > 0) {
      for (let i = curWeekIdx - 1; i >= 0; i--) {
        const wk = WEEK_KEYS[i];
        const wCell = existingWeeks[wk];
        if (wCell) {
          return {
            prevLabel: `${targetMonthKey.toUpperCase()} · ${wk.toUpperCase()}`,
            prevVal: safeParseFloat(wCell.idle),
          };
        }
      }
    }

    // 2. Fallback to latest populated prior fiscal month
    const curFiscalIdx = FISCAL_MONTH_KEYS.indexOf(targetMonthKey);
    for (let i = curFiscalIdx - 1; i >= 0; i--) {
      const mk = FISCAL_MONTH_KEYS[i];
      if (item[`has_${mk}`]) {
        return {
          prevLabel: mk.toUpperCase(),
          prevVal: safeParseFloat(item[mk]),
        };
      }
    }

    // 3. Fallback to previous calendar month field
    const calIdx = MONTH_KEYS.indexOf(targetMonthKey);
    const fallbackPrevIdx = calIdx <= 0 ? 11 : calIdx - 1;
    const fallbackPrevKey = MONTH_KEYS[fallbackPrevIdx];
    prevLabel = fallbackPrevKey.toUpperCase();
    if (item[fallbackPrevKey] !== undefined) {
      prevVal = safeParseFloat(item[fallbackPrevKey]);
    }
    return { prevLabel, prevVal };
  }, [item, targetMonthKey, selectedWeek]);

  if (!isOpen) return null;

  const { prevLabel, prevVal } = priorStockInfo;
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

  const rawIdleOnly = prevVal - stockOutNum;
  const calculatedIdle = Math.max(0, Number(rawIdleOnly.toFixed(4)));
  const rawTotalStock = prevVal + stockInNum - stockOutNum;
  const isDeficit = rawTotalStock < 0;
  const calculatedTotalStock = Math.max(0, Number(rawTotalStock.toFixed(4)));

  const handleDateChange = (nextDate: string) => {
    setVisitDate(nextDate);
    const resolved = resolveMonthAndWeekFromDate(nextDate, activeWeekConfig);
    setTargetMonthKey(resolved.monthKey);
    setSelectedWeek(resolved.weekKey);
  };

  const handleSaveClick = () => {
    if (isSaving || isInvalidIn || isInvalidOut || isDeficit) return;

    const existingWeeks = sanitizeWeeksMap(item?.[`weeks_${targetMonthKey}`]) || {};
    const weekCell: WeeklyOpnameCell = {
      in: stockInNum,
      idle: calculatedTotalStock,
      pog: stockOutNum,
      visit_date: visitDate || getTodayIsoLocal(),
      updated_by: "sales",
    };
    const mergedWeeks = sanitizeWeeksMap({
      ...existingWeeks,
      [selectedWeek]: weekCell,
    });
    const rolled =
      rollupMonthCellFromWeeks(mergedWeeks, "sales") || {
        in: stockInNum,
        idle: calculatedTotalStock,
        pog: stockOutNum,
        updated_by: "sales" as const,
        weeks: { [selectedWeek]: weekCell },
      };

    onSave(item.id, String(rolled.idle), {
      _targetMonthKey: targetMonthKey,
      _targetWeekKey: selectedWeek,
      [targetMonthKey]: rolled.idle,
      [`in_${targetMonthKey}`]: rolled.in,
      [`pog_${targetMonthKey}`]: rolled.pog,
      [`idle_${targetMonthKey}`]: rolled.idle,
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

          {/* Pilih Minggu Target (W1-W4) & Tanggal Kunjungan */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider ml-1">
                Target Minggu ({targetMonthKey.toUpperCase()})
              </label>
              <input
                type="date"
                value={visitDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="h-7 bg-[#fbf8ff] border border-[#edecff] rounded-lg px-2 text-[10px] font-bold text-[#181a2c] outline-none focus:border-primary"
                aria-label="Tanggal Kunjungan"
              />
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {WEEK_KEYS.map((wk) => {
                const isSelected = selectedWeek === wk;
                const hasExisting = Boolean(item?.[`weeks_${targetMonthKey}`]?.[wk]);
                const rangeStr = formatWeekRangeShort(monthWeekRanges[wk]);
                return (
                  <button
                    key={wk}
                    type="button"
                    onClick={() => setSelectedWeek(wk)}
                    title={rangeStr}
                    className={`py-1.5 px-1.5 rounded-xl border text-center transition-all cursor-pointer ${
                      isSelected
                        ? "bg-primary text-white border-primary shadow-sm"
                        : hasExisting
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100"
                          : "bg-[#fbf8ff] border-[#edecff] text-[#434655] hover:bg-[#f4f2ff]"
                    }`}
                  >
                    <span className="block text-[10px] font-extrabold uppercase leading-none">
                      {wk.toUpperCase()}
                    </span>
                    <span
                      className={`block text-[8.5px] mt-0.5 truncate ${
                        isSelected ? "text-white/85" : "text-[#8E94B7]"
                      }`}
                    >
                      {rangeStr}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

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
                  {prevVal} − {stockOutNum} Kg
                </span>
              </div>
              <span
                className={`text-sm font-extrabold shrink-0 ${
                  rawIdleOnly < 0 ? "text-amber-600" : "text-slate-700"
                }`}
              >
                {calculatedIdle} Kg
              </span>
            </div>

            <div className="h-px bg-[#dce2ff]" />

            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-[10px] text-[#8E94B7] font-bold uppercase tracking-wider block">
                  Saldo Akhir ({selectedWeek.toUpperCase()})
                </span>
                <span className="text-[10px] font-medium text-[#635b6e] block mt-0.5">
                  {prevVal} + {stockInNum} − {stockOutNum} Kg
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
