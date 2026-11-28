import { useState } from "react";
import { CheckCircle2, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { AppShell, EmptyState, ErrorState, PageHeader, Panel } from "@/components/FoundationShell";
import "./anti-fraud.css";

type Days = 7 | 30 | 90;
type Filter = "open" | "all";
const rupiah = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const wib = (value: Date | string) => `${new Date(value).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" })} WIB`;
const SEVERITY: Record<string, { label: string; tone: string }> = { critical: { label: "Mendesak", tone: "bad" }, warning: { label: "Perhatian", tone: "warn" }, info: { label: "Info", tone: "" } };
const REVIEW: Record<string, { label: string; tone: string }> = { open: { label: "Belum ditinjau", tone: "warn" }, safe: { label: "Aman", tone: "ok" }, action: { label: "Perlu tindakan", tone: "bad" } };
const LEVEL_TONE: Record<string, string> = { Tinggi: "bad", Sedang: "warn", Rendah: "ok" };

/** Owner / admin sistem: rule-based anti-fraud findings per kasir, with evidence and a review decision. */
export function AntiFraudPage() {
  const utils = trpc.useUtils();
  const me = useAuth().user;
  const [days, setDays] = useState<Days>(30);
  const [filter, setFilter] = useState<Filter>("open");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const report = trpc.antiFraud.report.useQuery({ days });
  const review = trpc.antiFraud.review.useMutation({
    onSuccess: (_result, input) => { toast.success(input.status === "safe" ? "Temuan ditandai aman." : "Temuan ditandai perlu tindakan."); utils.antiFraud.report.invalidate(); utils.alerts.list.invalidate(); },
    onError: (error) => toast.error(error.message || "Keputusan gagal disimpan."),
  });
  const data = report.data;
  const findings = (data?.findings ?? []).filter((finding) => filter === "all" || finding.review.status === "open");

  return <AppShell active="antifraud" eyebrow="Kontrol" title="Anti-Fraud">
    <PageHeader eyebrow="ANTI-FRAUD" title="Anti-Fraud" description="Deteksi otomatis berbasis aturan dari transaksi dan cek akhir shift: pembatalan berlebihan, pembatalan cepat, transaksi di luar jam buka, refund berulang, serta kas dan stok yang sering kurang. Setiap temuan menunjukkan aturan dan bukti transaksinya." />
    <div className="fraud-period" role="group" aria-label="Periode">{([7, 30, 90] as Days[]).map((value) => <button key={value} type="button" className={`button ${days === value ? "secondary" : "ghost"} compact-button`} onClick={() => setDays(value)}>{value} hari</button>)}</div>
    {report.isLoading ? <div className="loading-state"><span className="loading-dot" /> Menganalisis transaksi…</div> : report.isError || !data ? <ErrorState message={report.error?.message || "Analisis anti-fraud gagal dimuat."} /> : <>
      <section className="fraud-kpis">
        <div className={data.totals.openCritical ? "bad" : ""}><span>Temuan terbuka</span><strong>{data.totals.openFindings}</strong><small>{data.totals.openCritical} mendesak</small></div>
        <div className={data.totals.highRiskCashiers ? "bad" : ""}><span>Kasir risiko tinggi</span><strong>{data.totals.highRiskCashiers}</strong><small>dari {data.cashiers.length} kasir</small></div>
        <div><span>Nilai void/refund</span><strong>{rupiah(data.totals.reversalValue)}</strong><small>rasio toko {data.totals.storeReversalRate}%</small></div>
        <div className={data.totals.cashShortTotal < 0 ? "bad" : ""}><span>Kas kurang (cek shift)</span><strong>{rupiah(data.totals.cashShortTotal)}</strong><small>{days} hari terakhir</small></div>
      </section>
      {data.totals.unattributedSales > 0 && <p className="notice">{data.totals.unattributedSales} transaksi lama belum tercatat kasirnya (sebelum fitur pencatatan kasir) dan tidak ikut dinilai.</p>}

      <Panel title="Risiko per kasir" description="Skor = jumlah temuan yang belum dinyatakan aman (mendesak 40, perhatian 20, info 5; maks. 100). Tinggi ≥ 60, Sedang ≥ 20.">
        {!data.cashiers.length ? <EmptyState title="Belum ada transaksi atau cek shift yang tercatat atas nama kasir." description="Data muncul setelah kasir berjualan di POS atau mengirim cek akhir shift." icon={ShieldCheck} /> : <div className="table-wrap"><table><thead><tr><th>Kasir</th><th>Skor</th><th>Transaksi</th><th>Void/refund</th><th>Cek shift</th><th>Kas kurang</th><th>Temuan terbuka</th></tr></thead><tbody>
          {data.cashiers.map((person) => <tr key={person.userId}><td><strong>{person.name}</strong></td><td><span className={`fraud-chip ${LEVEL_TONE[person.level]}`}>{person.level} · {person.score}</span></td><td>{person.saleCount}<small>{rupiah(person.revenue)}</small></td><td>{person.reversalCount} ({person.reversalRate}%)<small>{rupiah(person.reversalValue)}</small></td><td>{person.shiftCheckCount}</td><td className={person.cashShortTotal < 0 ? "neg" : ""}>{rupiah(person.cashShortTotal)}</td><td>{person.openFindings}</td></tr>)}
        </tbody></table></div>}
      </Panel>

      <Panel title="Temuan" description="Tinjau bukti, lalu tandai Aman (wajib alasan) atau Perlu tindakan. Temuan tentang diri sendiri hanya bisa ditinjau pemilik. Bukti baru otomatis menjadi temuan baru.">
        <div className="fraud-period" role="group" aria-label="Filter temuan"><button type="button" className={`button ${filter === "open" ? "secondary" : "ghost"} compact-button`} onClick={() => setFilter("open")}>Belum ditinjau ({data.totals.openFindings})</button><button type="button" className={`button ${filter === "all" ? "secondary" : "ghost"} compact-button`} onClick={() => setFilter("all")}>Semua ({data.findings.length})</button></div>
        {!findings.length ? <EmptyState title={filter === "open" ? "Tidak ada temuan yang perlu ditinjau." : "Tidak ada temuan pada periode ini."} description="Aturan dijalankan ulang setiap halaman dibuka." icon={CheckCircle2} /> : <div className="fraud-findings">{findings.map((finding) => {
          const severity = SEVERITY[finding.severity]; const state = REVIEW[finding.review.status];
          const own = finding.subjectUserId === me?.id && !me?.isOwner;
          const note = notes[finding.key] ?? "";
          return <article key={finding.key} className={`fraud-finding ${severity.tone}`}>
            <header>{finding.severity === "critical" ? <ShieldAlert size={18} /> : <TriangleAlert size={18} />}<div><strong>{finding.label} — {finding.subjectName}</strong><span>{finding.summary}</span></div><span className={`fraud-chip ${severity.tone}`}>{severity.label}</span><span className={`fraud-chip ${state.tone}`}>{state.label}</span></header>
            <small className="fraud-rule">Aturan: {finding.explain}</small>
            <button type="button" className="button ghost compact-button" onClick={() => setExpanded(expanded === finding.key ? null : finding.key)} aria-expanded={expanded === finding.key}>{expanded === finding.key ? "Sembunyikan bukti" : `Lihat bukti (${finding.evidence.length})`}</button>
            {expanded === finding.key && <ul className="fraud-evidence">{finding.evidence.map((item, index) => <li key={`${item.kind}-${item.id}-${index}`}><Link href={item.kind === "sale" ? "/sales" : "/shift-check"}>{item.label}</Link><span>{item.detail}</span><small>{wib(item.at)}</small></li>)}</ul>}
            {finding.review.status !== "open" && <p className="fraud-decision">Ditinjau {finding.review.reviewedByName} · {finding.review.reviewedAt ? wib(finding.review.reviewedAt) : ""}{finding.review.note ? ` — “${finding.review.note}”` : ""}</p>}
            {own ? <p className="notice">Temuan tentang Anda sendiri harus ditinjau pemilik.</p> : <div className="fraud-review">
              <input className="form-input" aria-label={`Catatan peninjauan ${finding.label} ${finding.subjectName}`} placeholder="Catatan (wajib bila ditandai aman), mis. sudah cek CCTV" value={note} maxLength={1000} onChange={(event) => setNotes({ ...notes, [finding.key]: event.target.value })} />
              <button type="button" className="button ghost compact-button" disabled={review.isPending || !note.trim()} onClick={() => review.mutate({ findingKey: finding.key, rule: finding.rule, subjectUserId: finding.subjectUserId, status: "safe", note })}><ShieldCheck size={15} /> Tandai aman</button>
              <button type="button" className="button primary compact-button" disabled={review.isPending} onClick={() => review.mutate({ findingKey: finding.key, rule: finding.rule, subjectUserId: finding.subjectUserId, status: "action", note: note || null })}><ShieldAlert size={15} /> Perlu tindakan</button>
            </div>}
          </article>;
        })}</div>}
      </Panel>
      <p className="fraud-foot">Jam operasional {data.storeHours.openTime}–{data.storeHours.closeTime} WIB (ubah di Settings). Dianalisis {wib(data.generatedAt)}. Temuan adalah indikasi untuk ditinjau, bukan bukti kecurangan.</p>
    </>}
  </AppShell>;
}
