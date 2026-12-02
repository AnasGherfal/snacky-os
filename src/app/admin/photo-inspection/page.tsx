import {redirect} from "next/navigation";
import {getCurrentProfile} from "@/lib/auth";
import {hasRole} from "@/lib/authz";
import {getServerI18n} from "@/lib/i18n/server";
import {PageHeader,SecondaryButton} from "@/components/ui";
import {MachinePhotoInspector} from "@/components/testing-lab/MachinePhotoInspector";
export const dynamic="force-dynamic";
export default async function PhotoInspectionPage(){
 const profile=await getCurrentProfile();
 if(!profile)redirect("/login");
 if(profile.active_status!=="active"||!hasRole(profile,"owner"))redirect("/unauthorized");
 const {locale}=await getServerI18n(),tr=(en:string,ar:string)=>locale==="ar"?ar:en;
 return <div className="space-y-4" dir={locale==="ar"?"rtl":"ltr"}><PageHeader title={tr("Photo recognition verification","التحقق من التعرف على المنتجات بالصور")} subtitle={tr("Test the same reference-assisted recognition used on operator routes without modifying any machine or inventory.","اختبر التعرف بالصور المرجعية المستخدم في جولات المشغلين دون تعديل أي ماكينة أو مخزون.")} action={<SecondaryButton href="/admin/vms-api">{tr("Back to XY integration","العودة لربط XY")}</SecondaryButton>}/><MachinePhotoInspector endpoint="/api/admin/photo-inspection" assessmentEnabled/></div>;
}
