import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { LocalDraftForm } from "@/components/LocalDraft";
import { MachineSiteDistanceFields } from "@/components/MachineSiteDistanceFields";
import { FormField, FormPageLayout, FormSection, PageHeader, PrimaryButton, SecondaryButton } from "@/components/ui";
import { logActivity } from "@/lib/activity-log";
import { getAuthenticatedSupabaseServerClient, getCurrentProfile } from "@/lib/auth";
import { formatSiteLabel, machineBaseLabel } from "@/lib/machine-site-display";
import { normalizedOpenDays, REFILL_WEEKDAYS } from "@/lib/refill-forecast";

function cleanText(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  return text || null;
}

function numberBetween(value: FormDataEntryValue | null, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function isMissingColumnError(error: { code?: string | null; message?: string | null; details?: string | null; hint?: string | null } | null | undefined) {
  const message = `${error?.message ?? ""} ${error?.details ?? ""} ${error?.hint ?? ""}`.toLowerCase();
  return error?.code === "42703" || error?.code === "PGRST204" || (message.includes("column") && message.includes("does not exist"));
}

async function updateMachine(formData: FormData) {
  "use server";
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) return;

  const profile = await getCurrentProfile();
  const id = String(formData.get("id") || "").trim();
  const { data: beforeMachine } = await supabase.from("machines").select("*").eq("id", id).maybeSingle();
  const machineCode = String(formData.get("machine_code") || "").trim();
  const machineDisplayName = String(formData.get("machine_display_name") || machineCode).trim() || machineCode;
  const criticalPercent = numberBetween(formData.get("refill_critical_percent"), 15, 0, 100);
  const todayPercent = Math.max(criticalPercent, numberBetween(formData.get("refill_today_percent"), 30, 0, 100));
  const targetPercent = Math.max(todayPercent, numberBetween(formData.get("refill_target_percent"), 90, 0, 100));
  const manualDailyUnitsText = cleanText(formData.get("refill_manual_daily_units"));
  const distanceText = cleanText(formData.get("distance_from_storage_km"));
  const distanceFromStorageKm = distanceText === null ? null : Number(distanceText);
  if (distanceFromStorageKm !== null && (!Number.isFinite(distanceFromStorageKm) || distanceFromStorageKm < 0)) return;
  const notes = cleanText(formData.get("refill_policy_notes"));
  const calendarStatus = String(formData.get("calendar_status")??"");
  const calendarStart = cleanText(formData.get("calendar_start"));
  const calendarEnd = cleanText(formData.get("calendar_end"));
  const validDate = (value:string) => { const time=Date.parse(value+"T12:00:00Z");return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value; };
  if(calendarStatus && (!["open","closed"].includes(calendarStatus)||!calendarStart||!validDate(calendarStart)||(calendarEnd&&(!validDate(calendarEnd)||calendarEnd<calendarStart)))) redirect(`/machines/${id}/edit?error=invalid_calendar_date`);
  const calendarRule = calendarStatus&&calendarStart ? `@${calendarStatus} ${calendarStart}${calendarEnd?" .. "+calendarEnd:""}` : null;
  const policyNotes = [notes,calendarRule].filter(Boolean).join("\n") || null;
  const payload = {
    machine_code: machineCode,
    machine_display_name: machineDisplayName,
    vms_machine_id: cleanText(formData.get("vms_machine_id")),
    name: machineDisplayName,
    serial_number: cleanText(formData.get("serial_number")),
    machine_type: String(formData.get("machine_type") || "lift"),
    location_id: cleanText(formData.get("location_id")),
    rent_amount: Number(formData.get("rent_amount") || 0),
    status: String(formData.get("status") || "active"),
    target_nsm: Number(formData.get("target_nsm") || 0),
    target_uptime_percent: Number(formData.get("target_uptime_percent") || 98),
    refill_open_days: normalizedOpenDays(formData.getAll("refill_open_days").map(Number)),
    refill_critical_percent: criticalPercent,
    refill_today_percent: todayPercent,
    refill_target_percent: targetPercent,
    refill_minimum_units: Math.max(0, Math.floor(numberBetween(formData.get("refill_minimum_units"), 10, 0, 10000))),
    refill_manual_daily_units: manualDailyUnitsText === null ? null : Math.max(0, numberBetween(manualDailyUnitsText, 0, 0, 10000)),
    refill_policy_notes: policyNotes,
  };

  let updateResult = await supabase
    .from("machines")
    .update(payload)
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (updateResult.error && isMissingColumnError(updateResult.error)) {
    updateResult = await supabase
      .from("machines")
      .update({
        machine_code: payload.machine_code,
        vms_machine_id: payload.vms_machine_id,
        name: payload.name,
        serial_number: payload.serial_number,
        machine_type: payload.machine_type,
        location_id: payload.location_id,
        rent_amount: payload.rent_amount,
        status: payload.status,
        target_nsm: payload.target_nsm,
        target_uptime_percent: payload.target_uptime_percent,
      })
      .eq("id", id)
      .select("*")
      .maybeSingle();
  }
  const afterMachine = updateResult.data;
  if (afterMachine?.location_id) {
    const distanceUpdate = await supabase.from("locations").update({ distance_from_storage_km: distanceFromStorageKm, updated_at: new Date().toISOString() }).eq("id", afterMachine.location_id).select("id").maybeSingle();
    if (distanceUpdate.error) console.error("[machines] Could not save site distance while updating machine", { machine_id: id, location_id: afterMachine.location_id, error: distanceUpdate.error });
  }

  await logActivity({
    profile,
    action: "update",
    entityType: "machine",
    entityId: id,
    entityLabel: afterMachine?.machine_display_name ?? afterMachine?.name ?? payload.name,
    beforeData: beforeMachine,
    afterData: afterMachine ?? payload,
    summary: `Updated machine ${afterMachine?.machine_display_name ?? afterMachine?.name ?? payload.name}`,
  });
  revalidatePath("/machines");
  revalidatePath(`/machines/${id}`);
  revalidatePath("/machines-dashboard");
  revalidatePath("/refills");
  revalidatePath("/locations");
  revalidatePath("/payroll/distances");
  redirect("/machines");
}

