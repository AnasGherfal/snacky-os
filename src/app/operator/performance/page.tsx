import { redirect } from "next/navigation";
import { ErrorState, PageHeader, SectionCard } from "@/components/ui";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { canExecuteRoutes } from "@/lib/authz";
import { getServerI18n } from "@/lib/i18n/server";
export const dynamic = "force-dynamic";
export default async function OperatorPerformancePage() {
 const { locale } = await getServerI18n();
 const tr = (en: string, ar: string) => locale === "ar" ? ar : en;
 const profile = await getCurrentProfile();
 if (!profile) redirect("/login?next=/operator/performance");
 if (!profile.team_member_id || !canExecuteRoutes(profile)) redirect("/unauthorized");
 const supabase = await getAuthenticatedSupabaseServerClient();
 if (!supabase) return <ErrorState title={tr("Performance unavailable","سجل الأداء غير متاح")} body={tr("Please try again.","يرجى المحاولة مرة أخرى.")} />;
  // Incident records are private to the signed-in operator. Use their own
  // authenticated session and an explicit team-member filter as well as RLS.
  const incidentResult = profile.team_member_id
    ? await supabase.from("operator_incidents")
      .select("id,incident_date,description,severity,status,deduction_amount_lyd")
      .eq("operator_id", profile.team_member_id)
      .order("incident_date", { ascending: false })
      .order("created_at", { ascending: false })
    : null;
  const ownIncidents = incidentResult?.data ?? [];
  const incidentStatus = (status: string) => {
    switch (status) {
      case "pending": return tr("Pending review", "قيد المراجعة");
      case "approved": return tr("Approved", "معتمد");
      case "applied_to_payroll": return tr("Applied to payroll", "تم الخصم من المرتب");
      case "cancelled": return tr("Cancelled", "ملغى");
      default: return status;
    }
  };
  const incidentSeverity = (severity: string) => {
    switch (severity) {
      case "level_1_small": return tr("Minor", "بسيطة");
      case "level_2_medium": return tr("Medium", "متوسطة");
      case "level_3_serious": return tr("Serious", "جسيمة");
      case "level_4_critical": return tr("Critical", "حرجة");
      default: return severity;
    }
  };

 const pending=ownIncidents.filter(i=>i.status==="pending").length;
 const approved=ownIncidents.filter(i=>i.status==="approved").reduce((sum,i)=>sum+Number(i.deduction_amount_lyd||0),0);
 const applied=ownIncidents.filter(i=>i.status==="applied_to_payroll").reduce((sum,i)=>sum+Number(i.deduction_amount_lyd||0),0);
 return <div className="space-y-4" dir={locale==="ar"?"rtl":"ltr"}>
 <PageHeader title={tr("Performance & deductions","الأداء والخصومات")} subtitle={tr("Your personal accountability record","سجل المتابعة والمساءلة الخاص بك")} />
 {!incidentResult?.error && <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
 {[{label:tr("Pending review","قيد المراجعة"),value:pending.toString()},{label:tr("Approved, not applied","خصومات معتمدة لم تطبق"),value:approved.toFixed(2)+" LYD"},{label:tr("Applied — all time","خصومات منفذة — كامل السجل"),value:applied.toFixed(2)+" LYD"}].map(item=><div key={item.label} className="rounded-xl border bg-white p-4"><p className="text-sm text-slate-600">{item.label}</p><p className="mt-1 text-xl font-bold tabular-nums"><bdi>{item.value}</bdi></p></div>)}
 </div>}
        {profile.team_member_id ? (
          <SectionCard>
            <div className="p-4" dir={locale === "ar" ? "rtl" : "ltr"}>
              <h2 className="text-base font-semibold text-slate-900">{tr("Incident history", "سجل المخالفات")}</h2>
              <p className="mt-1 text-sm text-slate-600">{tr("Your own recorded incidents. Pending entries are not approved deductions. Contact management to provide an explanation or request a correction.", "سجل المخالفات الخاص بك فقط. المخالفات قيد المراجعة ليست خصومات معتمدة. تواصل مع الإدارة لتقديم توضيح أو طلب تصحيح.")}</p>
              {incidentResult?.error ? (
                <p role="alert" className="mt-3 text-sm text-rose-700">{tr("Could not load your incident history. Refresh to try again.", "تعذر تحميل سجل المخالفات. حدّث الصفحة للمحاولة مرة أخرى.")}</p>
              ) : ownIncidents.length === 0 ? (
                <p className="mt-3 text-sm text-slate-600">{tr("No recorded incidents.", "لا توجد مخالفات مسجلة.")}</p>
              ) : (
                <div className="mt-3 space-y-3">
                  {ownIncidents.map((incident) => (
                    <article key={incident.id} className="rounded-xl border border-slate-200 bg-white p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p dir="ltr" className="text-sm font-semibold tabular-nums text-slate-700">{incident.incident_date}</p>
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${incident.status === "pending" ? "bg-amber-100 text-amber-950" : "bg-slate-100 text-slate-700"}`}>{incidentStatus(String(incident.status))}</span>
                      </div>
                      <p className="mt-2 break-words text-sm text-slate-900">{incident.description}</p>
                      <p className="mt-2 text-xs text-slate-600">{tr("Severity", "درجة المخالفة")}: {incidentSeverity(String(incident.severity))}</p>
                      <p className="mt-2 text-sm font-semibold text-slate-800">{incident.status === "cancelled" ? tr("No deduction", "لا يوجد خصم") : incident.status === "pending" && Number(incident.deduction_amount_lyd) === 0 ? tr("Deduction not decided", "لم تحدد قيمة الخصم") : `${incident.status === "pending" ? tr("Proposed deduction", "الخصم المقترح") : tr("Deduction", "الخصم")}: ${Number(incident.deduction_amount_lyd).toFixed(2)} LYD`}</p>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </SectionCard>
        ) : null}


 </div>;
}
