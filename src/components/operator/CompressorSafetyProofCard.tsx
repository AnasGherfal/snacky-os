"use client";

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/components/I18nProvider";
import { uploadRefillProofPhoto } from "@/lib/operator-proof-upload-client";
import { prepareRefillPhoto } from "@/lib/refill-photo";

export function CompressorSafetyProofCard({
  routeId,
  stopId,
  machineId,
  completed,
  onStateChange,
}: {
  routeId: string;
  stopId: string;
  machineId: string;
  completed?: boolean;
  onStateChange?: (state: { installed: boolean; ready: boolean }) => void;
}) {
  const { t, locale } = useLanguage();
  const tr = (en: string, ar: string) => t(en, locale === "ar" ? ar : en);
  const onStateChangeRef = useRef(onStateChange);
  const [installed, setInstalled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [ready, setReady] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  useEffect(() => {
    let active = true;
    fetch(`/api/operator/routes/${routeId}/stops/${stopId}/safety-check`, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(async (response) => ({ response, payload: await response.json().catch(() => null) }))
      .then(({ response, payload }) => {
        if (!active) return;
        const nextInstalled = payload?.installed !== false;
        const nextReady = Boolean(response.ok && payload?.confirmed);
        setInstalled(nextInstalled);
        setReady(nextReady);
        setConfirmed(nextReady);
        setSavedAt(payload?.proof?.confirmed_at ?? null);
        onStateChangeRef.current?.({ installed: nextInstalled, ready: nextReady });
      })
      .catch(() => {
        if (!active) return;
        setInstalled(false);
        onStateChangeRef.current?.({ installed: false, ready: false });
      })
      .finally(() => active && setLoaded(true));
    return () => { active = false; };
  }, [routeId, stopId]);

  async function saveProof() {
    if (!confirmed) {
      setError(tr("Confirm that the compressor is switched on.", "أكد أن الضاغط قد تم تشغيله."));
      return;
    }
    if (!file) {
      setError(tr("Take a photo showing the compressor switch or running indicator on.", "التقط صورة توضح مفتاح تشغيل الضاغط أو مؤشر التشغيل."));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError(tr("The compressor photo is too large. Retake it with the camera and try again.", "صورة الضاغط كبيرة جداً. أعد التقاطها بالكاميرا ثم حاول مرة أخرى."));
      return;
    }

    setSaving(true);
    setError("");
    try {
      const photoFormData = new FormData();
      photoFormData.append("routeId", routeId);
      photoFormData.append("stopId", stopId);
      photoFormData.append("machineId", machineId);
      photoFormData.append("photoPurpose", "compressor");
      photoFormData.append("photo", await prepareRefillPhoto(file, locale === "ar"));
      const uploaded = await uploadRefillProofPhoto(photoFormData);
      if (uploaded.uploadUnavailable || (!uploaded.photoUrl && !uploaded.photoPath)) throw new Error(tr("The photo could not be uploaded. Try again before completing the stop.", "تعذر رفع الصورة. حاول مرة أخرى قبل إنهاء الموقع."));

      const response = await fetch(`/api/operator/routes/${routeId}/stops/${stopId}/safety-check`, {
        method: "POST",
        cache: "no-store",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          compressorConfirmed: true,
          proofPhotoUrl: uploaded.photoUrl ?? null,
          proofPhotoPath: uploaded.photoPath ?? null,
          proofPhotoOriginalName: uploaded.originalName ?? file.name,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.success === false) throw new Error(payload?.error || tr("Could not save compressor proof.", "تعذر حفظ إثبات تشغيل الضاغط."));
      setInstalled(true);
      setReady(true);
      setSavedAt(payload?.proof?.confirmed_at ?? new Date().toISOString());
      setFile(null);
      onStateChangeRef.current?.({ installed: true, ready: true });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : tr("Could not save compressor proof.", "تعذر حفظ إثبات تشغيل الضاغط."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section id="compressor-safety" className={ready ? "rounded-xl border-2 border-emerald-300 bg-emerald-50 p-4 md:p-6" : "rounded-xl border-2 border-amber-300 bg-amber-50 p-4 md:p-6"}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">{tr("Required final safety check", "فحص السلامة النهائي المطلوب")}</div>
          <h2 className="mt-1 text-lg font-semibold text-slate-950">{tr("Compressor switched ON", "تم تشغيل الضاغط")}</h2>
          <p className="mt-1 text-sm leading-6 text-slate-700">{tr("After filling, switch the compressor back on and take a close photo showing the ON switch or running indicator.", "بعد التعبئة شغّل الضاغط من جديد والتقط صورة قريبة توضح مفتاح التشغيل أو مؤشر عمل الجهاز.")}</p>
        </div>
        <span className={ready ? "rounded-full bg-emerald-600 px-3 py-1 text-sm font-semibold text-white" : "rounded-full bg-amber-500 px-3 py-1 text-sm font-semibold text-white"}>{ready ? tr("Proof saved", "تم حفظ الإثبات") : tr("Required", "مطلوب")}</span>
      </div>

      {!loaded ? <p className="mt-4 text-sm text-slate-600">{tr("Checking saved proof...", "جارٍ التحقق من الإثبات المحفوظ...")}</p> : null}
      {loaded && !installed ? (
        <div className="mt-4 rounded-lg border border-amber-300 bg-white p-3 text-sm text-amber-900">
          {tr("Compressor proof setup is not installed yet. The existing route remains usable until the safety migration is applied.", "إعداد إثبات الضاغط غير مثبت بعد. ستظل الجولة الحالية قابلة للاستخدام إلى أن يتم تطبيق تحديث السلامة.")}
        </div>
      ) : null}
      {ready ? (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-white p-3 text-sm font-medium text-emerald-900">
          {tr("Compressor ON proof is saved", "تم حفظ إثبات تشغيل الضاغط")}{savedAt ? ` · ${new Date(savedAt).toLocaleString(locale === "ar" ? "ar-LY" : "en-US")}` : ""}.
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-200 bg-white p-3">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1" />
            <span className="text-sm font-medium text-slate-900">{tr("I switched the compressor ON and verified the machine is running.", "قمت بتشغيل الضاغط وتأكدت أن الجهاز يعمل.")}</span>
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-900">{tr("Photo of ON switch / running indicator", "صورة مفتاح التشغيل / مؤشر عمل الجهاز")}</span>
            <input type="file" accept="image/*" capture="environment" className="field-input bg-white" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            {file ? <span className="mt-1 block text-xs text-slate-600">{file.name}</span> : null}
          </label>
          {error ? <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-medium text-rose-800">{error}</div> : null}
          <button type="button" onClick={() => void saveProof()} disabled={saving || completed} className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-50">
            {saving ? `${tr("Saving", "جارٍ الحفظ")}...` : tr("Save compressor proof", "حفظ إثبات الضاغط")}
          </button>
        </div>
      )}
    </section>
  );
}
