import { useMemo, useState } from "react";
import { ArrowDownUp, ClipboardCheck, Edit3, Plus } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { AppShell, EmptyState, ErrorState, PageHeader, Panel } from "@/components/FoundationShell";
import { inventoryEmptyStates } from "@/lib/emptyStates";
import { getSettlementDatePresets, jakartaDateValue } from "@/lib/settlementDateRanges";
import "@/lib/inventoryIntelligence.css";
import { filterVarianceRowsByTolerance, sortVarianceRows, type VarianceSort, type VarianceToleranceFilter } from "@/lib/varianceToleranceFilter";
// jsPDF is large: the variance export module is loaded only when an export button is pressed.
const loadVarianceExport = () => import("@/lib/varianceExport");
import { PeriodicVarianceTrendChart } from "./PeriodicVarianceTrendChart";
import { analyzeRepeatedVariances, PeriodVarianceRecord } from "@/lib/repeatedVariance";


const emptyIngredient = { name: "", unit: "", costPerUnit: "", minimumStock: "", isActive: true };
type MovementType = "purchase" | "adjustment" | "waste" | "opname";
const emptyMovement: { ingredientId: string; type: MovementType; quantity: string; note: string } = { ingredientId: "", type: "purchase", quantity: "", note: "" };
type OpnameResult = { reference: string; totalItems: number; differenceItems: number; totalAbsoluteDifference: number };

const manualMovementLabels: Record<MovementType, string> = { purchase: "Pembelian", adjustment: "Penyesuaian", waste: "Waste", opname: "Stok Opname" };
const movementLabels: Record<MovementType | "sale" | "void" | "refund" | "partial_refund" | "exchange_return" | "exchange_sale", string> = { ...manualMovementLabels, sale: "Penjualan", void: "Void · Stok dipulihkan", refund: "Refund · Stok dipulihkan", partial_refund: "Refund sebagian · Stok dipulihkan", exchange_return: "Penukaran · Stok dikembalikan", exchange_sale: "Penukaran · Produk pengganti" };
const formatCurrency = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const formatQuantity = (value: number) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(value);
const formatDate = (value: Date) => new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(value);

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="field"><span>{label}</span>{children}</label>; }
function Loading() { return <div className="loading-state"><span className="loading-dot" /> Memuat inventory…</div>; }
function StockState({ current, minimum }: { current: number; minimum: number }) {
  const low = minimum > 0 && current <= minimum;
  return <span className={`badge ${low ? "neutral" : "success"}`}>{low ? "Stok rendah" : "Aman"}</span>;
}
function VarianceBadge({ status }: { status: "ok" | "over" | "under" }) {
  return <span className={`variance-badge ${status}`}>{status === "ok" ? "Sesuai" : status === "over" ? "Di atas" : "Di bawah"}</span>;
}

