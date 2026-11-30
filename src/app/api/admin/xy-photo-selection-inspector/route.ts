import {NextResponse} from "next/server";
import {getOwnerPhotoInspection,postOwnerPhotoInspection} from "@/lib/owner-photo-inspection";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=90;
export async function GET(request:Request){
 if (process.env.SNACKY_ENABLE_QA_LAB !== "true") return NextResponse.json({ok:false,error:"Testing area retired."},{status:410});
 return getOwnerPhotoInspection(request);
}
export async function POST(request:Request){
 if (process.env.SNACKY_ENABLE_QA_LAB !== "true") return NextResponse.json({ok:false,error:"Testing area retired."},{status:410});
 return postOwnerPhotoInspection(request);
}
