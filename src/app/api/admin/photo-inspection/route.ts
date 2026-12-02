import {getOwnerPhotoInspection,postOwnerPhotoInspection} from "@/lib/owner-photo-inspection";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=90;
export async function GET(request:Request){return getOwnerPhotoInspection(request);}
export async function POST(request:Request){return postOwnerPhotoInspection(request);}
