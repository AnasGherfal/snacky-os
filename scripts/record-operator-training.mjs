import fs from "node:fs";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {chromium}=require("../.qa/browser/node_modules/playwright");
const base="http://127.0.0.1:3000";
const routeId="11111111-1111-4111-8111-000000000001",stopId="11111111-1111-4111-8111-000000000002",machineId="11111111-1111-4111-8111-000000000003";
const stopPath="/operator/routes/"+routeId+"/stops/"+stopId;
const apiPath="/api"+stopPath;
const products=[
 {id:"11111111-1111-4111-8111-000000000010",name:"Doritos Nacho",sku:"DEMO-1",barcode:null,category:"Chips",brand:"Doritos",availableQty:20,currentSellingPriceLyd:5},
 {id:"11111111-1111-4111-8111-000000000011",name:"Spuds Cheese Twist",sku:"DEMO-2",barcode:null,category:"Chips",brand:"Spuds",availableQty:20,currentSellingPriceLyd:3},
 {id:"11111111-1111-4111-8111-000000000012",name:"Spuds Lime",sku:"DEMO-3",barcode:null,category:"Chips",brand:"Spuds",availableQty:20,currentSellingPriceLyd:3}
];
const vendors=["0101","0102","0103"];
let slots=[{slotCode:"001",productId:products[0].id,productName:products[0].name,vmsProductId:vendors[0],vmsProductName:products[0].name,imageUrl:null,currentQty:4,capacity:12,priceLyd:5,capturedAt:new Date().toISOString(),plannedProductId:null,plannedProductName:null,mismatch:false,liveStockKnown:true},{slotCode:"002",productId:products[1].id,productName:products[1].name,vmsProductId:vendors[1],vmsProductName:products[1].name,imageUrl:null,currentQty:6,capacity:12,priceLyd:3,capturedAt:new Date().toISOString(),plannedProductId:null,plannedProductName:null,mismatch:false,liveStockKnown:true}];
let productSaves=0,priceSaves=0;
const stop=()=>({routeId,stopId,machineId,machineName:"ماكينة تدريبية",machineCode:"DEMO-001",location:"تدريب المشغل",stopStatus:"in_progress",routeStatus:"in_progress",refillItems:[],machineLayout:slots,productOptions:products,productCatalogDeferred:false,machineProductOptions:products,machineStorageProductOptions:products,manualSaleProductOptions:products,machineStorageStock:[],manualSales:[],adjustments:[],queuedXyChanges:[],hiddenSelections:[],machineIssues:[],extraItems:[],hasCompletionPhoto:false,banknoteTopup:null,banknoteTopupUnavailable:false});
const dir="diagnostics/operator-training";
fs.mkdirSync(dir,{recursive:true});
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,locale:"ar-LY",recordVideo:{dir,size:{width:390,height:844}},serviceWorkers:"block"});
await context.addCookies([{name:"snacky_os_language",value:"ar",url:base},{name:"snacky-auth-access-token",value:"isolated-fixture",url:base}]);
await context.route("**/*",async route=>{
 const request=route.request(),u=new URL(request.url());
 if(u.origin!==base){await route.abort();return;}
 if(!u.pathname.startsWith("/api/")){if(request.method()!=="GET"){await route.abort();return;}await route.continue();return;}
 const json=body=>route.fulfill({status:200,json:body});
 if(u.pathname==="/api/auth/session")return json({ok:true,authenticated:true,expiresAt:Date.now()+86400000,secondsUntilExpiry:86400});
 if(u.pathname===apiPath&&request.method()==="GET")return json(stop());
 if(u.pathname===apiPath+"/xy-live-layout")return json({ok:true,source:"xy_live",fetchedAt:new Date().toISOString(),slots,finalReview:{rows:slots.map(({slotCode,vmsProductId,currentQty,capacity,priceLyd})=>({slotCode,vmsProductId,currentQty,capacity,priceLyd})),expectedCodes:slots.map(s=>s.slotCode),problems:[],ignoredCodes:[]}});
 if(u.pathname===apiPath+"/xy-slot-product"&&request.method()==="POST"){
   const b=request.postDataJSON(),i=products.findIndex(p=>p.id===b.productId);assert.ok(i>=0);
   slots=slots.map(s=>s.slotCode===b.slotCode?{...s,productId:products[i].id,productName:products[i].name,vmsProductName:products[i].name,vmsProductId:vendors[i],priceLyd:b.priceLyd??products[i].currentSellingPriceLyd,currentQty:b.actualSlotQty??s.currentQty}:s);
   productSaves++;return json({success:true,verified:true,slot:slots.find(s=>s.slotCode===b.slotCode)});
 }
 if(u.pathname===apiPath+"/xy-final-quantities"&&request.method()==="POST"){
   const b=request.postDataJSON();for(const edit of b.selections){slots=slots.map(s=>s.slotCode===edit.slotCode?{...s,priceLyd:edit.priceLyd??s.priceLyd,currentQty:edit.finalQty??s.currentQty}:s);}
   priceSaves++;return json({ok:true,queued:b.selections.length,syncStatus:"pending"});
 }
 if(u.pathname.endsWith("/safety-check"))return json({success:true,installed:true,confirmed:false});
 if(u.pathname.endsWith("/cash"))return json({success:true,installed:true,status:"pending"});
 if(u.pathname.endsWith("/quantity-confirmation"))return json({success:true,installed:true,confirmed:false,confirmation:null});
 if(request.method()!=="GET")return route.fulfill({status:403,json:{error:"Training only: unexpected write blocked."}});
 return json({ok:true,success:true,notifications:[],items:[],unreadCount:0,data:[]});
});
const page=await context.newPage();
page.on("pageerror",e=>console.warn("PAGE",e.message));
const hold=ms=>page.waitForTimeout(ms);
const screen=async name=>{await page.screenshot({path:dir+"/"+name+".png"});};
const caption=async message=>page.evaluate(message=>{
 let el=document.getElementById("training-caption");
 if(!el){el=document.createElement("div");el.id="training-caption";Object.assign(el.style,{position:"fixed",bottom:"64px",left:"10px",right:"10px",zIndex:"99999",pointerEvents:"none",background:"#164e38",color:"white",font:"bold 15px sans-serif",lineHeight:"1.6",textAlign:"center",direction:"rtl",padding:"9px 12px",borderRadius:"10px",boxShadow:"0 2px 12px #0003"});document.body.append(el);}el.textContent=message;
},message);
const locate=async loc=>{await loc.scrollIntoViewIfNeeded();await page.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}),await loc.elementHandle());await hold(650);};
const tap=async loc=>{await locate(loc);const rect=await loc.boundingBox();if(rect){await page.evaluate(({x,y})=>{const ring=document.createElement("div");Object.assign(ring.style,{position:"fixed",left:(x-16)+"px",top:(y-16)+"px",width:"32px",height:"32px",border:"3px solid #ff7900",borderRadius:"100%",background:"#ff790033",zIndex:"100000",pointerEvents:"none"});document.body.append(ring);setTimeout(()=>ring.remove(),900);},{x:rect.x+rect.width/2,y:rect.y+rect.height/2});}await hold(250);await loc.click();await hold(750);};
try{
 await page.goto(base+stopPath,{waitUntil:"domcontentloaded",timeout:120000});
 await page.getByRole("heading",{name:"خانات الجهاز",exact:true}).waitFor({timeout:90000});
 await caption("تدريب على واجهة سناكي الفعلية — بيانات تجريبية فقط");
 await locate(page.getByRole("heading",{name:"خانات الجهاز",exact:true}));await hold(2600);await screen("01-selections");
 const section=page.getByRole("region",{name:"مخزون خانات الجهاز"});
 await caption("افتح الصف وحدد رقم الخانة الموجود على الماكينة.");
 const row=section.getByRole("button",{name:/الصف 0/}).first();
 if(await row.getAttribute("aria-expanded")==="false")await tap(row);
 const search=page.getByRole("button",{name:"البحث عن منتج بديل للخانة 001"});
 await locate(search);await hold(2200);await screen("02-lane");
 await caption("اضغط بحث، واختر الصنف والنكهة الصحيحة.");
 await tap(search);const input=page.getByRole("searchbox",{name:"بحث المنتجات للخانة 001"});await input.fill("Spuds Lime");await hold(1800);await screen("03-search");
 await tap(page.getByRole("option",{name:/Spuds Lime/}));
 await caption("راجع سعر البيع حسب الموقع، والعدد النهائي الموجود داخل الخانة.");
 const price=page.getByRole("spinbutton",{name:"سعر الخانة 001"}),qty=page.getByRole("spinbutton",{name:"العدد النهائي للخانة 001"});
 await locate(qty);await qty.fill("8");await hold(1100);
 await locate(price);await price.fill("3");await hold(1700);await screen("04-price-qty");
 const card=price.locator("xpath=../..");
 await caption("اضغط حفظ الخانة. انتظر تأكيد الحفظ.");
 await tap(card.getByRole("button",{name:"حفظ الخانة",exact:true}));
 await page.getByText("تم الحفظ والتحقق في XY.",{exact:true}).waitFor({timeout:15000});
 await hold(2700);await screen("05-verified");
 await caption("لتعديل السعر فقط: غيّر السعر في الخانة المطلوبة ثم احفظها.");
 const price2=page.getByRole("spinbutton",{name:"سعر الخانة 002"});await locate(price2);await price2.fill("4");await tap(price2.locator("xpath=../..").getByRole("button",{name:"حفظ الخانة",exact:true}));await hold(1500);
 await caption("إذا ظهرت حالة معلقة، اضغط تحديث XY وتأكد من النتيجة.");
 await tap(page.getByRole("button",{name:"تحديث XY",exact:true}));await hold(1500);await screen("06-refresh");
 const bank=page.locator("#banknote-topup");
 await caption("سجل عدد أوراق الدينار التي أضفتها فعلياً للفكة.");
 await locate(bank.getByRole("heading"));await hold(1800);await screen("07-notes");
 await tap(bank.getByRole("button",{name:"10",exact:true}));
 await caption("إذا أخذت عشر أوراق من نقد نفس الماكينة، اختر المصدر الأول.");
 await tap(bank.getByRole("radio",{name:"من الكاش اللي سحبته من نفس الماكينة"}));await hold(2400);await screen("08-source-cash");
 await caption("إذا كانت من مصدر آخر، اختر المصدر الآخر.");
 await tap(bank.getByRole("radio",{name:/من مصدر آخر/}));await hold(2200);await screen("09-source-other");
 await caption("إذا لم تضف أي أوراق، اختر صفر. يتحفظ العدد مع إنهاء الموقع.");
 await tap(bank.getByRole("button",{name:"0 — ما زدتش فكة",exact:true}));await hold(2300);await screen("10-zero");
 await caption("قبل المغادرة، اقرأ الكميات والأسعار النهائية وقارنها بالماكينة.");
 const review=page.locator("#final-machine-review");
 await tap(review.getByRole("button",{name:"قراءة الكميات والأسعار النهائية",exact:true}));
 await review.getByText("المنتجات والكميات النهائية والأسعار الفعلية مطابقة لهذا الرف",{exact:true}).first().waitFor({timeout:15000});
 await locate(review.getByText("المنتجات والكميات النهائية والأسعار الفعلية مطابقة لهذا الرف",{exact:true}).first());
 await hold(1800);await screen("11-review");
 for(const box of await review.getByRole("checkbox").all()){await tap(box);}
 await tap(review.getByRole("button",{name:"تأكيد مراجعة الماكينة النهائية",exact:true}));
 await caption("بعد اكتمال جميع الفحوصات فقط، اضغط إنهاء الموقع.");
 const finish=page.getByRole("button",{name:"إنهاء الموقع",exact:true}).last();await locate(finish);await hold(2500);await screen("12-finish");
 assert.equal(productSaves,1);assert.equal(priceSaves,1);
 fs.writeFileSync(dir+"/capture-status.json",JSON.stringify({source:"unmodified operator stop page, actual Snacky OS components and stylesheet, local mocked API",productSaves,priceSaves,productionWrites:0,completed:true},null,2));
}finally{await context.close();await browser.close();}
