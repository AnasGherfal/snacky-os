import Link from "next/link";
import { getCurrentProfile } from "@/lib/auth";
import { hasAnyRole } from "@/lib/authz";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { saveOperations } from "@/lib/operations-actions";
import { recovery, type Evidence, type assess } from "@/lib/operations-health";

type Service = {
  id: string;
  machines: string[];
  category: string;
  provider: string;
  plan: string;
  reference: string;
  payment: string;
  cost: number;
  responsible: string;
  interval_days: number;
  due: string;
  version: number;
};
export async function OperationsDesk({
  ar,
  selected,
  error,
}: {
  ar: boolean;
  selected?: string;
  error?: boolean;
}) {
  if (process.env.SNACKY_OPS_DESK !== "1") return null;
  const profile = await getCurrentProfile(),
    db = getSupabaseAdminClient();
  if (
    !db ||
    !profile ||
    profile.must_change_password ||
    profile.active_status !== "active" ||
    !hasAnyRole(profile, ["owner", "admin", "crm", "supervisor"])
  )
    return null;
  const manager = hasAnyRole(profile, ["owner", "admin"]);
  const t = (en: string, arabic: string) => (ar ? arabic : en);
  const unknown = t("Unknown", "غير معروف");
  const fmt = (v?: string | null) =>
    v
      ? new Date(v).toLocaleString(ar ? "ar-LY" : "en-GB", {
          dateStyle: "short",
          timeStyle: "short",
          timeZone: "Africa/Tripoli",
        })
      : unknown;
  const [fleet, states, issues, work, people, services, watch, visits, events] =
    await Promise.all([
      db
        .from("machines")
        .select(
          "id,name,machine_code,location:locations(name,contact_name,contact_phone)",
        )
        .eq("status", "active"),
      db
        .from("ops_state")
        .select("machine_id,sampled,evidence,assessment,issue_id,since"),
      db
        .from("issues")
        .select(
          "id,machine_id,issue_type,description,status,field_completed_at,is_waiting,created_at,resolution,priority,sla_due_at",
        )
        .is("archived_at", null)
        .eq("is_practice", false)
        .eq("is_historical", false)
        .order("created_at", { ascending: false }),
      db
        .from("crm_tasks")
        .select(
          "issue_id,assigned_to,dispatch_state,status,updated_at,result,created_at,acknowledged_at",
        )
        .eq("task_type", "field_action")
        .is("archived_at", null)
        .order("updated_at", { ascending: false }),
      db
        .from("profiles")
        .select("id,team_member_id,role,full_name")
        .eq("active_status", "active")
        .in("role", ["crm", "owner", "admin", "supervisor", "operator"]),
      db.from("ops_service").select("*").order("due"),
      db.from("ops_watch").select("*"),
      db
        .from("route_stops")
        .select("machine_id,completed_at,routes!inner(operator_id)")
        .eq("status", "completed")
        .order("completed_at", { ascending: false })
        .limit(500),
      db
        .from("ops_event")
        .select("ref,kind,at,detail")
        .order("at", { ascending: false })
        .limit(200),
    ]);
  if (
    [fleet, states, issues, work, people, services, watch, visits, events].some(
      (r) => r.error || !r.data,
    )
  )
    return (
      <p role="alert">
        {t(
          "Machine evidence unavailable. CRM remains available below.",
          "تعذر تحميل حالة الماكينات. البلاغات متاحة بالأسفل.",
        )}
      </p>
    );
  const now = new Date().getTime(),
    today = new Date(now + 7200000).toISOString().slice(0, 10);
  const labels: Record<string, string> = {
    offline: t("Unexpected offline", "انقطاع غير متوقع"),
    quiet: t("Unusual inactivity", "توقف غير معتاد"),
    failed: t("Failed transactions", "عمليات فاشلة"),
    check: t("Offline · review", "غير متصلة · تحقق"),
    empty: t("No stocked lanes", "الخانات فارغة"),
    conflict: t("XY conflict", "تعارض XY"),
    sync: t("Sync pending", "بانتظار المزامنة"),
    unknown,
    closed: t("Closed", "مغلق"),
    normal: t("No anomaly detected", "لا توجد مؤشرات خلل"),
  };
  const list = (fleet.data ?? [])
    .map((m) => {
      const s = states.data?.find((x) => x.machine_id === m.id),
        a = s?.assessment as ReturnType<typeof assess> | undefined,
        e = s?.evidence as Evidence | undefined;
      const stale = !s || now - Date.parse(s.sampled) > 25 * 60000;
      const signal = stale ? "unknown" : (a?.signal ?? "unknown");
      const records = (issues.data ?? []).filter((i) => i.machine_id === m.id);
      const active = records.filter(
        (i) => !["resolved", "closed"].includes(i.status),
      );
      const tasks = (work.data ?? []).filter((w) =>
        records.some((i) => i.id === w.issue_id),
      );
      const verify = active.filter(
        (i) => i.field_completed_at && !i.is_waiting,
      );
      return {
        m,
        s,
        a,
        e,
        stale,
        signal,
        records,
        active,
        tasks,
        verify,
        rank: (active.length ? 0 : 20) + Object.keys(labels).indexOf(signal),
      };
    })
    .sort((a, b) => a.rank - b.rank);
  const total = (key: string) => list.filter((x) => x.signal === key).length;
  const staff = (id: string) =>
    people.data?.find((p) => p.team_member_id === id)?.full_name ?? unknown;
  const coordinator = (id?: string) => (
    <label>
      {t("Responsible", "المسؤول")}
      <select
        className="field-input"
        name="responsible"
        required
        defaultValue={id ?? profile.id}
      >
        {people.data
          ?.filter((p) => p.role !== "operator")
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
            </option>
          ))}
      </select>
    </label>
  );
  const service = (v?: Service) => (
    <details key={v?.id ?? "new"} className="border-t py-3">
      <summary className="cursor-pointer font-medium">
        {v
          ? v.provider +
            " · " +
            v.due +
            " · " +
            list
              .filter((x) => v.machines.includes(x.m.id))
              .map((x) => x.m.name)
              .join(", ")
          : t("+ Add internet or inspection", "+ إضافة اشتراك أو فحص")}
      </summary>
      <form action={saveOperations} className="grid gap-3 py-3 sm:grid-cols-2">
        <input type="hidden" name="id" value={v?.id ?? crypto.randomUUID()} />
        <input type="hidden" name="version" value={v?.version ?? 0} />
        <label>
          {t("Type", "النوع")}
          <select
            name="category"
            className="field-input"
            defaultValue={v?.category}
          >
            <option value="internet">{t("Internet", "إنترنت")}</option>
            <option value="inspection">{t("Inspection", "فحص دوري")}</option>
          </select>
        </label>
        {coordinator(v?.responsible)}
        {(
          [
            [
              "provider",
              t("Provider / inspection", "المزوّد أو الفحص"),
              v?.provider,
            ],
            ["reference", t("Service reference", "رقم الخدمة"), v?.reference],
            ["plan", t("Plan / instructions", "الباقة أو التعليمات"), v?.plan],
            ["cost", t("Recurring LYD", "التكلفة الدورية د.ل"), v?.cost],
            [
              "interval",
              t("Repeat every (days)", "التكرار بالأيام"),
              v?.interval_days,
            ],
            ["due", t("Next due", "الموعد القادم"), v?.due],
          ] as const
        ).map(([k, l, val]) => (
          <label key={k}>
            {l}
            <input
              className="field-input"
              name={k}
              required={["provider", "due"].includes(k)}
              type={
                k === "due"
                  ? "date"
                  : ["cost", "interval"].includes(k)
                    ? "number"
                    : "text"
              }
              step={k === "cost" ? ".01" : undefined}
              min={k === "interval" ? 1 : undefined}
              defaultValue={val ?? ""}
            />
          </label>
        ))}
        <label>
          {t("Payment record only", "تسجيل حالة الدفع فقط")}
          <select
            className="field-input"
            name="payment"
            defaultValue={v?.payment}
          >
            <option value="unknown">{unknown}</option>
            <option value="paid">{t("Paid", "مدفوع")}</option>
            <option value="unpaid">{t("Unpaid", "غير مدفوع")}</option>
          </select>
        </label>
        <fieldset>
          <legend>{t("Applies to", "الماكينات")}</legend>
          {list.map(({ m }) => (
            <label key={m.id} className="flex min-h-11 items-center gap-2">
              <input
                name="machines"
                type="checkbox"
                value={m.id}
                defaultChecked={v?.machines.includes(m.id) ?? m.id === selected}
              />
              {m.name}
            </label>
          ))}
        </fieldset>
        <button className="btn-primary">{t("Save record", "حفظ السجل")}</button>
        {v?.interval_days && v.category === "inspection" ? (
          <button className="btn-secondary" name="advance" value="yes">
            {t("Inspection done · schedule next", "اكتمل الفحص · جدولة التالي")}
          </button>
        ) : null}
      </form>
      {v &&
        events.data
          ?.filter((x) => x.ref === v.id)
          .slice(0, 6)
          .map((x) => (
            <p key={x.at}>
              {fmt(x.at)} · {x.detail.due} · {x.detail.payment}
            </p>
          ))}
    </details>
  );
  return (
    <section
      id="monitor"
      className="surface-card mb-4 min-w-0 space-y-3 break-words"
      dir={ar ? "rtl" : "ltr"}
    >
      {error && (
        <p role="alert">
          {t(
            "Save failed. Check entries and reload before retrying.",
            "تعذر الحفظ. تحقق من البيانات وحدّث الصفحة.",
          )}
        </p>
      )}
      <h2 className="text-xl font-bold">
        {t("Machine watch", "متابعة الماكينات")}
      </h2>
      <p className="text-sm">
        {total("normal")} {t("without anomalies", "دون مؤشرات خلل")} ·{" "}
        {total("offline")} {labels.offline} · {total("quiet")} {labels.quiet} ·{" "}
        {list.filter((x) => x.e?.pending).length} {labels.sync}
      </p>
      <p>
        {list.reduce((n, x) => n + x.active.length, 0)}{" "}
        {t("open issues", "بلاغ مفتوح")} ·{" "}
        {list.reduce(
          (n, x) => n + x.tasks.filter((w) => w.status !== "completed").length,
          0,
        )}{" "}
        {t("field tasks", "مهام ميدانية")} ·{" "}
        {list.reduce((n, x) => n + x.verify.length, 0)}{" "}
        {t("awaiting verification", "بانتظار التحقق")}
      </p>
      <form action="/issues">
        <select
          name="machine_id"
          aria-label={t("Machine", "الماكينة")}
          defaultValue={selected}
          className="field-input"
        >
          <option value="">{t("All machines", "كل الماكينات")}</option>
          {list.map(({ m }) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.machine_code}
            </option>
          ))}
        </select>
        <button className="btn-secondary mt-2">
          {t("Show history", "عرض السجل")}
        </button>
      </form>
      {list
        .filter((x) => !selected || selected === x.m.id)
        .map(
          ({ m, s, a, e, stale, signal, records, active, tasks, verify }) => {
            const site = Array.isArray(m.location) ? m.location[0] : m.location;
            const cfg = watch.data?.find((w) => w.machine_id === m.id);
            const history =
              visits.data?.filter((v) => v.machine_id === m.id) ?? [];
            const plans = (services.data as Service[]).filter((v) =>
              v.machines.includes(m.id),
            );
            const acknowledged = tasks.filter((x) => x.acknowledged_at);
            const delay = acknowledged.reduce(
              (sum, x) =>
                sum +
                Math.max(
                  0,
                  Date.parse(x.acknowledged_at) - Date.parse(x.created_at),
                ),
              0,
            );
            const timeline = [
              ...records.map((i) => ({
                at: i.created_at,
                text: i.description,
                url: "/issues/" + i.id,
              })),
              ...tasks.map((w) => ({
                at: w.updated_at,
                text:
                  staff(w.assigned_to) + " · " + (w.result || w.dispatch_state),
                url: "/issues/" + w.issue_id,
              })),
              ...history.map((v) => ({
                at: v.completed_at,
                text: t("Visit completed", "اكتملت الزيارة"),
                url: "",
              })),
              ...events
                .data!.filter((x) => x.ref === m.id && labels[x.kind])
                .map((x) => ({ at: x.at, text: labels[x.kind], url: "" })),
              {
                at: e?.sale,
                text: t("Successful sale", "عملية بيع ناجحة"),
                url: "",
              },
              {
                at: e?.decrease,
                text: t("Stock decreased", "انخفاض المخزون"),
                url: "",
              },
            ]
              .filter((x) => x.at)
              .sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
            return (
              <details
                key={m.id}
                open={selected === m.id}
                className="border-t py-2"
              >
                <summary className="min-h-11 cursor-pointer py-2 font-semibold">
                  {m.name}{" "}
                  <span
                    className={
                      active.length ||
                      ["offline", "quiet", "failed", "conflict"].includes(
                        signal,
                      )
                        ? "text-amber-800"
                        : signal === "normal"
                          ? "text-emerald-800"
                          : "text-slate-600"
                    }
                  >
                    {" "}
                    · {labels[signal]}{" "}
                    {active.length ? "(" + active.length + ")" : ""}
                  </span>
                </summary>
                <div className="space-y-3 text-sm">
                  <p>
                    {site?.name ?? m.machine_code} ·{" "}
                    {site?.contact_name ?? unknown} {site?.contact_phone}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      className="btn-primary"
                      href={"/issues/new?machine_id=" + m.id}
                    >
                      {t("Record complaint", "تسجيل شكوى")}
                    </Link>
                    {!active.length && (
                      <Link
                        className="btn-secondary"
                        href={
                          "/issues/new?dispatch=operator&machine_id=" + m.id
                        }
                      >
                        {t("Request field visit", "طلب زيارة")}
                      </Link>
                    )}
                  </div>
                  {!stale && s?.assessment?.shared && (
                    <p>
                      {t(
                        "Multiple machines offline. Check common provider or XY before dispatch.",
                        "عدة ماكينات غير متصلة. تحقق من المزوّد أو المنصة قبل الإرسال.",
                      )}
                    </p>
                  )}
                  {tasks
                    .filter((x) => x.status !== "completed")
                    .map((x, i) => (
                      <p key={i}>
                        {t("Field work", "العمل الميداني")} ·{" "}
                        {staff(x.assigned_to)} · {x.dispatch_state}
                      </p>
                    ))}
                  {events.data
                    ?.filter(
                      (x) =>
                        ["repeat", "recurrence"].includes(x.kind) &&
                        active.some((i) => i.id === x.ref),
                    )
                    .map((x) => (
                      <Link
                        key={x.ref}
                        className="block underline"
                        href={"/issues/" + x.detail.parent}
                      >
                        {t(
                          "Similar report · check earlier work before assigning",
                          "بلاغ مشابه · راجع العمل السابق قبل الإسناد",
                        )}
                      </Link>
                    ))}
                  {active.map((i) => (
                    <Link
                      key={i.id}
                      className="block rounded-xl bg-amber-50 p-3"
                      href={"/issues/" + i.id}
                    >
                      {i.description} · {i.priority} ·{" "}
                      {t("Open / assign", "فتح وإسناد")} →
                    </Link>
                  ))}
                  {verify.map((i) => (
                    <p key={i.id}>
                      {t(
                        "Field work finished. Recovery evidence",
                        "انتهى العمل. دليل التعافي",
                      )}{" "}
                      ·{" "}
                      {e && !stale
                        ? {
                            sale: t("Later sale", "بيع لاحق"),
                            movement: t(
                              "Stock movement only",
                              "حركة مخزون فقط",
                            ),
                            inspection: t(
                              "Closed · review inspection",
                              "مغلق · راجع الفحص",
                            ),
                            pending: t("Unverified", "لم يتم التحقق"),
                            connected: "XY",
                            verified: "XY",
                          }[recovery(e, i.field_completed_at, "field", now)]
                        : unknown}
                    </p>
                  ))}
                  <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-3">
                    {[
                      [
                        t("Expected access", "الدوام المتوقع"),
                        stale
                          ? unknown
                          : a?.open === "closed"
                            ? labels.closed
                            : a?.open === "open"
                              ? t("Open", "مفتوح")
                              : unknown,
                      ],
                      [
                        t("Connection", "الاتصال"),
                        stale
                          ? unknown
                          : a?.network === "online"
                            ? t("Online", "متصلة")
                            : a?.network === "offline"
                              ? t("Offline", "غير متصلة")
                              : unknown,
                      ],
                      [t("XY status read", "قراءة حالة XY"), fmt(e?.checked)],
                      [t("Last online", "آخر اتصال"), fmt(e?.lastOnline)],
                      [t("Successful sale", "آخر بيع ناجح"), fmt(e?.sale)],
                      [
                        t(
                          "Stock decrease · possible sale",
                          "انخفاض المخزون · بيع محتمل",
                        ),
                        fmt(e?.decrease),
                      ],
                      [
                        t("Stocked lanes", "خانات متوفرة"),
                        e && a?.stock && !stale
                          ? e.stocked + " / " + e.slots
                          : unknown,
                      ],
                      [t("Stock read", "قراءة المخزون"), fmt(e?.stockAt)],
                      [
                        t("Last visit", "آخر زيارة"),
                        fmt(history[0]?.completed_at),
                      ],
                      [t("Pending XY", "معلق لدى XY"), e?.pending ?? unknown],
                      [
                        t(
                          "Failed payments / vends observed · 24h",
                          "فشل دفع أو تسليم مرصود · ٢٤س",
                        ),
                        e?.failed || unknown,
                      ],
                      [t("Hardware / change", "الأجهزة والفكة"), unknown],
                    ].map(([k, v]) => (
                      <div key={k}>
                        <dt className="text-slate-600">{k}</dt>
                        <dd className="font-semibold">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  {!!e?.changes?.length && (
                    <details>
                      <summary className="min-h-11 cursor-pointer">
                        {t("XY changes · conflicts", "تعديلات XY · التعارضات")}{" "}
                        {e.conflicts}
                      </summary>
                      {e.changes.map((c) => (
                        <p key={c.id}>
                          {c.lane} ·{" "}
                          {c.kind === "quantity"
                            ? t("Stock / price", "كمية أو سعر")
                            : t("Product / price", "صنف أو سعر")}{" "}
                          ·{" "}
                          {c.state === "conflict"
                            ? labels.conflict
                            : labels.sync}{" "}
                          · {fmt(c.at)}
                        </p>
                      ))}
                    </details>
                  )}
                  {e && a && (
                    <p>
                      {t(
                        "Online in comparable readings",
                        "الاتصال في القراءات المشابهة",
                      )}{" "}
                      {e.online}/{e.samples} ·{" "}
                      {t("Anomaly confidence", "الثقة بالتنبيه")}{" "}
                      {stale
                        ? unknown
                        : a.confidence === "high"
                          ? t("High", "عالية")
                          : a.confidence === "moderate"
                            ? t("Moderate", "متوسطة")
                            : t("Limited", "محدودة")}{" "}
                      · {t("Comparable stock days", "أيام مقارنة المخزون")}{" "}
                      {a.baseline.days} ·{" "}
                      {e.salesReady
                        ? t("Network sales feed verified", "مصدر المبيعات موثّق")
                        : t(
                            "Sales coverage incomplete",
                            "تغطية المبيعات ناقصة",
                          )}
                    </p>
                  )}
                  {a?.gap && !stale && (
                    <p>
                      {t(
                        "Possible interruption. Hours without movement",
                        "توقف محتمل. ساعات بلا حركة",
                      )}{" "}
                      {a.gap.hours} ·{" "}
                      {t("Typical stock decrease", "الانخفاض المعتاد")}{" "}
                      {a.gap.units}
                    </p>
                  )}
                  {plans.map((v) => (
                    <p key={v.id}>
                      {v.provider} · {v.reference} · {v.due}{" "}
                      {v.category === "internet" &&
                      v.due <= today &&
                      a?.network === "offline"
                        ? t(
                            "Check renewal as a possible cause",
                            "تحقق من التجديد كسبب محتمل",
                          )
                        : ""}
                    </p>
                  ))}
                  {manager && (
                    <p>
                      {acknowledged.length > 0 && (
                        <>
                          {t(
                            "Mean acknowledgment (min)",
                            "متوسط الاستجابة بالدقائق",
                          )}{" "}
                          {Math.round(delay / 60000 / acknowledged.length)}{" "}
                          ·{" "}
                        </>
                      )}
                      {s?.since && (
                        <>
                          {t("Signal since", "بداية التنبيه")} {fmt(s.since)}{" "}
                          ·{" "}
                        </>
                      )}
                      {t("Past due issues", "بلاغات متأخرة")}{" "}
                      {
                        active.filter((i) => Date.parse(i.sla_due_at) < now)
                          .length
                      }{" "}
                      ·{" "}
                      {!stale && a?.forecast != null
                        ? t(
                            "Gross profit at risk forecast · typical stock decrease × mean stocked lane margin",
                            "توقع الربح المعرّض للخطر · انخفاض المخزون المعتاد × متوسط هامش الخانات المتوفرة",
                          ) +
                          " · " +
                          a.forecast +
                          " LYD"
                        : t(
                            "Gross profit at risk · insufficient verified cost and demand evidence",
                            "الربح المعرّض للخطر · بيانات التكلفة والطلب غير كافية",
                          )}
                    </p>
                  )}
                  <h3 className="font-semibold">
                    {t("Recent activity", "النشاط الأخير")}
                  </h3>
                  {timeline.slice(0, 12).map((v, i) => (
                    <p key={i}>
                      {fmt(v.at)} ·{" "}
                      {v.url ? (
                        <Link className="underline" href={v.url}>
                          {v.text}
                        </Link>
                      ) : (
                        v.text
                      )}
                    </p>
                  ))}
                  <details>
                    <summary className="min-h-11 cursor-pointer">
                      {t(
                        "Hours and alerts · Tripoli",
                        "الدوام والتنبيهات · طرابلس",
                      )}
                    </summary>
                    <p>
                      {t(
                        "Use 08:00-18:00, – (type a hyphen) for closed, or blank for unknown.",
                        "اكتب 08:00-18:00 أو - للإغلاق أو اتركه فارغاً إن كان مجهولاً.",
                      )}
                    </p>
                    <form
                      action={saveOperations}
                      className="grid gap-3 sm:grid-cols-2"
                    >
                      <input type="hidden" name="id" value={m.id} />
                      <input
                        type="hidden"
                        name="version"
                        value={cfg?.version ?? 0}
                      />
                      <input type="hidden" name="kind" value="watch" />
                      {Array.from({ length: 7 }, (_, i) => {
                        const w: number[] | null = cfg?.windows?.[i];
                        return (
                          <label key={i}>
                            {new Date(
                              Date.UTC(2026, 0, 4 + i),
                            ).toLocaleDateString(ar ? "ar-LY" : "en", {
                              weekday: "long",
                              timeZone: "UTC",
                            })}
                            <input
                              name={"day" + i}
                              className="field-input"
                              dir="ltr"
                              defaultValue={
                                !w
                                  ? ""
                                  : !w.length
                                    ? "-"
                                    : w
                                        .map(
                                          (x) =>
                                            String(Math.floor(x / 60)).padStart(
                                              2,
                                              "0",
                                            ) +
                                            ":" +
                                            String(x % 60).padStart(2, "0"),
                                        )
                                        .join("-")
                              }
                            />
                          </label>
                        );
                      })}
                      {coordinator(cfg?.coordinator)}
                      <label>
                        {t("Closed through", "مغلق حتى")}
                        <input
                          type="date"
                          name="pause"
                          className="field-input"
                          defaultValue={cfg?.pause ?? ""}
                        />
                      </label>
                      {["from", "until"].map((k, i) => (
                        <label key={k}>
                          {i
                            ? t("Quiet until", "نهاية الصمت")
                            : t("Quiet from", "بداية الصمت")}
                          <input
                            className="field-input"
                            required
                            type="number"
                            min="0"
                            max="23"
                            name={k}
                            defaultValue={cfg?.["quiet_" + k] ?? (i ? 8 : 22)}
                          />
                        </label>
                      ))}
                      <button className="btn-primary">
                        {t("Save hours", "حفظ الدوام")}
                      </button>
                    </form>
                  </details>
                </div>
              </details>
            );
          },
        )}
      <details
        id="services"
        open={!!services.data?.some((v) => v.due <= today)}
      >
        <summary className="cursor-pointer py-3 font-bold">
          {t("Internet & inspections", "الإنترنت والفحوصات")} ·{" "}
          {services.data?.[0]?.due ?? t("None scheduled", "لا مواعيد")}
        </summary>
        {services.data?.map((v) => service(v))}
        {service()}
      </details>
    </section>
  );
}
