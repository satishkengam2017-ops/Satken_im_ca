/* ══════════════════════════════════════════════════════════════
   PRICE SCAN — staff-facing barcode lookup against the products
   catalogue, plus the handoff to the customer-facing display.

   LOOKUP ONLY. This module never calls increment_scan and never
   writes to inventory_items or unmatched_scans — the existing
   stock-count scanner in app.js owns all of that.

   No top-level DOM or Supabase access, so Node can require() this
   file for unit tests. Wiring is via inline onclick in index.html.
   ══════════════════════════════════════════════════════════════ */

var PRICESCAN_CHANNEL='satken-customer';
var PRICESCAN_STORAGE_KEY='satken_customer_product';

// products.js owns PRODUCT_BARCODE_RE in the browser; this fallback exists only
// so the module can be required under Node for unit tests.
if(typeof PRODUCT_BARCODE_RE==='undefined'){
  var PRODUCT_BARCODE_RE=/^[A-Za-z0-9\-\.\ ]+$/;
}

function normalizeBarcode(raw){
  if(raw===null||raw===undefined)return '';
  return String(raw).trim().toUpperCase();
}

function classifyBarcode(raw){
  var barcode=normalizeBarcode(raw);
  if(!barcode)return {status:'empty', barcode:''};
  if(!PRODUCT_BARCODE_RE.test(barcode))return {status:'invalid', barcode:barcode};
  return {status:'ok', barcode:barcode};
}

/* The payload sent to the customer screen. Prices and the derived discount
   are copied verbatim from the database row — discount_pct and
   savings_amount are generated columns, so they are authoritative and must
   never be recomputed into something more flattering here. Internal ids are
   deliberately excluded: the customer window has no need for them. */
function buildCustomerPayload(p){
  if(!p)return null;
  return {
    itemName:p.item_name||'',
    itemCode:p.item_code||'',
    barcode:p.barcode||'',
    mrp:p.mrp,
    salePrice:p.sale_price,
    discountPct:p.discount_pct,
    savingsAmount:p.savings_amount,
    sentAt:Date.now()
  };
}

/* ── LOOKUP ── */

var psCurrentProduct=null;
var psLookupSeq=0;
/* The barcode shown on the current not-found card. Captured when that card is
   rendered rather than re-read from the DOM or the manual input later: the
   input is freely editable after a lookup, so trusting it could attach a
   different barcode to a newly created product than the one on screen. */
var psNotFoundBarcode=null;

async function lookupProductByBarcode(raw){
  var check=classifyBarcode(raw);
  if(check.status!=='ok')return check;

  var res=await sb.from('products').select('*')
    .eq('org_id',currentOrgId).eq('barcode',check.barcode).maybeSingle();

  if(res.error)return {status:'error', barcode:check.barcode, message:res.error.message};
  if(!res.data)return {status:'notfound', barcode:check.barcode};
  return {status:'found', barcode:check.barcode, product:res.data};
}

async function runLookup(raw){
  var seq=++psLookupSeq;
  var statusEl=document.getElementById('ps-status');
  var resultEl=document.getElementById('ps-result');
  resultEl.innerHTML='<div class="ps-card">Looking up…</div>';

  var result=await lookupProductByBarcode(raw);
  if(seq!==psLookupSeq)return; // a newer scan superseded this lookup

  if(statusEl)statusEl.textContent=(result.status==='found')
    ? 'Found: '+result.product.item_name
    : 'Tap Start to scan';
  renderScanResult(result);
}

function submitManualBarcode(){
  var el=document.getElementById('ps-manual-barcode');
  runLookup(el.value);
}

function scanAnother(){
  psCurrentProduct=null;
  psNotFoundBarcode=null;
  document.getElementById('ps-result').innerHTML='';
  var el=document.getElementById('ps-manual-barcode');
  if(el)el.value='';
  var statusEl=document.getElementById('ps-status');
  if(statusEl)statusEl.textContent='Tap Start to scan';
}

function focusManualBarcode(){
  var el=document.getElementById('ps-manual-barcode');
  if(el){ el.value=''; el.focus(); }
}

/* ── RENDER ── */