export default async function EditMachinePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await getAuthenticatedSupabaseServerClient();
  if (!supabase) notFound();

  const [{ data: machine }, { data: locations }] = await Promise.all([
    supabase.from("machines").select("*").eq("id", id).single(),
    supabase.from("locations").select("*").order("name"),
  ]);
  if (!machine) notFound();
  const openDays = normalizedOpenDays(machine.refill_open_days);

  return (
    <FormPageLayout>
      <PageHeader
        title="Edit machine"
        subtitle="Update the permanent machine identity separately from the current active site."
        breadcrumbs={[{ label: "Machines", href: "/machines" }, { label: machineBaseLabel(machine) }, { label: "Edit machine" }]}
      />
      <LocalDraftForm action={updateMachine} formType="machine" draftKeyParts={[id]} className="space-y-5">
        <input type="hidden" name="id" value={id} />
        <FormSection title="Machine details" description="These values belong to the physical machine and should stay stable even when the site changes.">
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label="Machine code" required>
              <input required name="machine_code" defaultValue={machine.machine_code} className="field-input" />
            </FormField>
            <FormField label="Machine display name" required>
              <input required name="machine_display_name" defaultValue={machine.machine_display_name ?? machine.machine_code ?? machine.name} className="field-input" />
            </FormField>
            <FormField label="VMS Machine ID">
              <input name="vms_machine_id" defaultValue={machine.vms_machine_id || ""} className="field-input" />
            </FormField>
            <FormField label="Serial number">
              <input name="serial_number" defaultValue={machine.serial_number || ""} className="field-input" />
            </FormField>
            <FormField label="Machine type" required>
              <select name="machine_type" defaultValue={machine.machine_type} className="field-input">
                <option value="lift">lift</option>
                <option value="non-lift">non-lift</option>
                <option value="coffee">coffee</option>
                <option value="other">other</option>
              </select>
            </FormField>
            <FormField label="Status" required>
              <select name="status" defaultValue={machine.status} className="field-input">
                <option value="planned">planned</option>
                <option value="standby">standby</option>
                <option value="active">active</option>
                <option value="inactive">inactive</option>
                <option value="maintenance">maintenance</option>
                <option value="incoming">incoming</option>
                <option value="relocated">relocated</option>
                <option value="retired">retired</option>
              </select>
            </FormField>
          </div>
        </FormSection>
        <FormSection title="Active site" description="Choose the exact current site here. The area stays with the location record, not the machine itself.">
          <div className="grid gap-4 md:grid-cols-2">
            <MachineSiteDistanceFields
              initialLocationId={machine.location_id || ""}
              locations={(locations ?? []).map((location: any) => ({
                id: location.id,
                label: formatSiteLabel(location, { includeArea: true, fallback: location.name ?? "Unknown site" }),
                distance_from_storage_km: location.distance_from_storage_km,
              }))}
            />
            <FormField label="Rent LYD">
              <input type="number" step="0.01" name="rent_amount" defaultValue={machine.rent_amount ?? 0} className="field-input" />
            </FormField>
            <FormField label="Target NSM">
              <input type="number" step="0.01" name="target_nsm" defaultValue={machine.target_nsm ?? 0} className="field-input" />
            </FormField>
            <FormField label="Target Uptime %">
              <input type="number" step="0.01" name="target_uptime_percent" defaultValue={machine.target_uptime_percent ?? 98} className="field-input" />
            </FormField>
          </div>
        </FormSection>
        <FormSection title="Refill timing policy" description="Tell Snacky OS when this site operates and how early this machine should be refilled. The forecast combines these rules with live XY stock and observed depletion.">
          <div className="space-y-5">
            <FormField label="Site operating days" required>
              <div className="grid gap-2 sm:grid-cols-4 lg:grid-cols-7">
                {REFILL_WEEKDAYS.map((day) => (
                  <label key={day.value} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700">
                    <input type="checkbox" name="refill_open_days" value={day.value} defaultChecked={openDays.includes(day.value)} className="h-4 w-4" />
                    {day.label}
                  </label>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">Example: uncheck Friday for a university that is closed Friday. A hospital can remain open all seven days.</p>
            </FormField>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              <FormField label="Critical stock %">
                <input type="number" min="0" max="100" step="1" name="refill_critical_percent" defaultValue={machine.refill_critical_percent ?? 15} className="field-input" />
              </FormField>
              <FormField label="Fill-today stock %">
                <input type="number" min="0" max="100" step="1" name="refill_today_percent" defaultValue={machine.refill_today_percent ?? 30} className="field-input" />
              </FormField>
              <FormField label="Target after refill %">
                <input type="number" min="0" max="100" step="1" name="refill_target_percent" defaultValue={machine.refill_target_percent ?? 90} className="field-input" />
              </FormField>
              <FormField label="Minimum useful visit units">
                <input type="number" min="0" step="1" name="refill_minimum_units" defaultValue={machine.refill_minimum_units ?? 10} className="field-input" />
              </FormField>
              <FormField label="Manual units/day override">
                <input type="number" min="0" step="0.1" name="refill_manual_daily_units" defaultValue={machine.refill_manual_daily_units ?? ""} placeholder="Use observed trend" className="field-input" />
              </FormField>
            </div>
            <FormField label="Date-specific site access / مواعيد الإغلاق والفتح">
              <p className="text-sm text-slate-600">Record a confirmed opening, holiday, exam closure, or restricted-access period. Universities and schools need a confirmed weekly schedule (@weekly-confirmed in notes) or a dated opening confirmation. A date range can cover a confirmed term. Closing rules take precedence. Confirmed ranges follow the weekly schedule; a single confirmed opening can override a normal closed weekday.</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                <label className="text-sm">Status / الحالة<select name="calendar_status" defaultValue="" className="field-input"><option value="">No new entry</option><option value="open">Confirmed open / مفتوح</option><option value="closed">Closed / مغلق</option></select></label>
                <label className="text-sm">From / من<input name="calendar_start" type="date" className="field-input"/></label>
                <label className="text-sm">Through (optional) / إلى<input name="calendar_end" type="date" className="field-input"/></label>
              </div>
              <p className="mt-2 text-xs text-slate-500">Saved calendar entries appear in the notes below. Remove or correct an obsolete rule there. Add @weekly-confirmed on its own line only after confirming the regular days. Add @verify to require date-specific confirmation. Partial-day rules such as @time-restricted 5 16:00 exclude untimed Friday visits; arrange timed visits manually.</p>
            </FormField>
            <FormField label="Policy notes and opening calendar">
              <textarea name="refill_policy_notes" defaultValue={machine.refill_policy_notes ?? ""} placeholder="Exam week, restricted access time, seasonal closure…" className="field-input min-h-24" />
            </FormField>
          </div>
        </FormSection>
        <div className="flex gap-3">
          <PrimaryButton>Save changes</PrimaryButton>
          <SecondaryButton href="/machines">Cancel</SecondaryButton>
        </div>
      </LocalDraftForm>
    </FormPageLayout>
  );
}
