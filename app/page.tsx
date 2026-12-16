"use client";

import { useEffect, useState, useRef } from "react";
import mqtt, { MqttClient } from "mqtt";
import { supabase } from "@/lib/supabase";
import {
  Pill,
  Clock,
  CheckCircle2,
  AlertCircle,
  Unlock,
  Wifi,
  WifiOff,
  History,
  Save,
  BarChart3,
  Download,
  BellRing,
  X,
} from "lucide-react";

type StatusData = {
  pagi: number;
  siang: number;
  malam: number;
  alarm: number; // 0 = standby, 1 = pagi, 2 = siang, 3 = malam
};

type LogItem = {
  id: number;
  sesi: string;
  status: string; // "Diambil" | "Masih Ada" | "Terlewat"
  created_at: string;
};

type ToastState = {
  show: boolean;
  title: string;
  message: string;
  type: "success" | "info" | "error";
};

export default function DashboardPage() {
  const clientRef = useRef<MqttClient | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [connected, setConnected] = useState(false);

  const [status, setStatus] = useState<StatusData>({
    pagi: 0,
    siang: 0,
    malam: 0,
    alarm: 0,
  });

  const [jadwal, setJadwal] = useState({
    p_h: 7,
    p_m: 0,
    s_h: 13,
    s_m: 0,
    m_h: 19,
    m_m: 0,
  });

  const [logs, setLogs] = useState<LogItem[]>([]);
  const [saving, setSaving] = useState(false);

  const [currentTime, setCurrentTime] = useState<string>("");
  const [nextSchedule, setNextSchedule] = useState<string>("-");

  const [toast, setToast] = useState<ToastState>({
    show: false,
    title: "",
    message: "",
    type: "success",
  });

  const showToast = (
    title: string,
    message: string,
    type: "success" | "info" | "error" = "success"
  ) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ show: true, title, message, type });
    toastTimerRef.current = setTimeout(() => {
      setToast((prev) => ({ ...prev, show: false }));
    }, 3500);
  };

  // 1. Ambil data dari Supabase (Jadwal & Riwayat)
  const fetchInitialData = async () => {
    const { data: schedData } = await supabase.from("schedules").select("*");
    if (schedData && schedData.length > 0) {
      setJadwal((prev) => {
        const updated = { ...prev };
        schedData.forEach((row) => {
          if (row.sesi === "Pagi") {
            updated.p_h = row.jam;
            updated.p_m = row.menit;
          } else if (row.sesi === "Siang") {
            updated.s_h = row.jam;
            updated.s_m = row.menit;
          } else if (row.sesi === "Malam") {
            updated.m_h = row.jam;
            updated.m_m = row.menit;
          }
        });
        return updated;
      });
    }

    const { data: logData } = await supabase
      .from("medication_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);

    if (logData) setLogs(logData);
  };

  // 2. Koneksi MQTT over WebSocket Secure (WSS)
  useEffect(() => {
    fetchInitialData();

    const client = mqtt.connect("wss://broker.emqx.io:8084/mqtt", {
      clientId: "Web-MedicineBox-" + Math.random().toString(16).slice(2, 8),
    });
    clientRef.current = client;

    client.on("connect", () => {
      setConnected(true);
      client.subscribe("dispenser/unesa/status");
      client.subscribe("dispenser/unesa/event");
    });

    client.on("close", () => setConnected(false));

    client.on("message", async (topic, payload) => {
      try {
        const data = JSON.parse(payload.toString());

        if (topic === "dispenser/unesa/status") {
          setStatus(data);
        } else if (topic === "dispenser/unesa/event") {
          setTimeout(() => {
            fetchInitialData();
          }, 500);
        }
      } catch (err) {
        console.error("Payload MQTT tidak valid:", err);
      }
    });

    return () => {
      client.end();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Update Jam Live & Hitung Jadwal Berikutnya setiap 1 detik
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setCurrentTime(
        now.toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );

      const nowMin = now.getHours() * 60 + now.getMinutes();
      const listJadwal = [
        { nama: "Pagi", h: jadwal.p_h, m: jadwal.p_m },
        { nama: "Siang", h: jadwal.s_h, m: jadwal.s_m },
        { nama: "Malam", h: jadwal.m_h, m: jadwal.m_m },
      ].sort((a, b) => a.h * 60 + a.m - (b.h * 60 + b.m));

      const upcoming =
        listJadwal.find((j) => j.h * 60 + j.m > nowMin) || listJadwal[0];
      const hh = String(upcoming.h).padStart(2, "0");
      const mm = String(upcoming.m).padStart(2, "0");
      setNextSchedule(`${upcoming.nama} (${hh}:${mm})`);
    };

    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [jadwal]);

  // 3. Fungsi Buka Manual (Refill Mode)
  const handleOpenBox = (sesi: number) => {
    if (!clientRef.current || !connected) {
      showToast(
        "Koneksi Terputus",
        "Pastikan status MQTT terhubung sebelum membuka kotak.",
        "error"
      );
      return;
    }
    const payload = JSON.stringify({ cmd: "open", sesi });
    clientRef.current.publish("dispenser/unesa/control", payload);

    const namaSesi = sesi === 1 ? "Pagi" : sesi === 2 ? "Siang" : "Malam";
    showToast(
      `Membuka Kotak ${namaSesi}`,
      "Kotak terbuka selama 10 detik untuk pengisian ulang obat.",
      "info"
    );
  };

  // 4. Fungsi Simpan & Kirim Jadwal Baru
  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);

    const results = await Promise.all([
      supabase
        .from("schedules")
        .update({ jam: jadwal.p_h, menit: jadwal.p_m })
        .eq("sesi", "Pagi"),
      supabase
        .from("schedules")
        .update({ jam: jadwal.s_h, menit: jadwal.s_m })
        .eq("sesi", "Siang"),
      supabase
        .from("schedules")
        .update({ jam: jadwal.m_h, menit: jadwal.m_m })
        .eq("sesi", "Malam"),
    ]);

    const hasError = results.some((res) => res.error);

    if (clientRef.current && connected) {
      clientRef.current.publish(
        "dispenser/unesa/schedule",
        JSON.stringify(jadwal)
      );
    }

    setSaving(false);

    if (hasError) {
      showToast(
        "Gagal Menyimpan Jadwal",
        "Terjadi kesalahan saat memperbarui data ke Supabase.",
        "error"
      );
    } else if (connected) {
      showToast(
        "Jadwal Tersinkronisasi",
        "Jadwal baru berhasil disimpan dan dikirim ke Smart Medicine Box.",
        "success"
      );
    } else {
      showToast(
        "Tersimpan di Database",
        "Jadwal disimpan ke Supabase, namun alat sedang offline.",
        "info"
      );
    }
  };

  // 5. Fungsi Export Riwayat ke CSV
  const handleExportCSV = () => {
    if (logs.length === 0) return;
    const header = "Waktu,Sesi,Status Pengambilan\n";
    const rows = logs
      .map(
        (log) =>
          `"${new Date(log.created_at).toLocaleString("id-ID")}","${log.sesi}","${log.status}"`
      )
      .join("\n");

    const blob = new Blob([header + rows], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `dose-removal-smart-medicine-box-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);

    showToast(
      "Export CSV Berhasil",
      "File riwayat pengambilan dosis berhasil diunduh.",
      "success"
    );
  };

  // Hitung Statistik Dose-Removal (Pembagi mencakup Diambil + Masih Ada + Terlewat)
  const totalDiambil = logs.filter((l) => l.status === "Diambil").length;
  const totalMasihAda = logs.filter((l) => l.status === "Masih Ada").length;
  const totalTerlewat = logs.filter((l) => l.status === "Terlewat").length;
  const totalJadwalTercatat = totalDiambil + totalMasihAda + totalTerlewat;

  const doseRemovalPersen =
    totalJadwalTercatat > 0
      ? Math.round((totalDiambil / totalJadwalTercatat) * 100)
      : 0;

  const chartData = ["Pagi", "Siang", "Malam"].map((sesi) => {
    const perSesi = logs.filter((l) => l.sesi === sesi);
    const diambil = perSesi.filter((l) => l.status === "Diambil").length;
    const masihAda = perSesi.filter((l) => l.status === "Masih Ada").length;
    const terlewat = perSesi.filter((l) => l.status === "Terlewat").length;
    const total = diambil + masihAda + terlewat;
    const persen = total > 0 ? Math.round((diambil / total) * 100) : 0;
    return { sesi, diambil, masihAda, terlewat, total, persen };
  });

  const boxes = [
    { id: 1, name: "Kotak Pagi", stock: status.pagi, active: status.alarm === 1 },
    { id: 2, name: "Kotak Siang", stock: status.siang, active: status.alarm === 2 },
    { id: 3, name: "Kotak Malam", stock: status.malam, active: status.alarm === 3 },
  ];

  const emptyBoxes = boxes.filter((b) => b.stock === 0).map((b) => b.name);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-800 p-4 md:p-8 relative">
      {/* Custom Toast Notification */}
      {toast.show && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 flex max-w-sm items-start gap-3 rounded-2xl border p-4 shadow-lg backdrop-blur-sm transition-all duration-300 ${
            toast.type === "success"
              ? "border-emerald-200 bg-white/95 text-slate-800"
              : toast.type === "info"
              ? "border-blue-200 bg-white/95 text-slate-800"
              : "border-rose-200 bg-white/95 text-slate-800"
          }`}
        >
          <div
            className={`mt-0.5 rounded-xl p-2 shrink-0 ${
              toast.type === "success"
                ? "bg-emerald-100 text-emerald-600"
                : toast.type === "info"
                ? "bg-blue-100 text-blue-600"
                : "bg-rose-100 text-rose-600"
            }`}
          >
            {toast.type === "error" ? (
              <AlertCircle className="h-5 w-5" />
            ) : (
              <CheckCircle2 className="h-5 w-5" />
            )}
          </div>
          <div className="flex-1 text-sm">
            <p className="font-semibold text-slate-900">{toast.title}</p>
            <p className="mt-0.5 text-slate-600 leading-snug">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setToast((prev) => ({ ...prev, show: false }))}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer"
            aria-label="Tutup notifikasi"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-blue-600 text-white rounded-xl">
              <Pill className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold">Smart Medicine Box</h1>
              <p className="text-sm text-slate-500">
                Pemantauan Pengambilan Dosis & Kontrol 3 Kotak Obat
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 font-mono font-semibold">
              <Clock className="w-4 h-4 text-slate-500" />
              {currentTime || "--:--:--"}
            </div>

            <div className="inline-flex items-center px-3 py-1.5 rounded-full bg-blue-50 text-blue-700 font-medium">
              Berikutnya: <span className="font-bold ml-1">{nextSchedule}</span>
            </div>

            <div
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full font-medium ${
                connected
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-rose-100 text-rose-700"
              }`}
            >
              {connected ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
              {connected ? "MQTT Terhubung" : "Terputus"}
            </div>
          </div>
        </header>

        {/* Banner Peringatan Alarm Aktif */}
        {status.alarm > 0 && (
          <div className="flex items-center gap-3 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-rose-800 animate-pulse">
            <BellRing className="w-5 h-5 text-rose-600 shrink-0" />
            <p className="text-sm font-semibold">
              Jadwal Pengambilan Obat Sesi{" "}
              {status.alarm === 1 ? "Pagi" : status.alarm === 2 ? "Siang" : "Malam"} Aktif!
              Dekatkan tangan ke sensor Smart Medicine Box untuk membuka kotak.
            </p>
          </div>
        )}

        {/* Banner Peringatan Stok Kosong */}
        {connected && status.alarm === 0 && emptyBoxes.length > 0 && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
            <p className="text-sm">
              <span className="font-semibold">Perhatian Stok:</span>{" "}
              {emptyBoxes.join(", ")} terdeteksi kosong. Gunakan tombol{" "}
              <span className="font-semibold">Buka Manual (Refill)</span> untuk mengisi ulang.
            </p>
          </div>
        )}

        {/* Kartu Status 3 Kotak & Tombol Refill */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {boxes.map((box) => (
            <div
              key={box.id}
              className={`bg-white p-5 rounded-2xl shadow-sm border-2 transition ${
                box.active ? "border-rose-500 ring-2 ring-rose-200" : "border-slate-200"
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold text-lg">{box.name}</h2>
                {box.active && (
                  <span className="text-xs font-bold px-2 py-1 bg-rose-100 text-rose-600 rounded-full animate-pulse">
                    ALARM AKTIF
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 mb-5">
                {box.stock === 1 ? (
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 bg-emerald-50 px-3 py-1 rounded-lg">
                    <CheckCircle2 className="w-4 h-4" /> Obat Terisi
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-700 bg-amber-50 px-3 py-1 rounded-lg">
                    <AlertCircle className="w-4 h-4" /> Kotak Kosong
                  </span>
                )}
              </div>

              <button
                onClick={() => handleOpenBox(box.id)}
                disabled={!connected}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-sm font-medium rounded-xl transition cursor-pointer"
              >
                <Unlock className="w-4 h-4" />
                Buka Manual (Refill)
              </button>
            </div>
          ))}
        </section>

        {/* Form Pengaturan Jadwal */}
        <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-semibold">Pengaturan Jadwal Obat</h2>
          </div>

          <form onSubmit={handleSaveSchedule} className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <label className="block text-sm font-semibold mb-2">Jadwal Pagi</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={jadwal.p_h}
                  onChange={(e) => setJadwal({ ...jadwal, p_h: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
                <span>:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={jadwal.p_m}
                  onChange={(e) => setJadwal({ ...jadwal, p_m: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
              </div>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <label className="block text-sm font-semibold mb-2">Jadwal Siang</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={jadwal.s_h}
                  onChange={(e) => setJadwal({ ...jadwal, s_h: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
                <span>:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={jadwal.s_m}
                  onChange={(e) => setJadwal({ ...jadwal, s_m: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
              </div>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <label className="block text-sm font-semibold mb-2">Jadwal Malam</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={jadwal.m_h}
                  onChange={(e) => setJadwal({ ...jadwal, m_h: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
                <span>:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={jadwal.m_m}
                  onChange={(e) => setJadwal({ ...jadwal, m_m: Number(e.target.value) })}
                  className="w-full p-2 border rounded-lg bg-white text-center"
                />
              </div>
            </div>

            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-xl transition cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {saving ? "Menyimpan..." : "Simpan & Sinkronkan ke Alat"}
              </button>
            </div>
          </form>
        </section>

        {/* Evaluasi Persentase Pengambilan Dosis (Dose-Removal Rate) */}
        <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
            <div className="flex items-center gap-2.5">
              <BarChart3 className="w-5 h-5 text-emerald-600" />
              <div>
                <h2 className="text-lg font-semibold">
                  Evaluasi Pengambilan Dosis (Dose-Removal)
                </h2>
                <p className="text-sm text-slate-500">
                  Rasio dosis terambil dari total seluruh sesi tercatat (termasuk sesi terlewat); tidak memverifikasi obat ditelan
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2">
              <div>
                <p className="text-xs font-medium text-emerald-700">
                  Persentase Pengambilan Dosis
                </p>
                <p className="text-2xl font-bold text-emerald-600">
                  {doseRemovalPersen}%
                </p>
              </div>
              <div className="border-l border-emerald-200 pl-3 text-right text-xs text-slate-600 space-y-0.5">
                <p>Diambil: <b>{totalDiambil}</b></p>
                <p>Masih Ada: <b>{totalMasihAda}</b> • Terlewat: <b>{totalTerlewat}</b></p>
                <p>Total Sesi: <b>{totalJadwalTercatat}</b></p>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {chartData.map((item) => (
              <div key={item.sesi}>
                <div className="flex flex-wrap justify-between text-sm mb-1 gap-1">
                  <span className="font-semibold text-slate-700">Sesi {item.sesi}</span>
                  <span className="text-slate-500">
                    {item.diambil} Diambil • {item.masihAda} Masih Ada • {item.terlewat} Terlewat ({item.persen}%)
                  </span>
                </div>
                <div className="h-3.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                    style={{ width: `${item.persen}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Tabel Riwayat Pengambilan Dosis */}
        <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <History className="w-5 h-5 text-blue-600" />
              <h2 className="text-lg font-semibold">Riwayat Pengambilan Dosis</h2>
            </div>

            <button
              onClick={handleExportCSV}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-40 text-slate-700 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 border-b">
                <tr>
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Sesi</th>
                  <th className="py-3 px-4">Status Pengambilan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-6 text-center text-slate-400">
                      Belum ada riwayat pengambilan dosis.
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-3 px-4">
                        {new Date(log.created_at).toLocaleString("id-ID")}
                      </td>
                      <td className="py-3 px-4 font-medium">{log.sesi}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                            log.status === "Diambil"
                              ? "bg-emerald-100 text-emerald-700"
                              : log.status === "Masih Ada"
                              ? "bg-rose-100 text-rose-700"
                              : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          {log.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}