function renderScanResult(result){
  var el=document.getElementById('ps-result');
  psCurrentProduct=null;
  psNotFoundBarcode=null;

  if(result.status==='empty'){
    el.innerHTML='<div class="ps-card"><div class="ps-error">Enter or scan a barcode first.</div></div>';
    return;
  }

  if(result.status==='invalid'){
    el.innerHTML='<div class="ps-card"><div class="ps-error">That barcode contains characters we don\'t recognise. Letters, numbers, "-", "." and spaces only.</div></div>';
    return;
  }

  if(result.status==='error'){
    el.innerHTML='<div class="ps-card"><div class="ps-error">Could not look that up: '+escapeHtml(result.message||'unknown error')+'</div></div>';
    return;
  }

  if(result.status==='notfound'){
    psNotFoundBarcode=result.barcode;
    el.innerHTML='<div class="ps-card notfound">'+
      '<div class="ps-notfound-title">Product Not Found</div>'+
      '<div class="ps-meta">Barcode: '+escapeHtml(result.barcode)+'</div>'+
      '<div class="ps-actions" style="margin-top:14px">'+
        '<button class="btn btn-gold" onclick="scanAnother()">Scan Again</button>'+
        '<button class="btn btn-outline" onclick="focusManualBarcode()">Enter Barcode</button>'+
        (isProductAdmin()
          ? '<button class="btn btn-outline" onclick="addProductForScannedBarcode()">Add Product</button>'
          : '')+
      '</div>'+
    '</div>';
    return;
  }

  var p=result.product;
  psCurrentProduct=p;

  // Discount and savings come from the database's generated columns. If either
  // is absent we omit that line rather than computing a substitute — an
  // invented discount would be worse than none.
  var hasOffer=Number(p.discount_pct)>0;

  el.innerHTML='<div class="ps-card">'+
    '<div class="ps-name">'+escapeHtml(p.item_name)+'</div>'+
    (p.item_code?'<div class="ps-meta">Item Code: '+escapeHtml(p.item_code)+'</div>':'')+
    '<div class="ps-meta">Barcode: '+escapeHtml(p.barcode)+'</div>'+
    '<div class="ps-prices">'+
      '<span class="ps-mrp">MRP '+formatMoney(p.mrp)+'</span>'+
      '<span class="ps-sale">'+formatMoney(p.sale_price)+'</span>'+
    '</div>'+
    (hasOffer
      ? '<div class="ps-offer">'+
          '<span class="ps-discount">'+formatDiscount(p.discount_pct)+' OFF</span>'+
          '<span class="ps-savings">You Save '+formatMoney(p.savings_amount)+'</span>'+
        '</div>'
      : '')+
    '<div class="ps-actions">'+
      '<button class="btn btn-gold" onclick="showCustomer()">Show Customer</button>'+
      '<button class="btn btn-outline" onclick="scanAnother()">Scan Another</button>'+
    '</div>'+
  '</div>';
}

function addProductForScannedBarcode(){
  // Always the barcode the not-found card is actually showing. The manual
  // input is deliberately not consulted: it stays editable after a lookup, so
  // using it could create a product under a barcode the user never searched.
  if(!psNotFoundBarcode)return;
  openProductModal(null, psNotFoundBarcode);
}

/* ── CAMERA ──
   A second, independent ZXing reader. app.js owns `codeReader`/`controls` and
   the #video element for stock counting; this module owns psCodeReader and
   #ps-video and never touches those. Both scanners cannot hold the camera at
   once, so starting this one stops that one first. */

var psCodeReader=null;

