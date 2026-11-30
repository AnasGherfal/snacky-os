"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Maximize2, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useLanguage } from "@/components/I18nProvider";
import { isDuplicateProofImage } from "@/lib/route-photo-evidence";

export type RouteCompletionImage = {
  id: string;
  url: string | null;
  storagePath: string | null;
  uploadedAt: string | null;
  uploadedBy: string | null;
  label: string;
  kind?: "completion" | "compressor";
};

export type RouteCompletionStop = {
  id: string;
  title: string;
  subtitle: string;
  images: RouteCompletionImage[];
};

type CompressorProof = {
  id: string;
  routeStopId: string;
  machineId: string;
  confirmed: boolean;
  url: string | null;
  storagePath: string | null;
  uploadedAt: string | null;
  uploadedBy: string | null;
};

function formatDateTime(value: string | null, locale: "ar" | "en") {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(locale === "ar" ? "ar-LY" : "en-GB", {timeZone:"Africa/Tripoli"});
}

function CompletionImageCard({ image, onOpen, locale }: { image: RouteCompletionImage; onOpen: (image: RouteCompletionImage) => void; locale: "ar" | "en" }) {
  const [failed, setFailed] = useState(false);
  const uploadedAt = formatDateTime(image.uploadedAt, locale);
  const isCompressor = image.kind === "compressor";

  return (
    <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900">{image.label}</div>
        {isCompressor ? <span className="status-badge status-ok">{locale === "ar" ? "تم حفظ الإثبات" : "Proof saved"}</span> : null}
      </div>
      {image.url && !failed ? (
        <button type="button" aria-haspopup="dialog" onClick={() => onOpen(image)} className="relative block w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          <img src={image.url} alt={image.label} loading="lazy" onError={() => setFailed(true)} className="h-40 w-full object-contain sm:h-48" />
          <span className="absolute bottom-2 end-2 rounded-md bg-white p-2 shadow-sm"><Maximize2 className="size-4 text-slate-800" aria-hidden="true"/></span>
        </button>
      ) : (
        <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-sm text-slate-600">
          {locale === "ar" ? "تم رفع الصورة ولكن تعذر عرضها." : "Image uploaded but could not be displayed."}
        </div>
      )}
      <div className="mt-3 space-y-1 text-xs text-slate-500">
        {uploadedAt ? <div>{locale === "ar" ? "تم الرفع" : "Uploaded"} {uploadedAt}</div> : null}
        {image.uploadedBy ? <div>{locale === "ar" ? "بواسطة" : "By"} {image.uploadedBy}</div> : null}
      </div>
    </div>
  );
}