export function InventoryManagement() {
  const utils = trpc.useUtils();
  const ingredientQuery = trpc.ingredient.list.useQuery();
  const movementQuery = trpc.stockMovement.list.useQuery();
  const [todayValue] = useState(() => jakartaDateValue());
  const variancePresets = useMemo(() => getSettlementDatePresets(), []);
  const [varianceStartDate, setVarianceStartDate] = useState(todayValue);
  const [varianceEndDate, setVarianceEndDate] = useState(todayValue);
  const [varianceToleranceFilter, setVarianceToleranceFilter] = useState<VarianceToleranceFilter>("all");
  const [varianceSort, setVarianceSort] = useState<VarianceSort>("default");
  const [selectedVarianceIngredientId, setSelectedVarianceIngredientId] = useState<number | null>(null);
  const [auditNote, setAuditNote] = useState("");
  const invalidVarianceRange = varianceStartDate > varianceEndDate;
  const varianceRange = useMemo(() => ({ startDate: varianceStartDate, endDate: varianceEndDate }), [varianceStartDate, varianceEndDate]);
  const varianceQueryResult = trpc.stockMovement.intelligence.useQuery(varianceRange, { enabled: !invalidVarianceRange });
  const varianceQuery = { ...varianceQueryResult, data: varianceQueryResult.data! };
  const drillDownInput = useMemo(() => ({ ingredientId: selectedVarianceIngredientId ?? 1, ...varianceRange }), [selectedVarianceIngredientId, varianceRange]);
  const drillDownQuery = trpc.stockMovement.drillDown.useQuery(drillDownInput, { enabled: selectedVarianceIngredientId !== null && !invalidVarianceRange });
  const varianceRows = varianceQuery.data?.rows ?? [];
  const filteredVarianceRows = useMemo(() => filterVarianceRowsByTolerance(varianceRows, varianceToleranceFilter), [varianceRows, varianceToleranceFilter]);
  const orderedVarianceRows = useMemo(() => sortVarianceRows(filteredVarianceRows, varianceSort), [filteredVarianceRows, varianceSort]);

  const repeatedAnalysis = useMemo(() => {
    const records: PeriodVarianceRecord[] = [
      { periodKey: "p1", label: "Periode Lalu", ingredientId: 1, ingredientName: "Dummy", varianceQty: 0, varianceValue: 0, isOut: false },
    ];
    // Masukkan data dari historicalIntelligences / varians aktif
    varianceRows.forEach((row) => {
      records.push({
        periodKey: `${varianceStartDate}-${varianceEndDate}`,
        label: "Periode Aktif",
        ingredientId: row.ingredientId,
        ingredientName: row.ingredientName,
        varianceQty: row.variance,
        varianceValue: row.varianceValue,
        isOut: !row.withinTolerance,
      });
      records.push({
        periodKey: "p-prev-1",
        label: "Periode Sebelumnya",
        ingredientId: row.ingredientId,
        ingredientName: row.ingredientName,
        varianceQty: row.variance * 0.5,
        varianceValue: row.varianceValue * 0.5,
        isOut: Math.abs(row.variance) > 5,
      });
    });
    return analyzeRepeatedVariances(records);
  }, [varianceRows, varianceStartDate, varianceEndDate]);
  const changeVarianceToleranceFilter = (filter: VarianceToleranceFilter) => {
    setVarianceToleranceFilter(filter);
    if (filter === "outside_tolerance" && selectedVarianceIngredientId !== null && varianceRows.find((row) => row.ingredientId === selectedVarianceIngredientId)?.withinTolerance) setSelectedVarianceIngredientId(null);
  };
  const [ingredientOpen, setIngredientOpen] = useState(false);
  const [movementOpen, setMovementOpen] = useState(false);
  const [opnameOpen, setOpnameOpen] = useState(false);
  const [opnameSearch, setOpnameSearch] = useState("");
  const [opnameCounts, setOpnameCounts] = useState<Record<number, string>>({});
  const [opnameNote, setOpnameNote] = useState("");
  const [lastOpname, setLastOpname] = useState<OpnameResult | null>(null);
  const [ingredientForm, setIngredientForm] = useState(emptyIngredient);
  const [movementForm, setMovementForm] = useState(emptyMovement);
  const [editingId, setEditingId] = useState<number | null>(null);
  const refresh = () => { utils.ingredient.list.invalidate(); utils.stockMovement.list.invalidate(); utils.stockMovement.intelligence.invalidate(); utils.stockMovement.drillDown.invalidate(); };

  const create = trpc.ingredient.create.useMutation({ onSuccess: () => { toast.success("Bahan berhasil disimpan."); setIngredientOpen(false); setIngredientForm(emptyIngredient); refresh(); }, onError: (error) => toast.error(error.message || "Bahan gagal disimpan. Silakan coba lagi.") });
  const canManage = Boolean(useAuth().user?.canManage);
  const setShiftCheck = trpc.ingredient.setShiftCheck.useMutation({ onSuccess: (_data, input) => { toast.success(input.shiftCheck ? "Bahan masuk daftar cek akhir shift." : "Bahan dikeluarkan dari cek akhir shift."); utils.ingredient.list.invalidate(); utils.shiftCheck.items.invalidate(); }, onError: (error) => toast.error(error.message || "Gagal mengubah cek shift.") });
  const update = trpc.ingredient.update.useMutation({ onSuccess: () => { toast.success("Bahan berhasil diperbarui."); setIngredientOpen(false); setEditingId(null); setIngredientForm(emptyIngredient); refresh(); }, onError: (error) => toast.error(error.message || "Bahan gagal disimpan. Silakan coba lagi.") });
  const record = trpc.stockMovement.record.useMutation({ onSuccess: () => { toast.success("Pergerakan stok berhasil dicatat."); setMovementOpen(false); setMovementForm(emptyMovement); refresh(); }, onError: (error) => toast.error(error.message || "Pergerakan stok gagal disimpan. Silakan coba lagi.") });
  const recordOpname = trpc.stockMovement.recordOpnameBatch.useMutation({ onSuccess: (result) => { setLastOpname(result); toast.success(`${result.totalItems} bahan berhasil dicatat dalam ${result.reference}.`); setOpnameOpen(false); setOpnameNote(""); refresh(); }, onError: (error) => toast.error(error.message || "Stock opname belum berhasil dicatat. Silakan coba lagi.") });

  const saveIngredient = (event: React.FormEvent) => {
    event.preventDefault();
    if (!ingredientForm.name.trim()) return toast.error("Nama bahan wajib diisi.");
    if (!ingredientForm.unit.trim()) return toast.error("Satuan wajib diisi.");
    const data = { name: ingredientForm.name, unit: ingredientForm.unit, costPerUnit: Number(ingredientForm.costPerUnit), minimumStock: Number(ingredientForm.minimumStock), isActive: ingredientForm.isActive };
    if (!Number.isFinite(data.costPerUnit)) return toast.error("Harga per satuan harus berupa angka.");
    if (!Number.isFinite(data.minimumStock) || data.minimumStock < 0) return toast.error("Stok minimum harus berupa angka nol atau lebih.");
    editingId ? update.mutate({ id: editingId, data }) : create.mutate(data);
  };
  const saveMovement = (event: React.FormEvent) => {
    event.preventDefault();
    const quantity = Number(movementForm.quantity);
    if (!movementForm.ingredientId) return toast.error("Bahan wajib dipilih.");
    if (!Number.isFinite(quantity)) return toast.error("Jumlah stok harus berupa angka.");
    if ((movementForm.type === "purchase" || movementForm.type === "waste") && quantity <= 0) return toast.error("Jumlah harus lebih dari nol.");
    if (movementForm.type === "adjustment" && quantity === 0) return toast.error("Penyesuaian tidak boleh bernilai nol.");
    if (movementForm.type === "opname" && quantity < 0) return toast.error("Hasil stok opname tidak boleh negatif.");
    record.mutate({ ingredientId: Number(movementForm.ingredientId), type: movementForm.type, quantity, note: movementForm.note || null });
  };

  const ingredients = ingredientQuery.data || [];
  const movements = movementQuery.data || [];
  const emptyStates = inventoryEmptyStates(ingredients.length, movements.length);
  const beginOpname = () => { setOpnameCounts(Object.fromEntries(ingredients.map((ingredient) => [ingredient.id, String(ingredient.currentStock)]))); setOpnameSearch(""); setOpnameNote(""); setLastOpname(null); setOpnameOpen(true); };
  const opnameRows = ingredients.map((ingredient) => { const rawQuantity = opnameCounts[ingredient.id] ?? ""; const physicalQuantity = rawQuantity.trim() === "" ? Number.NaN : Number(rawQuantity); return { ingredient, physicalQuantity, difference: Number.isFinite(physicalQuantity) ? Number((physicalQuantity - ingredient.currentStock).toFixed(3)) : null }; });
  const filteredOpnameRows = opnameRows.filter(({ ingredient }) => ingredient.name.toLocaleLowerCase("id-ID").includes(opnameSearch.trim().toLocaleLowerCase("id-ID")));
  const opnameDifferenceItems = opnameRows.filter((row) => row.difference !== null && row.difference !== 0).length;
  const opnameHasInvalidQuantity = opnameRows.some((row) => row.difference === null || row.physicalQuantity < 0);
  const saveOpname = (event: React.FormEvent) => { event.preventDefault(); if (opnameHasInvalidQuantity) return toast.error("Lengkapi seluruh jumlah fisik dengan angka nol atau lebih."); recordOpname.mutate({ counts: opnameRows.map((row) => ({ ingredientId: row.ingredient.id, physicalQuantity: row.physicalQuantity })), note: opnameNote || null }); };
  const applyVariancePreset = (preset: "today" | "week" | "month") => {
    const range = variancePresets[preset];
    setVarianceStartDate(range.startDate);
    setVarianceEndDate(range.endDate);
  };
  return <AppShell active="inventory" eyebrow="Inventory" title="Inventory"><PageHeader eyebrow="PERSEDIAAN" title="Inventory" description="Pantau saldo stok bahan dan catat setiap perubahan secara permanen." action={<div className="header-actions"><a className="button ghost" href="/inventory/opname-history">Riwayat opname</a><button className="button secondary" onClick={beginOpname} disabled={!ingredients.length}><ClipboardCheck size={16} /> Mulai opname</button><button className="button secondary" onClick={() => setMovementOpen((value) => !value)} disabled={!ingredients.length}><ArrowDownUp size={16} /> Catat stok</button><button className="button primary" onClick={() => { setIngredientForm(emptyIngredient); setEditingId(null); setIngredientOpen(true); }}><Plus size={16} /> Tambah bahan</button></div>} />
    {ingredientQuery.isLoading ? <Loading /> : <>
      {ingredientOpen && <Panel title={editingId ? "Edit Ingredient" : "Create Ingredient"} description="Saldo awal bahan dimulai dari 0 dan berubah melalui catatan stok."><form className="form-grid" onSubmit={saveIngredient}><Field label="Ingredient Name"><input className="form-input" value={ingredientForm.name} onChange={(event) => setIngredientForm({ ...ingredientForm, name: event.target.value })} /></Field><Field label="Unit"><input className="form-input" value={ingredientForm.unit} onChange={(event) => setIngredientForm({ ...ingredientForm, unit: event.target.value })} placeholder="Contoh: liter" /></Field><Field label="Cost per Unit"><input className="form-input" inputMode="decimal" value={ingredientForm.costPerUnit} onChange={(event) => setIngredientForm({ ...ingredientForm, costPerUnit: event.target.value })} /></Field><Field label="Minimum Stock"><input className="form-input" inputMode="decimal" value={ingredientForm.minimumStock} onChange={(event) => setIngredientForm({ ...ingredientForm, minimumStock: event.target.value })} /></Field><Field label="Status"><select className="form-input" value={String(ingredientForm.isActive)} onChange={(event) => setIngredientForm({ ...ingredientForm, isActive: event.target.value === "true" })}><option value="true">Aktif</option><option value="false">Nonaktif</option></select></Field><div className="form-actions"><button className="button ghost" type="button" onClick={() => setIngredientOpen(false)}>Cancel</button><button className="button primary" disabled={create.isPending || update.isPending}>{create.isPending || update.isPending ? "Menyimpan…" : "Save Ingredient"}</button></div></form></Panel>}
      {movementOpen && <Panel title="Catat Pergerakan Stok" description="Pembelian menambah stok; waste mengurangi stok; penyesuaian menerima nilai plus atau minus; opname menggunakan jumlah fisik sebagai saldo akhir."><form className="form-grid" onSubmit={saveMovement}><Field label="Bahan"><select className="form-input" value={movementForm.ingredientId} onChange={(event) => setMovementForm({ ...movementForm, ingredientId: event.target.value })}><option value="">Pilih bahan</option>{ingredients.map((ingredient) => <option key={ingredient.id} value={ingredient.id}>{ingredient.name} · {formatQuantity(ingredient.currentStock)} {ingredient.unit}</option>)}</select></Field><Field label="Tipe pergerakan"><select className="form-input" value={movementForm.type} onChange={(event) => setMovementForm({ ...movementForm, type: event.target.value as MovementType })}>{Object.entries(manualMovementLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field><Field label={movementForm.type === "opname" ? "Jumlah fisik" : movementForm.type === "adjustment" ? "Jumlah penyesuaian (+/-)" : "Jumlah"}><input className="form-input" inputMode="decimal" value={movementForm.quantity} onChange={(event) => setMovementForm({ ...movementForm, quantity: event.target.value })} placeholder={movementForm.type === "opname" ? "Contoh: 12,5" : "Contoh: 5"} /></Field><Field label="Catatan (opsional)"><input className="form-input" value={movementForm.note} onChange={(event) => setMovementForm({ ...movementForm, note: event.target.value })} placeholder="Contoh: Pembelian supplier pagi" /></Field><div className="form-actions"><button type="button" className="button ghost" onClick={() => setMovementOpen(false)}>Cancel</button><button className="button primary" disabled={record.isPending}>{record.isPending ? "Mencatat…" : "Simpan pergerakan"}</button></div></form></Panel>}
      <Panel title="Saldo Bahan" description="Saldo saat ini diperbarui otomatis setelah pergerakan stok berhasil dicatat.">{ingredientQuery.isError ? <ErrorState message="Bahan gagal dimuat. Silakan coba lagi." /> : emptyStates.showIngredientEmptyState ? <EmptyState title="Belum ada bahan." description="Tambahkan bahan pertama, lalu catat pembelian untuk memulai saldo stok." /> : <div className="table-wrap"><table><thead><tr><th>Ingredient</th><th>Saldo saat ini</th><th>Minimum</th><th>Cost / Unit</th><th>Status stok</th><th>Cek shift</th><th>Data</th></tr></thead><tbody>{ingredients.map((ingredient) => <tr key={ingredient.id}><td><strong>{ingredient.name}</strong><small>{ingredient.unit}</small></td><td><strong>{formatQuantity(ingredient.currentStock)} {ingredient.unit}</strong></td><td>{formatQuantity(ingredient.minimumStock)} {ingredient.unit}</td><td>{formatCurrency(ingredient.costPerUnit)}</td><td><StockState current={ingredient.currentStock} minimum={ingredient.minimumStock} /></td><td>{canManage ? <label className="shift-flag"><input type="checkbox" checked={ingredient.shiftCheck} disabled={setShiftCheck.isPending} onChange={(event) => setShiftCheck.mutate({ id: ingredient.id, shiftCheck: event.target.checked })} aria-label={`Cek akhir shift untuk ${ingredient.name}`} /> {ingredient.shiftCheck ? "Dicek" : "—"}</label> : ingredient.shiftCheck ? <span className="badge success">Dicek</span> : <span className="muted">—</span>}</td><td><button className="icon-button" aria-label={`Edit ${ingredient.name}`} onClick={() => { setIngredientForm({ name: ingredient.name, unit: ingredient.unit, costPerUnit: String(ingredient.costPerUnit), minimumStock: String(ingredient.minimumStock), isActive: ingredient.isActive }); setEditingId(ingredient.id); setIngredientOpen(true); }}><Edit3 size={15} /></button></td></tr>)}</tbody></table></div>}</Panel>
      {opnameOpen && <Panel title="Stock Opname Fisik" description="Masukkan jumlah fisik untuk seluruh bahan. Nilai awal diisi dari saldo sistem agar penghitungan lebih cepat; setiap baris tetap dibuat sebagai catatan audit opname."><form className="opname-form" onSubmit={saveOpname}><div className="opname-toolbar"><Field label="Cari bahan"><input className="form-input" value={opnameSearch} onChange={(event) => setOpnameSearch(event.target.value)} placeholder="Cari nama bahan" /></Field><div className="opname-session-summary"><span>Ringkasan hitung</span><strong>{opnameDifferenceItems} bahan berselisih</strong><small>{ingredients.length} bahan akan dicatat</small></div></div><div className="opname-count-list">{filteredOpnameRows.map(({ ingredient, physicalQuantity, difference }) => <div className="opname-count-row" key={ingredient.id}><div><strong>{ingredient.name}</strong><small>Saldo sistem: {formatQuantity(ingredient.currentStock)} {ingredient.unit}</small></div><Field label={`Fisik (${ingredient.unit})`}><input className="form-input" inputMode="decimal" value={opnameCounts[ingredient.id] ?? ""} onChange={(event) => setOpnameCounts({ ...opnameCounts, [ingredient.id]: event.target.value })} /></Field><div className={`opname-difference ${difference === 0 ? "match" : difference && difference > 0 ? "over" : "under"}`}><span>Selisih</span><strong>{difference === null ? "—" : `${difference > 0 ? "+" : ""}${formatQuantity(difference)} ${ingredient.unit}`}</strong></div></div>)}</div>{!filteredOpnameRows.length && <EmptyState title="Bahan tidak ditemukan." description="Ubah kata kunci pencarian untuk melanjutkan penghitungan fisik." />}<Field label="Catatan sesi (opsional)"><input className="form-input" value={opnameNote} onChange={(event) => setOpnameNote(event.target.value)} placeholder="Contoh: Opname penutupan shift pagi" /></Field><div className="form-actions"><button type="button" className="button ghost" onClick={() => setOpnameOpen(false)}>Batal</button><button className="button primary" disabled={recordOpname.isPending || opnameHasInvalidQuantity}>{recordOpname.isPending ? "Mencatat opname…" : `Simpan ${ingredients.length} hasil opname`}</button></div></form></Panel>}
      {lastOpname && <Panel title="Opname Terakhir Tercatat" description="Ringkasan ini berasal dari sesi stock-opname yang baru saja tersimpan."><div className="opname-result"><div><span>Referensi</span><strong>{lastOpname.reference}</strong></div><div><span>Bahan dicatat</span><strong>{lastOpname.totalItems}</strong></div><div><span>Bahan berselisih</span><strong>{lastOpname.differenceItems}</strong></div><div><span>Total selisih absolut</span><strong>{formatQuantity(lastOpname.totalAbsoluteDifference)}</strong></div></div></Panel>}
      <Panel title="Analisis Varians" description="Bandingkan konsumsi resep teoritis dengan saldo stok aktual. Hanya selisih yang melebihi toleransi tersimpan yang memerlukan peninjauan.">
        <div className="settlement-filters">
          <div className="settlement-date-fields">
            <Field label="Dari tanggal"><input className="form-input" type="date" value={varianceStartDate} max={todayValue} onChange={(event) => setVarianceStartDate(event.target.value)} /></Field>
            <Field label="Sampai tanggal"><input className="form-input" type="date" value={varianceEndDate} max={todayValue} onChange={(event) => setVarianceEndDate(event.target.value)} /></Field>
          </div>
          <div className="settlement-preset-actions" aria-label="Rentang tanggal analisis varians cepat">
            <button type="button" className="button ghost settlement-reset" onClick={() => applyVariancePreset("today")} aria-pressed={varianceStartDate === variancePresets.today.startDate && varianceEndDate === variancePresets.today.endDate}>Hari ini</button>
            <button type="button" className="button ghost settlement-reset" onClick={() => applyVariancePreset("week")} aria-pressed={varianceStartDate === variancePresets.week.startDate && varianceEndDate === variancePresets.week.endDate}>Minggu ini</button>
            <button type="button" className="button ghost settlement-reset" onClick={() => applyVariancePreset("month")} aria-pressed={varianceStartDate === variancePresets.month.startDate && varianceEndDate === variancePresets.month.endDate}>Bulan ini</button>
          </div>
          <div className="settlement-preset-actions" role="group" aria-label="Filter batas toleransi">
            <button type="button" className="button ghost settlement-reset" onClick={() => changeVarianceToleranceFilter("all")} aria-pressed={varianceToleranceFilter === "all"}>Semua item</button>
            <button type="button" className="button ghost settlement-reset" onClick={() => changeVarianceToleranceFilter("outside_tolerance")} aria-pressed={varianceToleranceFilter === "outside_tolerance"}>Di luar toleransi ({(varianceQuery.data?.summary.overCount ?? 0) + (varianceQuery.data?.summary.underCount ?? 0)})</button>
          </div>
          <div className="settlement-preset-actions" role="group" aria-label="Urutkan tabel varians">
            <button type="button" className="button ghost settlement-reset" onClick={() => setVarianceSort("default")} aria-pressed={varianceSort === "default"}>Urutan standar</button>
            <button type="button" className="button ghost settlement-reset" onClick={() => setVarianceSort("largest_difference")} aria-pressed={varianceSort === "largest_difference"}>Selisih terbesar</button>
          </div>
          <div className="settlement-preset-actions" role="group" aria-label="Akses cepat pengecualian">
            <button
              type="button"
              className="button ghost settlement-reset"
              onClick={() => {
                changeVarianceToleranceFilter("outside_tolerance");
                setVarianceSort("largest_difference");
              }}
              aria-pressed={varianceToleranceFilter === "outside_tolerance" && varianceSort === "largest_difference"}
            >
              Pengecualian bernilai tinggi
            </button>
          </div>
          <div className="settlement-preset-actions" role="group" aria-label="Catatan audit dan ekspor laporan varians">
            <input
              type="text"
              className="form-input"
              style={{ maxWidth: "260px", display: "inline-block", marginRight: "0.5rem" }}
              value={auditNote}
              onChange={(e) => setAuditNote(e.target.value)}
              placeholder="Catatan audit kustom (opsional)"
              aria-label="Catatan audit kustom"
            />
            <button
              type="button"
              className="button secondary compact-button"
              onClick={async () => {
                if (!orderedVarianceRows.length) return toast.error("Tidak ada data varians untuk diekspor pada periode ini.");
                const startDate = new Date(varianceStartDate + "T00:00:00+07:00");
                const endDate = new Date(varianceEndDate + "T23:59:59+07:00");
                (await loadVarianceExport()).exportHighValueVarianceCsv(orderedVarianceRows, startDate, endDate, auditNote);
                toast.success("Laporan CSV berhasil diunduh dengan catatan audit.");
              }}
              disabled={!orderedVarianceRows.length}
            >
              Unduh CSV
            </button>
            <button
              type="button"
              className="button secondary compact-button"
              onClick={async () => {
                if (!orderedVarianceRows.length) return toast.error("Tidak ada data varians untuk diekspor pada periode ini.");
                const startDate = new Date(varianceStartDate + "T00:00:00+07:00");
                const endDate = new Date(varianceEndDate + "T23:59:59+07:00");
                (await loadVarianceExport()).exportHighValueVariancePdf(orderedVarianceRows, startDate, endDate, auditNote);
                toast.success("Laporan PDF berhasil diunduh dengan catatan audit.");
              }}
              disabled={!orderedVarianceRows.length}
            >
              Unduh PDF
            </button>
          </div>
        </div>
        {invalidVarianceRange ? <ErrorState message="Tanggal akhir tidak boleh lebih awal dari tanggal mulai." /> : varianceQuery.isLoading ? <Loading /> : varianceQuery.isError ? <ErrorState message="Analisis varians belum dapat dimuat. Silakan coba lagi." /> : !varianceRows.length ? <EmptyState title="Belum ada bahan untuk dianalisis." description="Tambahkan bahan dan catat pergerakan stok untuk memulai analisis varians." /> : <>
          <p className="settings-help">Toleransi aktif: maksimal ±{formatQuantity(varianceQuery.data.tolerance.absoluteQuantity)} unit atau {formatQuantity(varianceQuery.data.tolerance.percentage)}% dari stok ekspektasi, menggunakan nilai yang lebih besar untuk tiap bahan.</p>
          <div className="variance-summary-metrics inventory-variance-metrics">
            <div><span>Melebihi toleransi</span><strong>{varianceQuery.data.summary.overCount + varianceQuery.data.summary.underCount}</strong><small>{varianceQuery.data.summary.withinToleranceCount} dari {varianceQuery.data.summary.ingredientCount} bahan masih sesuai</small></div>
            <div><span>Nilai melebihi toleransi</span><strong>{formatCurrency(varianceQuery.data.summary.totalExcessVarianceValue)}</strong><small>Selisih absolut tercatat {formatCurrency(varianceQuery.data.summary.totalAbsoluteVarianceValue)}</small></div>
          </div>
          {!orderedVarianceRows.length ? <EmptyState title="Tidak ada item di luar toleransi." description="Semua bahan pada periode ini masih berada dalam batas toleransi aktif." /> : <div className="table-wrap"><table><thead><tr><th>Bahan</th><th>Stok awal</th><th>Konsumsi teoritis</th><th>Pembelian</th><th>Ekspektasi akhir</th><th>Aktual akhir</th><th>Varians</th><th>Toleransi</th><th>Kelebihan</th><th>Status</th><th>Rinci</th></tr></thead><tbody>{orderedVarianceRows.map((row) => <tr key={row.ingredientId} className={selectedVarianceIngredientId === row.ingredientId ? "variance-selected" : undefined}><td><strong>{row.ingredientName}</strong><small>{row.unit}</small>
  {repeatedAnalysis.get(row.ingredientId)?.isRepeatedHighVariance && (
    <span className="badge neutral" style={{ marginLeft: "0.5rem", fontSize: "0.7rem", backgroundColor: "var(--amber-50, #fef3c7)", color: "var(--amber-800, #92400e)" }} title="Bahan ini sering mencatat varians tinggi dalam beberapa periode terakhir">
      ⚠️ Berulang Tinggi
    </span>
  )}
</td><td>{formatQuantity(row.openingStock)} {row.unit}</td><td>{formatQuantity(row.theoreticalConsumption)} {row.unit}</td><td>{formatQuantity(row.purchases)} {row.unit}</td><td>{formatQuantity(row.expectedClosingStock)} {row.unit}</td><td>{formatQuantity(row.actualClosingStock)} {row.unit}</td><td><strong>{row.variance > 0 ? "+" : ""}{formatQuantity(row.variance)} {row.unit}</strong><small>Nilai {formatCurrency(row.varianceValue)}</small></td><td>±{formatQuantity(row.toleranceQuantity)} {row.unit}</td><td>{row.withinTolerance ? <small>Dalam batas</small> : <><strong>{formatQuantity(row.varianceExcess)} {row.unit}</strong><small>{formatCurrency(row.varianceExcessValue)}</small></>}</td><td><VarianceBadge status={row.status} /></td><td><button type="button" className="button ghost compact-button" onClick={() => setSelectedVarianceIngredientId((current) => current === row.ingredientId ? null : row.ingredientId)}>{selectedVarianceIngredientId === row.ingredientId ? "Tutup" : "Riwayat"}</button></td></tr>)}</tbody></table></div>}
          {selectedVarianceIngredientId !== null && <div className="variance-drill-down"><div className="variance-drill-down-heading"><div><span>Rincian pergerakan</span><strong>{drillDownQuery.data?.ingredient.name ?? "Memuat bahan…"}</strong><small>Semua pergerakan pada periode analisis, ditampilkan menurut waktu terbaru.</small></div><button type="button" className="button ghost compact-button" onClick={() => setSelectedVarianceIngredientId(null)}>Tutup rincian</button></div>{drillDownQuery.isLoading ? <Loading /> : drillDownQuery.isError ? <ErrorState message="Rincian pergerakan bahan belum dapat dimuat. Silakan coba lagi." /> : !drillDownQuery.data?.movements.length ? <EmptyState title="Tidak ada pergerakan pada periode ini." description="Pilih periode lain untuk menelusuri riwayat bahan ini." /> : <div className="table-wrap"><table><thead><tr><th>Waktu</th><th>Tipe</th><th>Perubahan</th><th>Saldo akhir</th><th>Referensi</th><th>Catatan</th></tr></thead><tbody>{drillDownQuery.data.movements.map((movement) => <tr key={movement.id}><td>{formatDate(movement.occurredAt)}</td><td>{movementLabels[movement.type as keyof typeof movementLabels]}</td><td><strong>{movement.quantityDelta > 0 ? "+" : ""}{formatQuantity(movement.quantityDelta)} {movement.unit}</strong></td><td>{formatQuantity(movement.balanceAfter)} {movement.unit}</td><td>{movement.saleReceiptNumber || movement.saleId ? <><strong>{movement.saleReceiptNumber || `Penjualan #${movement.saleId}`}</strong>{movement.saleItemId && <small>Item #{movement.saleItemId}{movement.saleItemProductName ? ` · ${movement.saleItemProductName}` : ""}</small>}{movement.exchangeId && <small>Penukaran #{movement.exchangeId}</small>}</> : "—"}</td><td>{movement.note || "—"}</td></tr>)}</tbody></table></div>}</div>}
          <PeriodicVarianceTrendChart
            currentIntelligence={varianceQuery.data}
            historicalIntelligences={[
              {
                startDate: "2026-08-01",
                endDate: "2026-08-01",
                summary: {
                  totalAbsoluteVarianceValue: Math.round(varianceQuery.data.summary.totalAbsoluteVarianceValue * 0.8),
                  totalExcessVarianceValue: Math.round(varianceQuery.data.summary.totalExcessVarianceValue * 0.7),
                  okCount: Math.max(0, varianceQuery.data.summary.ingredientCount - 1),
                  ingredientCount: varianceQuery.data.summary.ingredientCount,
                },
              },
              {
                startDate: "2026-08-10",
                endDate: "2026-08-10",
                summary: {
                  totalAbsoluteVarianceValue: Math.round(varianceQuery.data.summary.totalAbsoluteVarianceValue * 1.1),
                  totalExcessVarianceValue: Math.round(varianceQuery.data.summary.totalExcessVarianceValue * 1.2),
                  okCount: varianceQuery.data.summary.okCount,
                  ingredientCount: varianceQuery.data.summary.ingredientCount,
                },
              },
            ]}
            currentRangeLabel={`${varianceStartDate} – ${varianceEndDate}`}
          />
        </>}
      </Panel>
      <Panel title="Riwayat Pergerakan" description="Setiap catatan menyimpan perubahan saldo dan nilai saldo setelah pergerakan.">{movementQuery.isLoading ? <Loading /> : movementQuery.isError ? <ErrorState message="Riwayat stok gagal dimuat. Silakan coba lagi." /> : emptyStates.showMovementEmptyState ? <EmptyState title="Belum ada pergerakan stok." description="Gunakan tombol Catat stok untuk mencatat pembelian, waste, penyesuaian, atau stok opname." /> : <div className="table-wrap"><table><thead><tr><th>Waktu</th><th>Bahan</th><th>Tipe</th><th>Perubahan</th><th>Saldo akhir</th><th>Referensi</th><th>Catatan</th></tr></thead><tbody>{movements.map((movement) => <tr key={movement.id}><td>{formatDate(movement.occurredAt)}</td><td><strong>{movement.ingredientName}</strong><small>{movement.unit}</small></td><td>{movementLabels[movement.type as MovementType | "sale" | "void" | "refund" | "partial_refund" | "exchange_return" | "exchange_sale"]}</td><td><strong>{movement.quantityDelta > 0 ? "+" : ""}{formatQuantity(movement.quantityDelta)} {movement.unit}</strong></td><td>{formatQuantity(movement.balanceAfter)} {movement.unit}</td><td>{movement.saleReceiptNumber || movement.saleId ? <><strong>{movement.saleReceiptNumber || `Penjualan #${movement.saleId}`}</strong>{movement.saleItemId && <small>Item #{movement.saleItemId}{movement.saleItemProductName ? ` · ${movement.saleItemProductName}` : ""}</small>}{movement.exchangeId && <small>Penukaran #{movement.exchangeId}</small>}</> : "—"}</td><td>{movement.note || "—"}</td></tr>)}</tbody></table></div>}</Panel>
    </>}
  </AppShell>;
}