function startPriceScanCamera(){
  var zx=window.ZXingBrowser||window.ZXing;
  var statusEl=document.getElementById('ps-status');
  if(!zx){ statusEl.textContent='Scanner library error — please refresh.'; return; }

  // Release the camera from the stock-count scanner if it is running.
  if(typeof stopCamera==='function'){
    try{ stopCamera(); }catch(e){}
  }

  bindPriceScanLifecycle();

  var btn=document.getElementById('ps-start-btn');
  btn.disabled=true;
  statusEl.textContent='Starting camera…';

  try{
    var hints=new Map();
    var formats=[
      zx.BarcodeFormat.EAN_13,
      zx.BarcodeFormat.EAN_8,
      zx.BarcodeFormat.UPC_A,
      zx.BarcodeFormat.UPC_E,
      zx.BarcodeFormat.CODE_128
      // Retail barcodes only. Every format above carries a check digit ZXing
      // verifies; CODE_39 and ITF do not reliably, and were misreading.
      // Keep this list in step with startCamera() in app.js.
    ].filter(Boolean);
    if(formats.length>0)hints.set(zx.DecodeHintType?zx.DecodeHintType.POSSIBLE_FORMATS:2, formats);
    psCodeReader=new zx.BrowserMultiFormatReader(hints);
  }catch(e){
    statusEl.textContent='Scanner error: '+e.message;
    btn.disabled=false;
    return;
  }

  try{
  psCodeReader.decodeFromConstraints(
    {video:{facingMode:'environment',width:{ideal:1280},height:{ideal:720}}},
    document.getElementById('ps-video'),
    function(result,err){ if(result)onPriceScanDetected(result.getText()); }
  ).then(function(){
    document.getElementById('ps-placeholder').style.display='none';
    document.getElementById('ps-scanline').style.display='block';
    document.getElementById('ps-start-btn').style.display='none';
    document.getElementById('ps-stop-btn').style.display='';
    statusEl.textContent='Point camera at a barcode…';
  }).catch(function(err){
    var msg='Camera error.';
    if(err.name==='NotAllowedError')msg='Camera permission denied — allow camera access in your browser settings.';
    else if(err.name==='NotFoundError')msg='No camera found on this device.';
    else if(err.name==='NotReadableError')msg='Camera is in use by another app or tab.';
    else msg='Camera error: '+err.message;
    statusEl.textContent=msg;
    btn.disabled=false;
  });
  }catch(e){
    // Some builds/browsers throw synchronously rather than rejecting, which
    // would otherwise strand the button disabled on "Starting camera…".
    stopPriceScanCamera();
    statusEl.textContent='Camera error: '+e.message;
    btn.disabled=false;
  }
}

function stopPriceScanCamera(){
  if(psCodeReader){ try{ psCodeReader.reset(); }catch(e){} psCodeReader=null; }
  // Drop any half-confirmed code: it must not pair with a frame from the next
  // session and commit a barcode the user never meant to scan.
  clearPriceScanPending();
  var ph=document.getElementById('ps-placeholder');
  if(ph)ph.style.display='flex';
  var line=document.getElementById('ps-scanline');
  if(line)line.style.display='none';
  var start=document.getElementById('ps-start-btn');
  var stop=document.getElementById('ps-stop-btn');
  if(start){ start.style.display=''; start.disabled=false; }
  if(stop)stop.style.display='none';
}

/* Release the camera if the page is hidden or being unloaded. Without this the
   reader keeps running — and the device's camera indicator stays lit — when the
   user switches tabs or backgrounds the app without pressing Stop.
   Registered lazily from startPriceScanCamera so this module still has no
   top-level DOM access and remains require()-able under Node. */
var psLifecycleBound=false;

function bindPriceScanLifecycle(){
  if(psLifecycleBound)return;
  psLifecycleBound=true;
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState==='hidden'&&psCodeReader)stopPriceScanCamera();
  });
  window.addEventListener('pagehide', function(){
    if(psCodeReader)stopPriceScanCamera();
  });
}

/* One successful decode is enough: stop the camera, then look the product up.
   This is a price check, not a counting session, so it must not keep firing. */
/* ── SCAN CONFIRMATION BUFFER ──
   One decoded frame is not proof. ZXing can misread a blurred or angled
   symbol, and this screen shows a customer a price, so a wrong read is both
   visible and costly. Require the SAME code from two separate frames within
   1500ms before acting — the rule handleScan() already applies in app.js.
   A misread has to repeat itself identically to get through, which is far
   less likely than producing one bad frame. */
var SCAN_CONFIRM_MS=1500;
var psPendingScan=null, psPendingTime=0, psPendingTimer=null;

/* The acceptance rule, kept pure so it can be tested without a camera or a
   DOM: a read is acted on only when it repeats the pending read inside the
   window. A negative gap (clock moved backwards) is not a confirmation. */