export function RouteCompletionImages({ stops }: { stops: RouteCompletionStop[] }) {
  const pathname = usePathname();
  const { locale } = useLanguage();
  const [openImage, setOpenImage] = useState<RouteCompletionImage | null>(null);
  const dialogRef=useRef<HTMLDialogElement>(null);
  const titleId=useId();
  const [originalSize,setOriginalSize]=useState(false);
  const showImage=(image:RouteCompletionImage)=>{setOriginalSize(false);setOpenImage(image);};
  useEffect(()=>{const dialog=dialogRef.current;if(!dialog)return;if(openImage?.url&&!dialog.open)dialog.showModal();else if(!openImage?.url&&dialog.open)dialog.close();},[openImage]);
  const [compressorProofs, setCompressorProofs] = useState<CompressorProof[]>([]);
  const [proofError, setProofError] = useState("");
  const routeId = pathname.match(/^\/routes\/([^/]+)/)?.[1] ?? "";

  useEffect(() => {
    if (!routeId) return;
    let active = true;
    fetch(`/api/routes/${routeId}/compressor-proofs`, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(async (response) => ({ response, payload: await response.json().catch(() => null) }))
      .then(({ response, payload }) => {
        if (!active) return;
        if (!response.ok || payload?.success === false) {
          setProofError(payload?.error || (locale === "ar" ? "تعذر تحميل صور الضاغط." : "Could not load compressor photos."));
          return;
        }
        setCompressorProofs(Array.isArray(payload?.proofs) ? payload.proofs : []);
        setProofError("");
      })
      .catch(() => active && setProofError(locale === "ar" ? "تعذر تحميل صور الضاغط." : "Could not load compressor photos."));
    return () => { active = false; };
  }, [routeId, locale]);

  const mergedStops = useMemo(() => stops.map((stop) => {
    const proofImages: RouteCompletionImage[] = compressorProofs
      .filter((proof) => proof.routeStopId === stop.id && proof.confirmed)
      .map((proof) => ({
        id: `compressor-${proof.id}`,
        url: proof.url,
        storagePath: proof.storagePath,
        uploadedAt: proof.uploadedAt,
        uploadedBy: proof.uploadedBy,
        label: locale === "ar" ? "إثبات تشغيل الضاغط" : "Compressor ON proof",
        kind: "compressor",
      }));
    return { ...stop, images: [...proofImages, ...stop.images], hasDuplicateProof: proofImages.some((compressor) => stop.images.some((completion) => isDuplicateProofImage(compressor, completion))) };
  }), [stops, compressorProofs, locale]);

  return (
    <>
      {proofError ? <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{proofError}</div> : null}
      <div className="space-y-4" dir={locale === "ar" ? "rtl" : "ltr"}>
        {mergedStops.map((stop) => (
          <article key={stop.id} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="mb-3">
              <h3 className="break-words font-semibold text-slate-900">{stop.title}</h3>
              <p className="mt-1 break-words text-sm text-slate-500">{stop.subtitle}</p>
            </div>
            {stop.hasDuplicateProof ? (
              <div role="alert" className="mb-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-3 text-sm font-semibold leading-6 text-amber-950">
                {locale === "ar"
                  ? "تنبيه سلامة الصور: صورة الضاغط وصورة إنهاء التعبئة تشير لنفس ملف الصورة. هذا لا يثبت أن المشغل رفع نفس الصورة مرتين؛ قد يكون بسبب خطأ سابق في حفظ الصور. راجع الإثباتات الأصلية."
                  : "Photo evidence warning: compressor proof and refill completion point to the same photo file. This does NOT prove the operator uploaded the same picture twice. An earlier photo-saving bug may be responsible. Review the original evidence."}
              </div>
            ) : null}
            {stop.images.length ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {stop.images.map((image) => (
                  <CompletionImageCard key={image.id} image={image} onOpen={showImage} locale={locale} />
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-500">{locale === "ar" ? "لا توجد صورة إكمال أو إثبات ضاغط بعد." : "No completion or compressor proof image yet."}</p>
            )}
          </article>
        ))}
      </div>

      <dialog ref={dialogRef} className="proof-image-dialog" aria-labelledby={titleId} dir={locale==="ar"?"rtl":"ltr"}
        onClose={()=>setOpenImage(null)} onCancel={()=>setOpenImage(null)}
        onClick={event=>{if(event.target!==event.currentTarget)return;const box=event.currentTarget.getBoundingClientRect();if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)setOpenImage(null);}}>
        {openImage?.url?<><header className="flex shrink-0 items-start justify-between gap-2 border-b border-slate-200 bg-white p-3">
          <div className="min-w-0"><h2 id={titleId} className="break-words text-sm font-semibold text-slate-950">{openImage.label}</h2>
            {openImage.uploadedAt?<p className="mt-1 text-xs text-slate-600"><bdi>{formatDateTime(openImage.uploadedAt,locale)}</bdi></p>:null}</div>
          <button type="button" className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white" aria-label={locale==="ar"?"إغلاق الصورة":"Close image"} onClick={()=>setOpenImage(null)}><X className="size-5" aria-hidden="true"/></button>
        </header>
        <div className="proof-image-scroll" data-original-size={originalSize}>
          <img src={openImage.url} alt={openImage.label} className={originalSize?"proof-image-original":"proof-image-fit"}/>
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 p-3">
          <button type="button" className="btn-secondary" onClick={()=>setOriginalSize(value=>!value)}>{originalSize?(locale==="ar"?"ملاءمة الشاشة":"Fit to screen"):(locale==="ar"?"عرض بالحجم الأصلي":"Original size")}</button>
          <span className="text-xs text-slate-600">{locale==="ar"?"الصورة المحفوظة":"Saved proof"}</span>
        </footer></>:null}
      </dialog>
    </>
  );
}
