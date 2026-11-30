/** QA smoke creates temporary users. Refuse network databases and external
 * app URLs: never send test sessions or write QA records to operational data. */
export function localQaUrl(value){
 if(!value)return false;
 try{
  const url=new URL(value);
  return ["http:","https:"].includes(url.protocol)&&["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==="/";
 }catch{return false;}
}
export function qaSmokeReadiness(env){
 const requested=env.SNACKY_SMOKE_LOCAL_QA==="1";
 const required=env.SNACKY_SMOKE_REQUIRED==="1";
 const baseUrl=env.SNACKY_SMOKE_BASE_URL??"http://127.0.0.1:3001";
 if(!requested)return {run:false,fail:required,reason:"Set SNACKY_SMOKE_LOCAL_QA=1 for a disposable local QA environment."};
 if(!localQaUrl(baseUrl)||!localQaUrl(env.NEXT_PUBLIC_SUPABASE_URL))return {run:false,fail:true,reason:"QA smoke requires loopback application and Supabase URLs; remote environments are prohibited."};
 if(!env.NEXT_PUBLIC_SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY)return {run:false,fail:true,reason:"Local QA keys are missing."};
 return {run:true,fail:false,reason:null};
}
export function classifyQaPage({status,location,body=""},expected,baseUrl="http://127.0.0.1:3001"){
 if(expected==="allowed"){
  return status===200&&!location&&!/Application error:|Server Components render|<title>404:|NEXT_HTTP_ERROR_FALLBACK;404|NEXT_REDIRECT;|<meta[^>]+id=["\x27]__next-page-redirect/i.test(body);
 }
 if(expected==="denied"){
  if(![303,307,308].includes(status)||typeof location!=="string")return false;
  try{const base=new URL(baseUrl),url=new URL(location,base);return url.origin===base.origin&&url.pathname==="/unauthorized";}catch{return false;}
 }
 return false;
}