function shouldCommitScan(pendingCode, pendingTime, code, now, windowMs){
  if(!pendingCode||!code||pendingCode!==code)return false;
  var dt=now-pendingTime;
  return dt>=0&&dt<windowMs;
}

function clearPriceScanPending(){
  psPendingScan=null;
  if(psPendingTimer){ clearTimeout(psPendingTimer); psPendingTimer=null; }
}

function onPriceScanDetected(code){
  var barcode=normalizeBarcode(code);
  if(!barcode||barcode.length<6)return;
  if(!PRODUCT_BARCODE_RE.test(barcode))return;

  var now=Date.now();
  if(shouldCommitScan(psPendingScan, psPendingTime, barcode, now, SCAN_CONFIRM_MS)){
    clearPriceScanPending();
    commitPriceScan(barcode);
    return;
  }

  psPendingScan=barcode;
  psPendingTime=now;
  if(psPendingTimer)clearTimeout(psPendingTimer);
  psPendingTimer=setTimeout(function(){ psPendingScan=null; psPendingTimer=null; }, SCAN_CONFIRM_MS);

  var statusEl=document.getElementById('ps-status');
  if(statusEl)statusEl.textContent='Hold steady…';
}

function commitPriceScan(barcode){
  stopPriceScanCamera();
  var statusEl=document.getElementById('ps-status');
  if(statusEl)statusEl.textContent='Scanned '+barcode+' — looking up…';
  var manual=document.getElementById('ps-manual-barcode');
  if(manual)manual.value=barcode;
  runLookup(barcode);
}

/* ── CUSTOMER DISPLAY HANDOFF ──
   The customer screen is a separate same-origin window. It is pushed new
   products over a BroadcastChannel so the staff member can keep scanning
   without the window being reopened or refocused; localStorage seeds a
   freshly-opened window and doubles as the fallback for browsers without
   BroadcastChannel (they receive the 'storage' event instead). */

var psChannel=null;
var psCustomerWindow=null;

function getCustomerChannel(){
  if(psChannel)return psChannel;
  if(typeof BroadcastChannel==='undefined')return null;
  psChannel=new BroadcastChannel(PRICESCAN_CHANNEL);
  return psChannel;
}

function showCustomer(){
  if(!psCurrentProduct)return;
  var payload=buildCustomerPayload(psCurrentProduct);

  // Written first so a window opened a moment later renders immediately, and
  // so browsers without BroadcastChannel still update via the storage event.
  try{ localStorage.setItem(PRICESCAN_STORAGE_KEY, JSON.stringify(payload)); }catch(e){}

  var ch=getCustomerChannel();
  if(ch)ch.postMessage(payload);

  // Only open when there is no live window: reopening would steal focus from
  // the staff device mid-scan. A reload of this page resets psCustomerWindow,
  // so first try to re-acquire an already-open customer window by name —
  // passing an empty URL returns its handle without navigating it. Only
  // navigate when what comes back is genuinely blank.
  if(!psCustomerWindow||psCustomerWindow.closed){
    var existing=null;
    try{
      existing=window.open('','satken-customer');
      if(existing&&existing.location&&existing.location.href&&existing.location.href!=='about:blank'){
        psCustomerWindow=existing;
      }
    }catch(e){ existing=null; }

    if(!psCustomerWindow||psCustomerWindow.closed)
      psCustomerWindow=window.open('customer.html','satken-customer');
    if(!psCustomerWindow){
      var statusEl=document.getElementById('ps-status');
      if(statusEl)statusEl.textContent='Allow pop-ups for this site to open the customer display.';
    }
  }
}

/* Node export shim — inert in the browser. Later tasks append code ABOVE
   this block; it must stay last in the file. */
if(typeof module!=='undefined'&&module.exports){
  module.exports={
    PRICESCAN_CHANNEL:PRICESCAN_CHANNEL,
    PRICESCAN_STORAGE_KEY:PRICESCAN_STORAGE_KEY,
    normalizeBarcode:normalizeBarcode,
    classifyBarcode:classifyBarcode,
    buildCustomerPayload:buildCustomerPayload,
    shouldCommitScan:shouldCommitScan,
    SCAN_CONFIRM_MS:SCAN_CONFIRM_MS
  };
}
